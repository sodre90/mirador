const style = document.createElement("style");
style.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 10px 12px; font: 13px/1.45 var(--mirador-font, Inter, system-ui, sans-serif); color: var(--mirador-text, #1a1b20); background: var(--mirador-panel, #fff); }
  h3 { margin: 0 0 10px; font-size: 14px; font-weight: 700; }
  .sec { margin-bottom: 12px; }
  .sec h4 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--mirador-muted, #62656e); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
  li { border: 1px solid var(--mirador-border, #e7e7eb); border-radius: 8px; padding: 7px 9px; background: var(--mirador-panel-2, #f6f6f8); }
  li.done { opacity: 0.72; }
  label { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; }
  input { margin-top: 2px; accent-color: var(--mirador-accent, #5b5bd6); }
  .text { font-weight: 550; display: block; }
  li.done .text { text-decoration: line-through; }
  .detail { font-size: 11.5px; color: var(--mirador-muted, #62656e); display: block; margin-top: 2px; }
  .owner { margin-left: auto; font-size: 10px; font-weight: 700; text-transform: uppercase; padding: 1px 6px; border-radius: 99px; background: var(--mirador-accent-soft, #efeffc); color: var(--mirador-accent, #5b5bd6); flex: none; }
  .owner.user { background: color-mix(in srgb, var(--mirador-warn, #c4751f) 18%, transparent); color: var(--mirador-warn, #c4751f); }
`;
document.head.append(style);

const root = document.createElement("div");
document.body.append(root);

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

window.mirador.onItem((item) => {
  const data = item.data;
  root.innerHTML = `
    <h3>${esc(data.title)}</h3>
    ${data.sections
      .map(
        (sec) => `
      <div class="sec">
        <h4>${esc(sec.title)}</h4>
        <ul>
          ${sec.items
            .map(
              (entry) => `
            <li class="${entry.done ? "done" : ""}">
              <label>
                <input type="checkbox" data-id="${entry.id}" ${entry.done ? "checked" : ""}>
                <span>
                  <span class="text">${esc(entry.text)}</span>
                  ${entry.detail ? `<span class="detail">${esc(entry.detail)}</span>` : ""}
                </span>
                <span class="owner ${entry.owner}">${esc(entry.owner)}</span>
              </label>
            </li>`,
            )
            .join("")}
        </ul>
      </div>`,
      )
      .join("")}
  `;
  root.querySelectorAll("input[data-id]").forEach((cb) => {
    cb.addEventListener("change", () => window.mirador.send({ op: "toggle", id: cb.dataset.id }));
  });
});
