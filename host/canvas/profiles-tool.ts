import type { McpServer, ServerContext, ToolAnnotations } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { categoryChoices } from "../../shared/config-options.ts";
import { harnessLabels, type Conversation, type Profile } from "../../shared/model.ts";
import type { ConversationService } from "../conversations.ts";
import type { Store } from "../store.ts";
import { PROFILES_TOOL } from "./tool-names.ts";

const PROFILES_DESCRIPTION =
  "Mirador's profiles, to choose one to delegate work to or seat as a reviewer: each one's name, agent, the model and effort it starts on, and the models its agent offered in its latest conversation (null before one has run). Name a profile to ask its agent now. Profiles can sign in to different accounts, such as the user's work one: take one other than this conversation's only when the user named it or a plugin's settings chose it.";

/** opencode offers every model of every provider, hundreds of them; past this many the agent narrows them with `model`. */
export const MODELS_LISTED_PER_PROFILE = 30;

class ProfilesQueryError extends Error {}

interface ModelChoice {
  id: string;
  name: string;
}

interface ListedProfile {
  name: string;
  agent: string;
  model: ModelChoice | null;
  effort: string | null;
  thisConversation?: true;
  models: ModelChoice[] | null;
  moreModels?: number;
}

const offeredModels = (options: Conversation["configOptions"]): ModelChoice[] => categoryChoices(options, "model").map(({ value, name }) => ({ id: value, name }));

const holds = (text: string, wanted: string) => text.toLowerCase().includes(wanted.toLowerCase());

function listedModels(models: ModelChoice[], wanted: string | undefined): Pick<ListedProfile, "models" | "moreModels"> {
  const matching = wanted === undefined ? models : models.filter(({ id, name }) => holds(id, wanted) || holds(name, wanted));
  const cut = matching.length - MODELS_LISTED_PER_PROFILE;
  return { models: matching.slice(0, MODELS_LISTED_PER_PROFILE), ...(cut > 0 && { moreModels: cut }) };
}

function listed(profile: Profile, offered: ModelChoice[], callersProfileId: string | null, wantedModel: string | undefined): ListedProfile {
  const startsOn = profile.model === null ? null : (offered.find(({ id }) => id === profile.model) ?? { id: profile.model, name: profile.model });
  return {
    name: profile.name,
    agent: harnessLabels[profile.harness],
    model: startsOn,
    effort: profile.effort,
    ...(profile.id === callersProfileId && { thisConversation: true }),
    ...(offered.length === 0 ? { models: null } : listedModels(offered, wantedModel)),
  };
}

function profileNamed(store: Store, wanted: string): Profile {
  const profiles = store.listProfiles();
  const match = profiles.find(({ name }) => name.toLowerCase() === wanted.toLowerCase());
  if (match) return match;
  const known = profiles.length === 0 ? "Mirador has no profiles." : `The profiles: ${profiles.map(({ name }) => name).join(", ")}.`;
  throw new ProfilesQueryError(`No profile is called "${wanted}". ${known}`);
}

async function modelsItsAgentOffersNow(store: Store, conversations: ConversationService, profile: Profile): Promise<ModelChoice[]> {
  const asked = await conversations.profileChoices(profile.id);
  return offeredModels(asked ?? store.latestConfigOptionsOf(profile.id));
}

/** Read-only, and loaded on demand like plan_usage. It never names a profile's environment, which holds its keys. */
export function registerProfilesTool(
  server: McpServer,
  store: Store,
  conversations: ConversationService,
  callingConversation: (ctx: ServerContext) => Promise<string>,
  reviewFree: { annotations?: ToolAnnotations } = {},
) {
  server.registerTool(
    PROFILES_TOOL,
    {
      description: PROFILES_DESCRIPTION,
      inputSchema: z.object({
        profile: z.string().optional().describe("A profile's name, to list it alone, with the models its agent offers now; that may start its agent for a few seconds."),
        model: z.string().optional().describe("Only the models whose id or name holds this, e.g. haiku."),
      }),
      ...reviewFree,
    },
    async ({ profile, model }, ctx) => {
      try {
        const callersProfileId = store.findConversation(await callingConversation(ctx))?.profileId ?? null;
        const listedAs = (each: Profile, offered: ModelChoice[]) => listed(each, offered, callersProfileId, model);
        const named = profile === undefined ? null : profileNamed(store, profile);
        const profiles = named
          ? [listedAs(named, await modelsItsAgentOffersNow(store, conversations, named))]
          : store.listProfiles().map((each) => listedAs(each, offeredModels(store.latestConfigOptionsOf(each.id))));
        return { content: [{ type: "text", text: JSON.stringify({ profiles }) }] };
      } catch (error) {
        if (error instanceof ProfilesQueryError) return { isError: true, content: [{ type: "text", text: error.message }] };
        throw error;
      }
    },
  );
}
