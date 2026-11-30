import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import type { ClientMessage } from "../shared/protocol.ts";
import { connection } from "../web/connection.ts";
import { openFile } from "../web/open-file.ts";

const sent: ClientMessage[] = [];
const send = spyOn(connection, "send").mockImplementation((message) => {
  sent.push(message);
  return true;
});
const pageBefore = Object.getOwnPropertyDescriptor(globalThis, "location");
const pageAt = (address: string) => Object.defineProperty(globalThis, "location", { value: new URL(address), configurable: true });

afterEach(() => sent.splice(0));
afterAll(() => {
  send.mockRestore();
  if (pageBefore) Object.defineProperty(globalThis, "location", pageBefore);
  else Reflect.deleteProperty(globalThis, "location");
});

test("a page at an address of this computer does not say it is elsewhere", () => {
  for (const address of ["http://127.0.0.1:4600/", "http://localhost:4600/", "http://[::1]:4600/", "http://mirador.localhost/"]) {
    pageAt(address);
    openFile("c1", "src/app.ts");
  }
  expect(sent).toEqual(Array(4).fill({ type: "files.open", conversationId: "c1", path: "src/app.ts" }));
});

test("a page at any other address says it is elsewhere, also once the owner agreed", () => {
  for (const address of ["https://mirador.example.com/", "https://192.168.1.4:4602/", "https://127.0.0.1.example.com/"]) {
    pageAt(address);
    openFile("c1", "src/app.ts", { ownerAgreed: true });
  }
  expect(sent).toEqual(Array(3).fill({ type: "files.open", conversationId: "c1", path: "src/app.ts", ownerAgreed: true, addressedElsewhere: true }));
});
