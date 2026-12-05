import { beforeEach, describe, expect, test } from "bun:test";
import { BrowserReaders, type ReaderAdmitted, type ReaderConnection } from "../host/browser-readers.ts";
import {
  browserPairingNumber,
  dtlsBinding,
  linkSecretProof,
  newLinkSecret,
  newReaderKey,
  originBinding,
  PAIRING_WAITS_MS,
  readerKeyText,
  readerStatement,
  shareLink,
  shareLinkInFragment,
  signReaderStatement,
  type HostSaysToReader,
} from "../shared/browser-readers.ts";
import { commitmentTo, newNonce } from "../shared/join-requests.ts";

const SHARE_KEY = "A".repeat(42) + "Q";
const ROOM = "room-1";
const ORIGIN = "https://mirador.example";

class Browser implements ReaderConnection {
  heard: HostSaysToReader[] = [];
  closed = false;
  binding = originBinding(ORIGIN);
  shareKey?: string;
  private nonce = newNonce();
  private keys!: CryptoKeyPair;
  key = "";

  constructor(
    private readonly readers: BrowserReaders,
    public fromAddress = "203.0.113.7",
  ) {}

  send(message: HostSaysToReader) {
    this.heard.push(message);
  }

  close() {
    this.closed = true;
  }

  async withKey(keys?: CryptoKeyPair) {
    this.keys = keys ?? (await newReaderKey());
    this.key = await readerKeyText(this.keys.publicKey);
    return this;
  }

  last() {
    return this.heard.at(-1);
  }

  async say(message: object) {
    await this.readers.said(this, JSON.stringify(message));
  }

  /** Names the share, then signs the challenge for `binding`, optionally proving `linkSecret`. */
  async signIn(binding = this.binding, linkSecret?: string) {
    this.readers.opened(this);
    await this.say({ reader: { share: SHARE_KEY, key: this.key } });
    const heard = this.last();
    if (!heard || !("challenge" in heard)) return;
    const signature = await signReaderStatement(this.keys.privateKey, readerStatement(SHARE_KEY, binding, heard.challenge));
    const linkProof = linkSecret ? await linkSecretProof(SHARE_KEY, binding, heard.challenge, linkSecret) : undefined;
    await this.say({ signature, ...(linkProof && { linkProof }) });
  }

  /** Names the share and resolves to the challenge it is given, so the share can change before the browser answers. */
  async nameTheShare() {
    this.readers.opened(this);
    await this.say({ reader: { share: SHARE_KEY, key: this.key } });
    const heard = this.last();
    return heard && "challenge" in heard ? heard.challenge : "";
  }

  /** Answers the challenge, proving `linkSecret`; what it says is in flight until the promise settles. */
  async answer(challenge: string, linkSecret: string) {
    const signature = await signReaderStatement(this.keys.privateKey, readerStatement(SHARE_KEY, this.binding, challenge));
    const linkProof = await linkSecretProof(SHARE_KEY, this.binding, challenge, linkSecret);
    return this.say({ signature, linkProof });
  }

  /** Asks to pair, and resolves to the number it shows. */
  async pair(name = "Anna") {
    await this.say({ pair: { name, commitment: await commitmentTo(this.nonce) } });
    const heard = this.last();
    if (!heard || !("hostNonce" in heard)) return null;
    await this.say({ nonce: this.nonce });
    return browserPairingNumber(SHARE_KEY, this.key, this.nonce, heard.hostNonce);
  }
}

describe("a browser reading a share", () => {
  let now: number;
  let shareLive: boolean;
  let becameARoom: boolean;
  let linkSecret: string | null;
  /** The owner rotates the link the moment the host next reads it, as while the host checks a browser's proof. */
  let rotatesOnceRead: boolean;
  let readers: BrowserReaders;
  const known = new Map<string, ReaderAdmitted>();
  const reading: { connection: ReaderConnection; admitted: ReaderAdmitted }[] = [];
  let waitingChanges: number;
  const admittedNames: string[] = [];

  beforeEach(() => {
    admittedNames.length = 0;
    now = 1_000_000;
    shareLive = true;
    becameARoom = false;
    linkSecret = null;
    rotatesOnceRead = false;
    known.clear();
    reading.length = 0;
    waitingChanges = 0;
    readers = new BrowserReaders({
      shareWithKey: (key) => {
        if (!shareLive || key !== SHARE_KEY) return undefined;
        const share = { roomId: ROOM, name: "Plan", pairs: !becameARoom, linkSecret };
        if (rotatesOnceRead) [linkSecret, rotatesOnceRead] = [newLinkSecret(), false];
        return share;
      },
      readerWithKey: (roomId, key) => known.get(`${roomId} ${key}`),
      goesBy: (roomId, name) => (roomId === ROOM && name === "Ann" ? "Ann 2" : name),
      admit: (roomId, key, name) => {
        admittedNames.push(name);
        const admitted = { roomId, personId: `person-${known.size}`, deviceId: `device-${known.size}` };
        known.set(`${roomId} ${key}`, admitted);
        return admitted;
      },
      admitByLink: (roomId) => ({ roomId, personId: `link-reader:${roomId}`, deviceId: null }),
      reading: (connection, admitted) => reading.push({ connection, admitted }),
      waitingChanged: () => waitingChanges++,
      now: () => now,
    });
  });

  test("reads at once when its key reads the share already", async () => {
    const browser = await new Browser(readers).withKey();
    known.set(`${ROOM} ${browser.key}`, { roomId: ROOM, personId: "p", deviceId: "d" });
    await browser.signIn();
    expect(browser.last()).toEqual({ reading: true });
    expect(reading).toEqual([{ connection: browser, admitted: { roomId: ROOM, personId: "p", deviceId: "d" } }]);
  });

  test("reads on in the room a share became when let in before, and a browser new to it is turned away without pairing", async () => {
    const before = await new Browser(readers).withKey();
    known.set(`${ROOM} ${before.key}`, { roomId: ROOM, personId: "p", deviceId: "d" });
    becameARoom = true;
    await before.signIn();
    expect(before.last()).toEqual({ reading: true });
    const newcomer = await new Browser(readers).withKey();
    await newcomer.signIn();
    expect(newcomer.last()).toEqual({ refused: "no-share" });
    expect(readers.waiting()).toEqual([]);
  });

  test("pairs by the number it shows, which the owner types, and then reads as a person of its own", async () => {
    const browser = await new Browser(readers).withKey();
    await browser.signIn();
    expect(browser.last()).toEqual({ pair: true });
    const number = await browser.pair("  Anna  ");
    expect(browser.last()).toEqual({ waiting: true });
    const [waiting] = readers.waiting();
    expect(waiting).toMatchObject({ roomId: ROOM, name: "Anna", fromAddress: "203.0.113.7", expiresAt: now + PAIRING_WAITS_MS });
    expect(readers.letIn(waiting.id, `${number!.slice(0, 3)} ${number!.slice(3)}`)).toBe(true);
    expect(browser.last()).toEqual({ reading: true });
    expect(reading.map(({ admitted }) => admitted.personId)).toEqual(["person-0"]);
    expect(readers.waiting()).toEqual([]);
  });

  test("the owner sees a waiting browser by the name it would go by, and it is let in by the name it gave, named anew then", async () => {
    const browser = await new Browser(readers).withKey();
    await browser.signIn();
    const number = await browser.pair("Ann");
    const [waiting] = readers.waiting();
    expect(waiting.name).toBe("Ann 2");
    readers.letIn(waiting.id, number!);
    expect(admittedNames).toEqual(["Ann"]);
  });

  test("a wrong number turns the browser away", async () => {
    const browser = await new Browser(readers).withKey();
    await browser.signIn();
    const number = await browser.pair();
    const wrong = String((Number(number) + 1) % 1_000_000).padStart(6, "0");
    expect(readers.letIn(readers.waiting()[0].id, wrong)).toBe(false);
    expect([browser.last(), browser.closed, reading.length, known.size]).toEqual([{ refused: "denied" }, true, 0, 0]);
  });

  test("a signature made for another origin, or by another key, is refused", async () => {
    const elsewhere = await new Browser(readers).withKey();
    await elsewhere.signIn(originBinding("https://evil.example"));
    expect(elsewhere.last()).toEqual({ refused: "unreadable" });
    const borrowed = await new Browser(readers).withKey();
    borrowed.key = (await new Browser(readers).withKey()).key;
    await borrowed.signIn();
    expect([borrowed.last(), borrowed.closed]).toEqual([{ refused: "unreadable" }, true]);
  });

  test("a browser that came peer to peer for one share reads only that one", async () => {
    const browser = await new Browser(readers).withKey();
    browser.binding = dtlsBinding("AB:CD", "EF:01");
    browser.shareKey = "B".repeat(42) + "Q";
    await browser.signIn();
    expect(browser.last()).toEqual({ refused: "no-share" });
    const offeredThisOne = await new Browser(readers).withKey();
    offeredThisOne.binding = dtlsBinding("AB:CD", "EF:01");
    offeredThisOne.shareKey = SHARE_KEY;
    await offeredThisOne.signIn();
    expect(offeredThisOne.last()).toEqual({ pair: true });
  });

  test("a share that stopped, or never was, reads nothing", async () => {
    shareLive = false;
    const browser = await new Browser(readers).withKey();
    await browser.signIn();
    expect(browser.last()).toEqual({ refused: "no-share" });
  });

  test("a nonce other than the one committed to is refused", async () => {
    const browser = await new Browser(readers).withKey();
    await browser.signIn();
    await browser.say({ pair: { name: "Anna", commitment: await commitmentTo(newNonce()) } });
    await browser.say({ nonce: newNonce() });
    expect(browser.last()).toEqual({ refused: "unreadable" });
  });

  test("a sender's newer request takes the place of its older one, and a share takes five waiting at most", async () => {
    const first = await new Browser(readers).withKey();
    await first.signIn();
    await first.pair();
    const again = await new Browser(readers).withKey();
    await again.signIn();
    await again.pair();
    expect(first.last()).toEqual({ refused: "denied" });
    for (const each of [2, 3, 4, 5]) {
      const other = await new Browser(readers, `198.51.100.${each}`).withKey();
      await other.signIn();
      await other.pair();
    }
    const sixth = await new Browser(readers, "198.51.100.9").withKey();
    await sixth.signIn();
    await sixth.pair();
    expect([readers.waiting().length, sixth.last()]).toEqual([5, { refused: "busy" }]);
  });

  test("one sender asks to pair only so often", async () => {
    const tries = [];
    for (let each = 0; each < 11; each++) {
      const browser = await new Browser(readers).withKey();
      await browser.signIn();
      await browser.pair();
      tries.push(browser.last());
    }
    expect(tries.at(-1)).toEqual({ refused: "busy" });
  });

  test("a browser that waited too long is told so, and one whose share ends is told that", async () => {
    const late = await new Browser(readers).withKey();
    await late.signIn();
    await late.pair();
    now += PAIRING_WAITS_MS;
    readers.expire();
    expect(late.last()).toEqual({ refused: "expired" });
    const waiting = await new Browser(readers).withKey();
    await waiting.signIn();
    await waiting.pair();
    const signing = await new Browser(readers, "198.51.100.2").withKey();
    readers.opened(signing);
    await signing.say({ reader: { share: SHARE_KEY, key: signing.key } });
    readers.shareEnded(ROOM);
    expect([waiting.last(), signing.last(), readers.waiting()]).toEqual([{ refused: "no-share" }, { refused: "no-share" }, []]);
  });

  test("anything said out of turn, or not as expected, is refused", async () => {
    const browser = await new Browser(readers).withKey();
    readers.opened(browser);
    await browser.say({ nonce: newNonce() });
    expect(browser.last()).toEqual({ refused: "unreadable" });
    const garbled = await new Browser(readers).withKey();
    readers.opened(garbled);
    await readers.said(garbled, "{not json");
    expect(garbled.last()).toEqual({ refused: "unreadable" });
  });

  test("a browser that closes while waiting waits no more", async () => {
    const browser = await new Browser(readers).withKey();
    await browser.signIn();
    await browser.pair();
    const changesBefore = waitingChanges;
    readers.closed(browser);
    expect([readers.waiting(), waitingChanges]).toEqual([[], changesBefore + 1]);
  });

  test("a browser proving the share's secret link reads immediately without pairing, while a wrong secret or converted room refuses it", async () => {
    const secret = newLinkSecret();
    linkSecret = secret;
    expect(shareLinkInFragment(new URL(shareLink(ORIGIN, SHARE_KEY, secret)).hash)).toEqual({ shareKey: SHARE_KEY, linkSecret: secret });
    expect(shareLinkInFragment(new URL(shareLink(ORIGIN, SHARE_KEY)).hash)).toEqual({ shareKey: SHARE_KEY, linkSecret: null });

    const allowed = await new Browser(readers).withKey();
    await allowed.signIn(allowed.binding, secret);
    expect(allowed.last()).toEqual({ reading: true });
    expect(reading).toEqual([{ connection: allowed, admitted: { roomId: ROOM, personId: `link-reader:${ROOM}`, deviceId: null } }]);
    expect(readers.waiting()).toEqual([]);

    const wrong = await new Browser(readers).withKey();
    await wrong.signIn(wrong.binding, newLinkSecret());
    expect(wrong.last()).toEqual({ pair: true });

    const missing = await new Browser(readers).withKey();
    await missing.signIn();
    expect(missing.last()).toEqual({ pair: true });

    becameARoom = true;
    const afterConversion = await new Browser(readers).withKey();
    await afterConversion.signIn(afterConversion.binding, secret);
    expect(afterConversion.last()).toEqual({ refused: "no-share" });
  });

  test.each([
    ["turned off", () => null],
    ["rotated", () => newLinkSecret()],
  ])("a browser that began with the open link before it was %s pairs, and doesn't read by the old link", async (_, linkAfter) => {
    const oldSecret = newLinkSecret();
    linkSecret = oldSecret;
    const browser = await new Browser(readers).withKey();
    const challenge = await browser.nameTheShare();
    linkSecret = linkAfter();
    await browser.answer(challenge, oldSecret);
    expect([browser.last(), reading]).toEqual([{ pair: true }, []]);
  });

  test("a browser whose open link is rotated while the host checks its proof pairs, and doesn't read by the old link", async () => {
    const oldSecret = newLinkSecret();
    linkSecret = oldSecret;
    const browser = await new Browser(readers).withKey();
    const challenge = await browser.nameTheShare();
    rotatesOnceRead = true;
    await browser.answer(challenge, oldSecret);
    expect([browser.last(), reading]).toEqual([{ pair: true }, []]);
  });
});
