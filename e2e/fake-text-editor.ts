/** Stands in for a text editor on Windows, compiled by writeCompiledBunProgram: it notes its name and the file it was given, and stays with a file named for that until it fails. */
import { appendFileSync } from "node:fs";
appendFileSync(process.env.MIRADOR_OPENED_LOG!, `${process.env.MIRADOR_EDITOR_NAME} ${process.argv.slice(2).join(" ")}\n`);

const { MIRADOR_EDITOR_STAYS_WITH: staysWith, MIRADOR_EDITOR_STAYS_MS: staysMs, MIRADOR_EDITOR_CLOSED: closed } = process.env;
if (staysWith && process.argv.slice(2).some((file) => file.includes(staysWith))) {
  await Bun.sleep(Number(staysMs));
  appendFileSync(process.env.MIRADOR_OPENED_LOG!, `${closed}\n`);
  process.exit(1);
}
