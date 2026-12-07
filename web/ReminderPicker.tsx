import { useMemo, useState, type Dispatch, type KeyboardEvent } from "react";
import type { Conversation } from "../shared/model.ts";
import { MAX_REMINDER_NOTE_LENGTH, parseReminderTime, reminderPresets, type ReminderMode } from "../shared/reminders.ts";
import { shownTitle } from "./shown-title.ts";
import { t } from "./i18n/index.ts";
import { Modal } from "./Palette.tsx";
import { ReminderCalendar } from "./ReminderCalendar.tsx";
import { lastReminderMode, reminderTimeText, removeReminder, setReminder } from "./reminders.ts";
import type { AppAction } from "./state.ts";
import { useTypingAidAttributes } from "./typing-aids.ts";

const MODES: ReminderMode[] = ["away", "keep"];

/** `YYYY-MM-DDTHH:MM`, local time without a zone, as `datetime-local` speaks it. */
const localInputValue = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/**
 * When to come back to a conversation: typed ("tomorrow 9", "3h"), one of the presets, or a date and time; whether it
 * waits put away or in the list; and a note for then. Enter with nothing typed takes the highlighted preset.
 */
export function ReminderPicker({
  conversation,
  morning,
  typed,
  dispatch,
  onClose,
}: {
  conversation: Conversation;
  morning: number;
  typed?: { text?: string; mode?: ReminderMode };
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const words = t.reminders;
  const typingAidAttributes = useTypingAidAttributes();
  const existing = conversation.reminder && !conversation.reminder.due ? conversation.reminder : null;
  const [now] = useState(() => new Date());
  const presets = useMemo(() => reminderPresets(now, morning), [now, morning]);
  const [text, setText] = useState(typed?.text ?? "");
  const [highlighted, setHighlighted] = useState(0);
  const [mode, setMode] = useState<ReminderMode>(typed?.mode ?? existing?.mode ?? lastReminderMode());
  const [note, setNote] = useState(existing?.note ?? "");
  const [pickingDate, setPickingDate] = useState(false);
  const [dateTime, setDateTime] = useState(() => localInputValue(existing ? new Date(existing.at) : presets[0]!.at));

  const parsed = text.trim() ? parseReminderTime(text, now, morning) : null;
  const noteFromText = parsed?.rest ?? "";
  const pickedDate = pickingDate && dateTime ? new Date(dateTime) : null;
  const pickedTimePassed = pickedDate !== null && pickedDate <= now;
  const chosenAt = pickingDate ? (pickedTimePassed ? undefined : (pickedDate ?? undefined)) : (parsed?.at ?? (!text.trim() ? presets[highlighted]?.at : undefined));
  const pickDateIndex = presets.length;
  const pickDateHighlighted = !text.trim() && !pickingDate && highlighted === pickDateIndex;

  const commit = (at: Date | undefined) => {
    if (!at) return;
    const wholeNote = (note.trim() || noteFromText).slice(0, MAX_REMINDER_NOTE_LENGTH);
    onClose();
    setReminder(conversation, { at: at.getTime(), mode, ...(wholeNote && { note: wholeNote }) }, dispatch);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step && !text.trim() && !pickingDate) {
      event.preventDefault();
      setHighlighted((index) => Math.min(Math.max(index + step, 0), pickDateIndex));
    } else if (event.key === "Enter" && !event.shiftKey && !(event.target as Element).closest("button")) {
      event.preventDefault();
      if (pickDateHighlighted) openCalendar();
      else commit(chosenAt);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  /** The calendar takes over from what was typed: its time to start on, and the words after it as the note. */
  const openCalendar = () => {
    if (parsed) setDateTime(localInputValue(parsed.at));
    if (noteFromText && !note.trim()) setNote(noteFromText);
    setText("");
    setPickingDate(true);
  };

  const preview = pickedDate
    ? pickedTimePassed
      ? words.timePassed
      : `→ ${reminderTimeText(pickedDate.getTime(), now)}`
    : text.trim()
      ? parsed
        ? `→ ${reminderTimeText(parsed.at.getTime(), now)}`
        : words.notATime
      : words.typeATime;

  return (
    <Modal label={words.pickerLabel} className="reminder-picker" onClose={onClose} closesOnEscape>
      <div onKeyDown={onKeyDown}>
        <h2>{words.pickerTitle(shownTitle(conversation))}</h2>
        <input
          {...typingAidAttributes}
          autoFocus
          className="reminder-when"
          aria-label={words.when}
          placeholder={words.whenPlaceholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            if (event.target.value.trim()) setPickingDate(false);
          }}
        />
        <p className={`reminder-preview ${(text.trim() && !parsed) || pickedTimePassed ? "invalid" : ""}`} aria-live="polite">
          {preview}
        </p>
        <ul role="listbox" aria-label={words.quickTimes} className={text.trim() || pickingDate ? "dimmed" : ""}>
          {presets.map((preset, index) => (
            <li
              key={preset.id}
              role="option"
              aria-selected={!text.trim() && !pickingDate && index === highlighted}
              className={!text.trim() && !pickingDate && index === highlighted ? "highlighted" : ""}
              onMouseMove={() => setHighlighted(index)}
              onClick={() => commit(preset.at)}
            >
              <span>{words.presets[preset.id]}</span>
              <span className="entry-detail">{reminderTimeText(preset.at.getTime(), now)}</span>
            </li>
          ))}
          <li
            role="option"
            aria-selected={pickingDate || pickDateHighlighted}
            className={pickingDate || pickDateHighlighted ? "highlighted" : ""}
            onMouseMove={() => setHighlighted(pickDateIndex)}
            onClick={openCalendar}
          >
            <span>{words.pickDateTime}</span>
          </li>
        </ul>
        {pickingDate && (
          <ReminderCalendar
            value={dateTime}
            now={now}
            onChange={setDateTime}
            onEnter={(value) => {
              setDateTime(value);
              const at = new Date(value);
              if (at > now) commit(at);
            }}
          />
        )}
        <div className="reminder-modes" role="radiogroup" aria-label={words.mode}>
          {MODES.map((each) => (
            <button key={each} type="button" role="radio" aria-checked={mode === each} className={mode === each ? "on" : ""} onClick={() => setMode(each)}>
              {words.modes[each]}
            </button>
          ))}
        </div>
        <input
          {...typingAidAttributes}
          className="reminder-note"
          aria-label={words.note}
          placeholder={noteFromText || words.note}
          maxLength={MAX_REMINDER_NOTE_LENGTH}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <footer>
          <span className="reminder-keys">{words.keys}</span>
          {existing && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                onClose();
                removeReminder(conversation.id);
              }}
            >
              {words.remove}
            </button>
          )}
          <button type="button" className="primary" disabled={!chosenAt} onClick={() => commit(chosenAt)}>
            {words.set}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
