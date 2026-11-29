import type { Profile } from "../../shared/model.ts";
import { runsInSandbox, type SandboxedHarness } from "../../shared/sandbox.ts";
import { versionOf } from "../acp/claude-program.ts";
import { launchEnvironment } from "../acp/harnesses.ts";
import { installedPiVersion } from "../pi-updates.ts";
import type { AgentTools } from "./tools-folder.ts";

/** `2.1.330 (Claude Code)` as Claude Code says its version, or `1.6.0` as pi does; null for anything else. */
export const versionSaidIn = (said: string | null) => /^\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\b/.exec(said ?? "")?.[1] ?? null;

/** The version of the agent program an agent with this environment runs on this computer, which its sandbox runs too; null where it can't be told. */
export async function agentVersionIn(harness: SandboxedHarness, environment: Record<string, string>): Promise<string | null> {
  if (harness === "claude") return environment.CLAUDE_CODE_EXECUTABLE ? versionSaidIn(await versionOf(environment.CLAUDE_CODE_EXECUTABLE)) : null;
  if (!environment.PI_ACP_PI_COMMAND) return null;
  return versionSaidIn(await installedPiVersion(environment.PI_ACP_PI_COMMAND, { ...environment, PI_OFFLINE: "1" }).catch(() => null));
}

const environmentOf = (profile: Profile, claudeProgramSetting: string) => {
  try {
    return launchEnvironment(profile.harness, profile, claudeProgramSetting);
  } catch {
    return null;
  }
};

/** A profile whose agents run in sandboxes, with its agent kind at the version of its program on this computer. */
export interface ProfileTools {
  profileId: string;
  tools: AgentTools;
}

/** Each of these profiles whose agents run in a sandbox, with its agent kind at the version of its program on this computer. */
export async function agentToolsByProfile(profiles: Profile[], claudeProgramSetting: string): Promise<ProfileTools[]> {
  const found = await Promise.all(
    profiles.map(async (profile) => {
      const { id, harness } = profile;
      if (!runsInSandbox(harness)) return [];
      const environment = environmentOf(profile, claudeProgramSetting);
      const version = environment && (await agentVersionIn(harness, environment));
      return version ? [{ profileId: id, tools: { harness, version } }] : [];
    }),
  );
  return found.flat();
}

/** The agent kinds the agents of these profiles run in a sandbox, at the versions of their programs on this computer, each once. */
export async function agentToolsOf(profiles: Profile[], claudeProgramSetting: string): Promise<AgentTools[]> {
  const found = await agentToolsByProfile(profiles, claudeProgramSetting);
  return [...new Map(found.map(({ tools }) => [`${tools.harness}-${tools.version}`, tools])).values()];
}
