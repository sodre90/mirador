import type { RoomWorkspaceApproval } from "../shared/room-workspace.ts";
import { t } from "./i18n/index.ts";

const words = t.rooms;

/** What commands in the room's sandbox reach, as approvers are told: its network, the places its owner listed besides, or those alone. */
export function sandboxReachText({ sandboxNetwork, sandboxAlsoReaches }: Pick<RoomWorkspaceApproval, "sandboxNetwork" | "sandboxAlsoReaches">) {
  if (sandboxNetwork === null) return "";
  if (!sandboxAlsoReaches) return words.sandboxReaches[sandboxNetwork];
  return sandboxNetwork === "closed" ? words.sandboxReachesOnlyListed : `${words.sandboxReaches[sandboxNetwork]} ${words.sandboxAlsoReaches}`;
}
