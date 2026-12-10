import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { formatWithOptions } from "node:util";

/** Whether the text made it into the log: a log that cannot be written must not take down what was writing to it. */
export function appended(logPath: string, text: string) {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, text);
    return true;
  } catch {
    return false;
  }
}

const stampedLines = (text: string, at: Date) => text.replace(/^/gm, `${at.toISOString()} `);

/** A Mac app opened from Finder sends its output nowhere, so the warnings and errors the desktop process prints also go to its log. */
export function copyWarningsAndErrorsTo(logPath: string, target: Pick<Console, "warn" | "error"> = console, now = () => new Date()) {
  for (const level of ["warn", "error"] as const) {
    const print = target[level].bind(target);
    target[level] = (...args: unknown[]) => {
      print(...args);
      appended(logPath, `${stampedLines(formatWithOptions({ colors: false }, ...args), now())}\n`);
    };
  }
}
