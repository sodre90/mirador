const style = document.createElement("style");
style.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 14px; font: 13px/1.45 var(--mirador-font, Inter, system-ui, sans-serif); color: var(--mirador-text, #1a1b20); background: var(--mirador-panel, #fff); }
  h3 { margin: 0 0 10px; font-size: 15px; }
  form { display: flex; gap: 6px; margin-bottom: 12px; }
  input[type=text] { flex: 1; padding: 6px 9px; border-radius: 7px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel-2, #f6f6f8); color: var(--mirador-text, #1a1b20); font: inherit; }
  .btn { border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); border-radius: 6px; padding: 5px 10px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--mirador-accent, #5b5bd6); border-color: transparent; color: var(--mirador-accent-text, #fff); }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
  li { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel-2, #f6f6f8); }
  li.done span.txt { text-decoration: line-through; opacity: 0.6; }
  .tag { font-size: 10.5px; font-weight: 650; padding: 1px 7px; border-radius: 99px; background: var(--mirador-accent-soft, #efeffc); color: var(--mirador-accent, #5b5bd6); }
`;
document.head.append(style);

const root = document.createElement("div");
document.body.append(root);

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

window.mirador.onState((state) => {
  if (!state) return;
  root.innerHTML = `
    <h3>${esc(state.title || "To-do")}</h3>
    <form id="add-form">
      <input type="text" id="new-todo" placeholder="Add a workspace to-do…">
      <button class="btn primary" type="submit">Add</button>
    </form>
    <ul>
      ${state.items
        .map(
          (item) => `
        <li class="${item.done ? "done" : ""}">
          <input type="checkbox" data-toggle="${item.id}" ${item.done ? "checked" : ""}>
          <span class="txt" style="flex:1">${esc(item.text)}</span>
          <span class="tag">${esc(item.tag)}</span>
          <button class="btn" type="button" data-send="${esc(item.text)}">→ Chat</button>
        </li>`,
        )
        .join("")}
    </ul>
  `;
  root.querySelector("#add-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const input = root.querySelector("#new-todo");
    if (!input.value.trim()) return;
    window.mirador.send({ op: "add", text: input.value.trim() });
    input.value = "";
  });
  root.querySelectorAll("[data-toggle]").forEach((cb) => {
    cb.addEventListener("change", () => window.mirador.send({ op: "toggle", id: cb.dataset.toggle }));
  });
  root.querySelectorAll("[data-send]").forEach((btn) => {
    btn.addEventListener("click", () => window.mirador.addToComposer(btn.dataset.send));
  });
});
