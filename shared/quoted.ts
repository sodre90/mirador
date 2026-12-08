/** Text as a markdown quote, line by line. */
export const quoted = (text: string) => text.split("\n").map((line) => `> ${line}`).join("\n");
