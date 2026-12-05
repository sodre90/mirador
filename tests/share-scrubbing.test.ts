import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubbingOf } from "../host/share-scrubbing.ts";
import { scrubbed } from "../host/shared-view.ts";
import type { Workspace } from "../shared/model.ts";

test("a shared conversation's folder is hidden by the path its agent names it by too, where a link leads there", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "share-scrubbing-")));
  const real = join(root, "real-project");
  const linked = join(root, "linked-project");
  mkdirSync(real);
  symlinkSync(real, linked);
  const store = { listProfiles: () => [], findWorkspace: () => ({ id: "w1", path: linked }) as Workspace };
  const scrubbing = scrubbingOf(store, { workspaceId: "w1" }, "browser-token-0123456789");
  expect([`Working in ${linked}`, `Working in ${real}/src`].map((text) => scrubbed(text, scrubbing))).toEqual(["Working in .", "Working in src"]);
});

test("a shared conversation's folder named by its 8.3 short name, as Windows names the temporary folder on GitHub's runners, is hidden by its long name too", () => {
  const project = join(mkdtempSync(join(tmpdir(), "share-scrubbing-")), "project");
  mkdirSync(project);
  const store = { listProfiles: () => [], findWorkspace: () => ({ id: "w1", path: project }) as Workspace };
  const scrubbing = scrubbingOf(store, { workspaceId: "w1" }, "browser-token-0123456789");
  expect(scrubbed(`Working in ${realpathSync.native(project)}`, scrubbing)).toBe("Working in .");
});
