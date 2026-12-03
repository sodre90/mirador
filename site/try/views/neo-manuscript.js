const style = document.createElement("style");
style.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 12px; font: 13px/1.5 var(--mirador-font, Inter, system-ui, sans-serif); color: var(--mirador-text, #1a1b20); background: var(--mirador-panel, #fff); }
  .bar { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
  .btn { border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); border-radius: 6px; padding: 5px 10px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--mirador-accent, #5b5bd6); border-color: transparent; color: var(--mirador-accent-text, #fff); }
  .split { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; min-height: 290px; }
  textarea { width: 100%; height: 100%; min-height: 280px; padding: 10px; border-radius: 8px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-code-bg, #f6f6f8); color: var(--mirador-text, #1a1b20); font: 12px/1.55 var(--mirador-mono, ui-monospace, Menlo, monospace); resize: vertical; }
  .paper { border: 1px solid var(--mirador-border, #e7e7eb); border-radius: 8px; padding: 16px 18px; background: #fff; color: #16161d; box-shadow: 0 4px 18px rgba(0,0,0,.08); }
  .paper h1 { font-size: 18px; margin: 0 0 8px; border-bottom: 1px solid #e2e2ea; padding-bottom: 6px; }
  .paper h2 { font-size: 13.5px; margin: 12px 0 4px; color: #3836a3; }
  .paper p { margin: 0 0 8px; font-size: 12.5px; }
  .paper ul { margin: 4px 0 0; padding-left: 16px; font-size: 12px; }
  .status { font-size: 11.5px; color: var(--mirador-muted, #62656e); }
  @media (max-width: 640px) { .split { grid-template-columns: 1fr; } }
`;
document.head.append(style);

const root = document.createElement("div");
document.body.append(root);

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function renderMarkdown(src) {
  const lines = src.split("\n");
  let out = "";
  let inList = false;
  for (const line of lines) {
    if (line.startsWith("- ")) {
      if (!inList) {
        out += "<ul>";
        inList = true;
      }
      out += `<li>${esc(line.slice(2)).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")}</li>`;
    } else {
      if (inList) {
        out += "</ul>";
        inList = false;
      }
      if (line.startsWith("# ")) out += `<h1>${esc(line.slice(2))}</h1>`;
      else if (line.startsWith("## ")) out += `<h2>${esc(line.slice(3))}</h2>`;
      else if (line.trim()) out += `<p>${esc(line).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")}</p>`;
    }
  }
  if (inList) out += "</ul>";
  return out;
}

let mounted = false;

window.mirador.onState((state) => {
  if (!state || !state.document) return;
  const doc = state.document;
  const taskLine = state.task
    ? state.task.state === "running"
      ? `⏳ ${state.task.text || "Compiling…"}`
      : `✓ ${state.task.summary || "Compiled"}`
    : `${doc.compiledPages} pages · live preview`;

  if (!mounted) {
    mounted = true;
    root.innerHTML = `
      <div class="bar">
        <div><b>NeoManuscript</b> <span class="status" id="ms-status"></span></div>
        <div style="display:flex;gap:6px">
          <button class="btn" id="ms-ask">Ask agent to tighten abstract</button>
          <button class="btn primary" id="ms-compile">Compile PDF</button>
        </div>
      </div>
      <div class="split">
        <textarea id="ms-src"></textarea>
        <div class="paper" id="ms-preview"></div>
      </div>
    `;
    const textarea = root.querySelector("#ms-src");
    textarea.addEventListener("input", () => {
      root.querySelector("#ms-preview").innerHTML = renderMarkdown(textarea.value);
      window.mirador.apply({ op: "set-source", source: textarea.value });
    });
    root.querySelector("#ms-compile").addEventListener("click", () => window.mirador.run("compile"));
    root.querySelector("#ms-ask").addEventListener("click", () => window.mirador.prompt("Tighten the Abstract in docs/architecture.md in NeoManuscript."));
  }

  const textarea = root.querySelector("#ms-src");
  if (document.activeElement !== textarea) textarea.value = doc.source;
  root.querySelector("#ms-preview").innerHTML = renderMarkdown(doc.source);
  root.querySelector("#ms-status").textContent = taskLine;
});
