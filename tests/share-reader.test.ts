import { afterEach, beforeEach, expect, test } from "bun:test";
import { newShareKey } from "../host/share-keys.ts";
import { readerKeyText } from "../shared/browser-readers.ts";
import { readerKeys } from "../web/share-reader.ts";

const hadIndexedDB = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");

/** Stands in for the browser's IndexedDB as far as the share page uses it: one store, which keeps what is put in it. */
function keptInIndexedDB() {
  const kept = new Map<string, unknown>();
  const answering = <T>(result: T) => {
    const request = { result, onsuccess: null as (() => void) | null, onerror: null, onupgradeneeded: null };
    setTimeout(() => request.onsuccess?.());
    return request;
  };
  const store = { get: (key: string) => answering(kept.get(key)), put: (value: unknown, key: string) => answering((kept.set(key, value), key)) };
  const database = { transaction: () => ({ objectStore: () => store }) };
  return { open: () => answering(database) };
}

beforeEach(() => Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: keptInIndexedDB() }));
afterEach(() => {
  if (hadIndexedDB) Object.defineProperty(globalThis, "indexedDB", hadIndexedDB);
  else Reflect.deleteProperty(globalThis, "indexedDB");
});

test("a browser reads each share with a reader key of its own, so owners can't tell their readers are the same, and keeps it for that share", async () => {
  const [first, second] = [newShareKey().publicKey, newShareKey().publicKey];
  const readerKeyFor = async (shareKey: string) => readerKeyText((await readerKeys(shareKey)).publicKey);
  const firstReaderKey = await readerKeyFor(first);
  expect(await readerKeyFor(first)).toBe(firstReaderKey);
  expect(await readerKeyFor(second)).not.toBe(firstReaderKey);
});
