/** Stands in for a text editor on Windows, compiled by writeCompiledBunProgram: it notes its name and the file it was given, and stays with a file named for that until it fails. */
import { appendFileSync } from "node:fs";
appendFileSync(process.env.MIRADOR_OPENED_LOG!, `${process.env.MIRADOR_EDITOR_NAME} ${process.argv.slice(2).join(" ")}\n`);

const staysWith = process.env.MIRADOR_EDITOR_STAYS_WITH;
if (staysWith && process.argv.slice(2).some((file) => file.includes(staysWith))) {
  await Bun.sleep(Number(process.env.MIRADOR_EDITOR_STAYS_MS));
  appendFileSync(process.env.MIRADOR_OPENED_LOG!, `${process.env.MIRADOR_EDITOR_CLOSED}\n`);
  process.exit(1);
}
