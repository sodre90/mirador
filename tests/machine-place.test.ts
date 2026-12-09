import { expect, test } from "bun:test";
import { isFindMessage, openedInEditorIn, openInEditorIn, placeIn } from "../web/machine-place.ts";

const placeMessage = (hash: unknown) => ({ type: "mirador:machine-place", hash });

test("a machine's page can tell the rail it shows a conversation, or none", () => {
  expect(placeIn(placeMessage("#/c/3f2a9c1e-7b4d-4e8a-9f00-1c2d3e4f5a6b"))).toBe("#/c/3f2a9c1e-7b4d-4e8a-9f00-1c2d3e4f5a6b");
  expect(placeIn(placeMessage(""))).toBe("");
});

test("anything else a machine's page sends is no place to come back to", () => {
  for (const hash of ["#/m/x", "#/c/../x", "javascript:alert(1)", "#/c/", "https://elsewhere.example/#/c/x", 7, null]) expect(placeIn(placeMessage(hash))).toBeNull();
  expect(placeIn({ type: "mirador:other", hash: "#/c/x" })).toBeNull();
  for (const data of ["#/c/x", null, undefined, 42]) expect(placeIn(data)).toBeNull();
});

test("openInEditorIn and openedInEditorIn accept valid rail editor messages and reject malformed ones", () => {
  expect(openInEditorIn({ type: "mirador:open-in-editor", requestId: "r1", project: "/srv/app", file: "/srv/app/a.ts", line: 12 })).toEqual({
    requestId: "r1",
    project: "/srv/app",
    file: "/srv/app/a.ts",
    line: 12,
  });
  for (const bad of [
    null,
    { type: "mirador:other", requestId: "r1", project: "/srv", file: "/srv/a.ts", line: 1 },
    { type: "mirador:open-in-editor", requestId: "", project: "/srv", file: "/srv/a.ts", line: 1 },
    { type: "mirador:open-in-editor", requestId: "r1", project: "/srv", file: "/srv/a.ts", line: 0 },
    { type: "mirador:open-in-editor", requestId: "r1", project: "/srv", file: "/srv/a.ts", line: 1.5 },
    { type: "mirador:open-in-editor", requestId: "r1", project: "/srv\n", file: "/srv/a.ts", line: 1 },
  ]) {
    expect(openInEditorIn(bad)).toBeNull();
  }
  expect(openedInEditorIn({ type: "mirador:opened-in-editor", requestId: "r1", opened: true })).toEqual({ requestId: "r1", opened: true });
  expect(
    openedInEditorIn({
      type: "mirador:opened-in-editor",
      requestId: "r1",
      opened: false,
      problem: "Missing",
      problemAbout: { code: "no-editor-found" },
    }),
  ).toEqual({
    requestId: "r1",
    opened: false,
    problem: "Missing",
    problemAbout: { code: "no-editor-found" },
  });
  expect(openedInEditorIn({ type: "mirador:opened-in-editor", requestId: "r1", opened: "yes" })).toBeNull();
});

test("isFindMessage accepts only mirador:find messages", () => {
  expect(isFindMessage({ type: "mirador:find" })).toBe(true);
  for (const bad of [null, undefined, "mirador:find", { type: "mirador:other" }, {}]) {
    expect(isFindMessage(bad)).toBe(false);
  }
});
