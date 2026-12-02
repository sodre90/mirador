/**
 * Where the function that asks was called from, nearest first, as "name file:line" joined by " < ", `shown` frames at
 * most: for a log line to say which code path did what it reports.
 */
export function callersOfAsker(shown: number) {
  const [, , ...callers] = (new Error().stack ?? "").split("\n").map((frame) => frame.trim()).filter(isOwnCode);
  return callers.slice(0, shown).map(shortFrame).join(" < ");
}

/** Built-in frames, such as the `forEach` a callback ran in, would take the room of the code that called them. */
const isOwnCode = (frame: string) => frame.startsWith("at ") && !frame.includes("(native");

function shortFrame(frame: string) {
  const located = /^at (?:async )?(?:(.+?) )?\(?(?:.*[/\\])?([^/\\]+?):(\d+):\d+\)?$/.exec(frame);
  if (!located) return frame.slice("at ".length);
  const [, name, file, line] = located;
  return `${name ?? "<anonymous>"} ${file}:${line}`;
}
