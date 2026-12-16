import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Stands in for an older Claude Code, compiled by writeCompiledBunProgram: it says it is OLD_CLAUDE_VERSION until its
 * update notes NEW_CLAUDE_VERSION in VERSION_FILE, and runs nothing else.
 */
const [command] = process.argv.slice(2);
const versionFile = process.env.VERSION_FILE!;
if (command === "--version") {
  console.log(`${existsSync(versionFile) ? readFileSync(versionFile, "utf8") : process.env.OLD_CLAUDE_VERSION} (Claude Code)`);
  process.exit(0);
}
if (command === "update") {
  writeFileSync(versionFile, process.env.NEW_CLAUDE_VERSION!);
  console.log(`Updated Claude Code to ${process.env.NEW_CLAUDE_VERSION}`);
  process.exit(0);
}
process.exit(1);

export {};
