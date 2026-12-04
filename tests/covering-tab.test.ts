import { describe, expect, test } from "bun:test";
import { tabAfterQuestions, type TabsThere } from "../web/covering-tab.ts";

const everythingThere: TabsThere = { apps: ["counter"], pluginTabs: ["github"], checklist: true, file: true };
const nothingThere: TabsThere = { apps: [], pluginTabs: [], checklist: false, file: false };

describe("the tab in front once the questions that took the canvas are settled", () => {
  test("is the one in front before them, of every kind, while it is still there", () => {
    for (const before of ["changes", "checklist", "file", "app:counter", "tab:github"] as const) {
      expect(tabAfterQuestions(null, before, everythingThere)).toBe(before);
    }
  });

  test("is none when the one in front before them is gone: its app closed, its plugin's tab, checklist or file gone", () => {
    for (const before of ["checklist", "file", "app:counter", "tab:github"] as const) {
      expect(tabAfterQuestions(null, before, nothingThere)).toBeNull();
    }
    expect(tabAfterQuestions(null, "app:counter", { ...everythingThere, apps: ["media"] })).toBeNull();
  });

  test("is Changes again, which never goes", () => {
    expect(tabAfterQuestions(null, "changes", nothingThere)).toBe("changes");
  });

  test("is none when no tab was in front before them", () => {
    expect(tabAfterQuestions(null, null, everythingThere)).toBeNull();
  });

  test("is the tab the user opened while a question waited, over the one in front before", () => {
    expect(tabAfterQuestions("changes", "app:counter", everythingThere)).toBe("changes");
    expect(tabAfterQuestions("tab:github", null, everythingThere)).toBe("tab:github");
  });
});
