import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { storedChoice } from "../web/stored-choice.ts";

const box = () => storedChoice("box", ["plain", "formatted"], "plain");
const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let remembered: Map<string, string>;

beforeEach(() => {
  remembered = new Map();
  const localStorage = { getItem: (key: string) => remembered.get(key) ?? null, setItem: (key: string, value: string) => void remembered.set(key, value) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
});
afterEach(() => {
  if (hadStorage) Object.defineProperty(globalThis, "localStorage", hadStorage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

describe("a stored choice", () => {
  test("is remembered when set", () => {
    box().set("formatted");
    expect(box().get()).toBe("formatted");
  });

  test("shown for the page alone is not remembered", () => {
    const choice = box();
    choice.showIfOneOfThem("formatted");
    expect(choice.get()).toBe("formatted");
    expect(remembered.size).toBe(0);
    expect(box().get()).toBe("plain");
  });

  test("shows none but its own values", () => {
    const choice = box();
    for (const other of ["bold", "", undefined, null, 1, { toString: () => "formatted" }]) choice.showIfOneOfThem(other);
    expect(choice.get()).toBe("plain");
  });

  test("follows changes written in another window through localStorage storage events when opted in", () => {
    const hadWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const storageListeners: ((event: { key: string | null; storageArea: unknown }) => void)[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { addEventListener: (type: string, listener: (event: { key: string | null; storageArea: unknown }) => void) => type === "storage" && storageListeners.push(listener) },
    });
    try {
      const localOnly = box();
      const synced = storedChoice("box", ["plain", "formatted"], "plain", { followOtherWindows: true });
      let notifications = 0;
      const unsubscribe = synced.subscribe(() => notifications++);
      expect(synced.get()).toBe("plain");

      remembered.set("box", "formatted");
      // Unrelated key or another storageArea (such as sessionStorage) is ignored.
      storageListeners.forEach((listener) => listener({ key: "other-key", storageArea: localStorage }));
      storageListeners.forEach((listener) => listener({ key: "box", storageArea: {} }));
      expect(synced.get()).toBe("plain");
      expect(notifications).toBe(0);

      storageListeners.forEach((listener) => listener({ key: "box", storageArea: localStorage }));
      expect(synced.get()).toBe("formatted");
      expect(localOnly.get(), "choices without followOtherWindows stay unaffected").toBe("plain");
      expect(notifications).toBe(1);

      // A duplicate event with an unchanged stored value notifies nobody.
      storageListeners.forEach((listener) => listener({ key: "box", storageArea: localStorage }));
      expect(notifications).toBe(1);

      remembered.clear();
      storageListeners.forEach((listener) => listener({ key: null, storageArea: localStorage }));
      expect(synced.get()).toBe("plain");
      expect(notifications).toBe(2);

      unsubscribe();
    } finally {
      if (hadWindow) Object.defineProperty(globalThis, "window", hadWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});
