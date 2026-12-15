import type { Profile } from "../../shared/model.ts";
import { runsInSandbox, type SandboxedHarness } from "../../shared/sandbox.ts";
import { versionOf, versionSaidIn } from "../acp/claude-program.ts";
import { findOpencode, launchEnvironment } from "../acp/harnesses.ts";
import { installedAgentVersion } from "../agent-updates.ts";
import type { AgentTools } from "./tools-folder.ts";

/** The version of the agent program an agent with this environment runs on this computer, which its sandbox runs too; null where it can't be told. */
export async function agentVersionIn(harness: SandboxedHarness, environment: Record<string, string>): Promise<string | null> {
  if (harness === "claude") return environment.CLAUDE_CODE_EXECUTABLE ? versionSaidIn(await versionOf(environment.CLAUDE_CODE_EXECUTABLE)) : null;
  if (harness === "pi") {
    return environment.PI_ACP_PI_COMMAND ? installedAgentVersion("pi", environment.PI_ACP_PI_COMMAND, { ...environment, PI_OFFLINE: "1" }) : null;
  }
  if (harness === "opencode") {
    const program = findOpencode(environment.PATH);
    return program ? installedAgentVersion("opencode", program, { ...environment, OPENCODE_DISABLE_AUTOUPDATE: "1" }) : null;
  }
  if (harness === "codex") {
    return environment.CODEX_PATH ? installedAgentVersion("codex", environment.CODEX_PATH, environment) : null;
  }
  if (harness === "copilot") {
    return environment.COPILOT_PATH ? installedAgentVersion("copilot", environment.COPILOT_PATH, { ...environment, COPILOT_AUTO_UPDATE: "false", COPILOT_OFFLINE: "true" }) : null;
  }
  return environment.AGY_PATH ? installedAgentVersion("antigravity", environment.AGY_PATH, { ...environment, AGY_CLI_DISABLE_AUTO_UPDATE: "1" }) : null;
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
