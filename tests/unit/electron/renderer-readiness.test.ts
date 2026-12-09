import http from "node:http";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { waitForPort } = require("../../../electron/utils/find-open-port.cjs") as {
  waitForPort: (
    port: number, timeoutMs: number, options?: {
      path?: string;
      intervalMs?: number;
      requestTimeoutMs?: number;
      expectedBody?: string;
      signal?: AbortSignal;
    },
  ) => Promise<void>;
};

async function fixture(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP");
  return {
    port: address.port,
    close: async () => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

describe("desktop renderer startup probe", () => {
  it("requires the exact expected proof and polls only the lightweight endpoint", async () => {
    const seen: string[] = [];
    const server = await fixture((req, res) => {
      seen.push(req.url ?? "");
      if (seen.length === 1) res.writeHead(500).end("valid");
      else if (seen.length === 2) res.writeHead(200).end("impostor");
      else res.writeHead(200).end("valid");
    });
    try {
      await waitForPort(server.port, 3000, {
        path: "/api/desktop/renderer-ready", expectedBody: "valid", intervalMs: 10,
      });
      expect(seen).toEqual(Array(3).fill("/api/desktop/renderer-ready"));
    } finally {
      await server.close();
    }
  });

  it("aborts a stalled in-flight HTTP request immediately when the child exits", async () => {
    const observed = Promise.withResolvers<void>();
    const server = await fixture(() => observed.resolve());
    const lifecycle = new AbortController();
    const childError = new Error("renderer exited with code 23");
    try {
      const result = waitForPort(server.port, 30_000, {
        expectedBody: "valid", signal: lifecycle.signal,
      });
      const failure = expect(result).rejects.toBe(childError);
      await observed.promise;
      lifecycle.abort(childError);
      await failure;
    } finally {
      await server.close();
    }
  });

  it("uses one retry per timed-out socket and stops all polling at the global deadline", async () => {
    let calls = 0;
    const server = await fixture((_req, res) => {
      calls++;
      if (calls === 2) res.end("valid");
    });
    try {
      await waitForPort(server.port, 3000, {
        intervalMs: 10, requestTimeoutMs: 35, expectedBody: "valid",
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(calls).toBe(2);
      await expect(waitForPort(server.port, 90, {
        intervalMs: 15, requestTimeoutMs: 5000, expectedBody: "never",
      })).rejects.toThrow("Timed out waiting for localhost");
      const atDeadline = calls;
      await new Promise((resolve) => setTimeout(resolve, 75));
      expect(calls).toBe(atDeadline);
    } finally {
      await server.close();
    }
  });
});

describe("bounded renderer startup recovery", () => {
  const { launchRendererWithRetry } = require("../../../electron/next-server-launch.cjs") as {
    launchRendererWithRetry: <T>(
      launch: (timeoutMs: number) => Promise<T>,
      budgets: number[],
      onFailure: (error: unknown, attempt: number) => void,
    ) => Promise<T>;
  };

  it("retries once on an early child exit and returns only a successful attempt", async () => {
    const seen: number[] = [];
    const failed: number[] = [];
    const result = await launchRendererWithRetry(async (timeoutMs) => {
      seen.push(timeoutMs);
      if (seen.length === 1) throw new Error("early renderer exit");
      return "ready URL";
    }, [15_000, 30_000], (_error, attempt) => failed.push(attempt));
    expect(result).toBe("ready URL");
    expect(seen).toEqual([15_000, 30_000]);
    expect(failed).toEqual([1]);
  });

  it("preserves the final actionable error after both attempts fail", async () => {
    const error = new Error("missing renderer runtime");
    const failed: number[] = [];
    await expect(launchRendererWithRetry(async () => { throw error; }, [15_000, 30_000],
      (_error, attempt) => failed.push(attempt))).rejects.toBe(error);
    expect(failed).toEqual([1, 2]);
  });
});
