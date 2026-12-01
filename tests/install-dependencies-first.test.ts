import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const PRELOAD_FILES = ["bunfig.toml", "host/install-dependencies-first.ts", "host/stamped-log.ts", "host/timestamped-lines.ts"];
const trees: string[] = [];

afterEach(() => trees.splice(0).forEach((tree) => rmSync(tree, { recursive: true, force: true })));

/** Its node_modules is there but empty, as one installed before bun.lock gained a package: with none, Bun would install on import by itself. */
function treeWhoseLockAsksForLocalDep() {
  const tree = mkdtempSync(join(tmpdir(), "mirador-dependencies-"));
  trees.push(tree);
  writePackage(join(tree, "local-dep"), "local-dep", 'module.exports = "local-dep loaded";');
  writeFileSync(join(tree, "package.json"), JSON.stringify({ name: "tree", dependencies: { "local-dep": "file:./local-dep" } }));
  expect(run(tree, ["install"]).exitCode).toBe(0);
  rmSync(join(tree, "node_modules"), { recursive: true });
  mkdirSync(join(tree, "node_modules"));
  mkdirSync(join(tree, "host"));
  PRELOAD_FILES.forEach((file) => copyFileSync(join(repoRoot, file), join(tree, file)));
  return tree;
}

function writePackage(dir: string, name: string, code: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", main: "index.js" }));
  writeFileSync(join(dir, "index.js"), code);
}

function run(tree: string, args: string[]) {
  const result = Bun.spawnSync([process.execPath, ...args], { cwd: tree, stdout: "pipe", stderr: "pipe" });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

describe("installing dependencies before the host loads", () => {
  test("a host started after bun.lock gained a package installs it before its imports need it", () => {
    const tree = treeWhoseLockAsksForLocalDep();
    writeFileSync(join(tree, "host/main.ts"), 'import value from "local-dep";\nconsole.log(value);\n');

    const host = run(tree, ["host/main.ts"]);

    expect(host.stderr).not.toContain("Cannot find");
    expect(host.stdout).toContain("Installed what bun.lock asks for");
    expect(host.stdout).toContain("local-dep loaded");
    expect(host.exitCode).toBe(0);
  });

  test("a host whose packages are installed already starts without saying it installed any", () => {
    const tree = treeWhoseLockAsksForLocalDep();
    writeFileSync(join(tree, "host/main.ts"), 'import value from "local-dep";\nconsole.log(value);\n');
    expect(run(tree, ["install", "--frozen-lockfile"]).exitCode).toBe(0);

    const host = run(tree, ["host/main.ts"]);

    expect(host.stdout).not.toContain("Installed what bun.lock asks for");
    expect(host.stdout).toContain("local-dep loaded");
  });

  test("other programs in the checkout install nothing", () => {
    const tree = treeWhoseLockAsksForLocalDep();
    writeFileSync(join(tree, "script.ts"), 'console.log("script ran");\n');

    expect(run(tree, ["script.ts"]).stdout).toContain("script ran");
    expect(readdirSync(join(tree, "node_modules"))).toEqual([]);
  });

  test("a program compiled in the checkout starts there and installs nothing, though its own path is in Bun's file system", () => {
    const tree = treeWhoseLockAsksForLocalDep();
    writeFileSync(join(tree, "host/main.ts"), 'console.log("host started");\n');
    writeFileSync(join(tree, "program.js"), 'console.log("program ran");\n');
    expect(run(tree, ["build", "--compile", "program.js", "--outfile", "program"]).exitCode).toBe(0);

    const program = Bun.spawnSync([join(tree, process.platform === "win32" ? "program.exe" : "program")], { cwd: tree, stdout: "pipe", stderr: "pipe" });

    expect(program.stderr.toString()).toBe("");
    expect(program.stdout.toString()).toContain("program ran");
    expect(readdirSync(join(tree, "node_modules"))).toEqual([]);
  }, 60_000);

  test("a tree that borrows another's node_modules leaves it alone", () => {
    const tree = treeWhoseLockAsksForLocalDep();
    const borrowed = mkdtempSync(join(tmpdir(), "mirador-borrowed-node-modules-"));
    trees.push(borrowed);
    rmSync(join(tree, "node_modules"), { recursive: true });
    symlinkSync(borrowed, join(tree, "node_modules"));
    writeFileSync(join(tree, "host/main.ts"), 'console.log("host started");\n');

    expect(run(tree, ["host/main.ts"]).stdout).toContain("host started");
    expect(readdirSync(borrowed)).toEqual([]);
  });

  test("a failed install is logged and the host still starts", () => {
    const tree = treeWhoseLockAsksForLocalDep();
    writePackage(join(tree, "other-dep"), "other-dep", "module.exports = 1;");
    writeFileSync(join(tree, "package.json"), JSON.stringify({ name: "tree", dependencies: { "local-dep": "file:./local-dep", "other-dep": "file:./other-dep" } }));
    writeFileSync(join(tree, "host/main.ts"), 'console.log("host started");\n');

    const host = run(tree, ["host/main.ts"]);

    expect(host.stderr).toContain("bun install --frozen-lockfile failed");
    expect(host.stdout).toContain("host started");
    expect(host.exitCode).toBe(0);
  });
});
