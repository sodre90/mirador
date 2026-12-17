import type { AppHost } from "../../../shared/apps.ts";

/** A plain-text editor for testing Mirador's Edit action: the document is the file's whole text. */
interface TextFile {
  text: string;
}

const host: AppHost<TextFile> = {
  parse: (text) => ({ text }),
  serialize: ({ text }) => text,
  apply: ({ text }, operation) => {
    const { op, with: replacement } = operation as { op?: unknown; with?: unknown };
    if (op === "set" && typeof replacement === "string") {
      return { document: { text: replacement }, inverse: { op: "set", with: text }, summary: `Set the text to ${replacement.length} characters.`, touched: ["text"] };
    }
    throw new Error('Unknown operation; use { op: "set", with: "<the whole text>" }.');
  },
  describe: ({ text }) => `The file holds ${text.length} characters.`,
};

export default host;
