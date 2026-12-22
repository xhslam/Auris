import { readFileSync } from "node:fs";
import path from "node:path";

const globalsCssPath = path.join(process.cwd(), "src", "app", "globals.css");
const documentCssPath = path.join(process.cwd(), "src", "components", "notes-v2", "notes-document-presentation.css");
const redesignCssPath = path.join(process.cwd(), "src", "styles", "auris-redesign.css");

describe("notes editor layout styles", () => {
  it("reserves a separate desktop row for the source editor find toolbar", () => {
    const css = readFileSync(globalsCssPath, "utf-8");

    expect(css).toMatch(
      /\.desktop-app-frame\s+\.notes-v2__editor-pane\[data-mode="source"\][^{]*\{[^}]*grid-template-rows:\s*auto\s+auto\s+minmax\(0,\s*1fr\)/,
    );
  });

  it("keeps a 40px bottom bar without adding a second blocking status bar", () => {
    const css = readFileSync(redesignCssPath, "utf-8");

    expect(css).toMatch(
      /\.desktop-app-frame\s+\.notes-v2--minimal::after\s*\{[^}]*content:\s*none/,
    );
    expect(css).toMatch(
      /\.desktop-app-frame\s+\.notes-v2--minimal\s+\.notes-v2__editor-host--wysiwyg\s+\.ProseMirror/,
    );
    expect(css).toMatch(
      /\.desktop-app-frame\s+\.notes-v2--minimal\s+\.notes-v2__editor-pane\s*\{[^}]*padding-bottom:\s*48px\s*!important/,
    );
    expect(css).toMatch(/padding-bottom:\s*48px\s*!important/);
    expect(css).toMatch(
      /\.desktop-app-frame\s+\.notes-v2__corner-cluster\s*\{[^}]*bottom:\s*0\s*!important[^}]*height:\s*40px\s*!important/,
    );
    expect(css).toMatch(
      /\.notes-v2__corner-icon\s*\{[^}]*width:\s*24px\s*!important[^}]*height:\s*24px\s*!important/,
    );
  });

  it("shares canvas height between navigation and editor instead of adding a full-height editor", () => {
    const css = readFileSync(globalsCssPath, "utf-8");
    expect(css).toMatch(/\.notes-v2__minimal-canvas\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*overflow:\s*clip/);
    expect(css).toMatch(/\.notes-v2__minimal-canvas\s+\.notes-v2__center-stack\s*\{[^}]*flex:\s*1 1 0[^}]*min-height:\s*0[^}]*height:\s*auto/);
    expect(css).toMatch(/\.notes-v2-page\s*\{[^}]*overflow:\s*clip/);
  });

  it("keeps the Notes assistant out of normal flow and noninteractive while hidden", () => {
    const css = readFileSync(globalsCssPath, "utf-8");
    expect(css).toMatch(/\.notes-v2__nia-overlay\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.notes-v2__nia-overlay\[hidden\]\s*\{[^}]*display:\s*none/);
  });

  it("fits wide images to the document column without distorting them or creating a horizontal scroller", () => {
    const css = readFileSync(documentCssPath, "utf-8");
    const globals = readFileSync(globalsCssPath, "utf-8");

    expect(css).toMatch(
      /\.notes-v2--explorer\s+:is\([^)]*\.ProseMirror\s+img[^)]*\.notes-v2__reading-pane--remark\s+img[^)]*\.notes-v2__wechat-preview-canvas\s+img[^)]*\)\s*\{[^}]*max-width:\s*100%[^}]*height:\s*auto/,
    );
    expect(globals).not.toMatch(
      /\.ProseMirror\s*>\s*p:has\(>\s+img:only-child\)[^{]*\{[^}]*(?:overflow-x:\s*auto|max-width:\s*none)/,
    );
  });
});
