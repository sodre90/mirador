import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fullImageName, isSandboxKind, type SandboxKind } from "../../shared/sandbox.ts";

type PulledRecord = Partial<Record<SandboxKind, string[]>>;

/** Podman's light VMs and its containers run on the images of one store. */
const storeOf = (kind: SandboxKind): SandboxKind => (kind === "podman-krun" ? "podman" : kind);

/**
 * The images Mirador pulled onto this computer for sandboxes where they weren't here before, by full name, for each kind
 * of runtime: the ones it may offer to remove, as nobody else's. Kept in a file of the data folder, written as it changes;
 * one it can't read is an empty record, so nothing is offered that may be another's.
 */
export class PulledImages {
  private readonly file: string;
  private pulled: PulledRecord;

  constructor(private readonly dataDir: string) {
    this.file = join(dataDir, "sandbox-images-pulled.json");
    this.pulled = recordIn(this.file);
  }

  of(kind: SandboxKind): string[] {
    return this.pulled[storeOf(kind)] ?? [];
  }

  add(kind: SandboxKind, name: string) {
    const full = fullImageName(name);
    if (!this.of(kind).includes(full)) this.save(kind, [...this.of(kind), full]);
  }

  forget(kind: SandboxKind, name: string) {
    const full = fullImageName(name);
    if (this.of(kind).includes(full)) this.save(kind, this.of(kind).filter((each) => each !== full));
  }

  /** Forgets the images of this kind of runtime that are not here any more, by full name. */
  keepOnly(kind: SandboxKind, here: Set<string>) {
    const kept = this.of(kind).filter((name) => here.has(name));
    if (kept.length !== this.of(kind).length) this.save(kind, kept);
  }

  private save(kind: SandboxKind, names: string[]) {
    this.pulled = { ...this.pulled, [storeOf(kind)]: names };
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.pulled));
  }
}

function recordIn(file: string): PulledRecord {
  try {
    const read = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const isNames = (names: unknown): names is string[] => Array.isArray(names) && names.every((name) => typeof name === "string");
    return Object.fromEntries(Object.entries(read).filter(([kind, names]) => isSandboxKind(kind) && isNames(names)));
  } catch {
    return {};
  }
}
