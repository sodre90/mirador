import { describe, expect, test } from "bun:test";
import type { RoomAgent } from "../shared/rooms.ts";
import { placeText, roomAskerOf, workspaceAskerOf } from "../web/sandbox-connection-text.ts";

describe("where a sandbox's connection asked to go", () => {
  test("is its host, with the port where it isn't a tunnel's 443 or an http:// request's 80, and an IPv6 address in brackets then", () => {
    expect(placeText({ host: "github.com", port: 443, method: "CONNECT" })).toBe("github.com");
    expect(placeText({ host: "example.com", port: 80, method: "GET" })).toBe("example.com");
    expect(placeText({ host: "nas.lan", port: 5432, method: "CONNECT" })).toBe("nas.lan:5432");
    expect(placeText({ host: "example.com", port: 443, method: "GET" })).toBe("example.com:443");
    expect(placeText({ host: "fd00::1", port: 8080, method: "CONNECT" })).toBe("[fd00::1]:8080");
    expect(placeText({ host: "fd00::1", port: 443, method: "CONNECT" })).toBe("fd00::1");
  });
});

describe("whose request a sandbox's connection was", () => {
  test("in a room, is its agent's whose conversation asked, or the brought agent's, and nobody's it can name once they are gone", () => {
    const agents = [
      { profileId: "builder", conversationId: "c-builder" },
      { profileId: "mias-coder", conversationId: null, brought: { personId: "mia", name: "Coder", harness: "claude", here: true } },
    ] as RoomAgent[];
    const askerOf = roomAskerOf({ agents }, (profileId) => `the ${profileId}`);
    expect(askerOf({ conversationId: "c-builder", broughtAgent: null })).toBe("the builder");
    expect(askerOf({ conversationId: null, broughtAgent: "mias-coder" })).toBe("Coder");
    expect(askerOf({ conversationId: "c-earlier", broughtAgent: null })).toBeNull();
    expect(askerOf({ conversationId: null, broughtAgent: "builder" })).toBeNull();
    expect(askerOf({ conversationId: null, broughtAgent: "taken-out" })).toBeNull();
  });

  test("in a workspace, is the conversation's that asked, by its title", () => {
    const askerOf = workspaceAskerOf([{ id: "c-1", title: "Fix the login" }]);
    expect(askerOf({ conversationId: "c-1", broughtAgent: null })).toBe("Fix the login");
    expect(askerOf({ conversationId: "c-2", broughtAgent: null })).toBeNull();
  });
});
