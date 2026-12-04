import { canvasTextHasFocus } from "./actions.ts";
import { currentCanvasScale, setCanvasScale, setFontScale, stepCanvasScale, stepFontScale } from "./font-scale.ts";
import { textSizeTarget, typingStateOf, type ShortcutCommand } from "./shortcuts.ts";
import { resetTerminalFontSize, stepTerminalFontSize } from "./terminal-settings.ts";

export const isTextSizeCommand = (command: ShortcutCommand) => command.type === "bigger-font" || command.type === "smaller-font" || command.type === "reset-font";

const textSizeTargetNow = () => textSizeTarget(typingStateOf(document.activeElement), canvasTextHasFocus());

export function stepTextSize(direction: 1 | -1) {
  const target = textSizeTargetNow();
  if (target === "terminal") return stepTerminalFontSize(direction);
  if (target === "canvas") return setCanvasScale(stepCanvasScale(direction));
  setFontScale(stepFontScale(direction));
}

/** On a canvas page with a size of its own, back to the app's; a page that already follows the app resets the app's, as anywhere else, to 100%. */
export function resetTextSize() {
  const target = textSizeTargetNow();
  if (target === "terminal") return resetTerminalFontSize();
  if (target === "canvas" && currentCanvasScale() !== "app") return setCanvasScale("app");
  setFontScale("100");
}

export function runTextSizeCommand(command: ShortcutCommand) {
  if (command.type === "bigger-font") stepTextSize(1);
  else if (command.type === "smaller-font") stepTextSize(-1);
  else if (command.type === "reset-font") resetTextSize();
}
