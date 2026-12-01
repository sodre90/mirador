/**
 * The focused frame that sent the message, as only a frame the user is in passes on their keys. A machine's page never
 * does: it is another Mirador, which keeps its keys, and one of someone else's must not press this one's.
 */
export function focusedFrameSending(event: MessageEvent) {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLIFrameElement) || event.source !== focused.contentWindow) return null;
  return focused.classList.contains("machine-frame") ? null : focused;
}

/**
 * Whether a focused iframe belongs to a trusted installed plugin or app rather than an untrusted canvas page
 * (show, ask, or rendered workspace HTML), which must not activate the microphone via forged postMessage key events.
 */
export function isTrustedPluginFrame(frame: HTMLIFrameElement): boolean {
  const wrapper = frame.closest(".canvas-frame");
  return wrapper !== null && (wrapper.classList.contains("plugin") || wrapper.classList.contains("app"));
}
