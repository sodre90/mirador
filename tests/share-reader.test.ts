import { afterEach, beforeEach, expect, test } from "bun:test";
import { newShareKey } from "../host/share-keys.ts";
import { newLinkSecret, readerKeyText } from "../shared/browser-readers.ts";
import { linkedShare, readerKeys } from "../web/share-reader.ts";

const PAGE_GLOBALS = ["indexedDB", "location", "localStorage", "sessionStorage"] as const;
const pageGlobalsBefore = PAGE_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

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

/** Stands in for a page's localStorage or sessionStorage. */
function webStorage() {
  const kept = new Map<string, string>();
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
}

const setPageGlobal = (name: (typeof PAGE_GLOBALS)[number], value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, value });

beforeEach(() => setPageGlobal("indexedDB", keptInIndexedDB()));
afterEach(() =>
  pageGlobalsBefore.forEach(([name, before]) => {
    if (before) Object.defineProperty(globalThis, name, before);
    else Reflect.deleteProperty(globalThis, name);
  }),
);

test("a browser reads each share with a reader key of its own, so owners can't tell their readers are the same, and keeps it for that share", async () => {
  const [first, second] = [newShareKey().publicKey, newShareKey().publicKey];
  const readerKeyFor = async (shareKey: string) => readerKeyText((await readerKeys(shareKey)).publicKey);
  const firstReaderKey = await readerKeyFor(first);
  expect(await readerKeyFor(first)).toBe(firstReaderKey);
  expect(await readerKeyFor(second)).not.toBe(firstReaderKey);
});

test("a tab reads the share it was opened for, loaded again too, whichever share another tab of the browser opened since", () => {
  const browsersOwn = webStorage();
  const linkedIn = (tab: ReturnType<typeof webStorage>, hash: string) => {
    setPageGlobal("location", { hash });
    setPageGlobal("localStorage", browsersOwn);
    setPageGlobal("sessionStorage", tab);
    return linkedShare();
  };
  const [first, second] = [newShareKey().publicKey, newShareKey().publicKey];
  const linkSecret = newLinkSecret();
  const [firstTab, secondTab] = [webStorage(), webStorage()];
  expect(linkedIn(firstTab, `#k=${first}&s=${linkSecret}`)).toEqual({ shareKey: first, linkSecret });
  expect(linkedIn(secondTab, `#k=${second}`)).toEqual({ shareKey: second, linkSecret: null });
  expect(linkedIn(firstTab, ""), "loaded again once the page dropped the link").toEqual({ shareKey: first, linkSecret });
  expect(linkedIn(firstTab, "#/r/room-1"), "loaded again on the room it reads").toEqual({ shareKey: first, linkSecret });
  expect(linkedIn(webStorage(), ""), "a new tab opened with no link reads no share").toBeNull();
});
