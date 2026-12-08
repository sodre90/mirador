import { claudeCommand } from "../acp/claude-program.ts";
import { signInKeptOpenOnFailure } from "../acp/harnesses.ts";
import { commandShell } from "../command-shell.ts";
import { MASKED_SECRET, type PrintedSecret } from "../terminals.ts";

const TOKEN_LEAD = "sk-ant-oat01-";

/** What `claude setup-token` prints as the long-lived token of the Claude subscription the browser signed in. */
const SETUP_TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{16,}/g;

const TOKEN_REACHING_THE_END = /sk-ant-oat01-[A-Za-z0-9_-]*$/;

const LEAD_STARTS = Array.from({ length: TOKEN_LEAD.length - 1 }, (_, cut) => TOKEN_LEAD.slice(0, TOKEN_LEAD.length - 1 - cut));

/** Where the output's end may begin a token that the output after it goes on with; its length where it can't. */
function unfinishedTokenAt(output: string) {
  const reachingTheEnd = TOKEN_REACHING_THE_END.exec(output);
  if (reachingTheEnd) return reachingTheEnd.index;
  return output.length - (LEAD_STARTS.find((start) => output.endsWith(start))?.length ?? 0);
}

type Masking = (output: string, more: boolean, caught: (token: string) => void) => { shown: string; held: string };

const masked: Masking = (output, more, caught) => {
  const heldFrom = more ? unfinishedTokenAt(output) : output.length;
  const shown = output.slice(0, heldFrom).replace(SETUP_TOKEN, (token) => {
    caught(token);
    return MASKED_SECRET;
  });
  return { shown, held: output.slice(heldFrom) };
};

/**
 * What Windows' console puts between two pieces of a token a program writes: a title, and the modes of the cursor's
 * showing (25), focus reports (1004) and Windows' own key reports (9001). None moves the cursor, so the token goes on
 * after it. A title that holds a token's lead is left to be read as text.
 */
const STAYING_SEQUENCE = /\x1b\[\?(?:25|1004|9001)[hl]|\x1b\][02];(?:(?!sk-ant-oat01-)[^\x07\x1b])*(?:\x07|\x1b\\)/g;
/** The start of one at the output's end, which waits for the output after it. */
const UNFINISHED_SEQUENCE = /\x1b(?:\[(?:\?\d{0,4})?|\](?:[02](?:;[^\x07\x1b]*\x1b?)?)?)?$/;

/** The output without its staying sequences, and where in the output each character left was. */
function withoutStayingSequences(output: string) {
  const places: number[] = [];
  let read = 0;
  const readTo = (end: number) => {
    while (read < end) places.push(read++);
  };
  const text = output.replace(STAYING_SEQUENCE, (sequence: string, at: number) => {
    readTo(at);
    read += sequence.length;
    return "";
  });
  readTo(output.length);
  return { text, places };
}

const TOKEN_CHARACTER = /[A-Za-z0-9_-]/;

/** As `unfinishedTokenAt`, of the text's last word alone, so output full of token leads takes no longer than other output. */
function unfinishedTokenInLastWordAt(text: string) {
  let wordAt = text.length;
  while (wordAt > 0 && TOKEN_CHARACTER.test(text[wordAt - 1]!)) wordAt--;
  return wordAt + unfinishedTokenAt(text.slice(wordAt));
}

/** A token goes on over staying sequences, which show after its mask. */
const maskedOnWindows: Masking = (output, more, caught) => {
  const end = (more ? UNFINISHED_SEQUENCE.exec(output)?.index : undefined) ?? output.length;
  const { text, places } = withoutStayingSequences(output.slice(0, end));
  const heldFrom = more ? unfinishedTokenInLastWordAt(text) : text.length;
  const heldAt = places[heldFrom] ?? end;
  let shown = "";
  let read = 0;
  for (const { 0: token, index } of text.slice(0, heldFrom).matchAll(SETUP_TOKEN)) {
    caught(token);
    const [from, to] = [places[index]!, places[index + token.length - 1]! + 1];
    shown += output.slice(read, from) + MASKED_SECRET + (output.slice(from, to).match(STAYING_SEQUENCE) ?? []).join("");
    read = to;
  }
  return { shown: shown + output.slice(read, heldAt), held: output.slice(heldAt) };
};

/** The output of `claude setup-token`, each token it prints going to `caught`, whole even where its output cuts it in two. */
export const setupTokenCaught = (caught: (token: string) => void, platform = process.platform): PrintedSecret => ({
  masked: (output, more) => (platform === "win32" ? maskedOnWindows : masked)(output, more, caught),
});

/** Its terminal is at least this wide, so the token it prints stays whole on one line, where it is caught and masked. */
export const SANDBOX_SIGN_IN_COLUMNS = 240;

/** While one runs in the conversation's terminals, asking again shows it. */
export const SANDBOX_SIGN_IN_KEY = "sandbox sign-in";

/** `claude setup-token` of the profile's Claude Code, its tab kept open where it fails. */
export const sandboxSignInCommand = (environment: Record<string, string>) =>
  signInKeptOpenOnFailure(claudeCommand(environment.CLAUDE_CODE_EXECUTABLE!, "setup-token"), commandShell(() => "/bin/sh", environment));
