/**
 * Assembles the website from site/, the interactive /try/ playground and the /share/ page browsers read shares on peer
 * to peer (both bundled from the real web/ app), and the README's screenshots and icons, into the folder given
 * (site-build/ by default): English at the root, each other language in a folder of its own. The share page reaches
 * owners' Miradors through the broker SHARE_SIGNAL names and asks the STUN servers SHARE_ICE_SERVERS lists, the
 * built-in broker's unless a test names its own.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CANVAS_ASSET_FILES, CANVAS_ASSET_FOLDERS } from "../host/canvas/asset-files.ts";
import { SITE_CANVAS_ASSETS_PATH } from "../shared/browser-readers.ts";
import { CANVAS_SHELL_PATH, CAPTURE_LIBRARY_PATH, SITE_CANVAS_SHELL_PAGE } from "../shared/canvas-document.ts";
import { LANGUAGES, languageNames, languageTags, type Language } from "../shared/i18n/languages.ts";
import { de } from "../site/words/de.ts";
import { en, type SiteWords } from "../site/words/en.ts";
import { es } from "../site/words/es.ts";
import { hu } from "../site/words/hu.ts";
import { zh } from "../site/words/zh.ts";
import { DIAGRAMS, type DiagramName } from "./diagrams.ts";

const SITE = "https://getmirador.app/";
const SHARE_SIGNAL = process.env.SHARE_SIGNAL ?? "wss://p2p.getmirador.app/signal";
const SHARE_ICE_SERVERS = (process.env.SHARE_ICE_SERVERS ?? "stun:p2p.getmirador.app:47800").split(",");
const LANGUAGE_KEY = "mirador-site-language";
const SUGGESTED_KEY = "mirador-site-suggested";
const PAGES = ["index.html", "privacy.html", "open.html", "try.html"] as const;
type Page = (typeof PAGES)[number];

const wordsIn: Record<Language, SiteWords> = { en, hu, es, zh, de };

const isSubdirPage = (page: Page) => page === "open.html" || page === "try.html";
const folderOf = (language: Language) => (language === "en" ? "" : `${language}/`);
const outputOf = (page: Page) => (page === "open.html" ? "open/index.html" : page === "try.html" ? "try/index.html" : page);
const rootFrom = (language: Language, page: Page) => "../".repeat((language === "en" ? 0 : 1) + (isSubdirPage(page) ? 1 : 0));
const homeFrom = (page: Page) => (isSubdirPage(page) ? "../" : "./");
const pagePath = (language: Language, page: Page) =>
  folderOf(language) + (page === "index.html" ? "" : page === "open.html" ? "open/" : page === "try.html" ? "try/" : page);

const escapeAttribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll("</", "<\\/");

function wordAt(words: SiteWords, key: string): string {
  const value = key.split(".").reduce<unknown>((entry, part) => (entry as Record<string, unknown> | undefined)?.[part], words);
  if (typeof value !== "string") throw new Error(`No text for {{${key}}}`);
  return key.startsWith("attributes.") ? escapeAttribute(value) : value;
}

function languagePicker(language: Language, page: Page) {
  const links = LANGUAGES.map((other) => {
    const href = rootFrom(language, page) + pagePath(other, page) || "./";
    const current = other === language ? ' aria-current="page"' : "";
    return `<li><a href="${href}" hreflang="${languageTags[other]}" lang="${languageTags[other]}" data-language="${other}"${current}>${languageNames[other]}</a></li>`;
  });
  return `<details class="languages"><summary aria-label="${wordAt(wordsIn[language], "attributes.language")}">${languageNames[language]}</summary><ul>${links.join("")}</ul></details>`;
}

const alternates = (page: Page) =>
  [
    ...LANGUAGES.map((other) => `<link rel="alternate" hreflang="${languageTags[other]}" href="${SITE}${pagePath(other, page)}">`),
    `<link rel="alternate" hreflang="x-default" href="${SITE}${pagePath("en", page)}">`,
  ].join("\n  ");

const rememberPickedLanguage = `
  <script>
    for (const link of document.querySelectorAll(".languages a")) {
      link.addEventListener("click", () => {
        try { localStorage.setItem(${JSON.stringify(LANGUAGE_KEY)}, link.dataset.language); } catch {}
      });
    }
  </script>`;

/**
 * On the English home page only, before it paints: a visitor who picked a language goes to it;
 * one who never did, arriving from elsewhere, goes once to the first of their browser's languages the site has.
 */
const goToVisitorsLanguage = `
  <script>
    (() => {
      const languages = ${JSON.stringify(LANGUAGES)};
      const stored = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
      const go = (language) => location.replace(language + "/" + location.search + location.hash);
      const picked = stored(${JSON.stringify(LANGUAGE_KEY)});
      if (languages.includes(picked)) {
        if (picked !== "en") go(picked);
        return;
      }
      const fromThisSite = document.referrer !== "" && new URL(document.referrer).origin === location.origin;
      if (fromThisSite || stored(${JSON.stringify(SUGGESTED_KEY)})) return;
      const ofTag = (tag) => {
        const lowered = tag.toLowerCase();
        if (lowered === "zh" || lowered.startsWith("zh-")) return /^zh-(hant|tw|hk|mo)\\b/.test(lowered) ? null : "zh";
        const primary = lowered.split("-")[0];
        return languages.includes(primary) ? primary : null;
      };
      const browsers = (navigator.languages ?? [navigator.language]).map(ofTag).find((language) => language !== null) ?? "en";
      if (browsers === "en") return;
      try { localStorage.setItem(${JSON.stringify(SUGGESTED_KEY)}, browsers); } catch {}
      go(browsers);
    })();
  </script>`;

/** A diagram in the language's words, inline, so that it takes the page's font; the site is dark. */
const diagramIn = (language: Language, name: DiagramName) => DIAGRAMS[name]({ words: wordsIn[language].diagrams, language: languageTags[language], theme: "dark" });

interface TryBundle {
  js: string;
  css: string;
}

function render(template: string, language: Language, page: Page, tryBundle: TryBundle) {
  const words = wordsIn[language];
  const root = rootFrom(language, page);
  const home = homeFrom(page);
  const tryLanguageLinks = Object.fromEntries(LANGUAGES.map((other) => [other, root + pagePath(other, "try.html")]));
  const special: Record<string, string> = {
    lang: languageTags[language],
    langCodeJson: scriptJson(language),
    root,
    home,
    canonical: SITE + pagePath(language, page),
    alternates: alternates(page),
    picker: languagePicker(language, page),
    englishPrevails: language === "en" ? "" : `\n      <p class="translation-note">${words.privacy.englishPrevails}</p>`,
    redirect: language === "en" && page === "index.html" ? goToVisitorsLanguage : "",
    scripts: rememberPickedLanguage + "\n",
    roomDiagram: diagramIn(language, "room"),
    sandboxDiagram: diagramIn(language, "sandbox-inside"),
    securityDiagram: diagramIn(language, "sandbox-security"),
    openRoomTitle: scriptJson(words.open.roomTitle),
    openRoomBody: scriptJson(words.open.roomBody),
    openRoomHint: scriptJson(words.open.roomHint),
    openDeviceTitle: scriptJson(words.open.deviceTitle),
    openDeviceBody: scriptJson(words.open.deviceBody),
    openDeviceHint: scriptJson(words.open.deviceHint),
    openInvalidTitle: scriptJson(words.open.invalidTitle),
    openInvalidBody: scriptJson(words.open.invalidBody),
    openCopyLink: scriptJson(words.open.copyLink),
    openCopied: scriptJson(words.attributes.copied),
    tryJs: tryBundle.js,
    tryCss: tryBundle.css,
    tryHomeHref: scriptJson(home),
    tryInstallHref: scriptJson(`${home}#install`),
    tryIconSrc: scriptJson(`${root}icon.svg`),
    tryAssetsOrigin: scriptJson(`${root}try-assets`),
    tryLanguageLinks: scriptJson(tryLanguageLinks),
    tryCopyJson: scriptJson(words.try),
  };
  return template.replace(/\{\{(@?)([\w.]+)\}\}/g, (_, isSpecial: string, key: string) => {
    if (!isSpecial) return wordAt(words, key);
    if (!(key in special)) throw new Error(`No value for {{@${key}}}`);
    return special[key]!;
  });
}

interface DefaultPluginEntry {
  name: string;
  repo: string;
  tag: string;
  commit: string;
}

function gitHeadAt(folder: string): string | null {
  try {
    return execFileSync("git", ["-C", folder, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** Moved into place whole, since parallel site builds (site.spec.ts and browser-share-p2p.spec.ts) read the same cache. */
function cacheView(builtView: string, cached: string) {
  mkdirSync(dirname(cached), { recursive: true });
  const partial = `${cached}.${process.pid}.partial`;
  cpSync(builtView, partial);
  renameSync(partial, cached);
}

/**
 * Bundles the real view of a plugin pinned in plugins/defaults.json so /try/ always renders the exact same UI Mirador
 * ships, without duplicating plugin code. Caches by commit hash under ~/.cache/mirador/site-plugins/.
 */
function copyPinnedPluginView(repo: string, name: string, destination: string) {
  const override = process.env[`MIRADOR_${name.toUpperCase()}_VIEW`];
  if (override && existsSync(override)) {
    cpSync(override, destination);
    return;
  }
  const defaults = JSON.parse(readFileSync(join(repo, "plugins", "defaults.json"), "utf8")) as { plugins: DefaultPluginEntry[] };
  const pinned = defaults.plugins.find((entry) => entry.name === name);
  if (!pinned) throw new Error(`plugins/defaults.json is missing the ${name} plugin entry.`);

  const cacheDir = join(homedir(), ".cache", "mirador", "site-plugins");
  const cached = join(cacheDir, `${name}-${pinned.commit}.js`);
  if (existsSync(cached)) {
    cpSync(cached, destination);
    return;
  }

  for (const candidate of [join(repo, "..", `mirador-${name}`), join(homedir(), ".mirador", "plugins", name)]) {
    const builtView = join(candidate, "dist", "view.js");
    if (existsSync(builtView) && gitHeadAt(candidate) === pinned.commit) {
      cacheView(builtView, cached);
      cpSync(builtView, destination);
      return;
    }
  }

  const work = mkdtempSync(join(tmpdir(), `mirador-site-${name}-`));
  try {
    execFileSync("git", ["clone", "--depth", "1", "--branch", pinned.tag, pinned.repo, work], { stdio: "pipe" });
    const actual = gitHeadAt(work);
    if (actual !== pinned.commit) {
      throw new Error(`Tag ${pinned.tag} of ${pinned.repo} resolved to ${actual}, expected pinned commit ${pinned.commit}.`);
    }
    execFileSync("bun", ["install", "--frozen-lockfile"], { cwd: work, stdio: "pipe" });
    execFileSync("bun", ["run", "build"], { cwd: work, stdio: "pipe" });
    const builtView = join(work, "dist", "view.js");
    cacheView(builtView, cached);
    cpSync(builtView, destination);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function buildTryAssets(repo: string, out: string): Promise<TryBundle> {
  const tryOut = join(out, "try-assets");
  mkdirSync(tryOut, { recursive: true });
  const built = await Bun.build({
    entrypoints: [join(repo, "site", "try", "entry.tsx")],
    outdir: tryOut,
    minify: true,
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    naming: {
      entry: "[name]-[hash].[ext]",
      chunk: "[name]-[hash].[ext]",
      asset: "[name]-[hash].[ext]",
    },
  });
  if (!built.success) {
    throw new Error(`Building /try/ playground failed:\n${built.logs.map((entry) => entry.message).join("\n")}`);
  }
  const js = built.outputs.find((o) => o.kind === "entry-point" && o.path.endsWith(".js"));
  const css = built.outputs.find((o) => o.path.endsWith(".css"));
  if (!js || !css) throw new Error("Expected both JS and CSS outputs from /try/ build.");

  writeFileSync(join(tryOut, "canvas-shell.html"), SITE_CANVAS_SHELL_PAGE);
  cpSync(join(repo, "site", "try", "views"), join(tryOut, "plugins"), { recursive: true });
  for (const name of ["review", "checklist"]) copyPinnedPluginView(repo, name, join(tryOut, "plugins", `${name}.js`));
  const screenshotPkg = dirname(Bun.resolveSync("modern-screenshot/package.json", repo));
  cpSync(join(screenshotPkg, "dist", "index.mjs"), join(tryOut, CAPTURE_LIBRARY_PATH.replace(/^\//, "")));

  return { js: basename(js.path), css: basename(css.path) };
}

/** The canvas shell and libraries a share page's canvas frames load, for browsers reading peer to peer, whose own Mirador serves none. */
function buildCanvasAssets(out: string) {
  const assets = join(out, SITE_CANVAS_ASSETS_PATH.slice(1));
  const at = (path: string) => join(assets, path.slice(1));
  mkdirSync(assets, { recursive: true });
  writeFileSync(at(CANVAS_SHELL_PATH), SITE_CANVAS_SHELL_PAGE);
  Object.entries(CANVAS_ASSET_FOLDERS).forEach(([path, folder]) => cpSync(folder, at(path), { recursive: true }));
  Object.entries(CANVAS_ASSET_FILES).forEach(([path, file]) => cpSync(file, at(path)));
}

/** The page Mirador's share links lead to when they go peer to peer: Mirador's own UI, reading over WebRTC. */
async function buildSharePage(repo: string, out: string) {
  const assets = join(out, "share-assets");
  const built = await Bun.build({
    entrypoints: [join(repo, "site", "share", "entry.tsx")],
    outdir: assets,
    minify: true,
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    naming: { entry: "[name]-[hash].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
  });
  if (!built.success) throw new Error(`Building the /share/ page failed:\n${built.logs.map((entry) => entry.message).join("\n")}`);
  const js = built.outputs.find((output) => output.kind === "entry-point" && output.path.endsWith(".js"));
  const css = built.outputs.find((output) => output.path.endsWith(".css"));
  if (!js || !css) throw new Error("Expected both JS and CSS outputs from the /share/ build.");
  const values: Record<string, string> = {
    js: basename(js.path),
    css: basename(css.path),
    signalSource: new URL(SHARE_SIGNAL).origin.replace(/^http/, "ws"),
    reading: escapeAttribute(JSON.stringify({ signal: SHARE_SIGNAL, iceServers: SHARE_ICE_SERVERS })),
  };
  const page = readFileSync(join(repo, "site", "share.html"), "utf8").replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!(key in values)) throw new Error(`No value for {{${key}}} in site/share.html`);
    return values[key]!;
  });
  mkdirSync(join(out, "share"), { recursive: true });
  writeFileSync(join(out, "share", "index.html"), page);
}

const repo = join(import.meta.dir, "..");
const out = process.argv[2] ?? join(repo, "site-build");

rmSync(out, { recursive: true, force: true });
const excluded = new Set([join(repo, "site", "words"), join(repo, "site", "try"), join(repo, "site", "share"), join(repo, "site", "share.html"), ...PAGES.map((page) => join(repo, "site", page))]);
cpSync(join(repo, "site"), out, { recursive: true, filter: (source) => !excluded.has(source) });
cpSync(join(repo, "docs/screenshots"), join(out, "screenshots"), { recursive: true });
cpSync(join(repo, "desktop/assets/app-icon.svg"), join(out, "icon.svg"));
cpSync(join(repo, "web/favicon.svg"), join(out, "favicon.svg"));

const tryBundle = await buildTryAssets(repo, out);
await buildSharePage(repo, out);
buildCanvasAssets(out);

for (const language of LANGUAGES) {
  for (const page of PAGES) {
    const destination = join(out, folderOf(language), outputOf(page));
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, render(readFileSync(join(repo, "site", page), "utf8"), language, page, tryBundle));
  }
}
console.log(out);
