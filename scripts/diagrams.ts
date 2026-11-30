/**
 * The diagrams of rooms and sandboxes, drawn as SVG: in English for the README (docs/diagrams), and in each language
 * for the website, whose words they take from site/words. Every line of text carries in data-fit the width it has before
 * it runs into what is beside it, which the website's tests measure in each language.
 */
import type { SiteWords } from "../site/words/en.ts";

export type Theme = "light" | "dark";
export type DiagramWords = SiteWords["diagrams"];
export type DiagramName = "room" | "sandbox-inside" | "sandbox-security" | "sandbox-network" | "sandbox-image";

/** What a diagram is drawn from: the words and language for those the website shows, the theme, and whether it stands alone with a backdrop (for README images). */
export type Drawing = { words: DiagramWords; language: string; theme: Theme; standalone?: boolean };

const VIOLET = "#7676f2";
const CORAL = "#ff8a6b";
const STANDALONE_PAD = 12;

const STYLE = `<style>
.diagram{--ink:#1b1838;--muted:#4e4b74;--card:#f7f6ff;--line:#cac7e8;--coral:#e25f3f;--warn:#d64f2f;--indigo:#3836a3;--green:#198c5f;--red:#cf3b3b;--vm:#ecebff;--outside:#f3f3f8;--chip:#ffffff;--backdrop:#ffffff;--backdrop-line:#dfddf0;--l1:#f7f6ff;--l2:#efeeff;--l3:#e5e4ff;--l4:#dad8ff;--l5:#ceccff;--gaps:#fff5f2}
.diagram.dark{--ink:#f1f0ff;--muted:#aeabd0;--card:#17162b;--line:#34325a;--coral:#ff8a6b;--warn:#ff8a6b;--indigo:#9d9cf7;--green:#4fd1a0;--red:#ff7a7a;--vm:#1c1b3c;--outside:#13121f;--chip:#0d1117;--backdrop:#0d1117;--backdrop-line:#30363d;--l1:rgba(118,118,242,.07);--l2:rgba(118,118,242,.10);--l3:rgba(118,118,242,.14);--l4:rgba(118,118,242,.19);--l5:rgba(118,118,242,.25);--gaps:rgba(255,138,107,.10)}
.diagram .backdrop{fill:var(--backdrop);stroke:var(--backdrop-line);stroke-width:1}
.diagram text{fill:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;font-size:14px}
.diagram .muted{fill:var(--muted)} .diagram .s{font-size:13px} .diagram .t{font-size:12px} .diagram .h{font-size:15px;font-weight:600} .diagram .title{font-size:18px;font-weight:700}
.diagram .cap{font-size:12px;font-weight:700;letter-spacing:.08em;fill:var(--muted)} .diagram .white{fill:#fff} .diagram .ok{fill:var(--green)} .diagram .bad{fill:var(--red)} .diagram .big{font-size:19px}
.diagram .card{fill:var(--card);stroke:var(--line);stroke-width:1.2} .diagram .chip{fill:var(--chip);stroke:var(--line);stroke-width:1.2}
.diagram .vm{fill:var(--vm);stroke:${VIOLET};stroke-width:2.4} .diagram .frame{fill:none;stroke:var(--line);stroke-width:1.6} .diagram .outside{fill:var(--outside);stroke:var(--line);stroke-width:1.2}
.diagram .wire{fill:none;stroke:${VIOLET};stroke-width:2} .diagram .wire.coral{stroke:var(--coral)} .diagram .dashed{stroke-dasharray:6 5}
.diagram .violet{fill:${VIOLET}} .diagram .avatar-indigo{fill:#4f4dc4} .diagram .coralfill{fill:var(--coral)} .diagram .rule{stroke:var(--line);stroke-width:1.2}
.diagram .agent{stroke:${VIOLET}} .diagram .brought{stroke:var(--coral);stroke-dasharray:6 5} .diagram .warn{fill:var(--warn)}
.diagram .l1{fill:var(--l1)} .diagram .l2{fill:var(--l2)} .diagram .l3{fill:var(--l3)} .diagram .l4{fill:var(--l4)} .diagram .l5{fill:var(--l5)}
.diagram .layer{stroke:${VIOLET};stroke-width:1.5} .diagram .gaps{fill:var(--gaps);stroke:var(--coral);stroke-width:1.5}
</style>`;

const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

type Placed = { style?: string; middle?: boolean };

/** A line of words, with the width it may take; markup is for a bold lead, written with `bold`. */
function line(x: number, y: number, fit: number, markup: string, { style, middle }: Placed = {}) {
  const anchor = middle ? ' text-anchor="middle"' : "";
  const classes = style ? ` class="${style}"` : "";
  return `<text x="${x}" y="${y}"${anchor}${classes} data-fit="${fit}">${markup}</text>`;
}

const words = (x: number, y: number, fit: number, text: string, placed: Placed = {}) => line(x, y, fit, escapeXml(text), placed);
const bold = (text: string) => `<tspan font-weight="600">${escapeXml(text)}</tspan>`;
const sign = (x: number, y: number, mark: string, style: string) => `<text x="${x}" y="${y}" class="${style}">${mark}</text>`;
const lines = (x: number, y: number, step: number, fit: number, texts: string[], placed: Placed = {}) => texts.map((text, at) => words(x, y + at * step, fit, text, placed)).join("\n");

/** Arrow heads, named after their diagram, so that diagrams inline in one page keep their ids apart. */
const arrowHeads = (name: DiagramName) => `<defs>
<marker id="${name}-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${VIOLET}"/></marker>
<marker id="${name}-arrowc" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${CORAL}"/></marker>
</defs>`;

function svg(name: DiagramName, width: number, height: number, label: string, theme: Theme, body: string, standalone = false) {
  const classes = theme === "dark" ? "diagram dark" : "diagram";
  const wired = body.replaceAll('marker-end="url(#arrow)"', `marker-end="url(#${name}-arrow)"`).replaceAll('marker-end="url(#arrowc)"', `marker-end="url(#${name}-arrowc)"`);
  const pad = standalone ? STANDALONE_PAD : 0;
  const fullWidth = width + pad * 2;
  const fullHeight = height + pad * 2;
  const backdrop = standalone ? `\n<rect x="${-pad + 0.5}" y="${-pad + 0.5}" width="${fullWidth - 1}" height="${fullHeight - 1}" rx="16" class="backdrop"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${classes}" viewBox="${-pad} ${-pad} ${fullWidth} ${fullHeight}" width="${fullWidth}" height="${fullHeight}" role="img" aria-label="${escapeXml(label)}">
${STYLE}
${arrowHeads(name)}${backdrop}
${wired.trim()}
</svg>
`;
}

const capital = (text: string, language: string) => text.toLocaleUpperCase(language);

function room({ words: { room: said }, language, theme, standalone }: Drawing) {
  const person = (y: number, letter: string, fill: string, name: string, note: string) => `<rect x="24" y="${y}" width="262" height="64" rx="14" class="card"/>
<circle cx="56" cy="${y + 32}" r="16" class="${fill}"/>${words(56, y + 37, 24, letter, { style: "white h", middle: true })}
${words(84, y + 28, 190, name, { style: "h" })}${words(84, y + 47, 190, note, { style: "t muted" })}`;
  const message = (x: number, y: number, who: string, text: string, byAgent = false) => `<rect x="${x}" y="${y}" width="246" height="40" rx="12" class="chip${byAgent ? " agent" : ""}"/>
${line(x + 12, y + 25, 222, `${bold(who)} ${escapeXml(text)}`, { style: "s" })}`;
  const agent = (y: number, name: string, note: string, brought = false) => `<rect x="674" y="${y}" width="262" height="64" rx="14" class="card${brought ? " brought" : ""}"/>
${words(690, y + 28, 234, name, { style: "h" })}${words(690, y + 47, 234, note, { style: "t muted" })}`;
  const role = (x: number, { name, adds }: { name: string; adds: string }, highlighted: boolean) => `<rect x="${x}" y="414" width="214" height="58" rx="12" class="card${highlighted ? " agent" : ""}"/>
${words(x + 16, 438, 190, name, { style: "h" })}${words(x + 16, 458, 190, adds, { style: "t muted" })}`;
  return svg("room", 960, 490, said.label, theme, `
${words(24, 30, 262, capital(said.people, language), { style: "cap" })}
${person(44, said.you.initial, "violet", said.you.name, said.you.note)}
${person(124, "M", "coralfill", said.mia.name, said.mia.note)}
${person(204, "S", "avatar-indigo", said.sam.name, said.sam.note)}
<path d="M286,76 C308,76 308,104 326,104" class="wire" marker-end="url(#arrow)"/>
<path d="M286,156 C308,156 308,154 326,154" class="wire coral" marker-end="url(#arrowc)"/>
<path d="M286,236 C308,236 308,204 326,204" class="wire coral" marker-end="url(#arrowc)"/>
${lines(155, 300, 18, 262, said.invite, { style: "t muted", middle: true })}
<rect x="330" y="36" width="300" height="320" rx="18" class="vm"/>
${words(480, 64, 280, said.theRoom, { style: "title", middle: true })}
${words(480, 83, 280, said.onYourMirador, { style: "t muted", middle: true })}
${message(346, 98, "Mia", said.messages.ask)}
${message(368, 148, said.builder, said.messages.onIt, true)}
${message(346, 198, "Sam", said.messages.check)}
${message(368, 248, said.reviewer, said.messages.fine, true)}
${lines(480, 318, 18, 290, said.whenTagged, { style: "t muted", middle: true })}
${words(674, 30, 262, capital(said.agents, language), { style: "cap" })}
${agent(44, `@${said.builder}`, said.claudeCode)}
${agent(124, `@${said.reviewer}`, said.pi)}
${agent(204, said.broughtName, said.broughtNote, true)}
<path d="M674,76 C652,76 652,168 618,168" class="wire" marker-end="url(#arrow)"/>
<path d="M674,156 C652,156 652,268 618,268" class="wire" marker-end="url(#arrow)"/>
<path d="M674,236 C650,236 650,300 632,300" class="wire coral dashed" marker-end="url(#arrowc)"/>
${lines(805, 300, 18, 300, said.yoursRunHere, { style: "t muted", middle: true })}
${words(16, 400, 900, capital(said.rolesTitle, language), { style: "cap" })}
${said.roles.map((each, at) => role(16 + at * 238, each, at === said.roles.length - 1)).join("\n")}
<path d="M232,443 L250,443" class="wire" marker-end="url(#arrow)"/>
<path d="M470,443 L488,443" class="wire" marker-end="url(#arrow)"/>
<path d="M708,443 L726,443" class="wire" marker-end="url(#arrow)"/>
`, standalone);
}

function sandboxInside({ words: { sandboxInside: said }, language, theme, standalone }: Drawing) {
  const chip = (y: number, mark: string, text: string) => `<rect x="284" y="${y}" width="282" height="32" rx="8" class="chip"/>
${sign(294, y + 21, mark, "s")}${words(316, y + 21, 242, text, { style: "s" })}`;
  const service = (y: number, height: number, { name, notes }: { name: string; notes: string[] }, stroke?: string) => `<rect x="610" y="${y}" width="160" height="${height}" rx="12" class="chip"${stroke ? ` style="stroke:${stroke}"` : ""}/>
${words(622, y + 25, 140, name, { style: "h" })}
${lines(622, y + 46, 16, 140, notes, { style: "t muted" })}`;
  const away = (y: number, { name, note }: { name: string; note: string }) => `<rect x="806" y="${y}" width="142" height="70" rx="35" class="outside"/>
${words(877, y + 31, 126, name, { style: "h", middle: true })}${words(877, y + 49, 126, note, { style: "t muted", middle: true })}`;
  return svg("sandbox-inside", 960, 600, said.label, theme, `
<rect x="12" y="12" width="776" height="556" rx="22" class="frame"/>
${words(32, 42, 200, said.yourMac, { style: "title" })}
<rect x="30" y="62" width="206" height="488" rx="16" class="outside"/>
${words(46, 90, 180, capital(said.notInside, language), { style: "cap" })}
${said.outside.map((text, at) => sign(46, 126 + at * 30, "✕", "s bad") + words(64, 126 + at * 30, 164, text, { style: "s" })).join("\n")}
${lines(46, 360, 16, 180, said.newHome, { style: "t muted" })}
<rect x="252" y="62" width="346" height="488" rx="18" class="vm"/>
${words(270, 90, 318, said.vm, { style: "title" })}
${words(270, 109, 318, said.vmNote, { style: "t muted" })}
<rect x="270" y="124" width="310" height="76" rx="14" class="card"/>
${words(286, 150, 284, said.agent, { style: "h" })}
${lines(286, 170, 17, 284, said.agentNotes, { style: "t muted" })}
<rect x="270" y="214" width="310" height="38" rx="10" class="violet"/>
${words(425, 238, 296, said.guard, { style: "h white", middle: true })}
<rect x="270" y="266" width="310" height="208" rx="14" class="card"/>
${words(286, 292, 284, said.workspace, { style: "h" })}
${chip(306, "🔒", said.readOnly)}
${chip(346, "✋", said.held)}
${chip(386, "✕", said.noRepository)}
${chip(426, "👁", said.watched)}
<rect x="270" y="488" width="310" height="44" rx="12" class="card"/>
${words(286, 515, 284, said.folders, { style: "t" })}
<rect x="604" y="62" width="172" height="488" rx="16" class="card"/>
${words(618, 90, 150, "Mirador", { style: "title" })}
${service(118, 96, said.modelProxy, VIOLET)}
${service(242, 96, said.webProxy, CORAL)}
${service(366, 80, said.canvas)}
<path d="M580,166 L606,166" class="wire" marker-end="url(#arrow)"/>
<path d="M580,290 L606,290" class="wire coral" marker-end="url(#arrowc)"/>
<path d="M580,406 L606,406" class="wire" marker-end="url(#arrow)"/>
${words(877, 116, 140, said.withKey, { style: "t muted", middle: true })}
${away(128, said.model)}
${away(256, said.internet)}
<path d="M770,166 L802,164" class="wire" marker-end="url(#arrow)"/>
<path d="M770,290 L802,290" class="wire coral" marker-end="url(#arrowc)"/>
${words(24, 590, 920, said.linux, { style: "t muted" })}
`, standalone);
}

function sandboxSecurity({ words: { sandboxSecurity: said }, theme, standalone }: Drawing) {
  const layer = (at: number, { title, note }: { title: string; note: string }) => {
    const [x, y, width, height] = [20 + at * 24, 20 + at * 62, 560 - at * 48, 440 - at * 74];
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="24" class="layer l${at + 1}"/>
${words(x + 20, y + 28, width - 40, title, { style: "h" })}${words(x + 20, y + 47, width - 40, note, { style: "t muted" })}`;
  };
  const [watched] = said.layers.slice(-1);
  const gap = (at: number, { title, note }: { title: string; note: string }) =>
    sign(624, 92 + at * 52, "⚠", "s warn") + words(646, 92 + at * 52, 280, title, { style: "s" }) + words(646, 111 + at * 52, 280, note, { style: "t muted" });
  return svg("sandbox-security", 960, 480, said.label, theme, `
${said.layers.slice(0, -1).map((each, at) => layer(at, each)).join("\n")}
<rect x="140" y="330" width="320" height="70" rx="14" class="violet"/>
${words(300, 360, 300, watched!.title, { style: "h white", middle: true })}
${words(300, 381, 300, watched!.note, { style: "t white", middle: true })}
<rect x="604" y="20" width="336" height="440" rx="22" class="gaps"/>
${words(624, 52, 296, said.gapsTitle, { style: "h" })}
${said.gaps.map((each, at) => gap(at, each)).join("\n")}
`, standalone);
}

const NETWORK_ROWS: [string, string][] = [
  ["Your model, through Mirador", "●●●"],
  ["The public internet", "✕●●"],
  ["Your LAN, tailnet, this computer's addresses", "✕✕●"],
  ["SSH, ping, programs that use no proxy", "✕✕✕"],
  ["localhost, link-local, cloud metadata", "✕✕✕"],
];
const NETWORK_COLUMNS = [440, 630, 820];

function sandboxNetwork({ theme, standalone }: Drawing) {
  const row = ([label, marks]: [string, string], at: number) => {
    const y = 98 + at * 44;
    const cells = [...marks].map((mark, column) => `<text x="${NETWORK_COLUMNS[column]}" y="${y + 2}" text-anchor="middle" class="big ${mark === "●" ? "ok" : "bad"}">${mark}</text>`);
    const rule = at < NETWORK_ROWS.length - 1 ? `<line x1="20" y1="${y + 22}" x2="940" y2="${y + 22}" class="rule" opacity=".5"/>` : "";
    return [words(24, y, 330, label), ...cells, rule].join("");
  };
  return svg("sandbox-network", 960, 320, "What a sandbox reaches in each network choice", theme, `
${words(NETWORK_COLUMNS[0]!, 30, 160, "Closed", { style: "h", middle: true })}
${words(NETWORK_COLUMNS[0]!, 48, 160, "the default", { style: "t muted", middle: true })}
${words(NETWORK_COLUMNS[1]!, 30, 160, "Internet", { style: "h", middle: true })}
${words(NETWORK_COLUMNS[2]!, 30, 160, "Everything", { style: "h", middle: true })}
<line x1="20" y1="62" x2="940" y2="62" class="rule"/>
${NETWORK_ROWS.map(row).join("\n")}
${words(24, 310, 920, "The VM has no network of its own in any choice: Mirador's web proxy decides each connection, and a change holds at once.", { style: "t muted" })}
`, standalone);
}

const IMAGE_STEPS: [string, string[]][] = [
  ["Base image", ["Mirador's: Debian with git,", "or one of yours with glibc,", "sh, bash and git"]],
  ["Setup commands", ["your script, as root, with", "the internet; NAME=value", "variables set in the image"]],
  ["Checked", ["it still has what the", "agents need, and their", "programs run on it"]],
  ["The VM", ["runs on it, with Mirador's", "tools read only: the guard,", "Bun, Node.js, Claude Code, pi"]],
];

function sandboxImage({ theme, standalone }: Drawing) {
  const step = ([name, notes]: [string, string[]], at: number) => {
    const x = 24 + at * 236;
    const last = at === IMAGE_STEPS.length - 1;
    const arrow = last ? "" : `<path d="M${x + 208},86 L${x + 232},86" class="wire" marker-end="url(#arrow)"/>`;
    return `<rect x="${x}" y="24" width="206" height="124" rx="14" class="${last ? "vm" : "card"}"/>
${words(x + 16, 54, 174, name, { style: "h" })}
${lines(x + 16, 80, 19, 174, notes, { style: "t muted" })}${arrow}`;
  };
  return svg("sandbox-image", 960, 200, "How a sandbox's image is made", theme, `
${IMAGE_STEPS.map(step).join("\n")}
${words(24, 180, 920, "Built once on this computer, and again when the commands, the variables or the base image change. The build gets no files from your computer.", { style: "t muted" })}
`, standalone);
}

export const DIAGRAMS: Record<DiagramName, (drawing: Drawing) => string> = {
  room,
  "sandbox-inside": sandboxInside,
  "sandbox-security": sandboxSecurity,
  "sandbox-network": sandboxNetwork,
  "sandbox-image": sandboxImage,
};
