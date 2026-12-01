import { describe, expect, test } from "bun:test";
import { isFromAnotherSite, siteOf, strictImagePolicyFor } from "../web/external-images.ts";

const page = "https://mirador.example:4600";

describe("isFromAnotherSite", () => {
  test("an image on another site is, whatever form its address takes", () => {
    expect(isFromAnotherSite("https://images.invalid/a.png", page)).toBe(true);
    expect(isFromAnotherSite("http://images.invalid/a.png", page)).toBe(true);
    expect(isFromAnotherSite("//images.invalid/a.png", page)).toBe(true);
    expect(isFromAnotherSite("HTTPS://IMAGES.INVALID/a.png", page)).toBe(true);
  });

  test("the same host on another port or scheme is another site", () => {
    expect(isFromAnotherSite("https://mirador.example:4601/a.png", page)).toBe(true);
    expect(isFromAnotherSite("http://mirador.example:4600/a.png", page)).toBe(true);
  });

  test("the page's own images, and images carried in the reply itself, are not", () => {
    expect(isFromAnotherSite("/conversations/c1/images/i1.png", page)).toBe(false);
    expect(isFromAnotherSite("images/a.png", page)).toBe(false);
    expect(isFromAnotherSite("https://mirador.example:4600/a.png", page)).toBe(false);
    expect(isFromAnotherSite("data:image/png;base64,iVBORw0KGgo=", page)).toBe(false);
    expect(isFromAnotherSite("blob:https://mirador.example:4600/0b8f", page)).toBe(false);
    expect(isFromAnotherSite("", page)).toBe(false);
  });

  test("flags cross-site http(s) URLs inside opaque-origin invited-room frames where location.origin is 'null'", () => {
    expect(isFromAnotherSite("https://images.invalid/a.png", "null")).toBe(true);
    expect(isFromAnotherSite("/conversations/c1/images/i1.png", "null")).toBe(false);
    expect(isFromAnotherSite("data:image/png;base64,iVBORw0KGgo=", "null")).toBe(false);
  });
});

describe("siteOf", () => {
  test("names the host an image comes from", () => {
    expect(siteOf("https://img.shields.io/badge/build-passing-green", page)).toBe("img.shields.io");
    expect(siteOf("//images.invalid:8443/a.png", page)).toBe("images.invalid");
    expect(siteOf("https://img.shields.io/badge/build-passing-green", "null")).toBe("img.shields.io");
  });
});

describe("strictImagePolicyFor", () => {
  test("keeps 'self' alone on a normal page, and names the relay origin in an opaque-origin frame even when location.origin stays non-null as in WebKitGTK", () => {
    expect(strictImagePolicyFor("http://127.0.0.1:4600", "http://127.0.0.1:4600", "http://127.0.0.1:4600/")).toBe("img-src 'self' data: blob:");
    expect(strictImagePolicyFor("null", "null", "http://127.0.0.1:4620/key/#/r/room-1")).toBe("img-src 'self' http://127.0.0.1:4620 data: blob:");
    expect(strictImagePolicyFor("null", "http://127.0.0.1:4620", "http://127.0.0.1:4620/key/#/r/room-1")).toBe("img-src 'self' http://127.0.0.1:4620 data: blob:");
  });
});
