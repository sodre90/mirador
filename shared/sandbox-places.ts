/**
 * The places a sandbox's owner lets it reach besides what its network does, one a line as the owner writes them: a name
 * (`github.com`), every name under one (`*.npmjs.org`), an address (`192.168.1.10`, `fd00::1`) or a range of them
 * (`10.0.0.0/8`), each on any port or on one (`nas.lan:5432`, `[fd00::1]:8080`).
 */

/** The most places a sandbox keeps, and the longest a line naming one may be. */
export const ALSO_REACHES_MOST = 200;
const PLACE_LONGEST = 300;

export type AddressFamily = "ipv4" | "ipv6";

/** An IP address as a number, and its kind. */
export interface IpAddress {
  family: AddressFamily;
  value: bigint;
}

/** The addresses that share their first `prefix` bits with `first`. */
export interface AddressRange extends IpAddress {
  prefix: number;
}

export type PlaceNamed = { kind: "name"; name: string } | { kind: "names-under"; name: string } | { kind: "addresses"; range: AddressRange };

/** A place the owner lets a sandbox reach, on any port where `port` is null. */
export type PlaceAllowed = PlaceNamed & { port: number | null };

const BITS: Record<AddressFamily, number> = { ipv4: 32, ipv6: 128 };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const OCTET = /^(?:0|[1-9]\d{0,2})$/;

function ipv4Value(text: string): bigint | null {
  const octets = IPV4.exec(text)?.slice(1);
  if (!octets?.every((octet) => OCTET.test(octet) && Number(octet) <= 255)) return null;
  return octets.reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);
}

/** An IPv6 address as URLs write it, which leaves no zone, nor IPv4 written within, but hexadecimal groups alone. */
function canonicalIpv6(text: string): string | null {
  if (!/^[0-9a-f:.]+$/i.test(text)) return null;
  try {
    return new URL(`http://[${text}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

function ipv6Value(text: string): bigint | null {
  const canonical = canonicalIpv6(text);
  if (canonical === null) return null;
  const [head = "", tail] = canonical.split("::");
  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const [before, after] = [groupsOf(head), tail === undefined ? [] : groupsOf(tail)];
  const zeros = tail === undefined ? [] : Array<string>(8 - before.length - after.length).fill("0");
  return [...before, ...zeros, ...after].reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

/** The address an IP address written either way stands for; null where it is none. */
export function ipAddressOf(text: string): IpAddress | null {
  const ipv4 = ipv4Value(text);
  if (ipv4 !== null) return { family: "ipv4", value: ipv4 };
  const ipv6 = text.includes(":") ? ipv6Value(text) : null;
  return ipv6 === null ? null : { family: "ipv6", value: ipv6 };
}

const hostBits = ({ family, prefix }: Pick<AddressRange, "family" | "prefix">) => BigInt(BITS[family] - prefix);

export const isInRange = (range: AddressRange, address: IpAddress) => range.family === address.family && address.value >> hostBits(range) === range.value >> hostBits(range);

const containsRange = (outer: AddressRange, inner: AddressRange) => outer.prefix <= inner.prefix && isInRange(outer, inner);

/** An address and how many of its first bits a range of addresses shares with it. */
export type Subnet = [address: string, prefix: number];

/** No network, this computer's own loopback, its links (a cloud server's metadata among them), groups, and what is kept for later. */
export const NOWHERE_IPV4: Subnet[] = [
  ["0.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

export const INTERNET_IPV6: Subnet = ["2000::", 3];
export const NETWORKS_OF_ONES_OWN_IPV6: Subnet = ["fc00::", 7];

/** Within the internet's range: protocols, tunnels that hold an IPv4 address, and examples. */
export const NOWHERE_IPV6: Subnet[] = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
];

const rangeOf = ([address, prefix]: Subnet): AddressRange => ({ ...ipAddressOf(address)!, prefix });

const NEVER_REACHED = [...NOWHERE_IPV4, ...NOWHERE_IPV6].map(rangeOf);
const IPV6_EVER_REACHED = [INTERNET_IPV6, NETWORKS_OF_ONES_OWN_IPV6].map(rangeOf);

const overlaps = (a: AddressRange, b: AddressRange) => containsRange(a, b) || containsRange(b, a);

/** Whether no address of the range is one a sandbox is ever let reach, whatever its owner lists: IPv6 outside the internet and networks of one's own among them. */
export const isNeverReached = (range: AddressRange) =>
  NEVER_REACHED.some((never) => containsRange(never, range)) || (range.family === "ipv6" && !IPV6_EVER_REACHED.some((reached) => overlaps(reached, range)));

const LABEL = String.raw`[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?`;
const NAME = new RegExp(String.raw`^(?=.{1,253}$)${LABEL}(?:\.${LABEL})*$`);

/** A name as a proxy is asked for it and as a place names it: in lower case, without the dot that may end it. */
export const plainName = (name: string) => name.toLowerCase().replace(/\.$/, "");

/** A name of a place, in lower case and with its international letters as DNS spells them; null where it is none. */
function nameOf(text: string): string | null {
  if (text === "" || /[^\p{L}\p{N}._-]/u.test(text)) return null;
  try {
    const name = plainName(new URL(`http://${text}/`).hostname);
    return NAME.test(name) && !/^\d+$/.test(name.split(".").at(-1)!) ? name : null;
  } catch {
    return null;
  }
}

const PORT = /^[1-9]\d{0,4}$/;

/** The place and its port as written: `[address]:port`, `name:port`, or either alone, an IPv6 address without brackets too. */
function splitPort(written: string): { place: string; port: number | null } | null {
  const bracketed = /^\[([^\]]+)\](?::(.*))?$/.exec(written);
  const [place, port] = bracketed ? [bracketed[1]!, bracketed[2]] : written.split(":").length === 2 ? written.split(":") : [written, undefined];
  if (port === undefined) return { place: place!, port: null };
  return PORT.test(port) && Number(port) <= 65_535 ? { place: place!, port: Number(port) } : null;
}

function rangeWritten(written: string): AddressRange | null {
  const [address = "", prefix, ...more] = written.split("/");
  const parsed = ipAddressOf(address);
  if (!parsed || more.length > 0) return null;
  if (prefix === undefined) return { ...parsed, prefix: BITS[parsed.family] };
  if (!/^\d{1,3}$/.test(prefix) || Number(prefix) > BITS[parsed.family]) return null;
  const shift = hostBits({ family: parsed.family, prefix: Number(prefix) });
  return { family: parsed.family, value: (parsed.value >> shift) << shift, prefix: Number(prefix) };
}

function placeNamedBy(written: string): PlaceNamed | null {
  const range = rangeWritten(written);
  if (range) return { kind: "addresses", range };
  if (written.startsWith("*.")) {
    const name = nameOf(written.slice(2));
    return name === null ? null : { kind: "names-under", name };
  }
  const name = nameOf(written);
  return name === null ? null : { kind: "name", name };
}

/** The place a line names; null where it names none. */
export function placeAllowedIn(line: string): PlaceAllowed | null {
  const written = line.trim();
  if (written === "" || written.length > PLACE_LONGEST) return null;
  const split = splitPort(written);
  const place = split && placeNamedBy(split.place);
  return place && { ...place, port: split!.port };
}

function addressText({ family, value }: IpAddress) {
  if (family === "ipv4") return [24n, 16n, 8n, 0n].map((shift) => (value >> shift) & 255n).join(".");
  const groups = [112n, 96n, 80n, 64n, 48n, 32n, 16n, 0n].map((shift) => ((value >> shift) & 0xffffn).toString(16));
  return canonicalIpv6(groups.join(":"))!;
}

/** A place written as it is kept: names in lower case and as DNS spells them, addresses as URLs write them. */
export function placeText({ port, ...place }: PlaceAllowed): string {
  const where =
    place.kind === "name"
      ? place.name
      : place.kind === "names-under"
        ? `*.${place.name}`
        : `${addressText(place.range)}${place.range.prefix === BITS[place.range.family] ? "" : `/${place.range.prefix}`}`;
  const bracketed = place.kind === "addresses" && place.range.family === "ipv6" && port !== null ? `[${where}]` : where;
  return port === null ? bracketed : `${bracketed}:${port}`;
}

const isNeverNamed = (place: PlaceNamed) => (place.kind === "addresses" ? isNeverReached(place.range) : place.name === "localhost" || place.name.endsWith(".localhost"));

/** The places a sandbox also reaches as stored or sent: those that name one, as they are kept, once each, the most it keeps. */
export function alsoReachesIn(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const places = value.flatMap((line) => {
    const place = typeof line === "string" ? placeAllowedIn(line) : null;
    return place && !isNeverNamed(place) ? [placeText(place)] : [];
  });
  return [...new Set(places)].slice(0, ALSO_REACHES_MOST);
}

export const placesAllowedOf = (alsoReaches: string[]): PlaceAllowed[] => alsoReaches.flatMap((line) => placeAllowedIn(line) ?? []);

/** Why a line gives no place a sandbox reaches: it names none, one it never may, or one past the most it keeps. */
export type PlaceLineProblem = "not-a-place" | "never-reached" | "past-the-most";

export interface PlaceProblem {
  line: number;
  written: string;
  problem: PlaceLineProblem;
}

/** The places as the owner writes them, one a line, blank lines aside: those kept, and the lines that give none. */
export function alsoReachesTextIn(text: string): { alsoReaches: string[]; problems: PlaceProblem[] } {
  const read = text
    .split("\n")
    .map((written, at) => ({ line: at + 1, written: written.trim(), place: placeAllowedIn(written) }))
    .filter(({ written }) => written !== "");
  const kept = [...new Set(read.flatMap(({ place }) => (place && !isNeverNamed(place) ? [placeText(place)] : [])))];
  const keptHere = new Set(kept.slice(0, ALSO_REACHES_MOST));
  const problemOf = ({ place }: (typeof read)[number]): PlaceLineProblem | null =>
    place === null ? "not-a-place" : isNeverNamed(place) ? "never-reached" : keptHere.has(placeText(place)) ? null : "past-the-most";
  return {
    alsoReaches: [...keptHere],
    problems: read.flatMap((each) => {
      const problem = problemOf(each);
      return problem === null ? [] : [{ line: each.line, written: each.written, problem }];
    }),
  };
}

export const alsoReachesText = (alsoReaches: string[]) => alsoReaches.join("\n");

const portMatches = (place: PlaceAllowed, port: number) => place.port === null || place.port === port;

/** Whether the owner listed the name asked for, or a name it is under, at the port asked for. */
export function isNameListed(places: PlaceAllowed[], asked: string, port: number) {
  const name = plainName(asked);
  return places.some((place) => portMatches(place, port) && (place.kind === "name" ? place.name === name : place.kind === "names-under" && name.endsWith(`.${place.name}`)));
}

/** Whether the owner listed an address or range the address is in, at the port asked for. */
export function isAddressListed(places: PlaceAllowed[], address: string, port: number) {
  const parsed = ipAddressOf(address);
  return parsed !== null && places.some((place) => portMatches(place, port) && place.kind === "addresses" && isInRange(place.range, parsed));
}
