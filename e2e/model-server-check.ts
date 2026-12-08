/**
 * The Windows workflow's first step before its suite: a spec that waits for a real reply hangs for minutes when the
 * owner's model server doesn't answer or answers in text instead of calling tools, so the run ends here, early and
 * saying why, instead of in those specs' timeouts.
 */
import { toolCallCheck } from "./model-server.ts";

const WAIT_SECONDS = 60;

const result = await toolCallCheck(WAIT_SECONDS * 1000);
if (!result.ok) {
  if (result.reason === "no-answer") {
    console.error(`The model server did not answer within ${WAIT_SECONDS} s (HTTP ${result.status}): the specs that wait for a real reply can't run, so this run ends here.`);
  } else {
    console.error(
      `The model server answered in ${result.seconds.toFixed(1)} s${result.model ? ` (${result.model})` : ""} without calling a tool (stop_reason=${result.stopReason ?? "none"}): ${result.content}`,
    );
  }
  process.exit(1);
}
console.log(`The model server answered with a tool call (${result.tool}) in ${result.seconds.toFixed(1)} s${result.model ? ` (${result.model})` : ""}.`);
