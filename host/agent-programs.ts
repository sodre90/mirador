import { isUpdatableHarness, updatableHarnesses, type AgentProgram, type UpdatableHarness } from "../shared/agent-updates.ts";
import type { Profile } from "../shared/model.ts";
import { agentProgramOf, harnessSpec } from "./acp/harnesses.ts";
import { installedAgentVersion, type AgentReleases } from "./agent-updates.ts";

interface ProgramOfProfile {
  harness: UpdatableHarness;
  program: string;
  environment: Record<string, string>;
  profileId: string;
}

/** The program a profile's agent runs, with the environment it runs with; none where the agent is not installed or its environment can't be made. */
function programOfProfile(profile: Profile, claudeProgramSetting: string): ProgramOfProfile | null {
  const { harness, id } = profile;
  if (!isUpdatableHarness(harness)) return null;
  try {
    const spec = harnessSpec(profile, claudeProgramSetting);
    const program = agentProgramOf(spec);
    return program ? { harness, program, environment: spec.environment, profileId: id } : null;
  } catch {
    return null;
  }
}

const listedOrder = ({ harness, program }: ProgramOfProfile) => `${updatableHarnesses.indexOf(harness)}\0${program}`;

/** Each agent program the profiles run, once however many run it, at its version and with the newer release out. */
export async function agentProgramsOf(profiles: Profile[], claudeProgramSetting: string, releases: AgentReleases): Promise<AgentProgram[]> {
  const programs = new Map<string, ProgramOfProfile>();
  profiles
    .map((profile) => programOfProfile(profile, claudeProgramSetting))
    .filter((found): found is ProgramOfProfile => found !== null)
    .forEach((found) => programs.has(listedOrder(found)) || programs.set(listedOrder(found), found));
  const listed = [...programs.entries()].toSorted(([one], [other]) => one.localeCompare(other)).map(([, found]) => found);
  return Promise.all(
    listed.map(async ({ harness, program, environment, profileId }) => {
      const version = await installedAgentVersion(harness, program, environment);
      return { harness, program, version, newer: await releases.newerThan(harness, version, environment), profileId };
    }),
  );
}
