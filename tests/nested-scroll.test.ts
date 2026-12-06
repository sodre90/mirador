import { describe, expect, test } from "bun:test";
import { applyNestedScroll, isWebKitEngine } from "../web/nested-scroll.ts";

describe("isWebKitEngine", () => {
  test("matches macOS WKWebView, Safari, iOS WebKit, and Linux WebKitGTK", () => {
    expect(isWebKitEngine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)")).toBe(true);
    expect(isWebKitEngine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15")).toBe(true);
    expect(isWebKitEngine("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")).toBe(true);
    expect(isWebKitEngine("Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1")).toBe(true);
  });

  test("excludes Chromium, Edge, Opera, Firefox, and Android", () => {
    expect(isWebKitEngine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36")).toBe(false);
    expect(isWebKitEngine("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0")).toBe(false);
    expect(isWebKitEngine("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/135.0.0.0 Safari/537.36")).toBe(false);
    expect(isWebKitEngine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 OPR/119.0.0.0")).toBe(false);
    expect(isWebKitEngine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0")).toBe(false);
    expect(isWebKitEngine("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36")).toBe(false);
  });
});

describe("applyNestedScroll", () => {
  test("marks the root element for WebKit and leaves other engines unmarked", () => {
    const webkitRoot = { dataset: {} as DOMStringMap };
    applyNestedScroll("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)", webkitRoot);
    expect(webkitRoot.dataset.nestedScroll).toBe("on-hover");

    const chromeRoot = { dataset: {} as DOMStringMap };
    applyNestedScroll("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36", chromeRoot);
    expect(chromeRoot.dataset.nestedScroll).toBeUndefined();
  });
});
