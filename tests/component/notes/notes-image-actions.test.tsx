import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getNotesImageAction } from "@/components/notes-v2/notes-image-actions";

const source = "shadowing-media://vault/%E4%B8%AD%E6%96%87%20%2520.png?v=4";

describe("VMark-style image inspection entry", () => {
  it("opens rich images with Option only and leaves a plain linked-image click alone", () => {
    const action = vi.fn();
    const { getByAltText } = render(
      <main onClickCapture={event => action(getNotesImageAction(event, "view"))}>
        <div className="notes-v2__editor-host--wysiwyg"><div className="ProseMirror">
          <a href="/unrelated-note"><img alt="图片" src={source} /></a>
        </div></div>
      </main>,
    );
    fireEvent.click(getByAltText("图片"));
    fireEvent.click(getByAltText("图片"), { metaKey: true, altKey: true });
    fireEvent.click(getByAltText("图片"), { altKey: true });
    expect(action.mock.calls.map(([value]) => value)).toEqual([
      null, null, { kind: "embed", source, name: "图片", alt: "图片" },
    ]);
  });

  it("opens source previews directly but ignores pending or unrelated images", () => {
    const action = vi.fn();
    const { getByAltText } = render(
      <main onClickCapture={event => action(getNotesImageAction(event, "view"))}>
        <img className="notes-v2__cm-image-preview-media" alt="预览" src={source} />
        <img className="notes-v2__cm-image-preview-media" alt="待加载" />
        <img alt="不在笔记内" src={source} />
      </main>,
    );
    for (const alt of ["预览", "待加载", "不在笔记内"]) fireEvent.click(getByAltText(alt));
    expect(action.mock.calls.map(([value]) => value)).toEqual([
      { kind: "embed", source, name: "预览", alt: "预览" }, null, null,
    ]);
  });
});
