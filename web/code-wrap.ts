import { storedChoice } from "./stored-choice.ts";

export type CodeWrap = "scroll" | "wrap";

const codeWrap = storedChoice<CodeWrap>("mirador-code-wrap", ["scroll", "wrap"], "scroll");

/** The stylesheet breaks a code block's long lines to fit when set, and otherwise scrolls them sideways; what Copy takes stays as written either way. */
export function applyCodeWrap() {
  document.documentElement.dataset.codeWrap = codeWrap.get();
}

export function setCodeWrap(wrap: CodeWrap) {
  codeWrap.set(wrap);
  applyCodeWrap();
}

export const useCodeWrap = codeWrap.use;
