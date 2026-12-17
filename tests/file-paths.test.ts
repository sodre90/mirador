import { describe, expect, test } from "bun:test";
import { fileLinkPath, isAbsolutePath, looksLikeFilePath } from "../shared/file-paths.ts";

test("an inline code span is a file path when it names a file with a folder", () => {
  expect(["/Users/me/a/b.ts", "src/app.ts", "docs/notes.md"].every(looksLikeFilePath)).toBe(true);
  expect(["foo()", "https://x.com/a.png", "a/b", "npm run test", "main"].some(looksLikeFilePath)).toBe(false);
});

test("a path written with Windows separators is a file path too, and a folder named on its own is not", () => {
  expect(["C:\\Users\\me\\a\\b.ts", "C:/a/b.ts", "src\\app.ts", "\\\\server\\share\\notes.md"].every(looksLikeFilePath)).toBe(true);
  expect(["C:\\Windows", "C:\\a\\b", "https://x.com\\a.png"].some(looksLikeFilePath)).toBe(false);
});

test("absolute paths start at a separator or a Windows drive, not a folder name", () => {
  expect(["/Users/me/a.ts", "\\server\\share\\a.ts", "C:\\a\\b.ts", "C:/a/b.ts"].every(isAbsolutePath)).toBe(true);
  expect(["src/app.ts", "./src/app.ts", "../a.ts", "C:notes.md", ""].some(isAbsolutePath)).toBe(false);
});

describe("fileLinkPath", () => {
  test("reads local file:// URLs, decoding percent-encoding and dropping line references", () => {
    expect(fileLinkPath("file:///Users/me/docs/guide.md")).toBe("/Users/me/docs/guide.md");
    expect(fileLinkPath("file:///Users/me/docs/guide.md#L10-L20")).toBe("/Users/me/docs/guide.md");
    expect(fileLinkPath("file:///Users/me/docs/app.ts:42:8")).toBe("/Users/me/docs/app.ts");
    expect(fileLinkPath("file:///Users/me/My%20Docs/guide.md")).toBe("/Users/me/My Docs/guide.md");
    expect(fileLinkPath("file:///Users/me/Makefile")).toBe("/Users/me/Makefile");
    expect(fileLinkPath("file://localhost/Users/me/guide.md")).toBe("/Users/me/guide.md");
    expect(fileLinkPath("FILE:///Users/me/guide.md")).toBe("/Users/me/guide.md");
    expect(fileLinkPath("file:///C:/Users/me/guide.md#L5")).toBe("C:/Users/me/guide.md");
    expect(fileLinkPath("file:///C%3A/Users/me/guide.md")).toBe("C:/Users/me/guide.md");
  });

  test("reads absolute and folder-qualified relative file paths in markdown links", () => {
    expect(fileLinkPath("/Users/me/docs/guide.md#L10")).toBe("/Users/me/docs/guide.md");
    expect(fileLinkPath("/Users/me/My%20Docs/guide.md")).toBe("/Users/me/My Docs/guide.md");
    expect(fileLinkPath("src/app.ts")).toBe("src/app.ts");
    expect(fileLinkPath("./src/app.ts#L10-L20")).toBe("./src/app.ts");
    expect(fileLinkPath("../docs/notes.md:12")).toBe("../docs/notes.md");
    expect(fileLinkPath("C:/Users/me/notes.md")).toBe("C:/Users/me/notes.md");
    expect(fileLinkPath("C:%5CUsers%5Cme%5Cnotes.md")).toBe("C:\\Users\\me\\notes.md");
  });

  test("leaves web links, fragments, remote file:// hosts, unsafe schemes, and bare roots alone", () => {
    for (const href of [
      "",
      "#section",
      "https://example.com/guide.md",
      "http://localhost:4600/src/app.ts",
      "mailto:me@example.com",
      "javascript:alert(1)",
      "conversation://abc-123",
      "//example.com/guide.md",
      "file://evil.com/share/run.exe",
      "file:///",
      "file:///C:/",
      "file:///Users/me/%00bad.md",
      "C:notes.md",
      "example.com",
      "/Users/me/no-extension",
    ]) {
      expect(fileLinkPath(href), href).toBeNull();
    }
  });
});
