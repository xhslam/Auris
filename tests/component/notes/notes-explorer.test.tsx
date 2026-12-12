import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NotesExplorer } from "@/components/notes-v2/notes-explorer";
import { createNoteDocument } from "@/features/notes/documents/document-repository";
import type { VaultEntry } from "@/features/notes/vault/vault-types";

function file(path: string): VaultEntry {
  return { kind: "file", path, name: path.split("/").at(-1)!, mtime: null, size: 1 };
}

const entries = [
  file("notes/sub/draft.md"), file("guide.MARKDOWN"), file("image.PNG"),
  file("diagram.svg"), file("photo.heic"), file("animation.webp"),
  file("data.json"), file("text.txt"), file("table.csv"), file("sound.mp3"),
  file("video.mp4"), file("paper.pdf"), file("fake.png.zip"),
  { kind: "directory", path: "empty", name: "empty", mtime: null, size: null } as VaultEntry,
];

function collapseAll() {
  fireEvent.click(screen.getByRole("button", { name: "折叠全部文件夹" }));
}

function setup() {
  const onOpenPath = vi.fn();
  render(<NotesExplorer activePath="notes/sub/draft.md" entries={entries}
    onOpenPath={onOpenPath} onCollapse={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
  return { onOpenPath };
}

describe("NotesExplorer", () => {
  it("keeps the default toolbar icon-only and moves the vault name to the footer", () => {
    const pick = vi.fn();
    const commands = vi.fn();
    render(<NotesExplorer activePath={null} entries={entries} onOpenPath={vi.fn()}
      onCollapse={vi.fn()} onPickDirectory={pick} onOpenCommands={commands}
      directoryInfo={{ connectionStatus: "configured", directoryName: "Alex's Original Vault", isConfigured: true, isSupported: true, vaultPath: "vault" }} />);
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.getByRole("toolbar")).not.toHaveTextContent("文档");
    expect(screen.getByRole("button", { name: "切换笔记库" }).closest("footer")).not.toBeNull();
    expect(screen.getByText("Alex's Original Vault")).toBeVisible();
    expect(screen.getByRole("link", { name: "设置" })).toHaveAttribute("href", "/settings");
    fireEvent.click(screen.getByRole("button", { name: "切换笔记库" }));
    fireEvent.click(screen.getByRole("button", { name: "命令与快捷键" }));
    expect(pick).toHaveBeenCalledOnce();
    expect(commands).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
    expect(screen.getByRole("searchbox")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选文件" })).toHaveFocus();
  });

  it("uses 28px virtual rows, 16px child indentation, and reversible name sorting", () => {
    setup();
    const child = screen.getByRole("button", { name: "draft.md" }).closest("li")!;
    expect(child.style.height).toBe("28px");
    expect(child.style.getPropertyValue("--notes-tree-indent")).toBe("32px");
    expect(screen.getByRole("button", { name: "notes" }).querySelector(".notes-explorer__entry-icon")).toBeNull();
    const rootNames = () => screen.getAllByRole("treeitem").filter((item) => item.getAttribute("aria-level") === "1").map((item) => item.textContent);
    const before = rootNames();
    fireEvent.click(screen.getByRole("button", { name: "按名称倒序排列" }));
    expect(rootNames()).not.toEqual(before);
    expect(screen.getByRole("button", { name: "按名称倒序排列" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "按名称倒序排列" }));
    expect(rootNames()).toEqual(before);
  });

  it("shows only Markdown, images and folders, including empty folders", () => {
    setup();
    for (const name of ["draft.md", "guide.MARKDOWN", "image.PNG", "diagram.svg", "photo.heic", "animation.webp", "empty"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
    for (const name of ["data.json", "text.txt", "table.csv", "sound.mp3", "video.mp4", "paper.pdf", "fake.png.zip"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "json" } });
    expect(screen.getByText("没有匹配的文件")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "data.json" })).not.toBeInTheDocument();
  });

  it("collapses nested and active folders without closing the active document", () => {
    const { onOpenPath } = setup();

    expect(screen.getByRole("button", { name: "draft.md" })).toBeInTheDocument();
    collapseAll();
    expect(screen.getByRole("button", { name: /notes/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "draft.md" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /notes/ }));
    expect(screen.getByRole("button", { name: /sub/ })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: /sub/ }));
    expect(screen.getByRole("button", { name: "draft.md" })).toBeInTheDocument();
    collapseAll();
    expect(screen.queryByRole("button", { name: "draft.md" })).not.toBeInTheDocument();
    expect(onOpenPath).not.toHaveBeenCalled();
  });

  it("also collapses folders hidden by the current search", () => {
    setup();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "image" } });
    collapseAll();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: /notes/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "draft.md" })).not.toBeInTheDocument();
  });
  it("reveals search matches without overwriting the previous expansion state", () => {
    setup();
    collapseAll();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "draft" } });
    expect(screen.getByRole("button", { name: "draft.md" })).toBeVisible();
    expect(screen.getByRole("button", { name: /notes/ })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getByRole("button", { name: /notes/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "draft.md" })).not.toBeInTheDocument();
  });

  it("reveals a nested empty folder after the create returns, even with a collapsed filtered tree", async () => {
    const onCreateFolderInPath = vi.fn(async () => "notes/sub/错题集");
    const props = {
      activePath: "notes/sub/draft.md", onOpenPath: vi.fn(), onCollapse: vi.fn(), onCreateFolderInPath,
    };
    const { rerender } = render(<NotesExplorer {...props} entries={entries} />);
    collapseAll();
    fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "draft" } });
    fireEvent.contextMenu(screen.getByRole("button", { name: "sub" }));
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "New Folder" })); });
    expect(onCreateFolderInPath).toHaveBeenCalledWith("notes/sub");
    expect(screen.getByRole("searchbox")).toHaveValue("");
    // The tree may receive its committed snapshot after the operation returns.
    rerender(<NotesExplorer {...props} entries={[...entries, {
      kind: "directory", path: "notes/sub/错题集", name: "错题集", mtime: null, size: null,
    }]} />);
    expect(screen.getByRole("button", { name: "错题集" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "draft.md" })).toHaveAttribute("data-active", "true");
    expect(props.onOpenPath).not.toHaveBeenCalled();
    // This is one reveal, not a new rule pinning the folder permanently open.
    collapseAll();
    expect(screen.queryByRole("button", { name: "错题集" })).not.toBeInTheDocument();
  });

  it("reveals an off-screen toolbar creation without waiting for a browser scroll event", async () => {
    const path = "z-第十章.md";
    const existing = Array.from({ length: 10_000 }, (_, index) => file(`a-${index}.md`));
    const props = { onOpenPath: vi.fn(), onCollapse: vi.fn(), onCreateNoteInPath: vi.fn(async () => path) };
    const { rerender } = render(<NotesExplorer {...props} activePath={null} entries={existing} />);
    fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no match" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "新建 Markdown 文件" })); });
    expect(props.onCreateNoteInPath).toHaveBeenCalledWith("");
    expect(screen.getByRole("searchbox")).toHaveValue("");
    rerender(<NotesExplorer {...props} activePath={null} entries={[...existing, file(path)]} />);
    expect(screen.getByRole("button", { name: path })).toBeVisible();
    expect(screen.getAllByRole("treeitem").length).toBeLessThan(100);
    // Removing most entries must not leave a stale virtual window beyond the end.
    rerender(<NotesExplorer {...props} activePath={null} entries={[file("remaining.md")]} />);
    expect(screen.getByRole("button", { name: "remaining.md" })).toBeVisible();
  });

  it("keeps filters on cancellation and reveals a committed folder in reverse sort order", async () => {
    const folder = { kind: "directory" as const, path: "aaa", name: "aaa", mtime: null, size: null };
    const folders = Array.from({ length: 220 }, (_, i) => ({ ...folder, path: "z" + i, name: "z" + i }));
    const create = vi.fn(async (): Promise<string | null> => "aaa").mockResolvedValueOnce(null);
    const props = { activePath: null, onOpenPath: vi.fn(), onCollapse: vi.fn(), onCreateFolderInPath: create };
    const { rerender } = render(<NotesExplorer {...props} entries={folders} />);
    fireEvent.click(screen.getByRole("button", { name: "按名称倒序排列" }));
    fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "z2" } });
    const button = screen.getByRole("button", { name: "新建文件夹" });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole("searchbox")).toHaveValue("z2");
    rerender(<NotesExplorer {...props} entries={[...folders, folder]} />);
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole("button", { name: "aaa" })).toHaveFocus();
    expect(create).toHaveBeenCalledWith("");
  });

  it("tracks explicit live titles and searches by title or file path without changing file operations", () => {
    const path = "notes/study-note-78.md";
    const doc = (rawSource: string) => createNoteDocument({ path, rawSource, mtime: null });
    const props = { activePath: path, onOpenPath: vi.fn(), onCollapse: vi.fn(), entries: [file(path)] };
    const { rerender } = render(<NotesExplorer {...props} documents={[doc("")]} />);
    const button = screen.getByRole("button", { name: "study-note-78.md" });
    expect(button).toHaveTextContent("未命名笔记 78");
    fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "未命名笔记" } });
    expect(button).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    rerender(<NotesExplorer {...props} documents={[doc("正文\n## 这不是标题")]} />);
    expect(button).not.toHaveTextContent("这不是标题");
    rerender(<NotesExplorer {...props} documents={[doc("# 高数：复习计划\n\n正文")]} />);
    expect(button).toHaveTextContent("高数：复习计划");
    rerender(<NotesExplorer {...props} documents={[doc("---\ntitle: 自动控制原理\n---\n# 参考资料")]} />);
    expect(button).toHaveTextContent("自动控制原理");
    expect(button).toHaveAttribute("title", `自动控制原理 · ${path}`);
    for (const text of ["控制原理", "study-note-78"]) {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: text } });
      expect(screen.getByText("自动控制原理")).toBeVisible();
    }
    fireEvent.click(button);
    expect(props.onOpenPath).toHaveBeenCalledWith(path);
  });

  it("exposes low-frequency actions and full folder names", () => {
    setup();
    expect(screen.getByText("更多文件操作")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /notes/ })).toHaveAttribute("title", "notes");
    fireEvent.click(screen.getByText("更多文件操作").closest("summary")!);
    expect(screen.getByRole("button", { name: "刷新文件" })).toHaveAttribute("title", "刷新文件");
  });

  it("clears with Escape and restores focus after a menu action", () => {
    setup();
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "  draft  " } });
    expect(screen.getByRole("button", { name: "draft.md" })).toBeVisible();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    fireEvent.click(screen.getByText("更多文件操作").closest("summary")!);
    fireEvent.keyDown(screen.getByText("更多文件操作").closest("details")!, { key: "Escape" });
    expect(screen.getByText("更多文件操作").closest("summary")).toHaveFocus();
  });

  it("does not count hidden files as visible search results", () => {
    render(<NotesExplorer activePath={null} entries={[file(".private/secret.md")]}
      onOpenPath={vi.fn()} onCollapse={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "筛选文件" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "secret" } });
    expect(screen.getByRole("status")).toHaveTextContent("没有匹配的文件");
    expect(screen.queryByRole("button", { name: "secret.md" })).not.toBeInTheDocument();
  });

  it("shows connecting hint instead of unconfigured message when connectionStatus is unknown", () => {
    render(
      <NotesExplorer
        activePath={null}
        entries={[]}
        onOpenPath={vi.fn()}
        onCollapse={vi.fn()}
        directoryInfo={{
          connectionStatus: "unknown",
          directoryName: null,
          isConfigured: false,
          isSupported: true,
          vaultPath: null,
        }}
      />,
    );
    expect(screen.getByText("正在连接笔记库…")).toBeInTheDocument();
    expect(screen.queryByText("打开一个文件夹，开始写作。")).not.toBeInTheDocument();
  });

  it("shows unconfigured empty state only when connection is explicitly unconfigured", () => {
    render(
      <NotesExplorer
        activePath={null}
        entries={[]}
        onOpenPath={vi.fn()}
        onCollapse={vi.fn()}
        directoryInfo={{
          connectionStatus: "unconfigured",
          directoryName: null,
          isConfigured: false,
          isSupported: true,
          vaultPath: null,
        }}
      />,
    );
    expect(screen.getByText("打开一个文件夹，开始写作。")).toBeInTheDocument();
  });
});
