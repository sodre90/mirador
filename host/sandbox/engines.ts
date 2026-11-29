import { basename, dirname } from "node:path";
import { engineInUse, type SandboxEngines, type SandboxKind } from "../../shared/sandbox.ts";
import { AppleContainer } from "./apple-container.ts";
import { askEngine, engineOfInfo, KRUN_FOLDERS, krunIn, linuxEngineProgram, SELINUX_ENFORCE } from "./availability.ts";
import { Docker } from "./docker.ts";
import { KVM_DEVICE, PodmanKrun } from "./krun.ts";
import { Podman } from "./podman.ts";
import type { VmLauncher } from "./vm-launcher.ts";

/** The engines of sandboxes on Linux, in the order Mirador takes one where the owner chose none: Podman's light VMs first. */
export const LINUX_ENGINES = ["podman-krun", "podman", "docker"] as const satisfies readonly SandboxKind[];
export type LinuxEngine = (typeof LINUX_ENGINES)[number];

const LINUX_PROGRAMS = ["podman", "docker"] as const;
type LinuxProgram = (typeof LINUX_PROGRAMS)[number];

/** How an engine's program is looked at: the file SELinux says it enforces in, where krun is looked for, and the KVM device krun needs. */
interface Looking {
  selinuxEnforce: string;
  krunFolders: string[];
  kvm: string;
}

/** What of this computer the engines are looked for in, where not its own: the folders krun is looked for in, where no program is named. */
export interface LookingHere {
  selinuxEnforce?: string;
  kvm?: string;
  krunFolders?: string[];
}

interface FoundEngine {
  kind: LinuxEngine;
  launcher: Podman | Docker;
}

/**
 * The engines a program is, as its `info` says, else as its name says, as where its daemon doesn't answer: Podman's light
 * VMs of krun too, ahead of its containers, where krun is installed where it is looked for.
 */
function enginesAt(program: string, named: LinuxProgram, { selinuxEnforce, krunFolders, kvm }: Looking): FoundEngine[] {
  const here = askEngine(program, selinuxEnforce);
  const kind = (here.info === null ? null : engineOfInfo(here.info)) ?? named;
  const asked = { program, selinuxEnforce };
  if (kind === "docker") return [{ kind, launcher: Docker.of(asked, here) }];
  const lightVms: FoundEngine[] = krunIn(krunFolders) ? [{ kind: "podman-krun", launcher: PodmanKrun.of(asked, here, kvm) }] : [];
  return [...lightVms, { kind, launcher: Podman.of(asked, here) }];
}

/** Podman and Docker where installed, once each: the `docker` of podman-docker is Podman, found as `podman` already. */
function installedHere(path: string, looking: Looking): FoundEngine[] {
  const found = LINUX_PROGRAMS.flatMap((name) => {
    const program = linuxEngineProgram(name, path);
    return program ? enginesAt(program, name, looking) : [];
  });
  return LINUX_ENGINES.flatMap((kind) => found.find((engine) => engine.kind === kind) ?? []);
}

/** The engines of this computer as they say now, the launcher of the one in use, and where all of them keep their images. */
export interface EnginesHere {
  launcher: VmLauncher;
  /** The engines found as Mirador started, each as it says now, and the one in use since; `chosen` as it was then. */
  engines(): SandboxEngines;
  /** Where each engine here keeps its images and containers, which other containers run, whichever runs sandboxes. */
  storage(): string[];
  /** Asks each engine found that can't run sandboxes again, as where its daemon had not started with Mirador; whether any says otherwise now. */
  askAgain(): Promise<boolean>;
}

const anyChanged = async (asked: Promise<boolean>[]) => (await Promise.all(asked)).some(Boolean);

/**
 * The engines of this Linux computer: those of the program MIRADOR_SANDBOX names, as the engine it says it is, with the
 * krun beside it, and none where it turns sandboxes off; else Podman and Docker where installed, with krun where Podman
 * looks for it; the one chosen of them in use, or Mirador's own pick.
 */
export function linuxEnginesHere(
  setting: string | undefined,
  chosen: SandboxKind | null,
  path: string,
  { selinuxEnforce = SELINUX_ENFORCE, kvm = KVM_DEVICE, krunFolders = KRUN_FOLDERS }: LookingHere = {},
): EnginesHere {
  const setByEnvironment = Boolean(setting);
  const named = setting && setting !== "off" ? Bun.which(setting) : null;
  const namedEngines = (program: string) => enginesAt(program, basename(program) === "docker" ? "docker" : "podman", { selinuxEnforce, krunFolders: [dirname(program)], kvm });
  const found = setting === "off" ? [] : setting ? (named ? namedEngines(named) : []) : installedHere(path, { selinuxEnforce, krunFolders, kvm });
  const inUse = engineInUse(
    found.map(({ kind, launcher }) => ({ kind, runs: launcher.availability().available })),
    chosen,
  );
  const launcher = found.find(({ kind }) => kind === inUse)?.launcher ?? new Podman(null, { available: false, why: setting === "off" ? "turned-off" : "no-linux-engine" });
  return {
    launcher,
    engines: () => ({ found: found.map(({ kind, launcher }) => ({ kind, availability: launcher.availability() })), chosen, inUse, setByEnvironment }),
    storage: () => [...new Set(found.flatMap(({ launcher }) => launcher.storage))],
    askAgain: () => anyChanged(found.map(({ launcher }) => launcher.askAgain())),
  };
}

/** On a Mac, Apple's `container`, the only engine there; elsewhere none. */
export function appleEnginesHere(setting: string | undefined, path: string): EnginesHere {
  const launcher = AppleContainer.here(setting, path);
  const here = process.platform === "darwin" && setting !== "off";
  return {
    launcher,
    engines: () => ({ found: here ? [{ kind: "apple-container", availability: launcher.availability() }] : [], chosen: null, inUse: here ? "apple-container" : null, setByEnvironment: Boolean(setting) }),
    storage: () => [],
    askAgain: () => launcher.askAgain(),
  };
}
