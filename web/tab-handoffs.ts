/** What a plugin's workspace tab hands to the rest of the page: a conversation to start or open, or words for a composer. */

const START_CONVERSATION = "mirador-tab-start-conversation";
const ADD_TO_COMPOSER = "mirador-tab-add-to-composer";
const OPEN_CONVERSATION = "mirador-plugin-open-conversation";
const OPEN_WORKSPACE = "mirador-plugin-open-workspace";

interface ConversationToOpen {
  conversationId: string;
}

interface WorkspaceToOpen {
  path: string;
}

interface ConversationToStart {
  workspaceId: string;
  prompt: string;
}

interface WordsForComposer {
  conversationId: string;
  text: string;
}

type TakeResult = boolean | Promise<void>;

interface HandOff<Detail> {
  detail: Detail;
  pending?: Promise<void>;
}

/** Throws when no listener took it, so the tab hears that nothing on the page could. */
const handOver = <Detail>(name: string, detail: Detail, nobodyTookIt: string): void | Promise<void> => {
  const handOff: HandOff<Detail> = { detail };
  const taken = !window.dispatchEvent(new CustomEvent<HandOff<Detail>>(name, { detail: handOff, cancelable: true }));
  if (!taken) throw new Error(nobodyTookIt);
  return handOff.pending;
};

export const startConversationFromTab = (workspaceId: string, prompt: string) => {
  if (!prompt.trim()) throw new Error("The message is empty.");
  return handOver<ConversationToStart>(START_CONVERSATION, { workspaceId, prompt }, "Mirador can't start a conversation here.");
};

export const addToComposerFromTab = (conversationId: string, text: string) => {
  if (!text.trim()) throw new Error("There is nothing to add.");
  return handOver<WordsForComposer>(ADD_TO_COMPOSER, { conversationId, text }, "The conversation's composer isn't open.");
};

/** A plugin's view shows the conversation: the page goes to it, unless a canvas window takes it to its main window. */
export function openConversationFromPlugin(conversationId: string) {
  const handOff: HandOff<ConversationToOpen> = { detail: { conversationId } };
  const takenElsewhere = !window.dispatchEvent(new CustomEvent<HandOff<ConversationToOpen>>(OPEN_CONVERSATION, { detail: handOff, cancelable: true }));
  if (!takenElsewhere) location.hash = `#/c/${conversationId}`;
}

/** A plugin's view opens (and adds if needed) a folder as a Mirador workspace. */
export const openWorkspaceFromPlugin = (path: string) => {
  if (!path.trim()) throw new Error("The folder path is empty.");
  return handOver<WorkspaceToOpen>(OPEN_WORKSPACE, { path }, "Mirador can't open a workspace here.");
};

/** `take` says whether it took the hand-off (or returns a promise for an async hand-off); the first to take it ends it. */
export const onConversationToStart = (take: (start: ConversationToStart) => TakeResult) => takeWhen(START_CONVERSATION, take);

export const onWordsForComposer = (take: (words: WordsForComposer) => TakeResult) => takeWhen(ADD_TO_COMPOSER, take);

export const onConversationToOpen = (take: (open: ConversationToOpen) => TakeResult) => takeWhen(OPEN_CONVERSATION, take);

export const onWorkspaceToOpen = (take: (open: WorkspaceToOpen) => TakeResult) => takeWhen(OPEN_WORKSPACE, take);

function takeWhen<Detail>(name: string, take: (detail: Detail) => TakeResult) {
  const handle = (event: Event) => {
    if (event.defaultPrevented) return;
    const handOff = (event as CustomEvent<HandOff<Detail>>).detail;
    const result = take(handOff.detail);
    if (result === true) {
      event.preventDefault();
    } else if (result !== false) {
      handOff.pending = result;
      event.preventDefault();
    }
  };
  window.addEventListener(name, handle);
  return () => window.removeEventListener(name, handle);
}
