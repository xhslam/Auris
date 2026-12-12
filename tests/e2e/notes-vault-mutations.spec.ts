import { expect, test } from "@playwright/test";
import { installLocalNotesBridge } from "./notes-bridge";

test("creates, reveals and trashes notes in a 10k Vault without relisting", async ({ page }) => {
  await installLocalNotesBridge(page, 10_000);
  await page.setViewportSize({ width: 1240, height: 800 });
  await page.goto("/notes", { waitUntil: "domcontentloaded" });
  const sidebar = page.getByRole("complementary", { name: "笔记文件栏" });
  const counts = () => page.evaluate(() => (window as unknown as Window & {
    __notesHarness: { counts: () => { listCalls: number; statCalls: number } };
  }).__notesHarness.counts());
  const activePath = page.locator(".notes-v2__document-path");
  await expect(activePath).toHaveText(/\.md$/);
  const originalPath = (await activePath.textContent())!;
  await expect(sidebar.getByRole("button", { name: originalPath.split("/").at(-1), exact: true })).toBeInViewport();
  const baseline = await counts();

  await sidebar.getByRole("button", { name: "筛选文件", exact: true }).click();
  await sidebar.getByPlaceholder("筛选文件…").fill("no-match");
  await sidebar.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("新建的空文件夹");
  await page.getByRole("dialog").getByRole("textbox").press("Enter");
  await expect(sidebar.getByText("新建的空文件夹", { exact: true })).toBeInViewport();
  await expect(activePath).toHaveText(originalPath);

  await sidebar.getByRole("button", { name: "新建 Markdown 文件" }).click();
  await expect(activePath).toHaveText(/^study-note-\d+\.md$/);
  const path = (await activePath.textContent())!;
  const createdRow = sidebar.locator(`button[title$=" · ${path}"]`);
  await expect(createdRow).toBeInViewport();
  await expect(page.getByLabel("Note title")).toHaveValue("");

  await createdRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "删除", exact: true }).click();
  await expect(createdRow).toHaveCount(0);
  await expect(activePath).not.toHaveText(path);
  // Both the operation and its watcher echo must preserve the initial listing count.
  await expect.poll(async () => (await counts()).statCalls).toBeGreaterThanOrEqual(baseline.statCalls + 4);
  expect((await counts()).listCalls).toBe(baseline.listCalls);
});
