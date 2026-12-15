import { useSyncExternalStore } from "react";
import type { UpdatableHarness } from "../shared/agent-updates.ts";
import { connection } from "./connection.ts";

let current: UpdatableHarness[] = [];
const listeners = new Set<() => void>();

function receive(harnesses: UpdatableHarness[]) {
  current = harnesses;
  listeners.forEach((listener) => listener());
}

connection.onMessage((message) => {
  if (message.type === "snapshot") receive(message.agentsWithoutUpdateNotices ?? []);
  if (message.type === "settings.agents-without-update-notices") receive(message.harnesses);
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The agents whose newer releases new conversations don't tell of, as the host last said. */
export const useAgentsWithoutUpdateNotices = () => useSyncExternalStore(subscribe, () => current);

export const setAgentUpdateNotices = (harness: UpdatableHarness, notices: boolean) => connection.send({ type: "settings.set-agent-update-notices", harness, notices });
