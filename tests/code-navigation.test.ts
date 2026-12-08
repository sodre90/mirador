import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearCodeNavigationCaches,
  extractSymbolAt,
  MAX_PROJECT_FILE_BYTES,
  readWorkspaceFile,
  resolveWorkspaceSymbol,
} from "../host/code-navigation.ts";
import { HostProblemError } from "../shared/host-problems.ts";
import {
  activeCodeOf,
  canGoBack,
  canGoForward,
  EMPTY_HISTORY,
  fileRowsWithDiff,
  jumpHistoryTo,
  localizeSymbolKind,
  pushCodeJump,
  stepHistory,
  summarizeHoverResult,
  symbolRuns,
} from "../web/code-navigation.ts";
import { highlightRows } from "../web/highlight.ts";

function writeFile(root: string, rel: string, content: string | Uint8Array) {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

describe("readWorkspaceFile", () => {
  const root = mkdtempSync(join(tmpdir(), "mirador-codenav-read-"));
  const outside = mkdtempSync(join(tmpdir(), "mirador-codenav-outside-"));

  beforeAll(() => {
    writeFile(root, "src/hello.ts", "export const a = 1;\r\nexport const b = 2;\r\n");
    writeFile(root, "src/empty.ts", "");
    writeFile(root, "assets/image.bin", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d]));
    writeFile(root, "assets/huge.txt", "a".repeat(MAX_PROJECT_FILE_BYTES + 16));
    writeFile(outside, "secret.txt", "top secret\n");
    try {
      symlinkSync(join(outside, "secret.txt"), join(root, "escape-link.txt"));
    } catch {
      // Symlinks may require elevated privileges on Windows.
    }
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  test("reads a text file and strips CRLF line endings", async () => {
    const file = await readWorkspaceFile(root, "src/hello.ts");
    expect(file.hiddenBecause).toBeNull();
    expect(file.lines).toEqual(["export const a = 1;", "export const b = 2;"]);
  });

  test("reads an empty file cleanly", async () => {
    const file = await readWorkspaceFile(root, "src/empty.ts");
    expect(file.hiddenBecause).toBeNull();
    expect(file.lines).toEqual([]);
  });

  test("marks binary and oversized files as hidden without throwing", async () => {
    const binary = await readWorkspaceFile(root, "assets/image.bin");
    expect(binary.hiddenBecauseAbout?.code).toBe("diff-binary-or-large");
    expect(binary.lines).toEqual([]);

    const huge = await readWorkspaceFile(root, "assets/huge.txt");
    expect(huge.hiddenBecauseAbout?.code).toBe("diff-binary-or-large");
    expect(huge.lines).toEqual([]);
  });

  test("refuses path traversal, absolute paths, missing files, directories, and escaping symlinks", async () => {
    await expect(readWorkspaceFile(root, "../secret.txt")).rejects.toThrow(HostProblemError);
    await expect(readWorkspaceFile(root, join(outside, "secret.txt"))).rejects.toThrow(HostProblemError);
    await expect(readWorkspaceFile(root, "src/missing.ts")).rejects.toThrow(HostProblemError);
    await expect(readWorkspaceFile(root, "src")).rejects.toThrow(HostProblemError);
    if (process.platform !== "win32") {
      try {
        await readWorkspaceFile(root, "escape-link.txt");
        expect.unreachable("should have rejected escaping symlink");
      } catch (error) {
        expect(error).toBeInstanceOf(HostProblemError);
        expect((error as HostProblemError).problem.code).toBe("file-leads-outside-workspace");
      }
    }
  });
});

describe("resolveWorkspaceSymbol in git repository", () => {
  const repo = mkdtempSync(join(tmpdir(), "mirador-codenav-repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);

  beforeAll(() => {
    clearCodeNavigationCaches();

    // Multi-module Java layout
    writeFile(
      repo,
      "core/src/main/java/com/acme/CloudContext.java",
      ["package com.acme;", "", "public class CloudContext {", "    public String getId() { return \"id\"; }", "}", ""].join("\n"),
    );
    writeFile(
      repo,
      "core/src/main/java/com/acme/SubnetValidator.java",
      ["package com.acme;", "", "public interface SubnetValidator {", "    boolean validate(CloudContext context);", "}", ""].join("\n"),
    );
    writeFile(
      repo,
      "aws/src/main/java/com/acme/aws/AwsSubnetValidator.java",
      [
        "package com.acme.aws;",
        "import com.acme.CloudContext;",
        "import com.acme.SubnetValidator;",
        "",
        "public class AwsSubnetValidator implements SubnetValidator {",
        "    @Override",
        "    public boolean validate(CloudContext context) {",
        "        return context.getId() != null;",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    writeFile(
      repo,
      "azure/src/main/java/com/acme/azure/AzureSubnetValidator.java",
      [
        "package com.acme.azure;",
        "import com.acme.CloudContext;",
        "import com.acme.SubnetValidator;",
        "",
        "public class AzureSubnetValidator implements SubnetValidator {",
        "    @Override",
        "    public boolean validate(CloudContext context) {",
        "        return true;",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    writeFile(
      repo,
      "aws/src/main/java/com/acme/aws/LaunchService.java",
      [
        "package com.acme.aws;",
        "import com.acme.CloudContext;",
        "import com.acme.SubnetValidator;",
        "import java.util.List;",
        "",
        "public class LaunchService {",
        "    private final SubnetValidator validator;",
        "",
        "    public LaunchService(SubnetValidator validator) {",
        "        this.validator = validator;",
        "    }",
        "",
        "    public boolean launch(CloudContext ctx, List<String> names) {",
        "        boolean ok = validator.validate(ctx);",
        "        return ok && checkLocal(ctx);",
        "    }",
        "",
        "    private boolean checkLocal(CloudContext ctx) {",
        "        return ctx.getId() != null;",
        "    }",
        "}",
        "",
      ].join("\n"),
    );

    // TypeScript with barrel re-export + Python regression check
    writeFile(repo, "web/math/scoring.ts", ["export function computeScore(value: number) {", "  return value * 2;", "}", ""].join("\n"));
    writeFile(repo, "web/math/index.ts", ['export { computeScore } from "./scoring";', ""].join("\n"));
    writeFile(
      repo,
      "web/app.ts",
      ['import { computeScore } from "./math";', "", "export function run(n: number) {", "  return computeScore(n);", "}", ""].join("\n"),
    );
    writeFile(repo, "py/calc.py", ["def double(n):", "    return n * 2", "", "result = double(4)", ""].join("\n"));

    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "base");

    // Untracked working-tree file added since HEAD
    writeFile(
      repo,
      "gcp/src/main/java/com/acme/gcp/GcpSubnetValidator.java",
      [
        "package com.acme.gcp;",
        "import com.acme.CloudContext;",
        "import com.acme.SubnetValidator;",
        "",
        "public class GcpSubnetValidator implements SubnetValidator {",
        "    public boolean validate(CloudContext context) {",
        "        return false;",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
  });

  afterAll(() => {
    clearCodeNavigationCaches();
    rmSync(repo, { recursive: true, force: true });
  });

  test("resolves same-file helper, cross-module import, and external JDK types", async () => {
    const launchPath = "aws/src/main/java/com/acme/aws/LaunchService.java";

    const local = await resolveWorkspaceSymbol(repo, { path: launchPath, line: 15, column: 23 });
    expect(local.symbol).toBe("checkLocal");
    expect(local.targets[0]).toMatchObject({ path: launchPath, line: 18 });

    const imported = await resolveWorkspaceSymbol(repo, { path: launchPath, line: 13, column: 28 });
    expect(imported.symbol).toBe("CloudContext");
    expect(imported.targets[0]).toMatchObject({ path: "core/src/main/java/com/acme/CloudContext.java", line: 3 });

    const external = await resolveWorkspaceSymbol(repo, { path: launchPath, line: 13, column: 46 });
    expect(external.symbol).toBe("List");
    expect(external.targets).toEqual([]);
    expect(external.external).toBe("java.util.List");
  });

  test("resolves Java interface type and interface method to both interface and tracked + untracked implementations", async () => {
    const launchPath = "aws/src/main/java/com/acme/aws/LaunchService.java";

    const ifaceType = await resolveWorkspaceSymbol(repo, { path: launchPath, line: 7, column: 20 });
    expect(ifaceType.symbol).toBe("SubnetValidator");
    expect(ifaceType.targets.map((target) => target.path)).toContain("core/src/main/java/com/acme/SubnetValidator.java");
    expect(ifaceType.targets.map((target) => target.path)).toContain("aws/src/main/java/com/acme/aws/AwsSubnetValidator.java");
    expect(ifaceType.targets.map((target) => target.path)).toContain("azure/src/main/java/com/acme/azure/AzureSubnetValidator.java");
    expect(ifaceType.targets.map((target) => target.path)).toContain("gcp/src/main/java/com/acme/gcp/GcpSubnetValidator.java");

    const methodCall = await resolveWorkspaceSymbol(repo, { path: launchPath, line: 14, column: 32 });
    expect(methodCall.symbol).toBe("validate");
    expect(methodCall.targets[0]).toMatchObject({ path: "core/src/main/java/com/acme/SubnetValidator.java", line: 4 });
    expect(methodCall.targets.filter((target) => target.kind === "Implementation").length).toBe(3);
  });

  test("follows JS/TS quoted import paths and barrel re-exports, and handles Python double()", async () => {
    const importPath = await resolveWorkspaceSymbol(repo, { path: "web/app.ts", line: 1, column: 32 });
    expect(importPath.targets[0]).toMatchObject({ path: "web/math/index.ts", line: 1 });

    const barrel = await resolveWorkspaceSymbol(repo, { path: "web/app.ts", line: 4, column: 11 });
    expect(barrel.symbol).toBe("computeScore");
    expect(barrel.targets[0]).toMatchObject({ path: "web/math/scoring.ts", line: 1 });

    const pyDouble = await resolveWorkspaceSymbol(repo, { path: "py/calc.py", line: 4, column: 11 });
    expect(pyDouble.symbol).toBe("double");
    expect(pyDouble.targets[0]).toMatchObject({ path: "py/calc.py", line: 1 });
  });

  test("reports alreadyAtDeclaration when clicking a concrete class's own declaration", async () => {
    const hit = await resolveWorkspaceSymbol(repo, { path: "core/src/main/java/com/acme/CloudContext.java", line: 3, column: 16 });
    expect(hit.targets).toEqual([]);
    expect(hit.alreadyAtDeclaration).toBe(true);
  });
});

describe("resolveWorkspaceSymbol in non-git folder", () => {
  const folder = mkdtempSync(join(tmpdir(), "mirador-codenav-nogit-"));

  beforeAll(() => {
    clearCodeNavigationCaches();
    writeFile(folder, "lib/format.ts", ["export function formatLabel(name: string) {", "  return name.trim();", "}", ""].join("\n"));
    writeFile(folder, "app.ts", ['import { formatLabel } from "./lib/format";', "export const out = formatLabel('hi');", ""].join("\n"));
    writeFile(folder, "other.ts", ["export function standaloneHelper() {", "  return 42;", "}", ""].join("\n"));
    writeFile(folder, "caller.ts", ["export const value = standaloneHelper();", ""].join("\n"));
  });

  afterAll(() => {
    clearCodeNavigationCaches();
    rmSync(folder, { recursive: true, force: true });
  });

  test("resolves imports and workspace-wide grep fallback without git", async () => {
    const imported = await resolveWorkspaceSymbol(folder, { path: "app.ts", line: 2, column: 22 });
    expect(imported.targets[0]).toMatchObject({ path: "lib/format.ts", line: 1 });

    const grepped = await resolveWorkspaceSymbol(folder, { path: "caller.ts", line: 1, column: 24 });
    expect(grepped.targets[0]).toMatchObject({ path: "other.ts", line: 1 });
  });
});

describe("web/code-navigation helpers", () => {
  test("symbolRuns preserves exact text, keeps @Inject navigable, and marks import strings", () => {
    const javaRows = [{ kind: "context" as const, oldLine: 1, newLine: 1, text: "    @Inject private CloudService service;" }];
    const javaSpans = highlightRows("Foo.java", javaRows)![0];
    const javaRuns = symbolRuns(javaRows[0]!.text, javaSpans);
    expect(javaRuns.map((run) => run.text).join("")).toBe(javaRows[0]!.text);
    const injectRun = javaRuns.find((run) => run.text === "Inject");
    expect(injectRun?.navigable).toBe(true);
    expect(extractSymbolAt(javaRows[0]!.text, injectRun!.column, "jvm")?.symbol).toBe("Inject");

    const tsRows = [{ kind: "context" as const, oldLine: 1, newLine: 1, text: 'import { run } from "./runner";' }];
    const tsSpans = highlightRows("a.ts", tsRows)![0];
    const tsRuns = symbolRuns(tsRows[0]!.text, tsSpans);
    expect(tsRuns.map((run) => run.text).join("")).toBe(tsRows[0]!.text);
    const specifierRun = tsRuns.find((run) => run.text === '"./runner"');
    expect(specifierRun?.navigable).toBe(true);
    expect(extractSymbolAt(tsRows[0]!.text, specifierRun!.column, "js")).toEqual({ kind: "import-path", symbol: "./runner", specifier: "./runner" });
  });

  test("NavHistory pushes, deduplicates, steps back/forward, and jumps to breadcrumbs", () => {
    const origin = { kind: "changes" as const, selectedPath: "src/app.ts", label: "app.ts" };
    let history = pushCodeJump(EMPTY_HISTORY, origin, { kind: "code", path: "src/a.ts", line: 10 });
    expect(activeCodeOf(history)).toEqual({ kind: "code", path: "src/a.ts", line: 10 });
    expect(canGoBack(history)).toBe(true);
    expect(canGoForward(history)).toBe(false);

    // Same place does not duplicate
    history = pushCodeJump(history, origin, { kind: "code", path: "src/a.ts", line: 10 });
    expect(history.entries).toHaveLength(2);

    history = pushCodeJump(history, origin, { kind: "code", path: "src/b.ts", line: 22 });
    expect(history.entries).toHaveLength(3);

    history = stepHistory(history, -1);
    expect(activeCodeOf(history)?.path).toBe("src/a.ts");
    expect(canGoForward(history)).toBe(true);

    history = stepHistory(history, -1);
    expect(activeCodeOf(history)).toBeNull();
    expect(canGoBack(history)).toBe(false);
    expect(canGoForward(history)).toBe(true);

    history = jumpHistoryTo(history, 2);
    expect(activeCodeOf(history)?.path).toBe("src/b.ts");
  });

  test("summarizeHoverResult and localizeSymbolKind handle interface implementations and external symbols", () => {
    const ifaceSummary = summarizeHoverResult({
      symbol: "Validator",
      targets: [
        { path: "a/Validator.java", line: 3, preview: "public interface Validator {", kind: "Imported · Interface" },
        { path: "a/AwsValidator.java", line: 5, preview: "public class AwsValidator implements Validator {", kind: "Implementation" },
        { path: "a/GcpValidator.java", line: 5, preview: "public class GcpValidator implements Validator {", kind: "Implementation" },
      ],
    });
    expect(ifaceSummary).toEqual({
      jumpable: true,
      badge: "Interface + 2 implementations",
      location: "Validator.java:3",
      preview: "public interface Validator {",
    });

    const externalSummary = summarizeHoverResult({ symbol: "List", targets: [], external: "java.util.List" });
    expect(externalSummary?.jumpable).toBe(false);
    expect(externalSummary?.badge).toBe("External");
    expect(localizeSymbolKind("Same file · Method")).toBe("Same file · Method");
  });

  test("fileRowsWithDiff overlays added and removed rows cleanly onto full disk lines", () => {
    const rows = fileRowsWithDiff(["line 1", "line 2 added", "line 3"], {
      path: "src/a.ts",
      change: "modified",
      added: 1,
      removed: 1,
      located: true,
      lineCount: 3,
      hiddenBecause: null,
      hunks: [
        {
          header: "",
          newStart: 1,
          rows: [
            { kind: "context", oldLine: 1, newLine: 1, text: "line 1" },
            { kind: "removed", oldLine: 2, newLine: null, text: "line 2 old" },
            { kind: "added", oldLine: null, newLine: 2, text: "line 2 added" },
            { kind: "context", oldLine: 3, newLine: 3, text: "line 3" },
          ],
        },
      ],
    });
    expect(rows.map((row) => `${row.kind}:${row.oldLine ?? "-"}:${row.newLine ?? "-"}:${row.text}`)).toEqual([
      "context:1:1:line 1",
      "removed:2:-:line 2 old",
      "added:-:2:line 2 added",
      "context:3:3:line 3",
    ]);
  });
});
