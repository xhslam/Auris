"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, SyntheticEvent } from "react";
import { X } from "@phosphor-icons/react";
import { clampPan, clampScale, fitScale, MIN_SCALE, MAX_SCALE, panBy, wheelZoom } from "./notes-image-zoom";
import type { Size, ZoomState } from "./notes-image-zoom";
import "./notes-image-viewer.css";

interface NotesImageViewerProps {
  source: string | null;
  name: string;
  alt?: string;
  onClose: () => void;
  onRetry?: () => void;
  showTransparencyGrid?: boolean;
}

const EMPTY: Size = { width: 0, height: 0 };
const PIXEL_PRESETS = [
  { scale: 1, label: "原图", hint: "原图（100%）" },
  { scale: 2, label: "200%", hint: "放大到 200%" },
  { scale: 4, label: "400%", hint: "放大到 400%" },
] as const;

export function NotesImageViewer(props: NotesImageViewerProps) {
  // Per-source state: a late load/error or a retry cannot update another image's view.
  return <ImageSurface key={props.source ?? ""} {...props} />;
}

function ImageSurface({ source, name, alt, onClose, onRetry, showTransparencyGrid }: NotesImageViewerProps) {
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [natural, setNatural] = useState<Size>(EMPTY);
  const [viewport, setViewport] = useState<Size>(EMPTY);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(source ? "loading" : "error");
  // null represents Fit, not an explicit 100%. It recomputes on every resize.
  const [manual, setManual] = useState<ZoomState | null>(null);
  const transform = clampPan(manual ?? {
    scale: fitScale(natural, viewport),
    offsetX: 0,
    offsetY: 0,
  }, natural, viewport);
  const ready = status === "ready";
  const canPan = ready && (natural.width * transform.scale > viewport.width + 1 || natural.height * transform.scale > viewport.height + 1);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      const size = { width, height };
      setViewport((old) => old.width === width && old.height === height ? old : size);
      setManual((old) => {
        if (!old) return old;
        const bounded = clampPan(old, natural, size);
        return bounded.offsetX === old.offsetX && bounded.offsetY === old.offsetY ? old : bounded;
      });
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
    observer?.observe(element);
    if (!observer) window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener("resize", measure);
    };
  }, [natural]);

  useEffect(() => {
    const element = stage.current;
    if (!ready || !element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0 || !Number.isFinite(event.deltaY)) return;
      event.preventDefault();
      const { left, top, width, height } = element.getBoundingClientRect();
      const size = { width, height };
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(height, 1) : 1;
      // Bound huge synthetic or page steps before exponentiation. Native wheel still remains continuous.
      const delta = Math.max(-1500, Math.min(1500, event.deltaY * factor));
      setManual((state) => {
        const current = state ?? { scale: fitScale(natural, size), offsetX: 0, offsetY: 0 };
        const next = wheelZoom(current, delta, { x: event.clientX, y: event.clientY },
          { x: left + width / 2, y: top + height / 2 }, natural, size);
        return next.scale === current.scale && next.offsetX === current.offsetX && next.offsetY === current.offsetY ? state : next;
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [natural, ready]);

  const setPreset = (scale: number | null) => setManual(scale === null ? null : {
    scale, offsetX: 0, offsetY: 0,
  });
  const step = (delta: number) => setManual((state) => {
    const current = state ?? { scale: fitScale(natural, viewport), offsetX: 0, offsetY: 0 };
    if (delta < 0 && current.scale <= MIN_SCALE) return state;
    return clampPan({ ...current, scale: clampScale(current.scale + delta) }, natural, viewport);
  });

  function onLoad(event: SyntheticEvent<HTMLImageElement>) {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    setNatural({ width: naturalWidth, height: naturalHeight });
    setStatus("ready");
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!canPan || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const previous = drag.current;
    if (!previous || previous.id !== event.pointerId) return;
    const { clientX, clientY } = event;
    drag.current = { id: event.pointerId, x: clientX, y: clientY };
    setManual((state) => panBy(state ?? transform, clientX - previous.x, clientY - previous.y, natural, viewport));
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function handleCanvasKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!ready || event.target !== event.currentTarget || event.altKey || event.metaKey || event.ctrlKey) return;
    switch (event.key) {
      case "+": case "=": step(0.25); break;
      case "-": step(-0.25); break;
      case "0": setPreset(null); break;
      case "1": setPreset(1); break;
      case "2": setPreset(2); break;
      case "4": setPreset(4); break;
      case "ArrowLeft": case "ArrowRight": case "ArrowUp": case "ArrowDown": {
        if (!canPan) return;
        const dx = event.key === "ArrowLeft" ? 48 : event.key === "ArrowRight" ? -48 : 0;
        const dy = event.key === "ArrowUp" ? 48 : event.key === "ArrowDown" ? -48 : 0;
        setManual((state) => panBy(state ?? transform, dx, dy, natural, viewport));
        break;
      }
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <section aria-label="图片查看" className="notes-v2__image-viewer"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <div role="toolbar" aria-label="图片查看工具" className="notes-v2__image-tools">
        <span className="notes-v2__image-name" title={name}>{name}</span>
        <div role="group" aria-label="图片缩放" className="notes-v2__image-zoom">
          <div className="notes-image-viewer__presets">
            <button type="button" disabled={!ready} onClick={() => setPreset(null)} aria-pressed={!manual}>适应窗口</button>
            {PIXEL_PRESETS.map(({ scale, label, hint }) => (
              <button type="button" key={scale} title={hint} disabled={!ready} onClick={() => setPreset(scale)} aria-pressed={manual?.scale === scale}>{label}</button>
            ))}
          </div>
          <button type="button" aria-label="缩小图片" disabled={!ready || transform.scale <= MIN_SCALE} onClick={() => step(-0.25)}>−</button>
          <button type="button" aria-label="放大图片" disabled={!ready || transform.scale >= MAX_SCALE} onClick={() => step(0.25)}>＋</button>
        </div>
        <button type="button" data-notes-image-close aria-label="关闭图片" title="关闭图片（Esc）" onClick={onClose}><X aria-hidden="true" size={16} /></button>
      </div>
      <div ref={stage} tabIndex={0} aria-label="图片画布" className="notes-v2__image-canvas"
        data-transparency-grid={showTransparencyGrid && ready || undefined}
        data-draggable={canPan || undefined} data-dragging={dragging || undefined}
        onKeyDown={handleCanvasKey} onPointerDown={startDrag} onPointerMove={moveDrag}
        onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
        {status === "loading" ? <p role="status" className="notes-image-viewer__notice">正在加载图片…</p> : null}
        {status === "error" ? (
          <div role="alert" className="notes-image-viewer__notice">
            <span>无法加载图片。</span>{onRetry ? <button type="button" onClick={onRetry}>重试</button> : null}
          </div>
        ) : null}
        {source && status !== "error" ? (
          // Vault assets use the existing local protocol, not Next's remote optimizer.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={source} alt={alt ?? name} decoding="async" draggable={false}
            className="notes-image-viewer__picture"
            onLoad={onLoad} onError={() => setStatus("error")}
            style={{
              ...(ready ? { width: natural.width || undefined, height: natural.height || undefined } : { opacity: 0 }),
              transform: `translate(-50%, -50%) translate(${transform.offsetX}px, ${transform.offsetY}px) scale(${transform.scale})`,
            }} />
        ) : null}
      </div>
      {ready ? (
        <p className="notes-image-viewer__metadata" aria-label="图片信息">
          {natural.width > 0 && natural.height > 0 ? <span>{natural.width} × {natural.height}</span> : null}
          <span aria-label="当前缩放" className="notes-v2__image-percent">{transform.scale >= 0.01 ? Math.round(transform.scale * 100) : +(transform.scale * 100).toPrecision(2)}%</span>
        </p>
      ) : null}
    </section>
  );
}
