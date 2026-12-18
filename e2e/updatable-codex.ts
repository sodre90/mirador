import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Stands in for an older Codex, compiled by writeCompiledBunProgram: it says it is OLD_CODEX_VERSION until its update
 * notes NEW_CODEX_VERSION in VERSION_FILE, and runs nothing else.
 */
const [command] = process.argv.slice(2);
const versionFile = process.env.VERSION_FILE!;
if (command === "--version") {
  console.log(`codex-cli ${existsSync(versionFile) ? readFileSync(versionFile, "utf8") : process.env.OLD_CODEX_VERSION}`);
  process.exit(0);
}
if (command === "update") {
  const gateFile = process.env.GATE_FILE;
  if (gateFile) {
    console.log("Downloading Codex…");
    while (!existsSync(gateFile)) await Bun.sleep(20);
  }
  writeFileSync(versionFile, process.env.NEW_CODEX_VERSION!);
  console.log(`Updated Codex to ${process.env.NEW_CODEX_VERSION}`);
  process.exit(0);
}
process.exit(1);

export {};
