import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NotesImagePreview, isNotesImagePath } from "@/components/notes-v2/notes-image-preview";

function loadImage(width = 640, height = 400) {
  const image = screen.getByRole("img");
  Object.defineProperties(image, {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
  });
  fireEvent.load(image);
  return image;
}

function zoomLabel() {
  return screen.getByLabelText("当前缩放");
}

const desktop = vi.hoisted(() => ({ getDesktopBridge: vi.fn() }));
vi.mock("@/platform/desktop/desktop-runtime", () => desktop);

describe("NotesImagePreview", () => {
  it("reloads only when the active attachment path changes, not on unrelated saves", () => {
    let listener: (change?: { paths: string[] }) => void = () => {};
    const unsubscribe = vi.fn();
    desktop.getDesktopBridge.mockReturnValueOnce({ vault: { onDidChange: (callback: typeof listener) => {
      listener = callback;
      return unsubscribe;
    } } });
    const { unmount } = render(<NotesImagePreview path="附件/测试.png" onClose={vi.fn()} />);
    const image = screen.getByRole("img");
    act(() => listener({ paths: ["其他笔记.md"] }));
    expect(screen.getByRole("img")).toBe(image);
    act(() => listener({ paths: ["附件/测试.png"] }));
    expect(screen.getByRole("img")).not.toBe(image);
    expect(screen.getByRole("img").getAttribute("src")).toMatch(/\?v=1$/);
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("uses vault URLs without corrupting Unicode, spaces or literal percent escapes", () => {
    render(<NotesImagePreview path="附件/中文 %20 #图.png" onClose={vi.fn()} />);
    const image = screen.getByRole("img");
    expect(image).toHaveAttribute("src", "shadowing-media://vault/" + ["附件", "中文 %20 #图.png"].map(encodeURIComponent).join("/"));
    loadImage();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("supports fit, actual size, zoom and closing without document edits", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(<NotesImagePreview path="附件/photo.PNG" onClose={close} />);
    loadImage();
    await user.click(screen.getByRole("button", { name: "原图" }));
    expect(zoomLabel()).toHaveTextContent("100%");
    await user.click(screen.getByRole("button", { name: "200%" }));
    expect(zoomLabel()).toHaveTextContent("200%");
    await user.click(screen.getByRole("button", { name: "400%" }));
    expect(zoomLabel()).toHaveTextContent("400%");
    await user.click(screen.getByRole("button", { name: "原图" }));
    await user.click(screen.getByRole("button", { name: "放大图片" }));
    expect(zoomLabel()).toHaveTextContent("125%");
    await user.click(screen.getByRole("button", { name: "缩小图片" }));
    expect(zoomLabel()).toHaveTextContent("100%");
    await user.click(screen.getByRole("button", { name: "适应窗口" }));
    expect(screen.getByRole("button", { name: "适应窗口" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "关闭图片" }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("consumes keyboard shortcuts only on the viewer and resets zoom on source changes", () => {
    const close = vi.fn();
    const outsideHandler = vi.fn();
    const wrapper = (path: string) => <div onKeyDown={outsideHandler}><NotesImagePreview path={path} onClose={close} /></div>;
    const { rerender } = render(wrapper("附件/a.png"));
    loadImage(1600, 900);
    fireEvent.keyDown(screen.getByLabelText("图片画布"), { key: "2" });
    expect(zoomLabel()).toHaveTextContent("200%");
    expect(screen.getByRole("button", { name: "适应窗口" })).toHaveAttribute("aria-pressed", "false");
    expect(outsideHandler).not.toHaveBeenCalled();
    rerender(wrapper("附件/b.png"));
    expect(screen.getByRole("status")).toHaveTextContent("正在加载图片");
    loadImage();
    expect(screen.getByRole("button", { name: "适应窗口" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(screen.getByLabelText("图片画布"), { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    expect(outsideHandler).not.toHaveBeenCalled();
  });

  it("reports load failure and retries with a fresh URL", async () => {
    render(<NotesImagePreview path="photo.png" onClose={vi.fn()} />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByRole("alert")).toHaveTextContent("无法加载图片");
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(screen.getByRole("img")).toHaveAttribute("src", "shadowing-media://vault/photo.png?v=1");
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("does not enable documents, archives or unsupported images", () => {
    for (const path of ["a.pdf", "a.zip", "a.md", "a.heic", "a.png.exe"]) expect(isNotesImagePath(path)).toBe(false);
    for (const path of ["a.PNG", "a.jpg", "a.jpeg", "a.webp", "a.gif"]) expect(isNotesImagePath(path)).toBe(true);
  });
});
