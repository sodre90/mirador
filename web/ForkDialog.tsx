import { useEffect, useState, type Dispatch, type KeyboardEvent } from "react";
import { compactCommandIn, forkTitle, type ForkChoices } from "../shared/forks.ts";
import type { Conversation } from "../shared/model.ts";
import type { SlashCommand } from "../shared/slash-commands.ts";
import { forkConversation } from "./actions.ts";
import { connection } from "./connection.ts";
import { useClosesAsDialog } from "./desktop-close.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { Modal } from "./Palette.tsx";
import { shownTitle } from "./shown-title.ts";
import type { AppAction } from "./state.ts";
import { NAME_FIELD_ATTRIBUTES } from "./typing-aids.ts";
import { randomId } from "../shared/random-id.ts";

const words = t.shell.forkDialog;

/** The /compact of the conversation's agent: undefined until the host has said which commands it has, null where it has none. */
function useCompactCommand(conversationId: string) {
  const [compact, setCompact] = useState<SlashCommand | null | undefined>(undefined);
  useEffect(() => {
    const requestId = randomId();
    const unsubscribe = connection.onMessage((message) => {
      if (message.type === "slash-commands.listed" && message.requestId === requestId) setCompact(compactCommandIn(message.commands) ?? null);
    });
    connection.send({ type: "slash-commands.list", requestId, conversationId });
    return unsubscribe;
  }, [conversationId]);
  return compact;
}

/** Enter forks from the checkbox too, which browsers don't all take as submitting the form. */
function submitOnEnterInCheckbox(event: KeyboardEvent<HTMLFormElement>) {
  if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.type !== "checkbox") return;
  event.preventDefault();
  event.currentTarget.requestSubmit();
}

/**
 * How to fork the conversation: under which name, and whether the fork starts from its agent's summary of it, kept to
 * a focus where the agent's /compact takes one. A name left as suggested stays the default one, which the agent may
 * still rename as it renames the original.
 */
export function ForkDialog({
  conversation,
  throughTurnSeq,
  dispatch,
  onClose,
}: {
  conversation: Conversation;
  throughTurnSeq?: number;
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const suggestedName = forkTitle(shownTitle(conversation));
  const [typedName, setTypedName] = useState<string | null>(null);
  const [startsFromSummary, setStartsFromSummary] = useState(false);
  const [focus, setFocus] = useState("");
  const compact = useCompactCommand(conversation.id);
  const heading = throughTurnSeq === undefined ? words.heading : words.headingThroughTurn;
  useClosesAsDialog(() => {
    onClose();
    return true;
  });
  const fork = () => {
    const givenName = typedName?.trim();
    const choices: ForkChoices = {
      ...(givenName && givenName !== suggestedName && { title: givenName }),
      ...(startsFromSummary && compact && { summary: { focus } }),
    };
    onClose();
    forkConversation(conversation, dispatch, throughTurnSeq, choices);
  };
  return (
    <Modal label={heading} className="fork-dialog" onClose={onClose} closesOnEscape>
      <h2>{heading}</h2>
      <form
        onKeyDown={submitOnEnterInCheckbox}
        onSubmit={(event) => {
          event.preventDefault();
          fork();
        }}
      >
        <label>
          {words.name}
          <input autoFocus {...NAME_FIELD_ATTRIBUTES} value={typedName ?? suggestedName} onFocus={(event) => event.target.select()} onChange={(event) => setTypedName(event.target.value)} />
        </label>
        <label className="fork-summary-choice" data-hint={compact === null ? hints.forkCannotSummarize : hints.forkFromSummary}>
          <input type="checkbox" checked={startsFromSummary} disabled={!compact} onChange={(event) => setStartsFromSummary(event.target.checked)} />
          {words.startFromSummary}
        </label>
        {startsFromSummary && compact && compact.hint !== null && (
          <label>
            {words.focus}
            <input value={focus} placeholder={words.focusPlaceholder} onChange={(event) => setFocus(event.target.value)} />
          </label>
        )}
        <div className="form-actions">
          <button type="button" className="link" onClick={onClose}>
            {words.cancel}
          </button>
          <button type="submit" className="primary">
            {words.fork}
          </button>
        </div>
      </form>
    </Modal>
  );
}
