import { Suspense } from "react";
import { NotesRouteClient } from "@/components/notes-v2/notes-page-client";

// Notes reads the Vault only from the hydrated client. Do not make the
// installed app render a fresh HTML response just to read a deep-link query.
export default function NotesPage() {
  return (
    <Suspense fallback={null}>
      <NotesRouteClient />
    </Suspense>
  );
}
