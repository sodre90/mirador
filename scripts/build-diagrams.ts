/** Draws the README's diagrams into docs/diagrams, in English, each in a light file and a dark one for the README's <picture> to show on a dark page. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { en } from "../site/words/en.ts";
import { DIAGRAMS, type DiagramName, type Theme } from "./diagrams.ts";

export const DIAGRAMS_FOLDER = join(import.meta.dir, "../docs/diagrams");

const fileName = (name: DiagramName, theme: Theme) => (theme === "dark" ? `${name}-dark.svg` : `${name}.svg`);

/** Each file of docs/diagrams, by name, with what it should hold. */
export const readmeDiagrams = () =>
  (Object.keys(DIAGRAMS) as DiagramName[]).flatMap((name) =>
    (["light", "dark"] as const).map((theme) => ({ file: fileName(name, theme), svg: DIAGRAMS[name]({ words: en.diagrams, language: "en", theme, standalone: true }) })),
  );

if (import.meta.main) {
  for (const { file, svg } of readmeDiagrams()) writeFileSync(join(DIAGRAMS_FOLDER, file), svg);
}
