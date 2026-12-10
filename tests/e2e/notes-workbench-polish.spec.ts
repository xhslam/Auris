import { expect, test } from "@playwright/test";
import { installLocalNotesBridge } from "./notes-bridge";

test("compact explorer keeps virtual rows aligned, keyboard navigation and edits intact", async ({ page }) => {
  await installLocalNotesBridge(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/notes?resumeNoteId=pronunciation-sprint");
  const explorer = page.getByRole("complementary", { name: "笔记文件栏" });
  const tree = explorer.getByRole("tree");
  const activeFile = explorer.getByRole("button", { name: "pronunciation-sprint.md" });
  await expect(activeFile).toHaveAttribute("data-active", "true");
  await expect(activeFile.locator(".notes-v2__tree-extension")).toBeHidden();
  const metrics = await activeFile.evaluate((button) => ({
    clickableHeight: button.getBoundingClientRect().height,
    virtualHeight: button.parentElement?.getBoundingClientRect().height,
    indent: button.parentElement?.style.getPropertyValue("--notes-tree-indent"),
  }));
  expect(metrics).toEqual({ clickableHeight: 28, virtualHeight: 28, indent: "16px" });

  await tree.focus();
  await tree.press("End");
  await tree.press("Enter");
  const editor = page.locator(".ProseMirror[contenteditable=true]");
  await expect(editor).toContainText("Repeat the rhythm phrase");
  await explorer.getByRole("button", { name: "收起文件栏" }).click();
  await expect(explorer).toBeHidden();
  await page.getByRole("button", { name: "展开文件栏", exact: true }).click();
  await expect(explorer.getByRole("button", { name: "rhythm-drill.md" })).toHaveAttribute("data-active", "true");

  await editor.getByText("Repeat the rhythm phrase", { exact: false }).click();
  await editor.press("End");
  await page.keyboard.insertText(" Compact explorer save check.");
  await expect.poll(() => page.evaluate(() => (
    window as Window & { __notesHarness?: { getFile: (path: string) => string | null } }
  ).__notesHarness?.getFile("notes/rhythm-drill.md"))).toContain("Compact explorer save check.");
});

test("side terminal has a one-pixel divider and a larger grab zone", async ({ page }) => {
  await installLocalNotesBridge(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/notes?resumeNoteId=pronunciation-sprint");
  await page.getByRole("button", { name: "打开终端面板" }).click();
  const splitter = page.getByRole("separator", { name: "调整终端宽度" });
  await expect(splitter).toBeVisible();
  const styles = await splitter.evaluate((element) => ({
    line: getComputedStyle(element, "::before").width,
    hitLeft: getComputedStyle(element, "::after").left,
    animation: getComputedStyle(element, "::before").transitionDuration,
  }));
  expect(styles).toEqual({ line: "1px", hitLeft: "-4px", animation: "0s" });
  const oldWidth = await splitter.getAttribute("aria-valuenow");
  await splitter.press("ArrowRight");
  await expect(splitter).not.toHaveAttribute("aria-valuenow", oldWidth!);
  const start = Number(await splitter.getAttribute("aria-valuenow"));
  const bounds = await splitter.boundingBox();
  expect(bounds).not.toBeNull();
  // Grab outside the visible four-pixel divider, then move and release before
  // the next animation frame: the last pointer position must not be dropped.
  const grabX = bounds!.x - 2;
  await page.mouse.move(grabX, bounds!.y + bounds!.height / 2);
  await page.mouse.down();
  await expect(splitter).toHaveAttribute("data-active", "true");
  await page.evaluate((x) => {
    for (const offset of [8, 12, 16]) {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: x + offset }));
    }
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: x + 16 }));
  }, Math.round(grabX));
  await page.mouse.up();
  await expect(splitter).toHaveAttribute("data-active", "false");
  await expect(splitter).toHaveAttribute("aria-valuenow", String(start - 16));
  await page.getByRole("button", { name: "打开终端面板" }).click();
  await expect(splitter).toBeHidden();
  await expect(page.locator(".ProseMirror")).toContainText("Focus on connected speech");
});
