import { describe, expect, test } from "bun:test";
import {
  applySkinTone,
  customEmojiNameInToken,
  emojiShortcodeAt,
  isSingleUnicodeEmoji,
  normalizeReactionEmoji,
  searchEmojis,
  splitCustomEmojiTokens,
  standardEmojiForShortcode,
  withEmojiShortcode,
} from "../shared/emojis.ts";
import { cleanRoomEmojiName, isRoomEmojiId, isRoomEmojiName, type RoomCustomEmoji } from "../shared/room-emojis.ts";

describe("shared emoji helpers", () => {
  test("resolves standard shortcodes and aliases", () => {
    expect(standardEmojiForShortcode("thumbsup")).toBe("👍");
    expect(standardEmojiForShortcode(":+1:")).toBe("👍");
    expect(standardEmojiForShortcode(":ROCKET:")).toBe("🚀");
    expect(standardEmojiForShortcode("nonexistent_code")).toBeNull();
  });

  test("applies Fitzpatrick skin tones properly including variation selectors and ZWJ sequences", () => {
    expect(applySkinTone("👍", "", true)).toBe("👍");
    expect(applySkinTone("👍", "\u{1F3FD}", true)).toBe("👍🏽");
    expect(applySkinTone("✌️", "\u{1F3FB}", true)).toBe("✌🏻");
    expect(applySkinTone("🧑‍💻", "\u{1F3FE}", true)).toBe("🧑🏾‍💻");
    expect(applySkinTone("🚀", "\u{1F3FD}")).toBe("🚀");
  });

  test("detects and replaces :shortcode at caret without colliding with URLs or single colons", () => {
    expect(emojiShortcodeAt("hello :r", 8)).toBeNull();
    expect(emojiShortcodeAt("https://example.com", 19)).toBeNull();
    expect(emojiShortcodeAt("shipping :roc", 13)).toEqual({ start: 9, query: "roc" });
    expect(emojiShortcodeAt("(:+1", 4)).toEqual({ start: 1, query: "+1" });

    expect(withEmojiShortcode("shipping :roc", 13, "🚀")).toEqual({ text: "shipping 🚀 ", caret: 12 });
    expect(withEmojiShortcode("shipping :roc:!", 13, "🚀")).toEqual({ text: "shipping 🚀!", caret: 11 });
    expect(withEmojiShortcode("check :par", 10, ":partyparrot:")).toEqual({ text: "check :partyparrot: ", caret: 20 });
  });

  test("ranks custom room emojis and standard emojis in search", () => {
    const custom: RoomCustomEmoji[] = [{ id: "11111111-1111-1111-1111-111111111111.gif", name: "party_parrot", createdAt: 1 }];
    const results = searchEmojis("party", { customEmojis: custom });
    expect(results[0]).toEqual({ kind: "custom", emoji: custom[0]!, token: ":party_parrot:" });
    expect(results.some((match) => match.kind === "standard" && match.item.name === "tada")).toBe(true);

    const rocket = searchEmojis("rocket");
    expect(rocket[0]?.kind === "standard" && rocket[0].glyph).toBe("🚀");
  });

  test("validates single Unicode emojis and normalizes reactions", () => {
    expect(isSingleUnicodeEmoji("👍")).toBe(true);
    expect(isSingleUnicodeEmoji("👍🏽")).toBe(true);
    expect(isSingleUnicodeEmoji("🧑‍💻")).toBe(true);
    expect(isSingleUnicodeEmoji("🇭🇺")).toBe(true);
    expect(isSingleUnicodeEmoji("1️⃣")).toBe(true);
    expect(isSingleUnicodeEmoji("👍👍")).toBe(false);
    expect(isSingleUnicodeEmoji("hello")).toBe(false);
    expect(isSingleUnicodeEmoji("")).toBe(false);

    const customNames = new Set(["party_parrot"]);
    expect(normalizeReactionEmoji("🎉", customNames)).toBe("🎉");
    expect(normalizeReactionEmoji(":rocket:", customNames)).toBe("🚀");
    expect(normalizeReactionEmoji("+1", customNames)).toBe("👍");
    expect(normalizeReactionEmoji(":party_parrot:", customNames)).toBe(":party_parrot:");
    expect(normalizeReactionEmoji(":unknown_custom:", customNames)).toBeNull();
    expect(normalizeReactionEmoji("not an emoji", customNames)).toBeNull();
  });

  test("splits custom emoji tokens while preserving surrounding text and unknown :words:", () => {
    const parrot: RoomCustomEmoji = { id: "11111111-1111-1111-1111-111111111111.gif", name: "party_parrot", createdAt: 1 };
    const map = new Map([[parrot.name, parrot]]);
    expect(splitCustomEmojiTokens("Ship it :party_parrot: and :unknown: now!", map)).toEqual([
      { kind: "text", text: "Ship it " },
      { kind: "emoji", emoji: parrot },
      { kind: "text", text: " and :unknown: now!" },
    ]);
    expect(customEmojiNameInToken(":party_parrot:")).toBe("party_parrot");
    expect(customEmojiNameInToken("party_parrot")).toBeNull();
  });

  test("cleans and validates custom room emoji names and ids", () => {
    expect(cleanRoomEmojiName("Party Parrot.gif")).toBe("party_parrot");
    expect(cleanRoomEmojiName(":My-Emoji!!:.png")).toBe("my-emoji");
    expect(cleanRoomEmojiName("___")).toBe("");
    expect(isRoomEmojiName("party_parrot-2")).toBe(true);
    expect(isRoomEmojiName("-leading-dash")).toBe(false);
    expect(isRoomEmojiId("11111111-1111-1111-1111-111111111111.png")).toBe(true);
    expect(isRoomEmojiId("../escape.png")).toBe(false);
  });
});
