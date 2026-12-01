/** Units a duration needs, in English or from a page's or desktop app's dictionary. */
export interface DurationWords {
  seconds: (seconds: number) => string;
  minutes: (minutes: number) => string;
  hours: (hours: number, minutes: number) => string;
}

export const ENGLISH_DURATION_WORDS: DurationWords = {
  seconds: (seconds) => `${seconds} s`,
  minutes: (minutes) => `${minutes} min`,
  hours: (hours, minutes) => `${hours} h ${minutes} min`,
};

export function formatDurationWith(milliseconds: number, words: DurationWords) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return words.seconds(seconds);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return words.minutes(minutes);
  return words.hours(Math.floor(minutes / 60), minutes % 60);
}

export const englishDuration = (milliseconds: number) => formatDurationWith(milliseconds, ENGLISH_DURATION_WORDS);
