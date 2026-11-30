import { describe, expect, test } from "bun:test";
import type { ConnectionStatus } from "../web/connection.ts";
import { pageErrorMessage, pageErrorReporter } from "../web/page-errors.ts";
import { reloadOnceHostReconnects } from "../web/PageErrorBoundary.tsx";

function fakeHost(initial: ConnectionStatus) {
  let status = initial;
  const listeners = new Set<(status: ConnectionStatus) => void>();
  let connects = 0;
  return {
    host: {
      get status() {
        return status;
      },
      onStatus(listener: (status: ConnectionStatus) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      connect() {
        connects++;
      },
    },
    setStatus(next: ConnectionStatus) {
      status = next;
      listeners.forEach((listener) => listener(next));
    },
    connects: () => connects,
  };
}

describe("page errors", () => {
  test("an error is sent with its name, message, stack and the components it was rendering", () => {
    const error = new TypeError("undefined is not an object");
    const message = pageErrorMessage(error, "\n    at Canvas\n    at App");
    expect(message.message).toBe("TypeError: undefined is not an object");
    expect(message.stack).toContain(error.stack!);
    expect(message.stack).toEndWith("component stack:\n    at Canvas\n    at App");
  });

  test("something thrown that is not an Error is sent as text, without a stack", () => {
    expect(pageErrorMessage("plain text")).toEqual({ type: "page.error", message: "plain text", stack: "" });
  });

  test("the same error goes to the host once, a different one goes too", () => {
    const sent: string[] = [];
    const report = pageErrorReporter((message) => sent.push(message.message));
    report(new Error("first"));
    report(new Error("first"));
    report(new Error("second"));
    expect(sent).toEqual(["Error: first", "Error: second"]);
  });
});

describe("reloadOnceHostReconnects", () => {
  test("connects when a page broke on its first render, skips the initial open, and reloads once the host comes back", () => {
    const { host, setStatus, connects } = fakeHost("connecting");
    let reloads = 0;
    const stop = reloadOnceHostReconnects(host, () => reloads++);

    expect(connects()).toBe(1);
    setStatus("open");
    expect(reloads, "opening for the first time must not loop").toBe(0);

    setStatus("reconnecting");
    setStatus("open");
    expect(reloads).toBe(1);
    stop();
  });

  test("reloads when already reconnecting and ignores non-open statuses", () => {
    const { host, setStatus } = fakeHost("reconnecting");
    let reloads = 0;
    const stop = reloadOnceHostReconnects(host, () => reloads++);

    setStatus("unauthorized");
    setStatus("out-of-rooms");
    expect(reloads).toBe(0);

    setStatus("open");
    expect(reloads).toBe(1);
    stop();
  });
});
