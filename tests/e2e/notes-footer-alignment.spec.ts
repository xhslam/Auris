import { expect, test } from "@playwright/test";
import { installLocalNotesBridge } from "./notes-bridge";

test("the footer aligns in the writing column and reserves its real height", async ({ page }) => {
  await installLocalNotesBridge(page);
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/notes?resumeNoteId=pronunciation-sprint");
  await expect(page.locator(".ProseMirror")).toContainText("Focus on connected speech");
  await page.evaluate(() => {
    const harness = (window as Window & {
      __notesHarness?: { replaceFile: (name: string, body: string) => void };
    }).__notesHarness!;
    harness.replaceFile("long-footer-fixture-name-for-truncation-and-alignment.md",
      "# Longer title and footer alignment\n\n" +
      Array.from({ length: 35 }, (_, i) => `Paragraph ${i}. A long body exercises the real scrollbar.\n\n`).join("") +
      "The full last line must remain visible with the terminal open.");
  });
  await page.locator(".notes-explorer").getByRole("button", {
    name: "long-footer-fixture-name-for-truncation-and-alignment.md",
  }).click();
  const last = page.locator(".ProseMirror p").filter({ hasText: "The full last line" });
  await expect(last).toBeVisible();

  const metrics = () => page.locator(".notes-v2__status-footer").evaluate((footer) => {
    const rect = (value: Element | null) => {
      const { left, right, top, bottom, height } = value!.getBoundingClientRect();
      return { left, right, top, bottom, middle: top + height / 2 };
    };
    const controls = [...footer.querySelectorAll<HTMLButtonElement>(".notes-v2__corner-icon")];
    return {
      footer: rect(footer),
      canvas: rect(document.querySelector(".notes-v2__minimal-canvas")),
      left: rect(controls[0]),
      right: rect(controls.at(-1)!),
      controls: controls.map(control => {
        const box = rect(control);
        const x = (box.left + box.right) / 2;
        const hit = document.elementFromPoint(x, box.middle);
        return { ...box, hit: hit === control || control.contains(hit), icon: !!control.querySelector("svg") };
      }),
      save: rect(footer.querySelector("[data-save-state]")),
    };
  });

  const wide = await metrics();
  expect(Math.abs(wide.left.middle - wide.right.middle)).toBeLessThanOrEqual(1);
  expect(Math.abs(wide.save.middle - wide.right.middle)).toBeLessThanOrEqual(1);
  expect(wide.controls.every(control => control.hit && control.icon)).toBe(true);

  await page.getByRole("button", { name: "打开终端面板" }).click();
  await page.setViewportSize({ width: 900, height: 750 });
  const splitter = page.getByRole("separator", { name: "调整终端宽度" });
  await expect(splitter).toBeVisible();
  await expect.poll(async () => {
    const size = (await page.locator(".notes-v2__minimal-terminal-pane").boundingBox())!.width;
    return Math.abs(size - Number(await splitter.getAttribute("aria-valuenow")));
  }).toBeLessThanOrEqual(1);
  await last.evaluate(element => element.scrollIntoView({ block: "end", inline: "nearest" }));
  const narrow = await metrics();
  expect(narrow.canvas.right - narrow.canvas.left).toBeGreaterThanOrEqual(220);
  expect(narrow.footer.left).toBeGreaterThanOrEqual(narrow.canvas.left - 1);
  expect(narrow.footer.right).toBeLessThanOrEqual(narrow.canvas.right + 1);
  expect(narrow.controls.every(control => control.hit && control.left >= narrow.footer.left - 1 && control.right <= narrow.footer.right + 1)).toBe(true);
  expect(narrow.save.bottom).toBeLessThanOrEqual(narrow.footer.bottom);
  const lastBox = (await last.boundingBox())!;
  expect(lastBox.width).toBeGreaterThan(120);
  expect(lastBox.y).toBeGreaterThanOrEqual(0);
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(narrow.footer.top + 1);

  await page.getByRole("button", { name: "More note actions" }).click();
  const actions = page.locator(".notes-v2__corner-popover[role=dialog]").last();
  await expect(actions).toBeVisible();
  const popup = (await actions.boundingBox())!;
  expect(popup.y + popup.height).toBeLessThanOrEqual(narrow.footer.top + 1);
  expect(popup.x).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(actions).toHaveCount(0);

  await page.locator(".notes-explorer").getByRole("button", { name: "收起文件栏" }).click();
  await expect(page.locator(".notes-explorer")).toBeHidden();
  const collapsed = await metrics();
  expect(collapsed.footer.left).toBeGreaterThanOrEqual(collapsed.canvas.left - 1);
  expect(collapsed.footer.right).toBeLessThanOrEqual(collapsed.canvas.right + 1);
  expect(collapsed.canvas.right - collapsed.canvas.left).toBeGreaterThan(narrow.canvas.right - narrow.canvas.left);
  expect(collapsed.controls.every(control => control.hit)).toBe(true);
});
