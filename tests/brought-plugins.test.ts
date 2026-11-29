import { describe, expect, test } from "bun:test";
import { broughtPluginCatalogIn } from "../shared/brought-plugins.ts";
import { APP_TOOLS, PLUGIN_LOAD_TOOL, USE_TOOL_TOOL } from "../host/canvas/tool-names.ts";

const catalogNaming = (...names: string[]) => ({
  tools: names.map((name) => ({ name, description: "A tool of the room's", inputSchema: { type: "object" } })),
  instructions: [],
});

describe("a room's plugin catalog, as the bringer's Mirador takes it", () => {
  test("takes the tools a room's plugins and Mirador itself name", () => {
    const names = ["counter_add", "board_note", USE_TOOL_TOOL, PLUGIN_LOAD_TOOL, ...APP_TOOLS];
    expect(broughtPluginCatalogIn(catalogNaming(...names))?.tools.map(({ name }) => name)).toEqual(names);
  });

  test("refuses a tool name that Claude Code's --allowedTools would read as rules of its own, such as Bash or Edit", () => {
    for (const name of ["x,Bash", "note Bash Edit Write", "note\tBash", "Bash", "Bash(rm:*)", "x;Edit", ""]) {
      expect({ name, catalog: broughtPluginCatalogIn(catalogNaming("counter_add", name)) }).toEqual({ name, catalog: null });
    }
  });
});
