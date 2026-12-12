import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { useNotesSidebarState } from "@/features/notes/workbench/use-notes-sidebar-state";

beforeEach(() => { window.localStorage.clear(); window.shadowingDesktop = undefined; });

it("skips deleted files in both directions, including a removed folder subtree", async () => {
  const entries = ["a.md", "b/1.md", "b/2.md", "c.md"].map((path) => ({ path }));
  const { result, rerender } = renderHook((rows) => useNotesSidebarState("/vault", false, rows),
    { initialProps: entries });
  await waitFor(() => expect(result.current.restorationReady).toBe(true));
  for (const row of entries) act(() => result.current.handleOpenPath(row.path));
  rerender([entries[0], entries[3]]);
  act(() => result.current.handleGoBack());
  expect(result.current.workspace.activePath).toBe("a.md");
  expect(result.current.canGoBack).toBe(false);
  act(() => result.current.handleGoForward());
  expect(result.current.workspace.activePath).toBe("c.md");
  expect(result.current.canGoForward).toBe(false);
  rerender([entries[3]]);
  expect(result.current.canGoBack).toBe(false);
  act(() => result.current.handleGoBack());
  expect(result.current.workspace.activePath).toBe("c.md");
});

it("resets history on switching vaults even when file names match", async () => {
  const entries = [{ path: "a.md" }, { path: "b.md" }];
  const { result, rerender } = renderHook((root) => useNotesSidebarState(root, false, entries),
    { initialProps: "/vault" });
  await waitFor(() => expect(result.current.restorationReady).toBe(true));
  for (const row of entries) act(() => result.current.handleOpenPath(row.path));
  expect(result.current.canGoBack).toBe(true);
  rerender("/other");
  await waitFor(() => expect(result.current.restorationReady).toBe(true));
  expect(result.current.canGoBack).toBe(false);
  expect(result.current.canGoForward).toBe(false);
});
