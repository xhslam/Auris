import { act, render, waitFor } from "@testing-library/react";
import type { EditorView } from "prosemirror-view";
import { expect, it, vi } from "vitest";
import { NotesRichEditorPane } from "@/components/notes-v2/notes-rich-editor-pane";
import { createNoteDocument } from "@/features/notes/documents/document-repository";
import type { NotesEditorBridge } from "@/features/notes/editor/editor-types";

it("edits text through ProseMirror without rendering or reserializing a broken Windows YAML block", async () => {
  const prefix = "\uFEFF---\r\nname: sample\r\ndescription: Example catalog: sample\r\n---\r\n";
  const document = createNoteDocument({ rawSource: prefix + "正文", mtime: null, path: "guide.md" });
  const bridge: { current: NotesEditorBridge | null } = { current: null };
  const onDocumentChange = vi.fn();
  const mounted = render(
    <NotesRichEditorPane
      document={document}
      documents={[document]}
      onBridgeReady={value => { bridge.current = value; }}
      onDocumentChange={onDocumentChange}
    />,
  );
  await waitFor(() => expect(bridge.current?.view).toBeTruthy());
  const view = bridge.current!.view as EditorView;
  expect(view.state.doc.textContent).toBe("正文");
  act(() => { view.dispatch(view.state.tr.insertText("结尾", 3)); });
  mounted.unmount();
  expect(onDocumentChange).toHaveBeenLastCalledWith(prefix + "正文结尾");
});
