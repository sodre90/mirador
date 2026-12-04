const style = document.createElement("style");
style.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 14px; font: 13px/1.5 var(--mirador-font, Inter, system-ui, sans-serif); color: var(--mirador-text, #1a1b20); background: var(--mirador-panel, #fff); }
  .head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
  .title { font-size: 16px; font-weight: 700; margin: 0; }
  .meta { font-size: 12px; color: var(--mirador-muted, #62656e); display: flex; gap: 8px; align-items: center; }
  .verdict { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 99px; background: color-mix(in srgb, var(--mirador-danger, #d93d42) 15%, transparent); color: var(--mirador-danger, #d93d42); }
  .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--mirador-border, #e7e7eb); margin-bottom: 12px; }
  .tab { border: none; background: none; padding: 7px 11px; font: inherit; font-weight: 600; color: var(--mirador-muted, #62656e); cursor: pointer; border-bottom: 2px solid transparent; }
  .tab.active { color: var(--mirador-accent, #5b5bd6); border-bottom-color: var(--mirador-accent, #5b5bd6); }
  .card { border: 1px solid var(--mirador-border, #e7e7eb); border-radius: 9px; padding: 11px 13px; margin-bottom: 10px; background: var(--mirador-panel-2, #f6f6f8); }
  .code { font: 12px/1.55 var(--mirador-mono, ui-monospace, Menlo, monospace); background: var(--mirador-code-bg, #f6f6f8); border: 1px solid var(--mirador-border, #e7e7eb); border-radius: 8px; overflow-x: auto; margin-top: 8px; }
  .code-line { display: flex; padding: 1px 10px; white-space: pre; }
  .code-line.add { background: color-mix(in srgb, var(--mirador-ok, #2e9e6b) 16%, transparent); }
  .code-line.rem { background: color-mix(in srgb, var(--mirador-danger, #d93d42) 16%, transparent); }
  .ln { width: 34px; flex: none; color: var(--mirador-muted, #62656e); user-select: none; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .btn { border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); border-radius: 6px; padding: 4px 10px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--mirador-accent, #5b5bd6); border-color: transparent; color: var(--mirador-accent-text, #fff); }
  .btn.active { background: var(--mirador-accent-soft, #efeffc); border-color: var(--mirador-accent, #5b5bd6); color: var(--mirador-accent, #5b5bd6); }
  .badge { font-size: 10.5px; font-weight: 700; padding: 2px 7px; border-radius: 99px; text-transform: uppercase; letter-spacing: .04em; }
  .sev-blocker { background: color-mix(in srgb, var(--mirador-danger, #d93d42) 16%, transparent); color: var(--mirador-danger, #d93d42); }
  .sev-issue { background: color-mix(in srgb, var(--mirador-warn, #c4751f) 18%, transparent); color: var(--mirador-warn, #c4751f); }
  .sev-nit { background: color-mix(in srgb, var(--mirador-muted, #62656e) 18%, transparent); color: var(--mirador-muted, #62656e); }
  .evidence { font-size: 11.5px; color: var(--mirador-muted, #62656e); margin-top: 6px; }
  code.inline { font-family: var(--mirador-mono, ui-monospace, Menlo, monospace); font-size: 11.5px; padding: 1px 5px; border-radius: 4px; background: var(--mirador-code-bg, #f6f6f8); border: 1px solid var(--mirador-border, #e7e7eb); }
  .dropped { opacity: 0.55; }
  .posted { padding: 8px 11px; border-radius: 8px; background: color-mix(in srgb, var(--mirador-ok, #2e9e6b) 16%, transparent); color: var(--mirador-ok, #2e9e6b); font-weight: 600; margin-bottom: 10px; }
  textarea { width: 100%; min-height: 62px; font: inherit; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); margin-top: 6px; }
`;
document.head.append(style);

const root = document.createElement("div");
document.body.append(root);

let currentTab = "flow";
let flowIndex = 0;
let editingId = null;
let lastItem = null;

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function inlineCode(s) {
  return esc(s).replace(/`([^`]+)`/g, '<code class="inline">$1</code>');
}

function render() {
  if (!lastItem) return;
  const data = lastItem.data;
  const L = data.labels;
  const keptCount = data.findings.filter((f) => f.decision === "keep").length;

  let body = "";
  if (currentTab === "overview") {
    body = `
      <div class="card">
        <p style="margin:0 0 8px">${inlineCode(data.summary)}</p>
        <div class="meta"><span>+${data.added} / −${data.removed}</span><span>·</span><code>${esc(data.branch)}</code></div>
      </div>
      <div class="card">
        <b>${data.findings.length} findings (${keptCount} kept)</b>
        <ul style="margin:6px 0 0;padding-left:18px">
          ${data.findings.map((f) => `<li><span class="badge sev-${f.severity}">${f.severity}</span> ${esc(f.title)}</li>`).join("")}
        </ul>
      </div>`;
  } else if (currentTab === "flow") {
    const step = data.flow[flowIndex] || data.flow[0];
    body = `
      <div class="row" style="margin-bottom:8px">
        <b>${esc(step.title)}</b>
        <div class="row">
          <span class="meta">${flowIndex + 1} / ${data.flow.length}</span>
          <button class="btn" data-flow="-1" ${flowIndex === 0 ? "disabled" : ""}>← ${esc(L.prev)}</button>
          <button class="btn primary" data-flow="1" ${flowIndex >= data.flow.length - 1 ? "disabled" : ""}>${esc(L.next)} →</button>
        </div>
      </div>
      <div class="card">
        <div class="meta" style="margin-bottom:6px"><code>${esc(step.path)}:${step.line}</code></div>
        <div>${esc(step.say)}</div>
        <div class="code">${step.code.map((l) => `<div class="code-line ${l.kind}"><span class="ln">${l.line}</span><span>${esc(l.text)}</span></div>`).join("")}</div>
      </div>`;
  } else if (currentTab === "files") {
    body = data.flow
      .map(
        (step) => `
      <div class="card">
        <div class="meta"><code>${esc(step.path)}:${step.line}</code></div>
        <div class="code">${step.code.map((l) => `<div class="code-line ${l.kind}"><span class="ln">${l.line}</span><span>${esc(l.text)}</span></div>`).join("")}</div>
      </div>`,
      )
      .join("");
  } else {
    body = data.findings
      .map((f) => {
        const isEditing = editingId === f.id;
        return `
      <div class="card ${f.decision === "drop" ? "dropped" : ""}">
        <div class="row" style="margin-bottom:6px">
          <div class="row">
            <span class="badge sev-${f.severity}">${f.severity}</span>
            <span class="meta">${f.checked === "confirmed" ? "✓ confirmed" : "? plausible"} · <code>${esc(f.path)}:${f.line}</code></span>
          </div>
          <div class="row">
            <button class="btn ${f.decision === "keep" ? "active" : ""}" data-dec="keep" data-id="${f.id}">${esc(L.keep)}</button>
            <button class="btn ${f.decision === "drop" ? "active" : ""}" data-dec="drop" data-id="${f.id}">${esc(L.drop)}</button>
          </div>
        </div>
        <b>${esc(f.title)}</b>
        ${
          isEditing
            ? `<textarea id="reword-${f.id}">${esc(f.body)}</textarea>
               <div class="row" style="margin-top:6px"><button class="btn primary" data-save="${f.id}">Save</button><button class="btn" data-cancel="1">Cancel</button></div>`
            : `<p style="margin:5px 0 0">${inlineCode(f.body)}</p>`
        }
        <div class="evidence">${inlineCode(f.evidence)}</div>
        <div class="row" style="margin-top:8px">
          <button class="btn" data-edit="${f.id}">${esc(L.reword)}</button>
          <button class="btn" data-ask="${f.id}">${esc(L.askAgent)}</button>
        </div>
      </div>`;
      })
      .join("");
  }

  root.innerHTML = `
    <div class="head">
      <div>
        <h2 class="title">${esc(data.title)}</h2>
        <div class="meta"><span class="verdict">${esc(data.verdict)}</span><code>${esc(data.branch)}</code><span>+${data.added} −${data.removed}</span></div>
      </div>
      <button class="btn primary" data-post="1">${esc(L.postPr)} (${keptCount})</button>
    </div>
    ${data.posted ? `<div class="posted">✓ ${esc(L.postedBanner)}</div>` : ""}
    <div class="tabs">
      <button class="tab ${currentTab === "overview" ? "active" : ""}" data-tab="overview">${esc(L.overview)}</button>
      <button class="tab ${currentTab === "flow" ? "active" : ""}" data-tab="flow">${esc(L.flow)}</button>
      <button class="tab ${currentTab === "files" ? "active" : ""}" data-tab="files">${esc(L.files)}</button>
      <button class="tab ${currentTab === "findings" ? "active" : ""}" data-tab="findings">${esc(L.findings)} (${keptCount})</button>
    </div>
    ${body}
  `;

  root.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentTab = btn.dataset.tab;
      render();
    });
  });
  root.querySelectorAll("[data-flow]").forEach((btn) => {
    btn.addEventListener("click", () => {
      flowIndex = Math.max(0, Math.min(data.flow.length - 1, flowIndex + Number(btn.dataset.flow)));
      render();
    });
  });
  root.querySelectorAll("[data-dec]").forEach((btn) => {
    btn.addEventListener("click", () => window.mirador.send({ op: "decision", id: btn.dataset.id, decision: btn.dataset.dec }));
  });
  root.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      editingId = btn.dataset.edit;
      render();
    });
  });
  root.querySelectorAll("[data-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      editingId = null;
      render();
    });
  });
  root.querySelectorAll("[data-save]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.save;
      const box = root.querySelector(`#reword-${id}`);
      editingId = null;
      window.mirador.send({ op: "reword", id, body: box.value });
    });
  });
  root.querySelectorAll("[data-ask]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const f = data.findings.find((item) => item.id === btn.dataset.ask);
      window.mirador.prompt(`Double-check "${f?.title}" at ${f?.path}:${f?.line} and update the review finding.`);
    });
  });
  root.querySelector("[data-post]")?.addEventListener("click", () => window.mirador.send({ op: "post" }));
}

let lastDataKey = "";
window.mirador.onItem((item) => {
  const key = JSON.stringify(item.data);
  if (key === lastDataKey) return;
  lastDataKey = key;
  lastItem = item;
  render();
});
