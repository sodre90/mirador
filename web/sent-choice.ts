import { useState } from "react";

/** A choice sent to the host, over the value the host kept when it was sent. */
export interface SentChoice<T> {
  value: T;
  over: T;
}

/** Whether two values stand for the same host choice: JSON broadcasts hand out fresh objects even when nothing changed. */
export function sameChoice(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameChoice(item, b[index]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.hasOwn(b, key) && sameChoice((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** A choice waiting for confirmation because it starts agents afresh. */
export interface PendingChange<T> {
  value: T;
  narrows: boolean;
}

/** The pending confirmation for a draft over `saved`: none once the draft returns to `saved`. */
export const nextPendingChange = <T>(saved: T, value: T, narrows: boolean): PendingChange<T> | null => (sameChoice(value, saved) ? null : { value, narrows });

/** What a control shows: the choice sent, while the host still keeps the value it was sent over; else the host's own. */
export const shownChoice = <T>(sent: SentChoice<T> | null, kept: T): T => (sent && sameChoice(sent.over, kept) ? sent.value : kept);

/**
 * A choice the host keeps, shown as made from the moment it is sent: the sent value stands in for the host's until the
 * host's changes, so a radio, switch or select doesn't flick back while the host's answer is on its way.
 */
export function useSentChoice<T>(kept: T, send: (value: T) => void): [T, (value: T) => void] {
  const [sent, setSent] = useState<SentChoice<T> | null>(null);
  if (sent && !sameChoice(sent.over, kept)) setSent(null);
  const choose = (value: T) => {
    setSent({ value, over: kept });
    send(value);
  };
  return [shownChoice(sent, kept), choose];
}
