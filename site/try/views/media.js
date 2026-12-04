const style = document.createElement("style");
style.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 14px; font: 13px/1.45 var(--mirador-font, Inter, system-ui, sans-serif); color: var(--mirador-text, #1a1b20); background: var(--mirador-panel, #fff); }
  .head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; }
  .head b { font-size: 15px; }
  .sub { font-size: 12px; color: var(--mirador-muted, #62656e); margin: 0 0 10px; }
  .stage { position: relative; aspect-ratio: 16 / 9; width: 100%; border-radius: 10px; overflow: hidden; border: 1px solid var(--mirador-border, #e7e7eb); background: linear-gradient(135deg, #16152c, #24214d); cursor: crosshair; user-select: none; }
  .frame-ui { position: absolute; inset: 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,.12); background: rgba(12,11,22,.82); color: #eef; padding: 12px; display: flex; flex-direction: column; gap: 8px; font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; }
  .secret { display: inline-block; padding: 3px 8px; border-radius: 5px; background: rgba(236, 93, 98, .22); border: 1px solid rgba(236, 93, 98, .55); color: #ffd0d2; transition: filter .25s; }
  .secret.blurred { filter: blur(6px); background: rgba(63, 181, 127, .22); border-color: rgba(63, 181, 127, .55); }
  .pin { position: absolute; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; background: #ec5d62; color: #fff; font-size: 11px; font-weight: 800; display: grid; place-items: center; box-shadow: 0 2px 10px rgba(0,0,0,.5); border: 2px solid #fff; pointer-events: none; }
  .pin.applied { background: #3fb57f; }
  .timeline { display: flex; align-items: center; gap: 8px; margin: 10px 0; }
  .track { flex: 1; height: 8px; border-radius: 99px; background: var(--mirador-panel-2, #f0f0f5); position: relative; cursor: pointer; overflow: hidden; border: 1px solid var(--mirador-border, #e7e7eb); }
  .cut { position: absolute; left: 42%; width: 16%; top: 0; bottom: 0; background: color-mix(in srgb, var(--mirador-danger, #d93d42) 55%, transparent); }
  .cut.done { background: color-mix(in srgb, var(--mirador-ok, #2e9e6b) 55%, transparent); }
  .marks { display: grid; gap: 6px; margin-top: 10px; }
  .mark-row { display: flex; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 8px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel-2, #f6f6f8); font-size: 12px; }
  .num { width: 19px; height: 19px; border-radius: 50%; background: #ec5d62; color: #fff; font-size: 10.5px; font-weight: 700; display: grid; place-items: center; flex: none; }
  .num.applied { background: #3fb57f; }
  .btn { border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); border-radius: 6px; padding: 5px 11px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--mirador-accent, #5b5bd6); border-color: transparent; color: var(--mirador-accent-text, #fff); }
`;
document.head.append(style);

const root = document.createElement("div");
document.body.append(root);

let latestData = null;

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

root.addEventListener("click", (ev) => {
  if (!latestData) return;
  if (ev.target.closest("#apply-cut")) {
    window.mirador.send({ op: "apply" });
    return;
  }
  const stage = ev.target.closest("#stage");
  if (stage) {
    const rect = stage.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / rect.width) * 100;
    const y = ((ev.clientY - rect.top) / rect.height) * 100;
    window.mirador.send({ op: "add-mark", x, y, time: latestData.currentTime, note: `Mark at ${Math.round(x)}%, ${Math.round(y)}%` });
  }
});

window.mirador.onItem((item) => {
  const data = item.data;
  latestData = data;
  root.innerHTML = `
    <div class="head">
      <b>${esc(data.file)} · ${esc(data.currentTime)} / ${esc(data.duration)}</b>
      <button class="btn primary" id="apply-cut">${data.trimmed ? "✓ Rendered" : "Cut & render with agent"}</button>
    </div>
    <p class="sub">${esc(data.hint)}</p>
    <div class="stage" id="stage" title="Click anywhere on the frame to drop a mark">
      <div class="frame-ui">
        <div style="color:#8b88b5">$ bun run demo-checkout</div>
        <div>POST /api/checkout → 200 OK (48ms)</div>
        <div>STRIPE_KEY=<span class="secret ${data.blurred ? "blurred" : ""}">sk_live_99a8c4e1f02b</span></div>
        <div style="margin-top:auto;color:#8b88b5">${data.trimmed ? "✓ 4s pause removed · key blurred" : "Frame at " + esc(data.currentTime) + " · Click to mark"}</div>
      </div>
      ${data.marks.map((m, i) => `<div class="pin ${m.applied ? "applied" : ""}" style="left:${m.x}%;top:${m.y}%">${i + 1}</div>`).join("")}
    </div>
    <div class="timeline">
      <span style="font-size:11.5px;color:var(--mirador-muted)">0:00</span>
      <div class="track" id="track"><div class="cut ${data.trimmed ? "done" : ""}"></div></div>
      <span style="font-size:11.5px;color:var(--mirador-muted)">${esc(data.duration)}</span>
    </div>
    <div class="marks">
      ${data.marks
        .map(
          (m, i) => `
        <div class="mark-row">
          <span class="num ${m.applied ? "applied" : ""}">${i + 1}</span>
          <span><b>${esc(m.time)}</b> · ${esc(m.note)}</span>
          <span style="margin-left:auto;font-size:11px;color:var(--mirador-muted)">${m.applied ? "✓ Applied" : `(${m.x}%, ${m.y}%)`}</span>
        </div>`,
        )
        .join("")}
    </div>
  `;
});
