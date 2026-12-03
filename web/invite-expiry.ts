import { useEffect, useState } from "react";

/** How often the time an invite has left is told afresh. */
const EXPIRY_TOLD_EVERY_MS = 30_000;

export function useExpired(expiresAt: number) {
  const [now, setNow] = useState(Date.now);
  const expired = now >= expiresAt;
  useEffect(() => {
    if (expired) return;
    const timer = setTimeout(() => setNow(Date.now()), expiresAt - Date.now());
    const clock = setInterval(() => setNow(Date.now()), EXPIRY_TOLD_EVERY_MS);
    return () => {
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [expired, expiresAt]);
  return expired;
}

/**
 * The invites not yet expired, which drop out each as it expires, with the time they have left told afresh now and then:
 * the host lists them again only when they change otherwise.
 */
export function useUnexpired<T extends { expiresAt: number }>(invites: T[]): T[] {
  const [now, setNow] = useState(Date.now);
  const unexpired = invites.filter(({ expiresAt }) => expiresAt > now);
  const soonestExpiry = Math.min(...unexpired.map(({ expiresAt }) => expiresAt));
  useEffect(() => {
    if (!Number.isFinite(soonestExpiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), soonestExpiry - Date.now());
    const clock = setInterval(() => setNow(Date.now()), EXPIRY_TOLD_EVERY_MS);
    return () => {
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [soonestExpiry]);
  return unexpired;
}
