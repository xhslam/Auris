import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  clampPan, fitScale, MAX_SCALE, MIN_SCALE, panBy, wheelZoom, zoomAtPoint,
} from "@/components/notes-v2/notes-image-zoom";

const dimensions = fc.record({
  width: fc.integer({ min: 1, max: 100_000 }),
  height: fc.integer({ min: 1, max: 100_000 }),
});
const displacement = fc.integer({ min: -1_000_000, max: 1_000_000 });
const offset = fc.record({ x: displacement, y: displacement });
const scale = fc.integer({ min: 1, max: 800 }).map(i => i / 100);

describe("图片查看几何（VMark）", () => {
  it("适应窗口永不放大小图、不会裁切大图", () => {
    fc.assert(fc.property(dimensions, dimensions, (natural, viewport) => {
      const fit = fitScale(natural, viewport);
      expect(fit).toBeGreaterThan(0);
      expect(fit).toBeLessThanOrEqual(1);
      expect(natural.width * fit).toBeLessThanOrEqual(viewport.width + 1e-7);
      expect(natural.height * fit).toBeLessThanOrEqual(viewport.height + 1e-7);
      expect(fit).toBe(Math.min(1, viewport.width / natural.width, viewport.height / natural.height));
    }), { numRuns: 300 });
  });

  it("无边界限制时，光标下面的图像坐标不变", () => {
    fc.assert(fc.property(scale, scale, offset, offset, offset, (before, after, pointer, center, translation) => {
      const current = { scale: before, offsetX: translation.x, offsetY: translation.y };
      const next = zoomAtPoint(current, after, pointer, center);
      expect((pointer.x - center.x - next.offsetX) / next.scale)
        .toBeCloseTo((pointer.x - center.x - current.offsetX) / current.scale, 5);
      expect((pointer.y - center.y - next.offsetY) / next.scale)
        .toBeCloseTo((pointer.y - center.y - current.offsetY) / current.scale, 5);
    }), { numRuns: 300 });
  });

  it("拖动不会拖出边缘；适合窗口的轴不会偏离中心", () => {
    fc.assert(fc.property(dimensions, dimensions, scale, offset, (natural, viewport, zoom, delta) => {
      const state = panBy({ scale: zoom, offsetX: 0, offsetY: 0 }, delta.x, delta.y, natural, viewport);
      expect(Math.abs(state.offsetX)).toBeLessThanOrEqual(Math.max(0, (natural.width * zoom - viewport.width) / 2));
      expect(Math.abs(state.offsetY)).toBeLessThanOrEqual(Math.max(0, (natural.height * zoom - viewport.height) / 2));
      expect(clampPan(state, natural, viewport)).toEqual(state);
    }), { numRuns: 300 });
  });

  it("亚 1% 的超大图适配时，向下滚动不反向放大", () => {
    const natural = { width: 100_000, height: 100_000 };
    const viewport = { width: 100, height: 100 };
    const point = { x: 50, y: 50 };
    const current = { scale: fitScale(natural, viewport), offsetX: 0, offsetY: 0 };
    expect(current.scale).toBeLessThan(MIN_SCALE);
    expect(wheelZoom(current, 100, point, point, natural, viewport)).toBe(current);
    expect(wheelZoom(current, -100, point, point, natural, viewport).scale).toBe(MIN_SCALE);
    expect(wheelZoom({ ...current, scale: MAX_SCALE }, -100, point, point, natural, viewport).scale).toBe(MAX_SCALE);
  });
});
