import type { CanvasHost, PluginRoomAnswerEvent, RoomTabContext } from "../../../../shared/canvas-plugins.ts";

interface PulseRun {
  messageId: string;
  text: string;
  status: "running" | "finished" | "failed";
}

const runsOf = (ctx: RoomTabContext) => (ctx.storage.get("runs") ?? []) as PulseRun[];

const host: CanvasHost = {
  items: {},
  tools: {},
  roomTab: {
    state(ctx) {
      return { room: ctx.room.name, agents: ctx.agents(), runs: runsOf(ctx) };
    },
    action(action, ctx) {
      const asked = action as { kind: string; text?: string; agentId?: string };
      if (asked.kind === "post") {
        const agent = asked.agentId ? ctx.agents().find(({ id }) => id === asked.agentId) : undefined;
        const text = agent ? `@${agent.name} ${asked.text ?? ""}` : (asked.text ?? "");
        const posted = ctx.postMessage({ text, tags: agent ? [agent.id] : [] });
        const run: PulseRun = { messageId: posted.id, text, status: agent ? "running" : "finished" };
        ctx.storage.set("runs", [run, ...runsOf(ctx)]);
        ctx.changed();
        return run;
      }
      return null;
    },
  },
  roomAnswer(event: PluginRoomAnswerEvent, ctx: RoomTabContext) {
    const runs = runsOf(ctx);
    if (!runs.some((run) => run.messageId === event.messageId && run.status === "running")) return;
    const status = event.ended === "finished" ? "finished" : "failed";
    ctx.storage.set(
      "runs",
      runs.map((run) => (run.messageId === event.messageId ? { ...run, status } : run)),
    );
    ctx.changed();
  },
};

export default host;
