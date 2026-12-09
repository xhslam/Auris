import http from "node:http";
import net from "node:net";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { findOpenPort, waitForPort } = require("../../../electron/utils/find-open-port.cjs") as {
  findOpenPort: (preferredPort: number, attempts: number) => Promise<number>;
  waitForPort: (port: number, timeoutMs: number, options: {
    path: string; expectedBody: string; intervalMs: number; signal: AbortSignal;
  }) => Promise<void>;
};
const { launchRendererWithRetry } = require("../../../electron/next-server-launch.cjs") as {
  launchRendererWithRetry: <T>(
    launch: (timeoutMs: number, signal?: AbortSignal) => Promise<T>,
    budgets: number[],
    onFailure: (error: unknown, attempt: number) => void,
    signal?: AbortSignal,
  ) => Promise<T>;
};
const { recoverSecondInstance } = require("../../../electron/second-instance-recovery.cjs") as {
  recoverSecondInstance: (options: {
    ensureWindow: () => Promise<void>; hasWindows: () => boolean;
    platform: string; onError: (error: unknown) => void; quit: () => void;
  }) => Promise<void>;
};

const READY_PATH = "/api/desktop/renderer-ready";
const PROOF = "a1b2c3d4";
const INTERVAL = 10;
const DEADLINE = 240;

class SyntheticRequest extends EventEmitter {
  closed = false;

  constructor(private readonly onClose: () => void) {
    super();
  }

  setTimeout(_ms: number, listener?: () => void) {
    if (listener) this.once("timeout", listener);
    return this;
  }

  destroy() {
    if (!this.closed) {
      this.closed = true;
      this.onClose();
      // Model the later socket error paired with killing a timed-out request.
      void Promise.resolve().then(() => this.emit("error", new Error("fixture socket closed")));
    }
    return this;
  }
}

function fakeHttp() {
  let live = 0;
  let peak = 0;
  const requests: Array<{
    options: http.RequestOptions;
    request: SyntheticRequest;
    respond: (statusCode: number, chunks: string[], end?: "end" | "aborted" | "none") => EventEmitter;
  }> = [];
  const get = (options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    live++;
    peak = Math.max(peak, live);
    const request = new SyntheticRequest(() => { live--; });
    requests.push({
      options, request,
      respond(statusCode, chunks, end = "end") {
        const response = Object.assign(new EventEmitter(), {
          statusCode, setEncoding: () => undefined, resume: () => undefined,
        });
        callback(response as unknown as http.IncomingMessage);
        chunks.forEach(chunk => response.emit("data", chunk));
        if (end !== "none") response.emit(end);
        return response;
      },
    });
    return request;
  };
  const spy = vi.spyOn(http, "get").mockImplementation(get as unknown as typeof http.get);
  return { requests, live: () => live, peak: () => peak, restore: () => spy.mockRestore() };
}

function observeProbe(signal: AbortSignal) {
  let state: "pending" | "ready" | "rejected" = "pending";
  const outcome = waitForPort(3000, DEADLINE, {
    signal, intervalMs: INTERVAL, path: READY_PATH, expectedBody: PROOF,
  }).then(
    () => { state = "ready"; return { status: "ready" } as const; },
    (error: unknown) => { state = "rejected"; return { status: "rejected", error } as const; },
  );
  return { outcome, state: () => state };
}

// c991662: a socket timeout and the error from destroying it must not both
// schedule another polling wave. The same path also tightened renderer proof
// and lifecycle cancellation. Fakes below model event ordering, not TCP.
describe("renderer startup regression properties", () => {
  it("creates exactly one new request per time-out/close pair and stops after proof", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 9 }), fc.nat(PROOF.length), async (count, split) => {
      vi.useFakeTimers();
      const httpFixture = fakeHttp();
      const lifecycle = new AbortController();
      try {
        const presentation = observeProbe(lifecycle.signal);
        for (let index = 0; index < count; index++) {
          expect(httpFixture.requests).toHaveLength(index + 1);
          const probe = httpFixture.requests[index];
          probe.request.emit("timeout");
          await vi.advanceTimersByTimeAsync(INTERVAL - 1);
          expect(httpFixture.requests).toHaveLength(index + 1);
          expect(presentation.state()).toBe("pending");
          await vi.advanceTimersByTimeAsync(1);
        }
        httpFixture.requests[count].respond(200, [PROOF.slice(0, split), PROOF.slice(split)]);
        expect(await presentation.outcome).toEqual({ status: "ready" });
        await vi.advanceTimersByTimeAsync(DEADLINE + INTERVAL);
        expect(httpFixture.requests).toHaveLength(count + 1);
        expect(httpFixture.peak()).toBe(1);
        expect(httpFixture.live()).toBe(0);
      } finally {
        lifecycle.abort();
        await Promise.resolve();
        httpFixture.restore();
        vi.useRealTimers();
      }
    }), { numRuns: 60 });
  });

  it("does not treat generated incorrect, partial, or non-200 responses as readiness", async () => {
    const malformed = fc.constantFrom("status", "short", "extra", "wrong", "aborted");
    await fc.assert(fc.asyncProperty(fc.array(malformed, { minLength: 1, maxLength: 8 }), fc.nat(PROOF.length), async (attempts, split) => {
      vi.useFakeTimers();
      const httpFixture = fakeHttp();
      const lifecycle = new AbortController();
      try {
        const presentation = observeProbe(lifecycle.signal);
        for (const [index, kind] of attempts.entries()) {
          const probe = httpFixture.requests[index];
          if (kind === "status") probe.respond(503, [PROOF]);
          else if (kind === "short") probe.respond(200, [PROOF.slice(0, -1)]);
          else if (kind === "extra") probe.respond(200, [PROOF, "0"]);
          else if (kind === "wrong") probe.respond(200, ["0" + PROOF.slice(1)]);
          else probe.respond(200, [PROOF.slice(0, 2)], "aborted");
          await vi.advanceTimersByTimeAsync(INTERVAL);
          expect(presentation.state()).toBe("pending");
          expect(httpFixture.requests).toHaveLength(index + 2);
        }
        httpFixture.requests[attempts.length].respond(200, [PROOF.slice(0, split), PROOF.slice(split)]);
        expect(await presentation.outcome).toEqual({ status: "ready" });
        expect(httpFixture.requests.map(({ options }) => options.path)).toEqual(
          Array(attempts.length + 1).fill(READY_PATH),
        );
        expect(httpFixture.peak()).toBe(1);
      } finally {
        lifecycle.abort();
        await Promise.resolve();
        httpFixture.restore();
        vi.useRealTimers();
      }
    }), { numRuns: 64 });
  });

  it("keeps the first terminal outcome across deadline, abort, response, and retry ordering", async () => {
    const phase = fc.constantFrom("pre-aborted", "in-flight", "retry-pending", "part-body", "ready-first", "deadline-first");
    await fc.assert(fc.asyncProperty(phase, fc.integer({ min: 1, max: INTERVAL - 1 }), async (when, delay) => {
      vi.useFakeTimers();
      const httpFixture = fakeHttp();
      const lifecycle = new AbortController();
      const reason = new Error("fixture renderer exited");
      try {
        if (when === "pre-aborted") lifecycle.abort(reason);
        const presentation = observeProbe(lifecycle.signal);
        if (when !== "pre-aborted") {
          const probe = httpFixture.requests[0];
          if (when === "retry-pending") probe.request.emit("timeout");
          if (when === "part-body") probe.respond(200, [PROOF.slice(0, 1)], "none");
          if (when === "ready-first") probe.respond(200, [PROOF]);
          if (when === "deadline-first") await vi.advanceTimersByTimeAsync(DEADLINE);
          else await vi.advanceTimersByTimeAsync(delay);
          lifecycle.abort(reason);
        }
        const result = await presentation.outcome;
        if (when === "ready-first") expect(result).toEqual({ status: "ready" });
        else if (when === "deadline-first") {
          expect(result).toMatchObject({ status: "rejected", error: { message: "Timed out waiting for localhost:3000." } });
        } else expect(result).toEqual({ status: "rejected", error: reason });
        await vi.advanceTimersByTimeAsync(DEADLINE * 2);
        expect(httpFixture.requests).toHaveLength(when === "pre-aborted" ? 0 : 1);
        expect(httpFixture.live()).toBe(0);
      } finally {
        lifecycle.abort();
        await Promise.resolve();
        httpFixture.restore();
        vi.useRealTimers();
      }
    }), { numRuns: 72 });
  });
});

// c991662 introduced bounded retries in production. Fixed unit examples use
// only two attempts; generate ordered budgets and outcomes across launches.
it("uses only the attempted prefix and preserves the first ready result or final error", async () => {
  const plan = fc.array(fc.record({ succeeds: fc.boolean(), budget: fc.integer({ min: 1, max: 30000 }) }), {
    minLength: 1, maxLength: 7,
  });
  await fc.assert(fc.asyncProperty(fc.array(plan, { minLength: 2, maxLength: 4 }), async (launches) => {
    for (const steps of launches) {
      const errors = steps.map((_step, index) => new Error("fixture launch failure " + index));
      const success = steps.findIndex(step => step.succeeds);
      const seen: number[] = [];
      const attempts = steps.map(step => step.budget);
      const failures = vi.fn();
      const result = launchRendererWithRetry(async (budget) => {
        const index = seen.length;
        seen.push(budget);
        if (!steps[index].succeeds) throw errors[index];
        return index;
      }, attempts, failures);
      if (success < 0) await expect(result).rejects.toBe(errors.at(-1));
      else await expect(result).resolves.toBe(success);
      const prefix = success < 0 ? steps.length : success + 1;
      const failedCount = success < 0 ? steps.length : success;
      expect(seen).toEqual(attempts.slice(0, prefix));
      expect(failures.mock.calls).toEqual(errors.slice(0, failedCount).map((error, index) => [error, index + 1]));
    }
  }), { numRuns: 64 });
});

// IPv4 preference predates the current repository layout (6ab235d). The native
// regression was stabilized in b663b3b. A synthetic allocator generates both
// successful fallback and exhausted alternatives without binding real ports.
it("tries only the ordered IPv4 fallback prefix, then closes the winning probe", async () => {
  await fc.assert(fc.asyncProperty(
    fc.integer({ min: 1024, max: 60000 }),
    fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
    async (preferred, available) => {
      const attempted: Array<{ host: string; port: number }> = [];
      const closed: number[] = [];
      const spy = vi.spyOn(net, "createServer").mockImplementation(() => {
        const server = new EventEmitter();
        let assigned = -1;
        return Object.assign(server, {
          listen(port: number, host: string) {
            assigned = port;
            attempted.push({ host, port });
            void Promise.resolve().then(() => {
              if (available[port - preferred]) server.emit("listening");
              else server.emit("error", new Error("fixture port occupied"));
            });
          },
          address: () => ({ port: assigned, address: "127.0.0.1", family: "IPv4" }),
          close(done: () => void) { closed.push(assigned); done(); },
        }) as unknown as net.Server;
      });
      try {
        const offset = available.indexOf(true);
        const result = findOpenPort(preferred, available.length);
        if (offset === -1) await expect(result).rejects.toThrow(/unable to find an open localhost port/i);
        else await expect(result).resolves.toBe(preferred + offset);
        const count = offset === -1 ? available.length : offset + 1;
        expect(attempted).toEqual(Array.from({ length: count }, (_, index) => ({
          host: "127.0.0.1", port: preferred + index,
        })));
        expect(closed).toEqual(offset === -1 ? [] : [preferred + offset]);
      } finally {
        spy.mockRestore();
      }
    },
  ), { numRuns: 64 });
});

// ef7a211: recovery failures must not leave an invisible non-Mac holder,
// even if the dialog callback itself fails.
it("reports recovery failure exactly once and quits only a windowless non-Mac holder", async () => {
  const trial = fc.record({
    platform: fc.constantFrom("win32", "darwin", "linux"),
    ensureFails: fc.boolean(),
    anotherWindow: fc.boolean(),
    dialogFails: fc.boolean(),
  });
  await fc.assert(fc.asyncProperty(fc.array(trial, { minLength: 1, maxLength: 6 }), async (recoveries) => {
    for (const { platform, ensureFails, anotherWindow, dialogFails } of recoveries) {
      const error = new Error("fixture cannot open window");
      const seen: Array<string | Error> = [];
      await recoverSecondInstance({
        platform,
        ensureWindow: async () => { seen.push("ensure"); if (ensureFails) throw error; },
        onError(actual) { seen.push(actual as Error); if (dialogFails) throw new Error("fixture dialog failure"); },
        hasWindows() { seen.push("has-windows"); return anotherWindow; },
        quit() { seen.push("quit"); },
      });
      const expected: Array<string | Error> = ["ensure"];
      if (ensureFails) {
        expected.push(error);
        if (platform !== "darwin") {
          expected.push("has-windows");
          if (!anotherWindow) expected.push("quit");
        }
      }
      expect(seen).toEqual(expected);
    }
  }), { numRuns: 60 });
});


it("does not start another attempt after a launcher cancellation", async () => {
  const phase = fc.constantFrom("before-first", "during-success", "during-failure", "in-failure-handler");
  await fc.assert(fc.asyncProperty(
    phase,
    fc.array(fc.integer({ min: 1, max: 30000 }), { minLength: 2, maxLength: 7 }),
    fc.nat(200),
    async (when, budgets, position) => {
      const abort = new AbortController();
      const reason = new Error("fixture desktop closed");
      const cancelAt = position % (budgets.length - 1);
      let allowAttemptToFinish!: () => void;
      let announceInFlight!: () => void;
      const attemptCanFinish = new Promise<void>(resolve => { allowAttemptToFinish = resolve; });
      const inFlight = new Promise<void>(resolve => { announceInFlight = resolve; });
      const attempts: Array<[number, AbortSignal | undefined]> = [];
      const failures: number[] = [];
      const during = when === "during-success" || when === "during-failure";
      if (when === "before-first") abort.abort(reason);
      const outcome = launchRendererWithRetry(async (budget, signal) => {
        const index = attempts.length;
        attempts.push([budget, signal]);
        if (index === cancelAt && during) {
          announceInFlight();
          await attemptCanFinish;
          if (when === "during-success") return "attempt was ready";
        }
        throw new Error("fixture attempt failed");
      }, budgets, (_error, attempt) => {
        failures.push(attempt);
        if (when === "in-failure-handler" && attempt === cancelAt + 1) abort.abort(reason);
      }, abort.signal).then(
        () => ({ status: "ready" } as const),
        (error: unknown) => ({ status: "rejected", error } as const),
      );

      try {
        if (during) {
          await Promise.race([inFlight, outcome]);
          abort.abort(reason);
          allowAttemptToFinish();
        }
        const final = await outcome;
        expect(final.status).toBe("rejected");
        if (final.status === "rejected") expect(final.error).toBe(reason);
        const attemptCount = when === "before-first" ? 0 : cancelAt + 1;
        expect(attempts).toEqual(budgets.slice(0, attemptCount).map(budget => [budget, abort.signal]));
        const failureCount = when === "before-first" ? 0 : when === "in-failure-handler" ? cancelAt + 1 : cancelAt;
        expect(failures).toEqual(Array.from({ length: failureCount }, (_, index) => index + 1));
      } finally {
        allowAttemptToFinish();
      }
    },
  ), { numRuns: 72 });
});
