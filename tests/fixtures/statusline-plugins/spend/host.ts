import type { CanvasHost } from "../../../../shared/canvas-plugins.ts";

export const SPENDING_PROFILE = "spend claude";

/** A cost tracker whose strip of chips is as wide as a real one's, shown only in its own profile's conversations. */
const spend: CanvasHost = {
  items: {},
  tools: {},
  statusline: (context) =>
    context.profile === SPENDING_PROFILE ? ["Today $13.89", "Week $13.89", "Month $194.00", "Session $19.63"].map((text) => ({ text })) : [],
};

export default spend;
