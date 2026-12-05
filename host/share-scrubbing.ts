import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import type { Conversation } from "../shared/model.ts";
import { isSecretName, parseEnvironment } from "../shared/profile-environment.ts";
import { commandValues } from "./acp/environment-commands.ts";
import type { Scrubbing } from "./shared-view.ts";
import type { Store } from "./store.ts";

/**
 * What only this computer knows that may show in a conversation: what the profiles' commands printed, as a password
 * manager's, the values of their variables named like secrets, the host's own such variables, and the browser token.
 * Values that aren't secret, as a base URL, stay readable.
 */
function knownSecrets(store: Pick<Store, "listProfiles">, browserToken: string) {
  const ofProfiles = store.listProfiles().flatMap((profile) => {
    const { set } = parseEnvironment(profile.environment);
    const named = Object.entries(set).flatMap(([name, value]) => (isSecretName(name) ? [value] : []));
    return [...named, ...Object.values(commandValues(profile))];
  });
  const ofHost = Object.entries(process.env).flatMap(([name, value]) => (value !== undefined && isSecretName(name) ? [value] : []));
  return [...new Set([...ofProfiles, ...ofHost, browserToken])];
}

/**
 * The place as an agent may name it too: by the folder a link in its path leads to, as macOS's /tmp leads to
 * /private/tmp, and on Windows by its long name or its 8.3 short one, as RUNNER~1, of which Bun's realpath keeps the
 * one the path was given by and only the native realpath turns a short one into the long one.
 */
function alsoByRealPath(place: Scrubbing["places"][number]): Scrubbing["places"] {
  try {
    const paths = new Set([place.path, realpathSync(place.path), realpathSync.native(place.path)]);
    return [...paths].map((path) => ({ ...place, path }));
  } catch {
    return [place];
  }
}

/** The folders of this computer the conversation names, and what its readers see in their place. */
function placesOf(store: Pick<Store, "findWorkspace">, { workspaceId, worktree }: Pick<Conversation, "workspaceId" | "worktree">): Scrubbing["places"] {
  const workspace = store.findWorkspace(workspaceId);
  return [
    { path: homedir(), shownAs: "~" },
    ...(workspace ? [{ path: workspace.path, shownAs: "" }] : []),
    ...(worktree ? [{ path: worktree.folder, shownAs: "" }, { path: worktree.root, shownAs: "" }] : []),
  ].flatMap(alsoByRealPath);
}

/** What a shared conversation is scrubbed of for its readers, as things are now. */
export const scrubbingOf = (store: Pick<Store, "listProfiles" | "findWorkspace">, conversation: Pick<Conversation, "workspaceId" | "worktree">, browserToken: string): Scrubbing => ({
  secrets: knownSecrets(store, browserToken),
  places: placesOf(store, conversation),
});
