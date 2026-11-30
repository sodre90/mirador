/**
 * After text is placed into a plain `<textarea>` by code (such as ↑ recalling a multi-line message), WebKit can leave
 * lines after the first unpainted — and `scrollTop` at 0 with the caret below the view — until layout, selection and
 * scroll settle.
 */
export function revealPlainBoxText(box: Pick<HTMLTextAreaElement, "value" | "scrollHeight" | "scrollTop" | "setSelectionRange">, focused: boolean) {
  const end = box.value.length;
  if (focused) {
    if (end > 0) box.setSelectionRange(0, 0);
    box.setSelectionRange(end, end);
  }
  box.scrollTop = box.scrollHeight;
}
