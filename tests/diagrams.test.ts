import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DIAGRAMS_FOLDER, readmeDiagrams } from "../scripts/build-diagrams.ts";
import { DIAGRAMS, type DiagramWords } from "../scripts/diagrams.ts";
import { en } from "../site/words/en.ts";

test("the README's diagrams are what the drawing makes of them, each in a light and a dark file, and nothing else is in their folder", () => {
  const drawn = readmeDiagrams();
  expect(readdirSync(DIAGRAMS_FOLDER).sort()).toEqual(drawn.map(({ file }) => file).sort());
  for (const { file, svg } of drawn) expect(readFileSync(join(DIAGRAMS_FOLDER, file), "utf8"), `${file}: run bun scripts/build-diagrams.ts`).toBe(svg);
});

test("each standalone README diagram draws its own backdrop, and README gives both light and dark sources", () => {
  for (const { file, svg } of readmeDiagrams()) expect(svg, file).toContain('class="backdrop"');
  for (const [name, draw] of Object.entries(DIAGRAMS)) expect(draw({ words: en.diagrams, language: "en", theme: "dark" }), name).not.toContain('class="backdrop"');
  const readme = readFileSync(join(import.meta.dir, "../README.md"), "utf8");
  for (const name of Object.keys(DIAGRAMS)) {
    const picture = readme.match(new RegExp(`<picture>[\\s\\S]*?docs/diagrams/${name}-dark\\.svg[\\s\\S]*?</picture>`))?.[0];
    expect(picture, `README <picture> for ${name}`).toBeDefined();
    expect(picture).toContain(`media="(prefers-color-scheme: dark)" srcset="docs/diagrams/${name}-dark.svg"`);
    expect(picture).toContain(`media="(prefers-color-scheme: light)" srcset="docs/diagrams/${name}.svg"`);
    expect(picture).toContain(`src="docs/diagrams/${name}.svg"`);
  }
});

test("a diagram's root holds one class attribute, dark in the dark theme alone, and its arrow heads are named after it", () => {
  for (const [name, draw] of Object.entries(DIAGRAMS)) {
    const root = (theme: "light" | "dark") => draw({ words: en.diagrams, language: "en", theme }).match(/<svg [^>]*>/)![0];
    expect(root("light").match(/ class="/g)).toHaveLength(1);
    expect(root("light")).toContain(' class="diagram"');
    expect(root("dark")).toContain(' class="diagram dark"');
    const svg = draw({ words: en.diagrams, language: "en", theme: "light" });
    expect(svg.match(/ id="[^"]+"/g)!.every((id) => id.startsWith(` id="${name}-`))).toBe(true);
  }
});

test("words go into a diagram as text, its label too", () => {
  const room = DIAGRAMS.room({ words: { ...en.diagrams, room: { ...en.diagrams.room, label: 'A "room" & more', theRoom: "<b>Room</b> & co" } } satisfies DiagramWords, language: "en", theme: "light" });
  expect(room).toContain('aria-label="A &quot;room&quot; &amp; more"');
  expect(room).toContain("&lt;b&gt;Room&lt;/b&gt; &amp; co");
  expect(room).not.toContain("<b>");
});

test.each(Object.keys(DIAGRAMS))("every line of words in %s says the width it may take, signs alone aside", (name) => {
  const svg = DIAGRAMS[name as keyof typeof DIAGRAMS]({ words: en.diagrams, language: "en", theme: "light" });
  const wordsWithoutWidth = [...svg.matchAll(/<text [^>]*>([^<]*)/g)].filter(([tag, text]) => !tag.includes("data-fit") && !/^[✕⚠🔒✋👁●]$/u.test(text!));
  expect(wordsWithoutWidth).toEqual([]);
});

test("a heading in capitals is put in them in the diagram's own language", () => {
  const turkish = DIAGRAMS.room({ words: { ...en.diagrams, room: { ...en.diagrams.room, people: "kişiler" } }, language: "tr", theme: "light" });
  expect(turkish).toContain(">KİŞİLER</text>");
});
