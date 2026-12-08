import assert from "node:assert/strict";
import { expect, it } from "vitest";

// Pure publication protocol, not a simulation of Electron or disk delivery.
// A UUID could stand in for this root generation/path request pair.
const PATHS = ["first", "other"] as const;
type Note = typeof PATHS[number];
type Root = "A" | "B";
type Ticket = { root: Root; epoch: number; path: Note; ticket: number };
type State = {
  root: Root;
  epoch: number;
  listing: boolean;
  next: number;
  latest: Partial<Record<Note, number>>;
  visible: Partial<Record<Note, Ticket>>;
  pending: Ticket[];
};
type Action =
  | { kind: "listing" | "switch" }
  | { kind: "request" | "save"; path: Note }
  | { kind: "complete"; index: number };

it("bounds the cold read publication protocol across root switches, saves and out-of-order completions", () => {
  let states = 0;
  let publications = 0;
  let staleDrops = 0;
  let independentCompletions = 0;
  let missingEpoch: number | undefined;
  let missingTicket: number | undefined;

  function explore(state: State, depth: number) {
    states++;
    if (depth === 7) return;

    const actions: Action[] = [{ kind: "switch" }];
    if (!state.listing) actions.unshift({ kind: "listing" });
    if (state.listing) {
      for (const path of PATHS) actions.push({ kind: "request", path }, { kind: "save", path });
    }
    state.pending.forEach((_, index) => actions.push({ kind: "complete", index }));

    for (const action of actions) {
      const after: State = JSON.parse(JSON.stringify(state));
      if (action.kind === "switch") {
        after.root = after.root === "A" ? "B" : "A";
        after.epoch++;
        after.listing = false;
        after.next = 0;
        after.latest = {};
        after.visible = {};
      } else if (action.kind === "listing") {
        after.listing = true;
      } else if ("path" in action) {
        const request: Ticket = {
          root: after.root, epoch: after.epoch, path: action.path, ticket: ++after.next,
        };
        after.latest[action.path] = request.ticket;
        if (action.kind === "save") {
          after.visible[action.path] = request;
          publications++;
        } else {
          after.pending.push(request);
        }
      } else if ("index" in action) {
        const [result] = after.pending.splice(action.index, 1);
        const sameRoot = result.root === after.root;
        const sameEpoch = result.epoch === after.epoch;
        const latest = result.ticket === after.latest[result.path];
        if (sameRoot && sameEpoch && latest) {
          after.visible[result.path] = result;
          publications++;
          if (result.path === "other" && after.pending.some((other) =>
            other.epoch === result.epoch && other.path === "first",
          )) independentCompletions++;
        } else {
          staleDrops++;
          assert.deepEqual(after.visible, state.visible, "stale completion must not change any visible note");
          // Mutation checks: the model finds a trace for omitting either
          // guard, even if the other condition was still enforced.
          if (sameRoot && !sameEpoch && latest) {
            missingEpoch = Math.min(missingEpoch ?? Infinity, depth + 1);
          }
          if (sameRoot && sameEpoch && !latest) {
            missingTicket = Math.min(missingTicket ?? Infinity, depth + 1);
          }
        }
      }

      for (const doc of Object.values(after.visible)) {
        assert.equal(doc.root, after.root);
        assert.equal(doc.epoch, after.epoch);
      }
      explore(after, depth + 1);
    }
  }

  explore({ root: "A", epoch: 1, listing: false, next: 0, latest: {}, visible: {}, pending: [] }, 0);
  expect({ states, publications, staleDrops, independentCompletions, missingEpoch, missingTicket })
    .toEqual({
      states: 32_985,
      publications: 12_182,
      staleDrops: 5_070,
      independentCompletions: 917,
      missingEpoch: 7,
      missingTicket: 4,
    });
});
