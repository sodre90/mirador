import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAsset, serveCanvasAssets } from "../host/canvas/assets.ts";
import { APP_STORAGE_CHARACTERS, type AppStorageItems } from "../shared/apps.ts";
import {
  APP_ANSWER_MS,
  appAnswerFailedMessage,
  appAnswerMessage,
  appFileFailedMessage,
  appFileMessage,
  appStateMessage,
  appViewPage,
  BLANK_SIDES_SCRIPT,
  buildCanvasDocument,
  CANVAS_MESSAGE_SOURCE,
  CANVAS_SHELL_PAGE,
  CANVAS_SHELL_PATH,
  canvasShellUrl,
  DIAGRAM_ERRORS_SCRIPT,
  engineScrollsCanvasFrames,
  HIDDEN_ERROR_SCRIPT,
  LAYOUT_SPILLS_SCRIPT,
  pageSpillsOf,
  TEXT_CONTRAST_SCRIPT,
  pluginItemPage,
  pluginWindowPage,
  workspaceTabPage,
} from "../shared/canvas-document.ts";

const assetsOrigin = "http://127.0.0.1:4601";

describe("buildCanvasDocument", () => {
  test("only a markable page lets the user mark part of it, with the marking script before the agent's markup", () => {
    const marked = buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light", { markable: true });
    expect(marked).toContain('document.createElement("mirador-marks")');
    expect(marked.indexOf('document.createElement("mirador-marks")')).toBeLessThan(marked.indexOf("<p>plan</p>"));
    expect(buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light")).not.toContain('document.createElement("mirador-marks")');
  });

  test("only a page that follows the text size cancels the browser's zoom keys, so they size the canvas alone", () => {
    const cancel = "if (zoomKeys(event)) event.preventDefault();";
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true })).toContain(cancel);
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light")).not.toContain(cancel);
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { fitsContent: true })).not.toContain(cancel);
    const keys = buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true });
    expect(keys).toContain('(["Equal", "NumpadAdd"].includes(event.code) || (!event.shiftKey && ["Minus", "NumpadSubtract", "Digit0", "Numpad0"].includes(event.code)))');
  });

  test("only a page that follows the text size has its viewport units read the frame's and its window-sized canvases marked", () => {
    const page = '<style>#screen{height:100vh}</style><div style="width:100vw"></div>';
    const following = buildCanvasDocument(page, "item", assetsOrigin, "light", { followsTextSize: true });
    expect(following).toContain("#screen{height:calc(100 * var(--mirador-vh))}");
    expect(following).toContain('<div style="width:calc(100 * var(--mirador-vw))"></div>');
    expect(following).toContain("markWindowSizedCanvases");
    const sized = buildCanvasDocument(page, "item", assetsOrigin, "light", { fitsContent: true });
    expect(sized).toContain("#screen{height:calc(100 * var(--mirador-vh))}");
    const own = buildCanvasDocument(page, "item", assetsOrigin, "light");
    expect(own).toContain(page);
    expect(own).not.toContain("markWindowSizedCanvases");
  });

  test("only a frame sized to its content keeps the window's first size, also one that doesn't follow the text size", () => {
    const pinning = "pinWindowSize";
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true, fitsContent: true })).toContain(pinning);
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { fitsContent: true })).toContain(pinning);
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true })).not.toContain(pinning);
  });

  test("only a page in a frame sized to its content is measured again as it changes, not only as its box resizes", () => {
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { fitsContent: true })).toContain("const contentWatcher = true");
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true })).toContain("const contentWatcher = false");
  });

  test("only a page in a frame sized to its content is measured as it would be laid out in its room", () => {
    const laysOutInRoom = /max-width:calc\(100 \* var\(--mirador-vw\)\)/;
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { fitsContent: true })).toMatch(laysOutInRoom);
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true })).not.toMatch(laysOutInRoom);
  });

  test("only a page in a frame sized to its content has the viewport lengths it writes after load rewritten", () => {
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { fitsContent: true })).toContain("rewriteViewportUnits(changes)");
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { followsTextSize: true })).not.toContain("rewriteViewportUnits(changes)");
  });

  test("puts the CSP before any agent markup, even for a full document with its own doctype", () => {
    const document = buildCanvasDocument("<!DOCTYPE html><html><head><script>evil()</script></head></html>", "item", assetsOrigin, "light");
    expect(document.startsWith("<!doctype html>\n<meta http-equiv=\"Content-Security-Policy\"")).toBe(true);
    expect(document.match(/<!doctype/gi)).toHaveLength(1);
    expect(document.indexOf("connect-src 'none'")).toBeLessThan(document.indexOf("evil()"));
  });

  test("lets images and media load from where the canvas assets stream an app's files, and from nowhere else on the network", () => {
    const document = buildCanvasDocument("<p>", "item", assetsOrigin, "light");
    expect(document).toContain(`img-src data: blob: ${assetsOrigin}/media/;`);
    expect(document).toContain(`media-src data: blob: ${assetsOrigin}/media/;`);
    expect(document).toContain("default-src 'none'");
  });

  test("a plugin's view may load images from other sites, while Settings let them load; nothing else on the network opens to it", () => {
    const document = buildCanvasDocument("<p>", "item", assetsOrigin, "light", { policy: { imagesFromOtherSites: true } });
    expect(document).toContain(`img-src data: blob: ${assetsOrigin}/media/ https: http:;`);
    expect(document).toContain(`media-src data: blob: ${assetsOrigin}/media/;`);
    expect(document).toContain("connect-src 'none'");
  });

  test("maps three and its addons to the assets origin", () => {
    const document = buildCanvasDocument("<p>", "item", assetsOrigin, "light");
    expect(document).toContain(`"three":"${assetsOrigin}/three/build/three.module.js"`);
    expect(document).toContain(`"three/addons/":"${assetsOrigin}/three/addons/"`);
  });

  test("a padded page keeps its side spacing on html, ahead of the agent's own styles; other pages are left as the agent wrote them", () => {
    const agentStyle = "<style>body{margin:0}</style>";
    const padded = buildCanvasDocument(agentStyle, "item", assetsOrigin, "light", { padded: true });
    expect(padded.indexOf("html{padding:0 8px}body{margin-left:0;margin-right:0}")).toBeGreaterThan(-1);
    expect(padded.indexOf("html{padding:0 8px}")).toBeLessThan(padded.indexOf(agentStyle));
    expect(buildCanvasDocument(agentStyle, "item", assetsOrigin, "light")).not.toContain("html{padding");
  });

  test("a page opens zoomed to the text size Settings chose, and at its own size without one", () => {
    expect(buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light", { textScale: 1.4 })).toContain("zoomTo(1.4);");
    expect(buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light")).toContain("zoomTo(1);");
  });

  test("embeds the item id safely in the error reporter", () => {
    const document = buildCanvasDocument("<p>", '"; alert(1); "', assetsOrigin, "light");
    expect(document).toContain(JSON.stringify('"; alert(1); "'));
  });

  test("carries the text finder, which marks its matches with highlights of their own, not the page's DOM", () => {
    const document = buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light");
    expect(document).toContain('if (data.kind === "find") runFind(data);');
    expect(document).toContain('if (data.kind === "find-at") runFindAt(data);');
    expect(document).toContain('if (data.kind === "find-clear") clearFind();');
    expect(document).toContain("::highlight(mirador-find){background:#fde68a;color:#000}");
    expect(document).toContain("::highlight(mirador-find-current){background:#f97316;color:#000}");
  });

  test("only a page the panel finds in stops the browser's own find, so other frames' find handlers get Ctrl+F and ⌘F uncancelled", () => {
    const cancelsFind = "if (findKeys(event)) event.preventDefault();";
    expect(buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light", { panelFinds: true })).toContain(cancelsFind);
    expect(buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light", { markable: true })).not.toContain(cancelsFind);
    expect(buildCanvasDocument("<p>plan</p>", "item", assetsOrigin, "light")).not.toContain(cancelsFind);
  });

  test("a page finds out whether the engine scrolls it, and scrolls where it does not, unless the engine is known to scroll it", () => {
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light")).toContain("const engineScrollsItself = false");
    expect(buildCanvasDocument("<p>", "item", assetsOrigin, "light", { engineScrollsItself: true })).toContain("const engineScrollsItself = true");
  });
});

describe("engineScrollsCanvasFrames", () => {
  test("Blink and Gecko scroll a canvas page's frame by themselves, in every browser built on them", () => {
    for (const userAgent of [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chromium/135.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0",
      "Mozilla/5.0 (Android 14; Mobile; rv:136.0) Gecko/136.0 Firefox/136.0",
    ]) expect(engineScrollsCanvasFrames(userAgent), userAgent).toBe(true);
  });

  test("WebKit may not, in Safari, the desktop app, Linux browsers and every iPhone or iPad browser alike, nor may an engine the user agent does not name", () => {
    for (const userAgent of [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/135.0.7049.83 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/136.0 Mobile/15E148 Safari/605.1.15",
      "Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 EdgiOS/135.0.3179.85 Mobile/15E148 Safari/605.1.15",
      "",
    ]) expect(engineScrollsCanvasFrames(userAgent), userAgent).toBe(false);
  });
});

interface PageScript {
  text: string;
  src: string;
  type: string;
}
type HiddenErrorMessage = (pageScripts: PageScript[], freshScripts: PageScript[]) => string;
const hiddenErrorMessage = new Function(`${HIDDEN_ERROR_SCRIPT}; return hiddenErrorMessage;`)() as HiddenErrorMessage;
const pageScript = (text: string, { src = "", type = "" } = {}): PageScript => ({ text, src, type });
const HIDDEN_THROW = "A script on the page threw an error; this browser hides its message.";

describe("hiddenErrorMessage", () => {
  test("names the syntax error WebKit hid, as WebKit's own parser words it, and the script it is in", () => {
    const fine = pageScript("const ok = 1;");
    const broken = pageScript('draw("c1", [[[p32, "l32"]], [[p8, "l8"]]]], 200);', { type: "text/javascript" });
    expect(hiddenErrorMessage([fine, broken], [broken])).toBe(
      "SyntaxError: Unexpected token ']'. Expected ')' to end an argument list. (script 2 on the page)",
    );
  });

  test("a script that parses threw as it ran, which WebKit does not tell", () => {
    const thrower = pageScript("undefinedFunction();");
    expect(hiddenErrorMessage([thrower], [thrower])).toBe(HIDDEN_THROW);
  });

  test("only the page's own classic scripts are parsed again: not one loaded from elsewhere, a module or data", () => {
    const scripts = [
      pageScript("", { src: "https://assets/d3.min.js" }),
      pageScript("import { x } from 'y'; x(", { type: "module" }),
      pageScript("{ not js", { type: "application/json" }),
    ];
    expect(hiddenErrorMessage(scripts, scripts)).toBe(HIDDEN_THROW);
  });
});

type Box = Record<"left" | "top" | "right" | "bottom", number>;
type AreaWithoutBlankSides = (pixels: Uint32Array, width: number, wholeBoxes: Box[], margin: number) => Record<"left" | "top" | "width" | "height", number>;
const areaWithoutBlankSides = new Function(`${BLANK_SIDES_SCRIPT}; return areaWithoutBlankSides;`)() as AreaWithoutBlankSides;

describe("areaWithoutBlankSides", () => {
  const pixelsOf = (rows: string[]) => Uint32Array.from(rows.join(""), (pixel) => pixel.charCodeAt(0));
  const areaOf = (rows: string[], { whole = [] as Box[], margin = 0 } = {}) => areaWithoutBlankSides(pixelsOf(rows), rows[0]!.length, whole, margin);

  const column = [
    "........", //
    "...##...",
    "..#.....",
    "........",
    "........",
  ];

  test("cuts the blank on all four sides of what is drawn", () => {
    expect(areaOf(column)).toEqual({ left: 2, top: 1, width: 3, height: 2 });
  });

  test("keeps a margin of blank, as much as each side has", () => {
    expect(areaOf(column, { margin: 1 })).toEqual({ left: 1, top: 0, width: 5, height: 4 });
    expect(areaOf(column, { margin: 2 })).toEqual({ left: 0, top: 0, width: 7, height: 5 });
  });

  test("a margin that ends between two pixels keeps the pixel it ends in", () => {
    expect(areaOf(["........", "....#...", "........"], { margin: 1.5 })).toEqual({ left: 2, top: 0, width: 5, height: 3 });
  });

  test("keeps the boxes to keep whole, up to the picture's edges", () => {
    expect(areaOf(column, { whole: [{ left: 1.5, top: 1, right: 20, bottom: 3.5 }] })).toEqual({ left: 1, top: 1, width: 7, height: 3 });
  });

  test("what reaches a side keeps that side", () => {
    expect(areaOf(["......", "##....", "......"])).toEqual({ left: 0, top: 1, width: 2, height: 1 });
    expect(areaOf(["......", "....##", "......"])).toEqual({ left: 4, top: 1, width: 2, height: 1 });
  });

  test("a picture whose corners differ, as under a full-width header, stays whole", () => {
    expect(areaOf(["######", "..#...", "......"])).toEqual({ left: 0, top: 0, width: 6, height: 3 });
  });

  test("a picture all of one colour stays whole", () => {
    expect(areaOf(["....", "...."])).toEqual({ left: 0, top: 0, width: 4, height: 2 });
  });
});

interface MermaidStub {
  parseError?: (error: unknown) => void;
  run: () => Promise<void>;
  render: () => Promise<void>;
}
interface DiagramErrors {
  hearDiagrams: (mermaid: MermaidStub, record: (message: string) => void) => void;
  toldOfDiagram: (message: string) => boolean;
  stopHearingDiagrams: () => void;
  drawsUnderWay: () => number;
}
const diagramErrors = () =>
  new Function(
    `const messageOf = (error) => String((error && error.message) || error); ${DIAGRAM_ERRORS_SCRIPT}; return { hearDiagrams, toldOfDiagram, stopHearingDiagrams, drawsUnderWay };`,
  )() as DiagramErrors;

describe("hearDiagrams", () => {
  const PARSE_ERROR = "Parse error on line 3:\n...]B --> F[mongodump | age]";

  function hear(mermaid: MermaidStub = { run: async () => {}, render: async () => {} }) {
    const { hearDiagrams, toldOfDiagram, stopHearingDiagrams, drawsUnderWay } = diagramErrors();
    const recorded: string[] = [];
    const record = (message: string) => {
      if (!toldOfDiagram(message)) recorded.push(message);
    };
    hearDiagrams(mermaid, record);
    return { mermaid, recorded, record, hearDiagrams, stopHearingDiagrams, drawsUnderWay };
  }

  test("a diagram's error is recorded once, however Mermaid and the page tell it again", () => {
    const { mermaid, recorded, record } = hear();
    mermaid.parseError?.(new Error(PARSE_ERROR));
    mermaid.parseError?.(PARSE_ERROR);
    mermaid.parseError?.({ str: PARSE_ERROR, message: PARSE_ERROR });
    record(`Unhandled promise rejection: ${PARSE_ERROR}`);
    record(`Mermaid failed ${PARSE_ERROR}`);
    expect(recorded).toEqual([`Mermaid: ${PARSE_ERROR}`]);
  });

  test("each diagram's own error is recorded, and so are errors that are not Mermaid's", () => {
    const { mermaid, recorded, record } = hear();
    mermaid.parseError?.(new Error(PARSE_ERROR));
    mermaid.parseError?.(new Error("No diagram type detected"));
    record("Uncaught ReferenceError: draw is not defined (line 4)");
    expect(recorded).toEqual([`Mermaid: ${PARSE_ERROR}`, "Mermaid: No diagram type detected", "Uncaught ReferenceError: draw is not defined (line 4)"]);
  });

  test("draws count until they settle, a failed one too, which the page still gets to handle", async () => {
    let finishDrawing = () => {};
    const { mermaid, drawsUnderWay } = hear({
      run: () => new Promise((resolve) => (finishDrawing = resolve)),
      render: () => Promise.reject(new Error(PARSE_ERROR)),
    });
    const run = mermaid.run();
    const render = mermaid.render();
    expect(drawsUnderWay()).toBe(2);
    await expect(render).rejects.toThrow(PARSE_ERROR);
    expect(drawsUnderWay()).toBe(1);
    finishDrawing();
    await run;
    expect(drawsUnderWay()).toBe(0);
  });

  test("once the page has reported, what it fails to draw is its own to show, and what its script says of it is recorded as any error", () => {
    const { mermaid, recorded, record, stopHearingDiagrams } = hear();
    stopHearingDiagrams();
    mermaid.parseError?.(new Error(PARSE_ERROR));
    expect(recorded).toEqual([]);
    record(`Unhandled promise rejection: ${PARSE_ERROR}`);
    expect(recorded).toEqual([`Unhandled promise rejection: ${PARSE_ERROR}`]);
  });

  test("a library heard already is left as it is, and one loaded anew is heard", () => {
    const { mermaid, recorded, record, hearDiagrams } = hear();
    const { run } = mermaid;
    hearDiagrams(mermaid, record);
    expect(mermaid.run).toBe(run);
    const loadedAnew: MermaidStub = { run: async () => {}, render: async () => {} };
    hearDiagrams(loadedAnew, record);
    loadedAnew.parseError?.(new Error(PARSE_ERROR));
    expect(recorded).toEqual([`Mermaid: ${PARSE_ERROR}`]);
  });
});

type ReadableTextColor = (color: string, backgrounds: string[], scheme: "light" | "dark") => string | null;
const readableTextColor = new Function(`${TEXT_CONTRAST_SCRIPT}; return readableTextColor;`)() as ReadableTextColor;

describe("readableTextColor", () => {
  test("dark theme text on a light code background takes the light theme's text colour", () => {
    expect(readableTextColor("rgb(236, 236, 236)", ["rgb(244, 244, 245)", "rgb(17, 17, 17)"], "dark")).toBe("rgb(23, 23, 23)");
  });

  test("light theme text on a dark code block takes the dark theme's text colour", () => {
    expect(readableTextColor("rgb(23, 23, 23)", ["rgb(29, 33, 40)"], "light")).toBe("rgb(236, 236, 236)");
  });

  test("muted text that still reads is left as the page has it", () => {
    expect(readableTextColor("rgb(115, 115, 115)", ["rgb(255, 255, 255)"], "light")).toBeNull();
    expect(readableTextColor("rgb(139, 148, 158)", ["rgb(17, 17, 17)"], "dark")).toBeNull();
    expect(readableTextColor("rgb(153, 153, 153)", ["rgb(255, 255, 255)"], "light")).toBeNull();
  });

  test("grey text that all but vanishes into the background takes the theme text colour", () => {
    expect(readableTextColor("rgb(68, 68, 68)", ["rgb(17, 17, 17)"], "dark")).toBe("rgb(236, 236, 236)");
    expect(readableTextColor("rgb(170, 170, 170)", ["rgb(255, 255, 255)"], "light")).toBe("rgb(23, 23, 23)");
  });

  test("a see-through background is judged with what shows through it", () => {
    expect(readableTextColor("rgb(236, 236, 236)", ["rgba(255, 255, 255, 0.9)", "rgba(0, 0, 0, 0)", "rgb(17, 17, 17)"], "dark")).toBe("rgb(23, 23, 23)");
    expect(readableTextColor("rgb(236, 236, 236)", ["rgba(255, 255, 255, 0.05)", "rgb(17, 17, 17)"], "dark")).toBeNull();
  });

  test("with no background of its own all the way out, the text is judged on the theme's page colour", () => {
    expect(readableTextColor("rgb(240, 240, 240)", ["rgba(0, 0, 0, 0)"], "light")).toBe("rgb(23, 23, 23)");
    expect(readableTextColor("rgb(240, 240, 240)", ["rgba(0, 0, 0, 0)"], "dark")).toBeNull();
  });

  test("leaves text alone that is meant to be faint or whose colours it cannot read", () => {
    expect(readableTextColor("rgba(0, 0, 0, 0)", ["rgb(255, 255, 255)"], "light")).toBeNull();
    expect(readableTextColor("rgba(255, 255, 255, 0.3)", ["rgb(255, 255, 255)"], "light")).toBeNull();
    expect(readableTextColor("oklch(0.95 0 0)", ["rgb(255, 255, 255)"], "light")).toBeNull();
    expect(readableTextColor("rgb(250, 250, 250)", ["color(srgb 1 1 1)"], "light")).toBeNull();
  });
});

describe("resolveAsset", () => {
  test("serves library files", () => {
    expect(resolveAsset("/d3.min.js")).toEndWith(join("d3", "dist", "d3.min.js"));
    expect(resolveAsset("/three/addons/controls/OrbitControls.js")).toEndWith(join("three", "examples", "jsm", "controls", "OrbitControls.js"));
  });

  test("refuses paths outside the mounted directories", () => {
    expect(resolveAsset("/three/addons/../../package.json")).toBeNull();
    expect(resolveAsset("/three/addons/%2e%2e/%2e%2e/package.json")).toBeNull();
    expect(resolveAsset("/etc/passwd")).toBeNull();
  });
});

describe("serveCanvasAssets", () => {
  test("serves the shell canvas frames load with the canvas policy, sandboxed wherever it is framed, and never from a cache", async () => {
    const server = serveCanvasAssets(0);
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}${CANVAS_SHELL_PATH}`);
      const policy = response.headers.get("content-security-policy");
      // 'self' alone matches nothing in a sandboxed frame on WebKit, which there blocks every library: the address the request came in on is named beside it.
      expect(policy).toContain(`script-src 'unsafe-inline' 'unsafe-eval' blob: 'self' http://127.0.0.1:${server.port}`);
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toContain(`media-src data: blob: http://127.0.0.1:${server.port}/media/;`);
      expect(policy).toEndWith("sandbox allow-scripts");
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.text()).toBe(CANVAS_SHELL_PAGE);
    } finally {
      server.stop(true);
    }
  });

  test("serves the shell with images from other sites let in only when its address asks for them", async () => {
    const server = serveCanvasAssets(0);
    const origin = `http://127.0.0.1:${server.port}`;
    try {
      const policyAt = async (url: string) => (await fetch(url)).headers.get("content-security-policy");
      expect(await policyAt(canvasShellUrl(origin, { imagesFromOtherSites: true }))).toContain(`img-src data: blob: ${origin}/media/ https: http:;`);
      expect(await policyAt(canvasShellUrl(origin))).toContain(`img-src data: blob: ${origin}/media/;`);
      expect(await policyAt(`${canvasShellUrl(origin)}?images=other-sites&more`)).toContain(`img-src data: blob: ${origin}/media/;`);
    } finally {
      server.stop(true);
    }
  });

  test("names the addresses pages are given for the assets too, as a proxy in front may hand on a Host of its own", async () => {
    const publicOrigin = "https://mirador.example.com:8443";
    const server = serveCanvasAssets(0, { knownOrigins: [publicOrigin] });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}${CANVAS_SHELL_PATH}`);
      expect(response.headers.get("content-security-policy")).toContain(`'self' http://127.0.0.1:${server.port} ${publicOrigin};`);
    } finally {
      server.stop(true);
    }
  });

  test("names the relay of a computer showing this machine in its rail, but only one on that computer's loopback", async () => {
    const server = serveCanvasAssets(0);
    try {
      const policyAskedThrough = async (relay: string) =>
        (await fetch(`http://127.0.0.1:${server.port}${CANVAS_SHELL_PATH}`, { headers: { "mirador-canvas-assets-origin": relay } })).headers.get("content-security-policy");
      expect(await policyAskedThrough("http://127.0.0.1:4621")).toContain(`'self' http://127.0.0.1:${server.port} http://127.0.0.1:4621;`);
      expect(await policyAskedThrough("https://elsewhere.example")).not.toContain("elsewhere.example");
    } finally {
      server.stop(true);
    }
  });

  test("streams the file an open app's view was granted, in the ranges asked for, to the sandboxed page, never from a cache", async () => {
    const clip = join(mkdtempSync(join(tmpdir(), "media-")), "clip.webm");
    writeFileSync(clip, "0123456789");
    const granted = "/media/token/clip.webm";
    const server = serveCanvasAssets(0, { appMediaFile: (pathname) => (pathname === granted ? clip : null) });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}${granted}?v=1`, { headers: { Range: "bytes=2-5", Origin: "null" } });
      expect(response.status).toBe(206);
      expect(await response.text()).toBe("2345");
      expect(response.headers.get("content-range")).toBe("bytes 2-5/10");
      expect(response.headers.get("content-type")).toBe("video/webm");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const whole = await fetch(`http://127.0.0.1:${server.port}${granted}`);
      expect([whole.status, await whole.text(), whole.headers.get("accept-ranges")]).toEqual([200, "0123456789", "bytes"]);
      expect((await fetch(`http://127.0.0.1:${server.port}/media/other/clip.webm`)).status).toBe(404);
    } finally {
      server.stop(true);
    }
  });
});

interface FrameWindow {
  mirador: {
    readFile(path: string): Promise<Blob>;
    mediaUrl(path: string): Promise<string>;
    listFiles(): Promise<unknown>;
    onFiles(listener: () => void): () => void;
    gitRefs(): Promise<unknown>;
    readFileAt(ref: string, path: string): Promise<Blob | null>;
    changedSince(ref: string): Promise<unknown>;
    onGitChange(listener: () => void): () => void;
    open(file: string): Promise<void>;
    prompt(text: string, options?: { images?: Blob[] }): Promise<void>;
    select(selection: string | null): void;
    run(task: string): void;
    stopTask(): void;
    storage: Storage;
  };
  localStorage: Storage;
}

/** A sandboxed frame's: reading its localStorage throws. */
const sandboxedWindow = () => Object.defineProperty({}, "localStorage", { configurable: true, get: () => { throw new DOMException("The document is sandboxed", "SecurityError"); } });

/**
 * The app page's bridge, run against a stand-in window whose parent records what the view posts and whose clock the test
 * turns; the page starts with `storage` kept.
 */
function runAppBridge({ storage = {} as AppStorageItems, frameWindow = {} as object } = {}) {
  const posted: Record<string, unknown>[] = [];
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const timers: { fire: () => void; delay: number }[] = [];
  const parent = { postMessage: (message: Record<string, unknown>) => posted.push(message) };
  const setTimer = (fire: () => void, delay: number) => timers.push({ fire, delay });
  const bridge = appViewPage("http://assets/view.js", "app:w1/counter", storage).match(/^<script>([\s\S]*?)<\/script>/)![1]!;
  new Function("window", "parent", "addEventListener", "setTimeout", "clearTimeout", bridge)(frameWindow, parent, (_: string, listener: (typeof listeners)[number]) => listeners.push(listener), setTimer, () => {});
  const answer = (data: unknown, source: unknown = parent) => listeners.forEach((listener) => listener({ source, data }));
  const frame = frameWindow as FrameWindow;
  return { mirador: frame.mirador, frameWindow: frame, posted, answer, timers };
}

const storageSets = (posted: Record<string, unknown>[]) => posted.filter(({ kind }) => kind === "app-storage-set").map(({ key, value }) => [key, value]);

describe("an app view's window.mirador.storage", () => {
  test("starts with what the workspace kept, and reads like localStorage", () => {
    const { storage } = runAppBridge({ storage: { step: "2", panel: "closed" } }).mirador;
    expect([storage.getItem("step"), storage.getItem("missing"), storage.length, storage.key(1), storage.key(5)]).toEqual(["2", null, 2, "panel", null]);
  });

  test("posts each change for the host to keep, as text, and nothing for a change that changes nothing", () => {
    const { mirador, posted } = runAppBridge({ storage: { step: "2" } });
    mirador.storage.setItem("step", "2");
    mirador.storage.setItem("count", 3 as unknown as string);
    mirador.storage.removeItem("step");
    mirador.storage.removeItem("missing");
    expect(mirador.storage.getItem("count")).toBe("3");
    expect(posted.find(({ kind }) => kind === "app-storage-set")).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-storage-set", key: "count", value: "3" });
    expect(storageSets(posted)).toEqual([["count", "3"], ["step", null]]);
  });

  test("clears item by item", () => {
    const { mirador, posted } = runAppBridge({ storage: { a: "1", b: "2" } });
    mirador.storage.clear();
    expect(mirador.storage.length).toBe(0);
    expect(storageSets(posted)).toEqual([["a", null], ["b", null]]);
  });

  test("throws QuotaExceededError for an item that doesn't fit, as localStorage does, and keeps nothing of it", () => {
    const { mirador, posted } = runAppBridge({ storage: { a: "x".repeat(APP_STORAGE_CHARACTERS - 3) } });
    mirador.storage.setItem("b", "y");
    const refusal = (() => {
      try {
        mirador.storage.setItem("c", "z");
      } catch (error) {
        return error as DOMException;
      }
    })();
    expect(refusal?.name).toBe("QuotaExceededError");
    mirador.storage.removeItem("b");
    mirador.storage.setItem("c", "z");
    expect(storageSets(posted)).toEqual([["b", "y"], ["b", null], ["c", "z"]]);
  });

  test("is the view's localStorage, both where the frame's own throws and where the page has a working one, as a WebView does", () => {
    const sandboxed = runAppBridge({ frameWindow: sandboxedWindow() });
    expect(sandboxed.frameWindow.localStorage).toBe(sandboxed.mirador.storage);
    const inAWebView = runAppBridge({ frameWindow: { localStorage: { getItem: () => "the device's" } } });
    expect(inAWebView.frameWindow.localStorage).toBe(inAWebView.mirador.storage);
  });

  test("starts with values that hold a closing script tag", () => {
    const page = appViewPage("http://assets/view.js", "app:w1/counter", { note: "</script><script>alert(1)</script>" });
    expect(page.match(/<\/script>/g)).toHaveLength(2);
    expect(runAppBridge({ storage: { note: "</script>" } }).mirador.storage.getItem("note")).toBe("</script>");
  });
});

describe("an app view's window.mirador.readFile", () => {
  test("posts the request for the path, and resolves with the bytes it is answered with, typed", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const reading = mirador.readFile("textures/1.jpg");
    const request = posted.find(({ kind }) => kind === "app-read-file")!;
    expect(request).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-read-file", requestId: expect.any(String), path: "textures/1.jpg" });
    answer(appFileMessage(request.requestId as string, new TextEncoder().encode("hello").buffer as ArrayBuffer, "image/png"));
    const blob = await reading;
    expect(blob.type).toBe("image/png");
    expect(await blob.text()).toBe("hello");
  });

  test("rejects with the reason it is answered with", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const reading = mirador.readFile("../outside.txt");
    answer(appFileFailedMessage(posted.find(({ kind }) => kind === "app-read-file")!.requestId as string, "../outside.txt is outside the document's folder."));
    await expect(reading).rejects.toThrow("../outside.txt is outside the document's folder.");
  });

  test("keeps two reads apart, and ignores an answer from a window that is not its parent", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const first = mirador.readFile("a.txt");
    const second = mirador.readFile("b.txt");
    const [firstId, secondId] = posted.filter(({ kind }) => kind === "app-read-file").map(({ requestId }) => requestId as string);
    expect(firstId).not.toBe(secondId);
    answer(appFileMessage(firstId!, new ArrayBuffer(1), "text/plain"), {});
    answer(appFileMessage(secondId!, new TextEncoder().encode("b").buffer as ArrayBuffer, "text/plain"));
    expect(await (await second).text()).toBe("b");
    const settled = await Promise.race([first.then(() => "answered"), Bun.sleep(20).then(() => "waiting")]);
    expect(settled).toBe("waiting");
  });

  test("rejects when Mirador doesn't answer in time, as on the phone", async () => {
    const { mirador, timers } = runAppBridge();
    const reading = mirador.readFile("a.txt");
    expect(timers.map(({ delay }) => delay)).toEqual([APP_ANSWER_MS]);
    timers[0]!.fire();
    await expect(reading).rejects.toThrow("Mirador didn't answer the request for a.txt.");
  });
});

describe("an app view's window.mirador.mediaUrl", () => {
  test("asks for the path, and resolves with the address it is answered with", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const asking = mirador.mediaUrl("clips/a.mp4");
    const request = posted.find(({ kind }) => kind === "app-media-url")!;
    expect(request).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-media-url", requestId: expect.any(String), path: "clips/a.mp4" });
    answer(appAnswerMessage(request.requestId as string, "http://assets/media/t/a.mp4?v=1"));
    expect(await asking).toBe("http://assets/media/t/a.mp4?v=1");
  });

  test("rejects with the reason it is answered with, or when Mirador doesn't answer in time", async () => {
    const { mirador, posted, answer, timers } = runAppBridge();
    const refused = mirador.mediaUrl("../a.mp4");
    answer(appAnswerFailedMessage(posted.find(({ kind }) => kind === "app-media-url")!.requestId as string, "../a.mp4 is outside the document's folder."));
    await expect(refused).rejects.toThrow("../a.mp4 is outside the document's folder.");
    const unanswered = mirador.mediaUrl("b.mp4");
    timers.at(-1)!.fire();
    await expect(unanswered).rejects.toThrow("Mirador didn't answer the request for b.mp4.");
  });
});

describe("an app view's window.mirador, for the workspace's files", () => {
  const request = (posted: Record<string, unknown>[], kind: string) => posted.find((message) => message.kind === kind)!;

  test("calls onFiles when the state says the files may have changed, not for the first state nor for other changes", () => {
    const { mirador, answer } = runAppBridge();
    let heard = 0;
    mirador.onFiles(() => heard++);
    answer(appStateMessage({ document: 1, filesChange: 4 }));
    answer(appStateMessage({ document: 2, filesChange: 4 }));
    expect(heard).toBe(0);
    answer(appStateMessage({ document: 2, filesChange: 5 }));
    expect(heard).toBe(1);
  });

  test("lists the files, resolving with the list it is answered with", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const listing = mirador.listFiles();
    const asked = request(posted, "app-list-files");
    expect(asked).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-list-files", requestId: expect.any(String) });
    answer(appAnswerMessage(asked.requestId as string, { files: ["main.tex"], truncated: false }));
    expect(await listing).toEqual({ files: ["main.tex"], truncated: false });
  });

  test("opens another file, resolving once it is open, or rejecting with the reason it isn't", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const opening = mirador.open("chapters/one.tex");
    const asked = request(posted, "app-open");
    expect(asked).toMatchObject({ kind: "app-open", file: "chapters/one.tex" });
    answer(appAnswerMessage(asked.requestId as string, null));
    expect(await opening).toBeUndefined();
    const refused = mirador.open("../out.tex");
    answer(appAnswerFailedMessage(posted.filter(({ kind }) => kind === "app-open").at(-1)!.requestId as string, "../out.tex is outside the workspace."));
    await expect(refused).rejects.toThrow("../out.tex is outside the workspace.");
  });
});

describe("an app view's window.mirador, for the workspace's git", () => {
  const request = (posted: Record<string, unknown>[], kind: string) => posted.find((message) => message.kind === kind)!;

  test("reads the refs, resolving with what it is answered with, null outside a repository", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const reading = mirador.gitRefs();
    const asked = request(posted, "app-git-refs");
    expect(asked).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-git-refs", requestId: expect.any(String) });
    const refs = { head: "abc", tags: [{ name: "v1", commit: "abc", date: "2026-01-01T00:00:00+00:00" }] };
    answer(appAnswerMessage(asked.requestId as string, refs));
    expect(await reading).toEqual(refs);
    const outside = mirador.gitRefs();
    answer(appAnswerMessage(posted.filter(({ kind }) => kind === "app-git-refs").at(-1)!.requestId as string, null));
    expect(await outside).toBeNull();
  });

  test("reads a file at a ref, resolving with a Blob of its bytes", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const reading = mirador.readFileAt("v1", "main.tex");
    const asked = request(posted, "app-git-file");
    expect(asked).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-git-file", requestId: expect.any(String), ref: "v1", path: "main.tex" });
    answer(appFileMessage(asked.requestId as string, new TextEncoder().encode("old").buffer as ArrayBuffer, "text/plain"));
    expect(await (await reading)!.text()).toBe("old");
  });

  test("reads a file at a ref as null when it isn't there, and rejects with the reason it is refused", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const missing = mirador.readFileAt("v1", "new.tex");
    answer(appAnswerMessage(request(posted, "app-git-file").requestId as string, null));
    expect(await missing).toBeNull();
    const refused = mirador.readFileAt("-x", "a.tex");
    answer(appAnswerFailedMessage(posted.filter(({ kind }) => kind === "app-git-file").at(-1)!.requestId as string, "-x isn't a git ref a view may name."));
    await expect(refused).rejects.toThrow("-x isn't a git ref a view may name.");
  });

  test("lists the files changed since a ref", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const listing = mirador.changedSince("v1");
    const asked = request(posted, "app-git-changed");
    expect(asked).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-git-changed", requestId: expect.any(String), ref: "v1" });
    answer(appAnswerMessage(asked.requestId as string, ["a.tex", "b/c.tex"]));
    expect(await listing).toEqual(["a.tex", "b/c.tex"]);
  });

  test("calls onGitChange when the state's git count moves, not for the first state nor for other changes, nor after it is removed", () => {
    const { mirador, answer } = runAppBridge();
    let heard = 0;
    const stop = mirador.onGitChange(() => heard++);
    answer(appStateMessage({ document: 1, gitChange: 0 }));
    answer(appStateMessage({ document: 2, gitChange: 0, filesChange: 3 }));
    expect(heard).toBe(0);
    answer(appStateMessage({ document: 2, gitChange: 1 }));
    expect(heard).toBe(1);
    stop();
    answer(appStateMessage({ document: 2, gitChange: 2 }));
    expect(heard).toBe(1);
  });

  test("doesn't call onGitChange for a host that sends no git count", () => {
    const { mirador, answer } = runAppBridge();
    let heard = 0;
    mirador.onGitChange(() => heard++);
    answer(appStateMessage({ document: 1 }));
    answer(appStateMessage({ document: 2, gitChange: 1 }));
    expect(heard).toBe(0);
  });
});

describe("an app view's window.mirador.prompt", () => {
  test("posts the words with their pictures, and resolves once the panel says the message went", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const frame = new Blob(["png"], { type: "image/png" });
    let sent = false;
    const sending = mirador.prompt("What is here?", { images: [frame] }).then(() => (sent = true));
    const request = posted.find(({ kind }) => kind === "app-prompt")!;
    expect(request).toEqual({ source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-prompt", requestId: expect.any(String), text: "What is here?", images: [frame] });
    await Bun.sleep(5);
    expect(sent).toBe(false);
    answer(appAnswerMessage(request.requestId as string, null));
    await sending;
    expect(sent).toBe(true);
  });

  test("sends words alone, and rejects with the reason the message can't go", async () => {
    const { mirador, posted, answer } = runAppBridge();
    const sending = mirador.prompt("Hello");
    const request = posted.find(({ kind }) => kind === "app-prompt")!;
    expect(request.images).toEqual([]);
    answer(appAnswerFailedMessage(request.requestId as string, "A message can carry at most 4 images."));
    await expect(sending).rejects.toThrow("A message can carry at most 4 images.");
  });
});

describe("an app view's window.mirador.run and stopTask", () => {
  test("post the task to run, and the stop, for the panel to hand on", () => {
    const { mirador, posted } = runAppBridge();
    mirador.run("render");
    mirador.stopTask();
    expect(posted.filter(({ kind }) => kind === "app-run" || kind === "app-stop-task")).toEqual([
      { source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-run", task: "render" },
      { source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-stop-task" },
    ]);
  });
});

describe("an app view's window.mirador.select", () => {
  test("posts what the user has selected, and nothing selected, for the panel to keep for the agent", () => {
    const { mirador, posted } = runAppBridge();
    mirador.select("group living and shape s12");
    mirador.select(null);
    expect(posted.filter(({ kind }) => kind === "app-select")).toEqual([
      { source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-select", selection: "group living and shape s12" },
      { source: CANVAS_MESSAGE_SOURCE, itemId: "app:w1/counter", kind: "app-select", selection: null },
    ]);
  });
});

describe("the messages that answer what an app view asks for", () => {
  test("carry the request id with the bytes and their type, the answer, or the reason", () => {
    const bytes = new ArrayBuffer(2);
    expect(appFileMessage("r1", bytes, "image/png")).toEqual({ source: CANVAS_MESSAGE_SOURCE, kind: "app-file", requestId: "r1", bytes, type: "image/png" });
    expect(appFileFailedMessage("r1", "nope")).toEqual({ source: CANVAS_MESSAGE_SOURCE, kind: "app-file-failed", requestId: "r1", message: "nope" });
    expect(appAnswerMessage("r2", "http://assets/media/t/a.mp4")).toEqual({ source: CANVAS_MESSAGE_SOURCE, kind: "app-answer", requestId: "r2", value: "http://assets/media/t/a.mp4" });
    expect(appAnswerFailedMessage("r2", "nope")).toEqual({ source: CANVAS_MESSAGE_SOURCE, kind: "app-answer-failed", requestId: "r2", message: "nope" });
  });
});

test("a plugin's view can open files only where its page says files open, as Mirador's canvas does and the phone doesn't", () => {
  expect(pluginItemPage("https://assets/view.js", "item-1", { opensFiles: true })).toContain('kind: "item-open-file"');
  expect(pluginItemPage("https://assets/view.js", "item-1")).not.toContain("openFile");
});

test("a plugin's item view can open conversations only where its page says they open, as Mirador's canvas does and an item's own window or the phone doesn't", () => {
  expect(pluginItemPage("https://assets/view.js", "item-1", { opensConversations: true })).toContain('kind: "item-open-conversation"');
  expect(pluginItemPage("https://assets/view.js", "item-1", { opensFiles: true })).not.toContain("openConversation");
  expect(pluginWindowPage("https://assets/view.js", "window-1")).not.toContain("openConversation");
});

test("a plugin's workspace tab can open conversations only where its page says they open, as Mirador's tab does and the phone's doesn't", () => {
  expect(workspaceTabPage("https://assets/view.js", "tab-1", { opensConversations: true })).toContain('kind: "item-open-conversation"');
  expect(workspaceTabPage("https://assets/view.js", "tab-1")).not.toContain("openConversation");
});

test("a plugin's workspace tab and own window expose openWorkspace by default, while canvas items do not, and openWorkspace rejects non-string or empty paths", () => {
  const tab = workspaceTabPage("https://assets/view.js", "tab-1");
  const win = pluginWindowPage("https://assets/view.js", "window-1");
  expect(tab).toContain('kind: "item-open-workspace"');
  expect(tab).toContain('typeof path !== "string" || !path.trim()');
  expect(win).toContain('kind: "item-open-workspace"');
  expect(pluginItemPage("https://assets/view.js", "item-1")).not.toContain("openWorkspace");
});

test("mouse back and forward buttons let a canvas view take them first via preventDefault before stepping canvas pages", () => {
  const doc = buildCanvasDocument("<p>hello</p>", "item-1", assetsOrigin, "light");
  expect(doc).toContain("const taken = event.defaultPrevented;");
  expect(doc).toContain('if (event.isTrusted && !taken) post({ kind: "mouse-step", step });');
});

interface Spill {
  kind: string;
  text: string;
  side: "right" | "left" | "bottom";
  by: number;
  box: string;
  clipped: boolean;
}
const spillLines = new Function(`${LAYOUT_SPILLS_SCRIPT}; return spillLines;`)() as (spills: Spill[], most: number) => string[];

describe("spillLines", () => {
  const badge = (text: string, by: number): Spill => ({ kind: "span.pill", text, side: "right", by, box: "div.card", clipped: false });

  test("says how far each spill reaches past which edge of its box, worst first", () => {
    expect(spillLines([badge("Recommended", 6), badge("Riskier on Mobile", 47)].map((spill, index) => ({ ...spill, kind: `span.pill.p${index}` })), 5)).toEqual([
      'span.pill.p1 "Riskier on Mobile" reaches 47px past the right edge of div.card',
      'span.pill.p0 "Recommended" reaches 6px past the right edge of div.card',
    ]);
  });

  test("spills of one kind past the same edge of the same kind of box take one line, told by the worst of them", () => {
    expect(spillLines([badge("Recommended", 6), badge("Strong Alt", 23), badge("Riskier on Mobile", 47)], 5)).toEqual([
      'span.pill "Riskier on Mobile" reaches 47px past the right edge of div.card (and 2 more like it)',
    ]);
  });

  test("a box that clips says how much it hides", () => {
    const code: Spill = { kind: "text in code", text: "192.168.1.165:8123/api/states/lock.main_door", side: "right", by: 70, box: "div.arch-card", clipped: true };
    expect(spillLines([code], 5)).toEqual(['text in code "192.168.1.165:8123/api/states/lock.main…" is cut off by the right edge of div.arch-card, 70px of it hidden']);
  });

  test("an element without text is named alone", () => {
    expect(spillLines([{ kind: "img.chart", text: "", side: "bottom", by: 12, box: "section.panel", clipped: false }], 5)).toEqual(["img.chart reaches 12px past the bottom edge of section.panel"]);
  });

  test("past the most lines, the rest are counted", () => {
    const kinds = ["a", "b", "c", "d"].map((kind, index) => ({ ...badge(kind, 10 + index), kind: `span.${kind}` }));
    expect(spillLines(kinds, 2)).toEqual(['span.d "d" reaches 13px past the right edge of div.card', 'span.c "c" reaches 12px past the right edge of div.card', "and 2 more"]);
  });

  test("a page without spills has nothing to say", () => {
    expect(spillLines([], 5)).toEqual([]);
  });
});

describe("pageSpillsOf", () => {
  test("keeps what the frame posted, rounded and capped", () => {
    const lines = Array.from({ length: 9 }, (_, index) => `line ${index}`);
    expect(pageSpillsOf({ width: 1320.4, lines })).toEqual({ width: 1320, lines: lines.slice(0, 6) });
    expect(pageSpillsOf({ width: 800, lines: ["x".repeat(500)] })?.lines[0]).toHaveLength(300);
  });

  test("anything else a page's own script might post in their place is nothing", () => {
    for (const posted of [null, undefined, "spills", { width: "wide", lines: [] }, { width: 800, lines: "a line" }, { width: 800, lines: [1] }]) {
      expect(pageSpillsOf(posted)).toBeNull();
    }
  });
});
