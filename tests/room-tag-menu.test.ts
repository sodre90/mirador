import { expect, test } from "bun:test";
import { roomTagMenuGroups, type TagMenuAgent, type TagMenuGroup } from "../shared/room-tag-menu.ts";

const makeRoomAgent = (name: string, ownerId: string | null, ownerName: string | null, isYours: boolean): TagMenuAgent<string> => ({
  agent: name,
  name,
  baseName: name,
  ownerId,
  ownerName,
  isBrought: false,
  isYours,
});

const makeBroughtAgent = (baseName: string, ownerId: string, ownerName: string, isYours: boolean): TagMenuAgent<string> => ({
  agent: `${baseName} (${ownerName})`,
  name: `${baseName} (${ownerName})`,
  baseName,
  ownerId,
  ownerName,
  isBrought: true,
  isYours,
});

const summary = (groups: TagMenuGroup<string>[]) =>
  groups.map(({ group, items }) => ({
    group,
    items: items.map((entry) => ("agent" in entry ? entry.agent.name : `@person:${entry.person.name}`)),
  }));

test("groups interleaved agents by owner (yours first, then other bringers alphabetically) followed by people", () => {
  const agents = [
    makeBroughtAgent("aillm-gateway-claude", "tomi", "Tomi", false),
    makeRoomAgent("Pi Sandbox GPT", "sodre", "sodre90", true),
    makeRoomAgent("Claude Local Deepseek", "sodre", "sodre90", true),
    makeBroughtAgent("Claude CLDR", "misi", "Misi", false),
    makeRoomAgent("Claude Cloudera", "sodre", "sodre90", true),
  ];
  const people = [
    { personId: "misi", name: "Misi" },
    { personId: "tomi", name: "Tomi" },
  ];

  expect(summary(roomTagMenuGroups(agents, people, ""))).toEqual([
    { group: { kind: "your-agents" }, items: ["Pi Sandbox GPT", "Claude Local Deepseek", "Claude Cloudera"] },
    { group: { kind: "person-agents", ownerId: "misi", ownerName: "Misi" }, items: ["Claude CLDR (Misi)"] },
    { group: { kind: "person-agents", ownerId: "tomi", ownerName: "Tomi" }, items: ["aillm-gateway-claude (Tomi)"] },
    { group: { kind: "people" }, items: ["@person:Misi", "@person:Tomi"] },
  ]);
});

test("for a member who brought an agent, puts their own agents first, then the room owner's agents, then other members'", () => {
  const agents = [
    makeBroughtAgent("aillm-gateway-claude", "tomi", "Tomi", false),
    makeRoomAgent("Pi Sandbox GPT", "sodre", "sodre90", false),
    makeBroughtAgent("Claude CLDR", "misi", "Misi", true),
  ];
  const people = [
    { personId: "sodre", name: "sodre90" },
    { personId: "tomi", name: "Tomi" },
  ];

  expect(summary(roomTagMenuGroups(agents, people, ""))).toEqual([
    { group: { kind: "your-agents" }, items: ["Claude CLDR (Misi)"] },
    { group: { kind: "room-agents", ownerName: "sodre90" }, items: ["Pi Sandbox GPT"] },
    { group: { kind: "person-agents", ownerId: "tomi", ownerName: "Tomi" }, items: ["aillm-gateway-claude (Tomi)"] },
    { group: { kind: "people" }, items: ["@person:sodre90", "@person:Tomi"] },
  ]);
});

test("uses a null ownerName for room agents when the room owner has no display name", () => {
  const agents = [makeRoomAgent("Builder", "owner-1", null, false)];
  expect(summary(roomTagMenuGroups(agents, [], ""))).toEqual([{ group: { kind: "room-agents", ownerName: null }, items: ["Builder"] }]);
});

test("filters by name prefix, name substring, and owner name, ranking closer matches first", () => {
  const agents = [
    makeBroughtAgent("aillm-gateway-claude", "tomi", "Tomi", false),
    makeRoomAgent("Pi Sandbox GPT", "sodre", "sodre90", true),
    makeRoomAgent("Claude Local Deepseek", "sodre", "sodre90", true),
    makeBroughtAgent("Claude CLDR", "misi", "Misi", false),
    makeRoomAgent("Claude Cloudera", "sodre", "sodre90", true),
  ];
  const people = [
    { personId: "misi", name: "Misi" },
    { personId: "tomi", name: "Tomi" },
  ];

  expect(summary(roomTagMenuGroups(agents, people, "deepseek"))).toEqual([
    { group: { kind: "your-agents" }, items: ["Claude Local Deepseek"] },
  ]);

  expect(summary(roomTagMenuGroups(agents, people, "Tomi"))).toEqual([
    { group: { kind: "people" }, items: ["@person:Tomi"] },
    { group: { kind: "person-agents", ownerId: "tomi", ownerName: "Tomi" }, items: ["aillm-gateway-claude (Tomi)"] },
  ]);

  expect(summary(roomTagMenuGroups(agents, people, "sodre"))).toEqual([
    { group: { kind: "your-agents" }, items: ["Pi Sandbox GPT", "Claude Local Deepseek", "Claude Cloudera"] },
  ]);

  expect(summary(roomTagMenuGroups(agents, people, "cl"))).toEqual([
    { group: { kind: "your-agents" }, items: ["Claude Local Deepseek", "Claude Cloudera"] },
    { group: { kind: "person-agents", ownerId: "misi", ownerName: "Misi" }, items: ["Claude CLDR (Misi)"] },
    { group: { kind: "person-agents", ownerId: "tomi", ownerName: "Tomi" }, items: ["aillm-gateway-claude (Tomi)"] },
  ]);

  expect(roomTagMenuGroups(agents, people, "zzz")).toEqual([]);
});
