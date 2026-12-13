import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const { WebSocketServer } = createRequire(import.meta.url)("ws") as typeof import("ws");
const entry = resolve("electron/auris-notes-mcp-server.mjs");

describe("MCP client disconnection", () => {
  it("releases every pending request and cannot resurrect the bridge after disposal", async () => {
    const { AurisNotesBridgeClient } = await import(pathToFileURL(entry).href);
    const dir = await mkdtemp(join(tmpdir(), "auris-mcp-dispose-"));
    const discoveryPath = join(dir, "mock-port");
    await writeFile(discoveryPath, JSON.stringify({
      version: 1, instance_id: "fixture", pid: process.pid, port: 1234, token: "fixture",
    }));
    try {
      await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { maxLength: 24 }),
        fc.integer({ min: 1, max: 5 }), async (replies, repeats) => {
          const WebSocketImpl = vi.fn();
          const bridge = new AurisNotesBridgeClient({ discoveryPath, WebSocketImpl });
          const terminate = vi.fn();
          bridge.socket = { readyState: 1, terminate, send: vi.fn() };
          const outcome = Promise.allSettled(replies.map(() => bridge.send("notes.mcp.session", {})));
          [...bridge.pending.keys()].forEach((id, i) => {
            if (replies[i]) bridge.handleMessage(JSON.stringify({ id, result: true }));
          });
          for (let i = 0; i < repeats; i++) bridge.dispose();
          expect(terminate).toHaveBeenCalledOnce();
          expect(bridge.socket).toBeNull();
          expect(bridge.pending.size).toBe(0);
          expect((await outcome).map(result => result.status))
            .toEqual(replies.map(reply => reply ? "fulfilled" : "rejected"));

          // Closing during asynchronous discovery must also prevent a late socket.
          const racing = new AurisNotesBridgeClient({ discoveryPath, WebSocketImpl });
          const connecting = racing.connect();
          racing.dispose();
          await expect(connecting).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });
          expect(WebSocketImpl).not.toHaveBeenCalled();
        }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("uses one authenticated socket and stops pending work on EOF at each connection phase", async () => {
    const { AurisNotesBridgeClient } = await import(pathToFileURL(entry).href);
    const dir = await mkdtemp(join(tmpdir(), "auris-headless-"));
    const discoveryPath = join(dir, "discovery.json");
    await writeFile(discoveryPath, JSON.stringify({
      version: 1, instance_id: "fixture", pid: process.pid, port: 7890, token: "dummy",
    }));
    try {
      await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 8 }),
        fc.constantFrom("discovery", "auth", "denied", "request", "done"), async (count, stopAt) => {
          const methods: string[] = [];
          let created = 0;
          class FakeSocket extends EventEmitter {
            readyState = 1;
            constructor() {
              super();
              created++;
              queueMicrotask(() => this.emit("open"));
            }
            terminate() {
              this.emit("close");
            }
            send(line: string) {
              const { id, method } = JSON.parse(line);
              methods.push(method);
              if ((method === "auth" && stopAt === "auth") || (method !== "auth" && stopAt === "request")) {
                queueMicrotask(() => bridge.dispose());
                return;
              }
              queueMicrotask(() => this.emit("message", JSON.stringify({ id, result: { ok: stopAt !== "denied" } })));
            }
          }
          const bridge = new AurisNotesBridgeClient({ discoveryPath, WebSocketImpl: FakeSocket });
          const requests = Array.from({ length: count }, () => bridge.request("notes.mcp.session", {}));
          if (stopAt === "discovery") bridge.dispose();
          const results = await Promise.allSettled(requests);
          bridge.dispose();
          bridge.dispose();
          expect(created).toBe(stopAt === "discovery" ? 0 : 1);
          expect(methods.filter(m => m === "auth")).toHaveLength(created);
          if (stopAt === "auth" || stopAt === "denied") expect(methods).toEqual(["auth"]);
          expect(results.every(r => r.status === (stopAt === "done" ? "fulfilled" : "rejected"))).toBe(true);
          expect(bridge.pending.size).toBe(0);
          expect(bridge.socket).toBeNull();
        }), { seed: 675158, numRuns: 64 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([true, false])("exits on real stdin EOF after bridge auth (authorized: %s)", async authorized => {
    const dir = await mkdtemp(join(tmpdir(), "auris-mcp-eof-"));
    const discoveryPath = join(dir, "mock-port");
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/notes-mcp" });
    const methods: string[] = [];
    server.on("connection", socket => {
      socket.on("message", data => {
        const { id, method, params } = JSON.parse(data.toString());
        methods.push(method);
        const valid = params.token === "fixture" && params.client_id === "codex" && params.client_token === "x".repeat(64);
        const result = method === "auth" ? { ok: valid } : { vault: "synthetic-only" };
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
    });
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("No fixture port");
      await writeFile(discoveryPath, JSON.stringify({
        version: 1, instance_id: "fixture", pid: process.pid, port: address.port, token: "fixture",
      }));
      const child = spawn(process.execPath, [entry], {
        env: {
          ...process.env, AURIS_NOTES_MCP_PORT_FILE: discoveryPath, AURIS_MCP_CLIENT_ID: "codex",
          AURIS_MCP_CLIENT_TOKEN: authorized ? "x".repeat(64) : "",
        },
      });
      const exited = once(child, "exit");
      const deadline = setTimeout(() => child.kill(), 8_000);
      try {
        const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        const receive = async () => {
          const line = await lines.next();
          if (line.done) throw Error("Unexpected EOF from MCP server");
          return JSON.parse(line.value);
        };
        child.stdin.write(JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "initialize", params: {
            protocolVersion: "2025-06-18", clientInfo: { name: "fixture", version: "1" }, capabilities: {},
          },
        }) + "\n");
        expect((await receive()).result.serverInfo.name).toBe("auris-notes");
        child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
        // One input chunk so the first tool requests race discovery and auth.
        const burst = 8;
        child.stdin.write(Array.from({ length: burst }, (_, i) => JSON.stringify({
          jsonrpc: "2.0", id: i + 2, method: "tools/call",
          params: { name: "auris_session", arguments: { action: "get_state" } },
        }) + "\n").join(""));
        const replies = new Set<number>();
        for (let i = 0; i < burst; i++) {
          const { id, result } = await receive();
          replies.add(id);
          if (authorized) expect(result.structuredContent.result.vault).toBe("synthetic-only");
          else expect(result.isError).toBe(true);
        }
        expect(replies).toEqual(new Set(Array.from({ length: burst }, (_, i) => i + 2)));
        expect(methods).toEqual(authorized ? ["auth", ...Array(burst).fill("notes.mcp.session")] : ["auth"]);
        child.stdin.end();
        expect(await exited).toEqual([0, null]);
      } finally {
        clearTimeout(deadline);
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
    } finally {
      for (const client of server.clients) client.terminate();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  }, 10_000);
});
