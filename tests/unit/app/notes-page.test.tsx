import { Suspense } from "react";
import NotesPage from "@/app/notes/page";
import { NotesPageClient, NotesRouteClient } from "@/components/notes-v2/notes-page-client";
import { useSearchParams } from "next/navigation";

vi.mock("next/navigation", () => ({ useSearchParams: vi.fn() }));

describe("NotesPage", () => {
  it("renders the route client under Suspense, without server query data", () => {
    const result = NotesPage();
    expect(result.type).toBe(Suspense);
    expect(result.props.children.type).toBe(NotesRouteClient);
    expect(useSearchParams).not.toHaveBeenCalled();
  });

  it.each([
    ["", null],
    ["resumeNoteId=notes%2Frhythm-drill.md", "notes/rhythm-drill.md"],
    ["resumeNoteId=first&resumeNoteId=second", "first"],
    ["resumeNoteId=&resumeNoteId=second", ""],
  ])("reads the first resume query value on the client (%s)", (query, expected) => {
    vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams(query) as ReturnType<typeof useSearchParams>);
    const result = NotesRouteClient();
    expect(result.type).toBe(NotesPageClient);
    expect(result.props.resumeNoteId).toBe(expected);
  });
});
