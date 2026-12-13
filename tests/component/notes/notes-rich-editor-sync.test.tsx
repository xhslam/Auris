import fc from "fast-check";
import { useLayoutEffect } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotesEditorPane } from "@/components/notes-v2/notes-editor-pane";
import type { NoteDocument } from "@/features/notes/documents/document-types";
import type { NotesEditorBridge } from "@/features/notes/editor/editor-types";
import type { EditorView as CodeMirrorEditorView } from "@codemirror/view";
import type { EditorView as ProseMirrorEditorView } from "prosemirror-view";

afterEach(() => {
  Object.defineProperty(window, "shadowingDesktop", {
    configurable: true,
    value: undefined,
  });
});

function createDocument(rawSource: string): NoteDocument {
  return {
    basename: "daily-review",
    fileName: "daily-review.md",
    frontmatter: {
      tags: ["shadowing"],
    },
    mtime: "2026-04-20T00:00:00.000Z",
    parsed: {
      backlinks: [],
      embeds: [],
      headings: [],
      links: [],
      tags: ["shadowing"],
      tasks: [],
      title: "Daily Review",
      wordCount: 2,
    },
    path: "notes/daily-review.md",
    rawSource,
  };
}

describe("NotesRichEditorPane sync", () => {
  it("publishes the final IME candidate exactly once after any preedit pause, read or blur", () => {
    vi.useFakeTimers();
    try {
      fc.assert(
        fc.property(
          fc.array(fc.constantFrom("ni", "hao", "jin", "tian", "zh", "z"), { minLength: 1, maxLength: 4 }),
          fc.constantFrom("你好", "中国", "今天", "再见", "语言", "中文输入"),
          fc.constantFrom("pause", "read", "blur"),
          fc.boolean(),
          fc.integer({ min: 0, max: 150 }),
          (fragments, candidate, action, endBeforeReplacement, pause) => {
            const source = "# Daily Review\n\nBody";
            const doc = createDocument(source);
            const onChange = vi.fn();
            const bridge: { current: NotesEditorBridge | null } = { current: null };
            const { unmount } = render(
              <NotesEditorPane
                document={doc}
                documents={[doc]}
                editorMode="wysiwyg"
                onBridgeReady={(value) => { bridge.current = value; }}
                onDocumentChange={onChange}
              />,
            );
            try {
              const view = bridge.current?.view as ProseMirrorEditorView;
              const end = view.state.doc.content.size - 1;
              const pinyin = fragments.join("");
              act(() => {
                bridge.current?.setSelection(end, end);
                fireEvent.compositionStart(view.dom);
                view.dispatch(view.state.tr.insertText(pinyin, end));
                vi.advanceTimersByTime(pause);
                if (action === "read") expect(bridge.current?.getSource()).toBe(source + pinyin);
                if (action === "blur") fireEvent.blur(view.dom);
                expect(onChange).not.toHaveBeenCalled();
                if (endBeforeReplacement) fireEvent.compositionEnd(view.dom, { data: candidate });
                view.dispatch(view.state.tr.insertText(candidate, end, end + pinyin.length));
                if (!endBeforeReplacement) fireEvent.compositionEnd(view.dom, { data: candidate });
                vi.runAllTimers();
              });
              expect(onChange.mock.calls).toEqual([[source + candidate]]);
              expect(bridge.current?.getSource()).toBe(source + candidate);
            } finally {
              unmount();
              vi.clearAllTimers();
            }
          },
        ),
        { seed: 20061213, numRuns: 36 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("retains only the current focus highlight and clears it on normal editing", () => {
    const doc = createDocument("# Daily Review\n\nBody");
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const renderEditor = (focusMode: boolean) => (
      <NotesEditorPane
        document={doc}
        documents={[doc]}
        editorMode="wysiwyg"
        onBridgeReady={(value) => { bridge.current = value; }}
        onDocumentChange={vi.fn()}
        viewPreferences={{ focusMode, fontSize: 18, readOnly: false, typewriterMode: false }}
      />
    );
    const { container, rerender } = render(renderEditor(true));
    const view = bridge.current?.view as ProseMirrorEditorView;
    const highlight = ".notes-v2__rich-active-block";
    expect(container.querySelector(highlight)).toHaveTextContent("Daily Review");
    const end = view.state.doc.content.size - 1;
    act(() => bridge.current?.setSelection(end, end));
    expect(container.querySelectorAll(highlight)).toHaveLength(1);
    expect(container.querySelector(highlight)).toHaveTextContent("Body");
    rerender(renderEditor(false));
    expect(container.querySelector(highlight)).toBeNull();
    const queries = vi.spyOn(view.dom, "querySelectorAll");
    try {
      act(() => view.dispatch(view.state.tr.insertText("继续")));
      expect(queries).not.toHaveBeenCalledWith(highlight);
    } finally {
      queries.mockRestore();
    }
  });

  it("keeps input that arrives immediately after a source commit", async () => {
    const onDocumentChange = vi.fn();
    function Harness({ source, typeAfterCommit = false }: { source: string; typeAfterCommit?: boolean }) {
      const document = createDocument(source);
      useLayoutEffect(() => {
        if (!typeAfterCommit) return;
        const host = screen.getByTestId("notes-prosemirror-host") as HTMLDivElement & {
          __notesRichEditorView?: ProseMirrorEditorView;
        };
        const view = host.__notesRichEditorView!;
        view.dispatch(view.state.tr.insertText(" NEW_INPUT", view.state.doc.content.size - 1));
      }, [source, typeAfterCommit]);
      return <NotesEditorPane document={document} documents={[document]} editorMode="wysiwyg" onDocumentChange={onDocumentChange} />;
    }
    const { rerender } = render(<Harness source={"# Daily Review\n\nBody"} />);
    rerender(<Harness source={"# Daily Review\n\nUpdated"} typeAfterCommit />);
    const host = screen.getByTestId("notes-prosemirror-host") as HTMLDivElement & {
      __notesRichEditorView?: ProseMirrorEditorView;
    };
    expect(host.__notesRichEditorView!.state.doc.textContent).toContain("Updated NEW_INPUT");
    await waitFor(() => {
      expect(onDocumentChange).toHaveBeenLastCalledWith(expect.stringContaining("Updated NEW_INPUT"));
    });
  });

  it("does not scroll back to the caret when the same note is updated externally", () => {
    const onDocumentChange = vi.fn();
    const initial = createDocument("# Daily Review\n\nBody");
    const { rerender } = render(
      <NotesEditorPane document={initial} documents={[initial]} editorMode="wysiwyg" onDocumentChange={onDocumentChange} />,
    );
    const host = screen.getByTestId("notes-prosemirror-host") as HTMLDivElement & {
      __notesRichEditorView?: ProseMirrorEditorView;
    };
    const view = host.__notesRichEditorView!;
    const dispatch = vi.spyOn(view, "dispatch");
    const updated = createDocument("# Daily Review\n\nBody updated elsewhere");
    rerender(
      <NotesEditorPane document={updated} documents={[updated]} editorMode="wysiwyg" onDocumentChange={onDocumentChange} />,
    );
    const replacements = dispatch.mock.calls.map(([tr]) => tr).filter((tr) => tr.docChanged);
    expect(replacements).toHaveLength(1);
    expect(replacements[0].scrolledIntoView).toBe(false);
    expect(view.state.doc.textContent).toContain("updated elsewhere");
    expect(onDocumentChange).not.toHaveBeenCalled();
    dispatch.mockRestore();
  });

  it("opens structured files as editable raw source with a parsed preview", async () => {
    const onDocumentChange = vi.fn();
    const document = {
      ...createDocument('{\r\n  "lesson":"Grammar",\r\n  "score":92\r\n}'),
      basename: "progress",
      fileName: "progress.json",
      formatId: "json" as const,
      path: "notes/progress.json",
      parsed: {
        ...createDocument("").parsed,
        title: "progress",
      },
    };

    render(
      <NotesEditorPane
        document={document}
        documents={[document]}
        editorMode="wysiwyg"
        onDocumentChange={onDocumentChange}
      />,
    );

    expect(screen.getByTestId("notes-markdown-split")).toBeInTheDocument();
    expect(screen.getByTestId("notes-codemirror-host")).toBeInTheDocument();
    expect(await screen.findByText("Grammar")).toBeInTheDocument();
    expect(screen.queryByLabelText("Note title")).not.toBeInTheDocument();

    const host = screen.getByTestId("notes-codemirror-host") as HTMLDivElement & {
      __notesEditorView?: CodeMirrorEditorView;
    };
    act(() => {
      const view = host.__notesEditorView;
      if (!view) return;
      const scoreOffset = view.state.doc.toString().indexOf("92");
      view.dispatch({
        changes: { from: scoreOffset + 1, to: scoreOffset + 2, insert: "3" },
      });
    });
    expect(onDocumentChange).toHaveBeenLastCalledWith(
      '{\r\n  "lesson":"Grammar",\r\n  "score":93\r\n}',
    );
  });

  it("renders editable Markdown beside a WeChat preview that updates in the same edit turn", async () => {
    const rawSource = "# Daily Review\n\nBody";
    const onDocumentChange = vi.fn();

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="split"
        onDocumentChange={onDocumentChange}
      />,
    );

    expect(screen.getByTestId("notes-markdown-split")).toBeInTheDocument();
    expect(screen.getByTestId("notes-codemirror-host")).toBeInTheDocument();
    const preview = await screen.findByTestId("notes-wechat-preview");
    expect(within(preview).getByText("微信公众号预览")).toBeInTheDocument();
    expect(within(preview).getByRole("button", { name: "复制到公众号" })).toBeInTheDocument();
    expect(within(preview).getByRole("heading", { name: "Daily Review" })).toBeInTheDocument();
    expect(screen.queryByTestId("notes-prosemirror-host")).not.toBeInTheDocument();

    const host = screen.getByTestId("notes-codemirror-host") as HTMLDivElement & {
      __notesEditorView?: CodeMirrorEditorView;
    };
    act(() => {
      host.__notesEditorView?.dispatch({
        changes: { from: 0, insert: "Updated " },
      });
    });

    expect(within(preview).getByText("Updated Body")).toBeInTheDocument();
    expect(onDocumentChange).toHaveBeenLastCalledWith(
      "# Daily Review\n\nUpdated Body",
    );
  });

  it("never previews or copies the previous note after switching documents", async () => {
    const writeHtml = vi.fn<
      (html: string, text: string) => Promise<void>
    >(async () => undefined);
    Object.defineProperty(window, "shadowingDesktop", {
      configurable: true,
      value: {
        clipboard: {
          writeHtml,
          writeText: vi.fn(async () => undefined),
        },
      },
    });
    const firstDocument = {
      ...createDocument("# First\n\nFIRST_ONLY"),
      path: "notes/first.md",
    };
    const secondDocument = {
      ...createDocument("# Second\n\nSECOND_ONLY"),
      path: "notes/second.md",
    };
    const { rerender } = render(
      <NotesEditorPane
        document={firstDocument}
        documents={[firstDocument, secondDocument]}
        editorMode="split"
        onDocumentChange={vi.fn()}
      />,
    );

    rerender(
      <NotesEditorPane
        document={secondDocument}
        documents={[firstDocument, secondDocument]}
        editorMode="split"
        onDocumentChange={vi.fn()}
      />,
    );

    const preview = await screen.findByTestId("notes-wechat-preview");
    expect(within(preview).getByText("SECOND_ONLY")).toBeInTheDocument();
    expect(within(preview).queryByText("FIRST_ONLY")).not.toBeInTheDocument();
    fireEvent.click(within(preview).getByRole("button", { name: "复制到公众号" }));
    await waitFor(() => expect(writeHtml).toHaveBeenCalledTimes(1));
    expect(writeHtml.mock.calls[0][0]).toContain("SECOND_ONLY");
    expect(writeHtml.mock.calls[0][0]).not.toContain("FIRST_ONLY");
  });

  it("copies the exact inline-styled preview through the native rich clipboard bridge", async () => {
    const writeHtml = vi.fn<
      (html: string, text: string) => Promise<void>
    >(async () => undefined);
    Object.defineProperty(window, "shadowingDesktop", {
      configurable: true,
      value: {
        clipboard: {
          writeHtml,
          writeText: vi.fn(async () => undefined),
        },
      },
    });

    render(
      <NotesEditorPane
        document={createDocument("# Daily Review\n\n**Body**")}
        documents={[createDocument("# Daily Review\n\n**Body**")]}
        editorMode="split"
        onDocumentChange={vi.fn()}
      />,
    );

    const previewContent = (await screen.findByTestId("notes-wechat-preview"))
      .querySelector<HTMLElement>('[data-auris-wechat-content="true"]');
    expect(previewContent).not.toBeNull();
    const expectedHtml = previewContent?.outerHTML;

    fireEvent.click(screen.getByRole("button", { name: "复制到公众号" }));

    await waitFor(() => expect(writeHtml).toHaveBeenCalledTimes(1));
    const [html, text] = writeHtml.mock.calls[0];
    expect(html).toBe(expectedHtml);
    expect(html).toContain('data-auris-wechat-content="true"');
    expect(html).toContain("style=");
    expect(html).toContain("<strong");
    expect(text).toContain("Daily Review");
    expect(screen.getByRole("status")).toHaveTextContent("已复制，可直接粘贴到公众号后台");
  });

  it("enforces read-only mode in the source editor", () => {
    const rawSource = "# Daily Review\n\nBody";

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="source"
        onDocumentChange={vi.fn()}
        viewPreferences={{
          focusMode: false,
          fontSize: 18,
          readOnly: true,
          typewriterMode: false,
        }}
      />,
    );

    const content = screen
      .getByTestId("notes-codemirror-host")
      .querySelector(".cm-content");
    expect(content).toHaveAttribute("contenteditable", "false");

    fireEvent.keyDown(content as Element, { ctrlKey: true, key: "f" });
    expect(screen.getByLabelText("查找")).toBeInTheDocument();
    expect(screen.queryByLabelText("替换")).not.toBeInTheDocument();
  });

  it("does not let programmatic rich-editor writes bypass read-only mode", () => {
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nBody";

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
        viewPreferences={{
          focusMode: false,
          fontSize: 18,
          readOnly: true,
          typewriterMode: false,
        }}
      />,
    );

    act(() => {
      bridge.current?.insertSnippet("blocked");
    });

    expect(onDocumentChange).not.toHaveBeenCalled();
    expect(bridge.current?.getSource()).toBe(rawSource);
  });

  it("preserves original UTF-16 offsets during case-insensitive replacement", () => {
    const onDocumentChange = vi.fn();
    const rawSource = "# Daily Review\n\nİx";

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onDocumentChange={onDocumentChange}
      />,
    );

    const editor = screen
      .getByTestId("notes-prosemirror-host")
      .querySelector(".ProseMirror");
    fireEvent.keyDown(editor as Element, { ctrlKey: true, key: "f" });
    fireEvent.change(screen.getByLabelText("所见即所得查找"), {
      target: { value: "x" },
    });
    fireEvent.change(screen.getByLabelText("所见即所得替换"), {
      target: { value: "z" },
    });
    fireEvent.click(screen.getByRole("button", { name: "全部替换" }));

    expect(onDocumentChange).toHaveBeenLastCalledWith("# Daily Review\n\nİz");
  });

  it("finds and replaces text inside the WYSIWYG editor", () => {
    const onDocumentChange = vi.fn();
    const rawSource = "# Daily Review\n\nBody Body";

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onDocumentChange={onDocumentChange}
      />,
    );

    const editor = screen
      .getByTestId("notes-prosemirror-host")
      .querySelector(".ProseMirror");
    expect(editor).not.toBeNull();
    fireEvent.keyDown(editor as Element, { ctrlKey: true, key: "f" });
    fireEvent.change(screen.getByLabelText("所见即所得查找"), {
      target: { value: "Body" },
    });
    fireEvent.change(screen.getByLabelText("所见即所得替换"), {
      target: { value: "Text" },
    });
    fireEvent.click(screen.getByRole("button", { name: "全部替换" }));

    expect(onDocumentChange).toHaveBeenLastCalledWith(
      "# Daily Review\n\nText Text",
    );
  });

  it("serializes the first rich-editor heading as the note title", async () => {
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nBody";

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );

    act(() => {
      const view = bridge.current?.view as ProseMirrorEditorView | null;
      view?.dispatch(view.state.tr.insertText("Edited ", 1));
    });

    await waitFor(() => {
      expect(onDocumentChange).toHaveBeenLastCalledWith(
        "# Edited Daily Review\n\nBody",
      );
    });
  });

  it("emits full note source when WYSIWYG edits change the body", () => {
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = [
      "---",
      "tags:",
      "  - shadowing",
      "---",
      "# Daily Review",
      "",
      "Body",
    ].join("\n");

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );

    act(() => {
      bridge.current?.insertSnippet("Second paragraph");
    });

    expect(onDocumentChange).toHaveBeenCalledWith(
      expect.stringContaining("---\ntags:\n  - shadowing\n---"),
    );
    expect(onDocumentChange).toHaveBeenCalledWith(
      expect.stringContaining("# Daily Review"),
    );
    expect(onDocumentChange).toHaveBeenCalledWith(
      expect.stringContaining("Second paragraph"),
    );
  });

  it("waits for an IME composition to finish before emitting a rich-editor change", () => {
    vi.useFakeTimers();
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nBody";
    const { container } = render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );
    const editorDom = container.querySelector(".ProseMirror");

    expect(editorDom).not.toBeNull();

    act(() => {
      editorDom?.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      const view = bridge.current?.view as ProseMirrorEditorView | null;
      view?.dispatch(view.state.tr.insertText("wo ju", 1));
      view?.dispatch(view.state.tr.insertText("我觉得", 1, 6));
    });

    expect(onDocumentChange).not.toHaveBeenCalled();

    act(() => {
      editorDom?.dispatchEvent(new Event("compositionend", { bubbles: true }));
      vi.runAllTimers();
    });

    expect(onDocumentChange).toHaveBeenCalledTimes(1);
    expect(onDocumentChange).toHaveBeenLastCalledWith(
      "# 我觉得Daily Review\n\nBody",
    );

    vi.useRealTimers();
  });

  it("removes leftover pinyin before a confirmed Chinese candidate", () => {
    vi.useFakeTimers();
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# 李笑来\n\nBody";
    const { container } = render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );
    const editorDom = container.querySelector(".ProseMirror");
    const view = bridge.current?.view as ProseMirrorEditorView | null;
    const compositionEnd = new Event("compositionend", { bubbles: true });
    Object.defineProperty(compositionEnd, "data", { value: "实际" });

    act(() => {
      bridge.current?.setSelection(4, 4);
      editorDom?.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      view?.dispatch(view.state.tr.insertText("sh实际", 4));
      editorDom?.dispatchEvent(compositionEnd);
      vi.runAllTimers();
    });

    expect(onDocumentChange).toHaveBeenLastCalledWith("# 李笑来实际\n\nBody");

    vi.useRealTimers();
  });

  it("serializes the final IME document state after candidate replacement", () => {
    vi.useFakeTimers();
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nBody";
    const { container } = render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );
    const editorDom = container.querySelector(".ProseMirror");
    const view = bridge.current?.view as ProseMirrorEditorView | null;

    act(() => {
      editorDom?.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      view?.dispatch(view.state.tr.insertText("pin", 1));
      editorDom?.dispatchEvent(new Event("compositionend", { bubbles: true }));
      view?.dispatch(view.state.tr.insertText("拼", 1, 4));
      vi.runAllTimers();
    });

    expect(onDocumentChange).toHaveBeenCalledTimes(1);
    expect(onDocumentChange).toHaveBeenLastCalledWith("# 拼Daily Review\n\nBody");

    vi.useRealTimers();
  });

  it("does not replace active IME composition with a stale parent document", () => {
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nBody";
    const staleDocument = createDocument(rawSource);
    const { container, rerender } = render(
      <NotesEditorPane
        document={staleDocument}
        documents={[staleDocument]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );
    const editorDom = container.querySelector(".ProseMirror");
    const view = bridge.current?.view as ProseMirrorEditorView | null;

    act(() => {
      editorDom?.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      view?.dispatch(view.state.tr.insertText("pin", 1));
    });

    rerender(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );

    expect(bridge.current?.getSource()).toBe("# pinDaily Review\n\nBody");
    expect(onDocumentChange).not.toHaveBeenCalled();
  });

  it("drops a deferred IME change when the rich editor unmounts", () => {
    vi.useFakeTimers();
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nBody";
    const { container, unmount } = render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );
    const editorDom = container.querySelector(".ProseMirror");

    act(() => {
      editorDom?.dispatchEvent(new Event("compositionstart", { bubbles: true }));
      bridge.current?.insertSnippet("wo ju");
      editorDom?.dispatchEvent(new Event("compositionend", { bubbles: true }));
      unmount();
      vi.runAllTimers();
    });

    expect(onDocumentChange).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it("coalesces rapid keystrokes into trailing debounce while keeping ProseMirror state immediate", async () => {
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nInitial";

    render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );

    const view = bridge.current?.view as ProseMirrorEditorView | null;
    expect(view).not.toBeNull();

    act(() => {
      view!.dispatch(view!.state.tr.insertText("1", view!.state.doc.content.size - 1));
      view!.dispatch(view!.state.tr.insertText("2", view!.state.doc.content.size - 1));
      view!.dispatch(view!.state.tr.insertText("3", view!.state.doc.content.size - 1));
    });

    expect(view!.state.doc.textContent).toContain("Initial123");
    expect(onDocumentChange).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(onDocumentChange).toHaveBeenCalledTimes(1);
      expect(onDocumentChange).toHaveBeenLastCalledWith(
        expect.stringContaining("Initial123"),
      );
    });
  });

  it("flushes latest source immediately on blur without waiting for debounce", () => {
    const onDocumentChange = vi.fn();
    const bridge: { current: NotesEditorBridge | null } = { current: null };
    const rawSource = "# Daily Review\n\nInitial";

    const { container } = render(
      <NotesEditorPane
        document={createDocument(rawSource)}
        documents={[createDocument(rawSource)]}
        editorMode="wysiwyg"
        onBridgeReady={(nextBridge) => {
          bridge.current = nextBridge;
        }}
        onDocumentChange={onDocumentChange}
      />,
    );

    const view = bridge.current?.view as ProseMirrorEditorView | null;
    act(() => {
      view!.dispatch(view!.state.tr.insertText(" Immediately", view!.state.doc.content.size - 1));
    });

    expect(onDocumentChange).not.toHaveBeenCalled();

    const editorDom = container.querySelector(".ProseMirror");
    act(() => {
      editorDom?.dispatchEvent(new Event("blur", { bubbles: true }));
    });

    expect(onDocumentChange).toHaveBeenCalledWith(
      expect.stringContaining("Initial Immediately"),
    );
  });
});
