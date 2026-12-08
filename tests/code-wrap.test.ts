import { afterEach, beforeEach, describe, expect, test } from "bun:test";

const hadStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const hadDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
let remembered: Map<string, string>;
let root: { dataset: Record<string, string | undefined> };

beforeEach(() => {
  remembered = new Map();
  root = { dataset: {} };
  const localStorage = { getItem: (key: string) => remembered.get(key) ?? null, setItem: (key: string, value: string) => void remembered.set(key, value) };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: root } });
});
afterEach(() => {
  for (const [name, had] of [
    ["localStorage", hadStorage],
    ["document", hadDocument],
  ] as const) {
    if (had) Object.defineProperty(globalThis, name, had);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** A fresh copy of the module, so it reads what this test remembered. */
const freshCodeWrap = () => import(`../web/code-wrap.ts?fresh=${Math.random()}`) as Promise<typeof import("../web/code-wrap.ts")>;

describe("wrapping long lines in code blocks", () => {
  test("is off at first: the page's code blocks scroll sideways", async () => {
    const { applyCodeWrap } = await freshCodeWrap();
    applyCodeWrap();
    expect(root.dataset.codeWrap).toBe("scroll");
  });

  test("switched on, marks the page and is remembered for the next one", async () => {
    const { setCodeWrap } = await freshCodeWrap();
    setCodeWrap("wrap");
    expect(root.dataset.codeWrap).toBe("wrap");
    expect(remembered.get("mirador-code-wrap")).toBe("wrap");

    root.dataset = {};
    const { applyCodeWrap } = await freshCodeWrap();
    applyCodeWrap();
    expect(root.dataset.codeWrap).toBe("wrap");
  });

  test("a remembered value it doesn't know falls back to scrolling", async () => {
    remembered.set("mirador-code-wrap", "sometimes");
    const { applyCodeWrap } = await freshCodeWrap();
    applyCodeWrap();
    expect(root.dataset.codeWrap).toBe("scroll");
  });
});
