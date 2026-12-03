import { describe, expect, test } from "bun:test";
import {
  browserPairingNumber,
  isNonce,
  isReaderKey,
  isShareKey,
  keptCommitment,
  newChallenge,
  newReaderKey,
  originBinding,
  readerKeyText,
  readerName,
  readerSigned,
  readerStatement,
  shareKeyInFragment,
  shareLink,
  signReaderStatement,
} from "../shared/browser-readers.ts";
import { commitmentTo, newNonce } from "../shared/join-requests.ts";

const SHARE_KEY = "A".repeat(42) + "Q";

describe("a browser's key", () => {
  test("signs a statement only that key's text verifies", async () => {
    const [ours, theirs] = [await newReaderKey(), await newReaderKey()];
    const statement = readerStatement(SHARE_KEY, originBinding("https://mirador.example"), newChallenge());
    const signature = await signReaderStatement(ours.privateKey, statement);
    const [ourKey, theirKey] = [await readerKeyText(ours.publicKey), await readerKeyText(theirs.publicKey)];
    expect(isReaderKey(ourKey)).toBe(true);
    expect(await readerSigned(ourKey, statement, signature)).toBe(true);
    expect(await readerSigned(theirKey, statement, signature)).toBe(false);
    expect(await readerSigned(ourKey, statement.replace("mirador.example", "elsewhere.example"), signature)).toBe(false);
  });

  test("is never readable by the page that made it", async () => {
    expect((await newReaderKey()).privateKey.extractable).toBe(false);
  });

  test("a signature that is not one is refused, not thrown at", async () => {
    const key = await readerKeyText((await newReaderKey()).publicKey);
    expect(await readerSigned(key, "statement", "not a signature")).toBe(false);
    expect(await readerSigned("not a key", "statement", "A".repeat(86))).toBe(false);
  });
});

describe("the pairing number", () => {
  test("is six digits that both sides work out alike, and another browser's key gives another", async () => {
    const [readerNonce, hostNonce] = [newNonce(), newNonce()];
    const key = await readerKeyText((await newReaderKey()).publicKey);
    const other = await readerKeyText((await newReaderKey()).publicKey);
    const number = await browserPairingNumber(SHARE_KEY, key, readerNonce, hostNonce);
    expect(number).toMatch(/^\d{6}$/);
    expect(await browserPairingNumber(SHARE_KEY, key, readerNonce, hostNonce)).toBe(number);
    expect(await browserPairingNumber(SHARE_KEY, other, readerNonce, hostNonce)).not.toBe(number);
  });

  test("comes from the nonce the browser committed to and no other", async () => {
    const nonce = newNonce();
    const commitment = await commitmentTo(nonce);
    expect(await keptCommitment(commitment, nonce)).toBe(true);
    expect(await keptCommitment(commitment, newNonce())).toBe(false);
    expect(await keptCommitment(commitment, `${nonce}\n`)).toBe(false);
  });
});

describe("texts a browser sends", () => {
  test("are taken only in their one exact form", () => {
    expect(isNonce(newNonce())).toBe(true);
    expect(isNonce(`${newNonce()}=`)).toBe(false);
    expect(isNonce(`${"A".repeat(42)}B`)).toBe(false);
    expect(isShareKey(SHARE_KEY)).toBe(true);
    expect(isShareKey(SHARE_KEY.replace(/Q$/, "R"))).toBe(false);
    expect(isShareKey(`${SHARE_KEY}\n`)).toBe(false);
  });

  test("a reader's name is one short line, or none", () => {
    expect([readerName("  Anna \n Smith "), readerName("x".repeat(80))?.length, readerName(" \n "), readerName(42)]).toEqual(["Anna Smith", 60, null, null]);
  });
});

describe("a share's link", () => {
  test("names the share in its fragment, which the page reads back", () => {
    const link = shareLink("https://mirador.example", SHARE_KEY);
    expect(link).toBe(`https://mirador.example/share/#k=${SHARE_KEY}`);
    expect(shareKeyInFragment(new URL(link).hash)).toBe(SHARE_KEY);
    expect(shareKeyInFragment("#k=nonsense")).toBeNull();
  });
});

describe("a share's own key", () => {
  test("is one a browser link names, and each share has another", async () => {
    const { newShareKey } = await import("../host/share-keys.ts");
    const [one, other] = [newShareKey(), newShareKey()];
    expect(isShareKey(one.publicKey)).toBe(true);
    expect(one.publicKey).not.toBe(other.publicKey);
  });
});
