import { readFileSync } from "node:fs";
import path from "node:path";

const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
const scoped = css.slice(css.indexOf("/* Notes: persistent file explorer"));
const footerCss = readFileSync(path.join(process.cwd(), "src/components/notes-v2/terminal/notes-terminal-presentation.css"), "utf8");

describe("reference explorer geometry", () => {
  it("uses a stable width instead of expanding with the viewport", () => {
    expect(scoped).toContain("--notes-explorer-width: 250px");
    expect(scoped).toContain("flex: 0 0 var(--notes-explorer-width)");
    expect(scoped).not.toContain("23vw");
    expect(scoped).toContain("--notes-explorer-width: 230px");
  });

  it("keeps virtual rows contiguous and draws non-interactive hierarchy guides", () => {
    expect(scoped).toMatch(/tree-file, \.notes-v2__tree-directory\) \{[^}]*height: 100%; min-height: 0/);
    expect(scoped).toMatch(/tree-node \{[^}]*margin: 0; padding: 0/);
    expect(scoped).toMatch(/tree-node::before \{[^}]*width: var\(--notes-tree-indent[^}]*pointer-events: none/);
    expect(scoped).toContain("background-size: var(--notes-tree-step, 16px) 100%;");
  });

  it("hides collapsed search and keeps vault status separate from the in-flow editor footer", () => {
    expect(scoped).toMatch(/search\[hidden\] \{ display: none/);
    expect(scoped).toMatch(/explorer__footer \{[^}]*flex: 0 0 40px/);
    expect(footerCss).toMatch(/status-footer \{[^}]*position: relative;[^}]*flex: 0 0 auto/);
    expect(footerCss).toMatch(/status-track > \.notes-v2__corner-cluster \{[^}]*position: static;[^}]*inset: auto/);
    expect(scoped).not.toContain("left: calc(var(--notes-explorer-width) + 12px) !important");
    expect(scoped).not.toContain("68px");
  });
});
