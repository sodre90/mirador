import type { CanvasHost, WorkspaceTabContext } from "../../../../shared/canvas-plugins.ts";

type KeeperAction = { kind: "start"; profileId: string } | { kind: "bringUp" };

const startedIn = ({ storage }: WorkspaceTabContext) => (storage.get("started") ?? []) as string[];

/** A tab that starts runs kept in the Price watch fold, and brings the latest one up into the list. */
const host: CanvasHost = {
  items: {},
  tools: {},
  workspaceTab: {
    state: ({ profiles }) => ({ profiles: profiles().map(({ id, name }) => ({ id, name })) }),
    async action(action, context) {
      const asked = action as KeeperAction;
      const started = startedIn(context);
      if (asked.kind === "bringUp") {
        context.bringUp(started.at(-1)!);
        return null;
      }
      const run = await context.startConversation({
        profileId: asked.profileId,
        prompt: "Check the price",
        title: `Price watch run ${started.length + 1}`,
        fold: { key: "price", name: "Price watch" },
      });
      context.storage.set("started", [...started, run.id]);
      return run;
    },
  },
};

export default host;
