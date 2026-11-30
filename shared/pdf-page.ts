import { CANVAS_MESSAGE_SOURCE } from "./canvas-document.ts";

/** Where the canvas assets serve pdf.js from; the paths after it are the package's own. */
export const PDFJS_ROOT = "/pdfjs/";

/** The legacy build runs in the older WebKit of some webviews and phones too. */
const LIBRARY_PATH = `${PDFJS_ROOT}legacy/build/pdf.min.mjs`;
const WORKER_PATH = `${PDFJS_ROOT}legacy/build/pdf.worker.min.mjs`;
const DECODERS_PATH = `${PDFJS_ROOT}wasm/`;
/** Where the canvas assets serve Adobe CMap files as JS modules, one `<name>.bcmap.mjs` per `.bcmap`. */
export const PDFJS_CMAPS_PATH = `${PDFJS_ROOT}cmaps/`;
export const PDFJS_CMAP_MODULE_SUFFIX = ".mjs";

/** A canvas page fetches nothing, so it takes the decoders as modules rather than as WebAssembly. */
export const PDFJS_PATHS = [LIBRARY_PATH, WORKER_PATH, `${DECODERS_PATH}jbig2_nowasm_fallback.js`, `${DECODERS_PATH}openjpeg_nowasm_fallback.js`];

/** What the page says, in the app's language. `pageOf` has {page} and {pages} where the numbers go. */
export interface PdfPageWords {
  loading: string;
  needsPassword: string;
  cannotShow: string;
  pageCannotShow: string;
  pageOf: string;
  zoomIn: string;
  zoomOut: string;
  fitWidth: string;
}

/** The PDF, for the page that said with a "pdf-ready" that it listens. */
export const pdfBytesMessage = (bytes: ArrayBuffer) => ({ source: CANVAS_MESSAGE_SOURCE, kind: "pdf-bytes", bytes });

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
const inScript = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

const STYLE = `
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: light-dark(#e9e9ec, #1b1c1f); color: light-dark(#1c1c1e, #ececee); font: 13px system-ui, sans-serif; }
  header { display: flex; align-items: center; gap: 6px; padding: 4px 10px; background: light-dark(#fff, #26272b); border-bottom: 1px solid light-dark(#d9d9de, #3a3b40); }
  header span { flex: 1; font-variant-numeric: tabular-nums; }
  header output { min-width: 3.5em; text-align: center; font-variant-numeric: tabular-nums; }
  header button { font: inherit; color: inherit; background: none; border: 1px solid light-dark(#cfcfd6, #4a4b52); border-radius: 6px; min-width: 28px; height: 26px; padding: 0 8px; cursor: pointer; }
  header button:disabled { opacity: 0.5; cursor: default; }
  #pages { flex: 1; min-height: 0; overflow: auto; padding: 10px; box-sizing: border-box; }
  #note { padding: 24px; text-align: center; }
  [hidden] { display: none !important; }
  .page { position: relative; margin: 0 auto 10px; background: #fff; color: #1c1c1e; box-shadow: 0 1px 4px rgb(0 0 0 / 0.25); overflow: hidden; }
  .page canvas { display: block; width: 100%; height: 100%; }
  .page p { margin: 0; padding: 24px; text-align: center; }
  .textLayer { color-scheme: only light; position: absolute; inset: 0; overflow: clip; line-height: 1; text-align: initial; letter-spacing: normal; word-spacing: normal; text-size-adjust: none; -webkit-text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size)); --min-font-size-inv: calc(1 / var(--min-font-size)); --scale-round-x: 1px; --scale-round-y: 1px; }
  .textLayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; }
  .textLayer > :not(.markedContent), .textLayer .markedContent span:not(.markedContent) { --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height)); --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
  .textLayer .markedContent { display: contents; }
  .textLayer ::selection { background: rgb(0 90 255 / 0.25); }
  .textLayer br::selection { background: transparent; }
`;

/**
 * Pages are drawn as they near the view and let go of as they leave it, so a long document takes no more memory than a
 * short one. pdf.js runs on this page's own thread, where its worker module registers itself: the page may not fetch one.
 */
const SCRIPT = `
  const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  const MOST_PIXELS_IN_A_PAGE = 16_000_000;
  const DRAWN_AROUND_VIEW = "100% 0px";
  const RESIZED_FOR_MS = 120;
  const post = (message) => parent.postMessage({ source, itemId, ...message }, "*");
  const byId = (id) => document.getElementById(id);
  const [box, note, count, level, zoomIn, zoomOut, fitWidth] = ["pages", "note", "count", "level", "zoom-in", "zoom-out", "fit-width"].map(byId);
  const libraries = import(workerUrl).then(() => import(libraryUrl));
  let zoom = 1;
  let width = 0;
  let pages = [];
  let watchPages = () => {};

  const roomWidth = () => {
    const { paddingLeft, paddingRight } = getComputedStyle(box);
    return box.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
  };
  const scaleOf = (page) => (width / page.width) * zoom;
  const sizeElement = (page) => {
    const scale = scaleOf(page);
    page.element.style.width = page.width * scale + "px";
    page.element.style.height = page.height * scale + "px";
    page.element.style.setProperty("--total-scale-factor", scale);
  };
  const showZoom = () => {
    level.textContent = Math.round(zoom * 100) + "%";
    zoomIn.disabled = pages.length === 0 || zoom >= ZOOMS.at(-1);
    zoomOut.disabled = pages.length === 0 || zoom <= ZOOMS[0];
    fitWidth.disabled = pages.length === 0 || zoom === 1;
  };
  const showCount = () => {
    if (pages.length === 0) return;
    const middle = box.getBoundingClientRect().top + box.clientHeight / 2;
    const at = pages.findIndex(({ element }) => element.getBoundingClientRect().bottom >= middle);
    count.textContent = words.pageOf.replace("{page}", (at === -1 ? pages.length - 1 : at) + 1).replace("{pages}", pages.length);
  };
  const keepingPlace = (change) => {
    const place = box.scrollTop / Math.max(1, box.scrollHeight);
    change();
    pages.forEach(sizeElement);
    box.scrollTop = place * box.scrollHeight;
    showZoom();
    showCount();
    watchPages();
  };
  const zoomTo = (next) => keepingPlace(() => (zoom = next));
  zoomIn.onclick = () => zoomTo(ZOOMS.find((each) => each > zoom) ?? zoom);
  zoomOut.onclick = () => zoomTo(ZOOMS.findLast((each) => each < zoom) ?? zoom);
  fitWidth.onclick = () => zoomTo(1);

  let resized = 0;
  new ResizeObserver(() => {
    clearTimeout(resized);
    resized = setTimeout(() => {
      const room = roomWidth();
      if (room > 0 && room !== width) keepingPlace(() => (width = room));
    }, RESIZED_FOR_MS);
  }).observe(box);
  let counting = 0;
  box.addEventListener("scroll", () => {
    cancelAnimationFrame(counting);
    counting = requestAnimationFrame(showCount);
  });

  const letGo = (page) => {
    page.turn += 1;
    page.drawing?.cancel();
    page.element.replaceChildren();
    // pdf.js itself waits for a drawing under way, and keeps what a new one has begun to use.
    page.source?.cleanup();
  };
  const drawnPage = async (pdfjs, pdf, page, turn) => {
    const source = await pdf.getPage(page.number);
    if (turn !== page.turn) return;
    const natural = source.getViewport({ scale: 1 });
    Object.assign(page, { source, width: natural.width, height: natural.height });
    sizeElement(page);
    const viewport = source.getViewport({ scale: scaleOf(page) });
    const sharpness = Math.min(devicePixelRatio, Math.sqrt(MOST_PIXELS_IN_A_PAGE / (viewport.width * viewport.height)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width * sharpness));
    canvas.height = Math.max(1, Math.round(viewport.height * sharpness));
    page.drawing = source.render({ canvas, viewport, transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0] });
    await page.drawing.promise;
    if (turn !== page.turn) return;
    const text = document.createElement("div");
    text.className = "textLayer";
    page.element.replaceChildren(canvas, text);
    // A page whose text cannot be laid out over it is still drawn.
    await new pdfjs.TextLayer({ textContentSource: source.streamTextContent(), container: text, viewport }).render().catch(() => text.remove());
  };
  const drawWith = (pdfjs, pdf) => async (page) => {
    page.turn += 1;
    const { turn } = page;
    page.drawing?.cancel();
    page.element.querySelector(".textLayer")?.remove();
    try {
      await drawnPage(pdfjs, pdf, page, turn);
    } catch (error) {
      if (turn !== page.turn) return;
      const problem = document.createElement("p");
      problem.textContent = words.pageCannotShow;
      page.element.replaceChildren(problem);
    }
  };

  class CMapModules {
    constructor({ cMapUrl }) {
      this.cMapUrl = cMapUrl;
    }
    async fetch({ kind, filename }) {
      if (kind !== "cMapUrl" || !/^[A-Za-z0-9_-]+\\.bcmap$/.test(filename)) throw new Error("Not served: " + filename);
      const { default: encoded } = await import(this.cMapUrl + filename + ".mjs");
      return Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    }
  }

  const show = async (bytes) => {
    const pdfjs = await libraries;
    const pdf = await pdfjs.getDocument({
      data: new Uint8Array(bytes),
      wasmUrl: decodersUrl,
      cMapUrl: cmapsUrl,
      cMapPacked: true,
      BinaryDataFactory: CMapModules,
      useWasm: false,
      useWorkerFetch: false,
      useSystemFonts: true,
    }).promise;
    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    width = roomWidth();
    pages = Array.from({ length: pdf.numPages }, (_, index) => {
      const element = document.createElement("section");
      element.className = "page";
      element.setAttribute("aria-label", words.pageOf.replace("{page}", index + 1).replace("{pages}", pdf.numPages));
      return { element, number: index + 1, width: first.width, height: first.height, near: false, turn: 0, source: null, drawing: null };
    });
    const draw = drawWith(pdfjs, pdf);
    note.hidden = true;
    if (width > 0) pages.forEach(sizeElement);
    box.append(...pages.map(({ element }) => element));
    showZoom();
    showCount();
    const pageOfElement = new Map(pages.map((page) => [page.element, page]));
    const nearing = new IntersectionObserver(
      (entries) =>
        entries.forEach(({ target, isIntersecting }) => {
          const page = pageOfElement.get(target);
          const wasNear = page.near;
          page.near = isIntersecting;
          if (isIntersecting) draw(page);
          else if (wasNear) letGo(page);
        }),
      { root: box, rootMargin: DRAWN_AROUND_VIEW },
    );
    // A page that is near already is drawn again only once it is watched anew; before the pages have a size, all of them would be near.
    watchPages = () => {
      nearing.disconnect();
      if (width > 0) pages.forEach(({ element }) => nearing.observe(element));
    };
    watchPages();
  };

  let started = false;
  addEventListener("message", ({ source: from, data }) => {
    if ((from !== parent && from !== null) || !data || data.source !== source || data.kind !== "pdf-bytes" || started) return;
    started = true;
    show(data.bytes).catch((error) => {
      note.textContent = error && error.name === "PasswordException" ? words.needsPassword : words.cannotShow;
      note.hidden = false;
    });
  });
  libraries.catch(() => {});
  showZoom();
  post({ kind: "pdf-ready" });
`;

/** The page that draws a PDF in a canvas frame, once the panel hands it the bytes. */
export function pdfPage(assetsOrigin: string, itemId: string, words: PdfPageWords) {
  const given = {
    source: CANVAS_MESSAGE_SOURCE,
    itemId,
    words,
    libraryUrl: `${assetsOrigin}${LIBRARY_PATH}`,
    workerUrl: `${assetsOrigin}${WORKER_PATH}`,
    decodersUrl: `${assetsOrigin}${DECODERS_PATH}`,
    cmapsUrl: `${assetsOrigin}${PDFJS_CMAPS_PATH}`,
  };
  const button = (id: string, label: string, text: string) => `<button type="button" id="${id}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">${escapeHtml(text)}</button>`;
  return `<style>${STYLE}</style>
<header><span id="count"></span>${button("zoom-out", words.zoomOut, "−")}<output id="level"></output>${button("zoom-in", words.zoomIn, "+")}${button("fit-width", words.fitWidth, words.fitWidth)}</header>
<main id="pages" tabindex="0"><p id="note">${escapeHtml(words.loading)}</p></main>
<script type="module">
  const { source, itemId, words, libraryUrl, workerUrl, decodersUrl, cmapsUrl } = ${inScript(given)};
${SCRIPT}</script>`;
}
