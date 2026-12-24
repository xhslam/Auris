import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import fc from 'fast-check';
import { parse } from 'smol-toml';
const require = createRequire(import.meta.url);
const installer = require('../../../electron/auris-mcp-installer.cjs');

it('migrates only known legacy Codex targets, idempotently and without changing credentials, settings or other servers', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.string({maxLength: 24}), fc.boolean(), fc.boolean(), async (enabled, custom, owned, authenticated) => {
    const home = mkdtempSync(join(tmpdir(), 'auris-mcp-migration-'));
    try {
      const exe = join(home, 'Auris.app/Contents/MacOS/Auris');
      const script = join(home, 'Auris.app/Contents/Resources/app.asar/electron/auris-notes-mcp-server.mjs');
      const launcher = join(home, 'Auris Launcher');
      const config = join(home, '.codex/config.toml');
      mkdirSync(join(home, '.codex'));
      writeFileSync(launcher, '#!/bin/sh\nexit 0\n', {mode: 0o755});
      const original = '# keep this byte-for-byte\n[mcp_servers.other]\ncommand = "other"\n\n' +
        '[mcp_servers.auris-notes]\ncommand = ' + JSON.stringify(owned ? exe : '/custom/other') + '\nargs = [' + JSON.stringify(script) + ']\nenabled = ' + enabled + '\n' +
        '[mcp_servers.auris-notes.env]\n' + (authenticated ? 'AURIS_MCP_CLIENT_ID = "codex-cli"\nAURIS_MCP_CLIENT_TOKEN = "' + 'a'.repeat(64) + '"\n' : '') + 'CUSTOM = ' + JSON.stringify(custom) + '\n';
      writeFileSync(config, original);
      const opts = { home, env: {}, platform: 'darwin', execPath: exe, serverScriptPath: script, codexStdioLauncher: launcher };
      const outcome = await installer.migrateLegacyMacCodexEntry(opts);
      const after = readFileSync(config, 'utf8');
      if (!owned) { expect(outcome).toBeNull(); expect(after).toBe(original); return; }
      expect(outcome).toBeTruthy();
      expect(readFileSync(outcome, 'utf8')).toBe(original);
      const beforeParsed = parse(original) as {mcp_servers: Record<string, Record<string, unknown>>};
      const afterParsed = parse(after);
      expect(afterParsed).toEqual({...beforeParsed, mcp_servers: {...beforeParsed.mcp_servers, 'auris-notes': {...beforeParsed.mcp_servers['auris-notes'], command: launcher, args: []}}});
      expect(after.startsWith('# keep this byte-for-byte\n[mcp_servers.other]\ncommand = "other"\n\n')).toBe(true);
      expect(await installer.migrateLegacyMacCodexEntry(opts)).toBeNull();
      expect(readFileSync(config, 'utf8')).toBe(after);
    } finally { rmSync(home, {recursive:true, force:true}); }
  }), {numRuns: 100});
});

it("does not install a missing integration, and leaves a changed custom entry untouched on a retry", async () => {
  const home = mkdtempSync(join(tmpdir(), "auris-mcp-race-"));
  try {
    const config = join(home, ".codex/config.toml");
    const exe = join(home, "Auris");
    const script = join(home, "auris-notes-mcp-server.mjs");
    const launcher = join(home, "background");
    writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const opts = { home, env: {}, platform: "darwin", execPath: exe, serverScriptPath: script, codexStdioLauncher: launcher };
    expect(await installer.migrateLegacyMacCodexEntry(opts)).toBeNull();
    expect(() => readFileSync(config)).toThrow();
    mkdirSync(join(home, ".codex"));
    const original = '[mcp_servers."auris-notes"]\ncommand = ' + JSON.stringify(exe) + '\nargs = [' + JSON.stringify(script) + ']\n';
    const custom = original.replace(JSON.stringify(exe), '"/other/launcher"');
    writeFileSync(config, original);
    expect(await installer.migrateLegacyMacCodexEntry({...opts, beforeConfigCommit: () => writeFileSync(config, custom)})).toBeNull();
    expect(readFileSync(config, "utf8")).toBe(custom);
    rmSync(launcher);
    await expect(installer.migrateLegacyMacCodexEntry(opts)).rejects.toThrow();
    expect(readFileSync(config, "utf8")).toBe(custom);
  } finally { rmSync(home, {recursive:true, force:true}); }
});
