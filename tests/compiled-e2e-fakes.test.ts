import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertCompiledEnvReads, TestHost } from "../e2e/test-host.ts";

test("assertCompiledEnvReads accepts literal process.env.X reads and spreads, and rejects destructuring, aliasing, bracket reads or unread defines", () => {
  expect(() => assertCompiledEnvReads('const a = process.env.FOO; const env = { ...process.env, X: "1" };', ["FOO"], "ok.ts")).not.toThrow();
  expect(() => assertCompiledEnvReads("const { FOO } = process.env; console.log(FOO);", ["FOO"], "bad.ts")).toThrow("destructures or aliases process.env");
  expect(() => assertCompiledEnvReads("const env = process.env; console.log(env.FOO);", ["FOO"], "bad.ts")).toThrow("destructures or aliases process.env");
  expect(() => assertCompiledEnvReads('console.log(process.env["FOO"]);', ["FOO"], "bad.ts")).toThrow('process.env["FOO"]');
  expect(() => assertCompiledEnvReads("console.log('nothing');", ["FOO"], "bad.ts")).toThrow("does not read process.env.FOO");
});

test("every compiled fake script referenced by writeCompiledBunProgram in e2e/ avoids destructuring or aliasing process.env", () => {
  const e2eDir = join(import.meta.dir, "..", "e2e");
  const fakeFiles = new Set<string>();
  for (const file of readdirSync(e2eDir).filter((name) => name.endsWith(".spec.ts"))) {
    const content = readFileSync(join(e2eDir, file), "utf8");
    for (const match of content.matchAll(/writeCompiledBunProgram\([^;]+?join\([^,]+,\s*"([^"]+\.ts)"\)/g)) {
      fakeFiles.add(match[1]!);
    }
  }
  expect(fakeFiles.size).toBeGreaterThan(0);
  for (const fake of fakeFiles) {
    const path = join(e2eDir, fake);
    assertCompiledEnvReads(readFileSync(path, "utf8"), [], fake);
  }
});

test("TestHost.cleanUp copies opencode's own log directory into MIRADOR_E2E_HOST_LOGS when set", async () => {
  const logsDir = mkdtempSync(join(tmpdir(), "mirador-keep-logs-"));
  const previous = process.env.MIRADOR_E2E_HOST_LOGS;
  process.env.MIRADOR_E2E_HOST_LOGS = logsDir;
  const host = new TestHost();
  try {
    mkdirSync(join(host.root, "opencode-data", "opencode", "log"), { recursive: true });
    writeFileSync(join(host.root, "opencode-data", "opencode", "log", "opencode.log"), "opencode startup\n");
    mkdirSync(join(host.root, "plain", "opencode-data", "opencode", "log"), { recursive: true });
    writeFileSync(join(host.root, "plain", "opencode-data", "opencode", "log", "nested.log"), "nested log\n");
    await host.cleanUp();

    const [copiedDir] = readdirSync(logsDir);
    expect(copiedDir).toBeDefined();
    expect(existsSync(join(logsDir, copiedDir!, "opencode-logs", "opencode.log"))).toBe(true);
    expect(existsSync(join(logsDir, copiedDir!, "opencode-logs-plain", "nested.log"))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.MIRADOR_E2E_HOST_LOGS;
    else process.env.MIRADOR_E2E_HOST_LOGS = previous;
    rmSync(logsDir, { recursive: true, force: true });
  }
});
