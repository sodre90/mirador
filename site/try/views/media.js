const style = document.createElement("style");
style.textContent = `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 14px; font: 13px/1.45 var(--mirador-font, Inter, system-ui, sans-serif); color: var(--mirador-text, #1a1b20); background: var(--mirador-panel, #fff); }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-wrap: wrap; }
  .file-meta { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .file-meta b { font-size: 14.5px; }
  .file-meta span { font-size: 12px; color: var(--mirador-muted, #62656e); }
  .head-right { display: flex; align-items: center; gap: 8px; }
  .seg { display: inline-flex; padding: 2px; border-radius: 7px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel-2, #f6f6f8); }
  .seg button { border: none; background: transparent; color: var(--mirador-muted, #62656e); font: inherit; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 5px; cursor: pointer; }
  .seg button.active { background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); box-shadow: 0 1px 2px rgba(0,0,0,.12); }
  .seg button:disabled { opacity: .45; cursor: default; }
  .btn { border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); border-radius: 6px; padding: 4px 10px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn.primary { background: var(--mirador-accent, #5b5bd6); border-color: transparent; color: var(--mirador-accent-text, #fff); }
  .btn:disabled { opacity: .45; cursor: default; }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
  .chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; background: var(--mirador-panel-2, #f6f6f8); border: 1px solid var(--mirador-border, #e7e7eb); color: var(--mirador-text, #1a1b20); }
  .chip b { font-weight: 650; }
  .stage { position: relative; aspect-ratio: 16 / 9; width: 100%; border-radius: 9px; overflow: hidden; border: 1px solid var(--mirador-border, #e7e7eb); user-select: none; background: #1c2238; }
  .stage.drawing { cursor: crosshair; }
  .stage canvas { display: block; width: 100%; height: 100%; }
  .box { position: absolute; border: 2px solid #e11d48; pointer-events: none; box-shadow: 0 0 0 1px rgba(0,0,0,.25); }
  .box-tag { position: absolute; left: -2px; top: -18px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 3px 3px 3px 0; background: #e11d48; color: #fff; font-size: 10px; font-weight: 750; display: grid; place-items: center; }
  .box.draft { border-style: dashed; background: rgba(225, 29, 72, .12); }
  .transport { display: flex; align-items: center; gap: 6px; margin: 10px 0; flex-wrap: wrap; }
  .tbtn { width: 28px; height: 26px; display: grid; place-items: center; border-radius: 6px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); color: var(--mirador-text, #1a1b20); cursor: pointer; font-size: 11px; }
  .tbtn.play { width: 34px; background: var(--mirador-text, #1a1b20); color: var(--mirador-panel, #fff); border-color: transparent; }
  .tc { font: 600 12.5px var(--mirador-mono, ui-monospace, Menlo, monospace); margin-left: 4px; }
  .tc span { color: var(--mirador-muted, #62656e); font-weight: 400; }
  .hint-keys { margin-left: auto; font-size: 11.5px; color: var(--mirador-muted, #62656e); }
  .timeline-card { border: 1px solid var(--mirador-border, #e7e7eb); border-radius: 9px; padding: 8px 10px; background: var(--mirador-panel-2, #f6f6f8); margin-bottom: 10px; }
  .tl-grid { display: grid; grid-template-columns: 62px 1fr; row-gap: 5px; column-gap: 8px; align-items: center; position: relative; }
  .tl-label { font-size: 11px; color: var(--mirador-muted, #62656e); }
  .tl-ruler { display: flex; justify-content: space-between; font: 10.5px var(--mirador-mono, ui-monospace, Menlo, monospace); color: var(--mirador-muted, #62656e); }
  .tl-track { position: relative; height: 26px; border-radius: 5px; overflow: hidden; cursor: pointer; background: var(--mirador-panel, #fff); border: 1px solid var(--mirador-border, #e7e7eb); }
  .tl-track.lane { height: 18px; cursor: default; }
  .filmstrip { display: grid; grid-template-columns: repeat(12, 1fr); height: 100%; }
  .filmstrip div { border-right: 1px solid rgba(0,0,0,.18); }
  .hatch { position: absolute; top: 0; bottom: 0; background: repeating-linear-gradient(-45deg, rgba(16,17,24,.78) 0 4px, rgba(255,255,255,.16) 4px 8px); border-left: 1.5px solid #e11d48; border-right: 1.5px solid #e11d48; }
  .bar-pill { position: absolute; top: 2px; bottom: 2px; border-radius: 4px; font-size: 10px; font-weight: 700; padding: 0 6px; display: flex; align-items: center; white-space: nowrap; overflow: hidden; }
  .bar-pill.exp { background: #f5b93b; color: #1f1704; }
  .bar-pill.spd { background: #34d399; color: #052e1e; }
  .bar-pill.vol { background: #a78bfa; color: #1b0f3b; }
  .mark-pin { position: absolute; top: 2px; height: 14px; min-width: 14px; border-radius: 999px; background: #e11d48; color: #fff; font-size: 9.5px; font-weight: 750; display: inline-flex; align-items: center; padding: 0 4px; cursor: pointer; transform: translateX(-7px); }
  .mark-pin.done { background: var(--mirador-muted, #8d909a); }
  .mark-range { position: absolute; top: 2px; height: 14px; border-radius: 999px; background: rgba(225, 29, 72, .25); border: 1px solid rgba(225, 29, 72, .45); cursor: pointer; }
  .playhead { position: absolute; top: 18px; bottom: 0; width: 2px; background: var(--mirador-text, #1a1b20); pointer-events: none; z-index: 4; }
  .playhead::before { content: ""; position: absolute; top: -5px; left: -4px; width: 10px; height: 6px; border-radius: 2px; background: var(--mirador-text, #1a1b20); }
  .composer { border: 1px solid var(--mirador-border, #e7e7eb); border-radius: 9px; padding: 8px 10px; background: var(--mirador-panel-2, #f6f6f8); margin-bottom: 10px; }
  .composer textarea { width: 100%; border: none; background: transparent; color: var(--mirador-text, #1a1b20); font: inherit; resize: none; outline: none; min-height: 36px; }
  .composer-bar { display: flex; align-items: center; gap: 8px; margin-top: 6px; flex-wrap: wrap; }
  .pill { font: 11.5px var(--mirador-mono, ui-monospace, Menlo, monospace); padding: 2px 8px; border-radius: 6px; background: var(--mirador-panel, #fff); border: 1px solid var(--mirador-border, #e7e7eb); }
  .check-lbl { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--mirador-muted, #62656e); cursor: pointer; }
  .marks { display: grid; gap: 6px; }
  .mark-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 7px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel, #fff); cursor: pointer; font-size: 12.5px; }
  .mark-row.done { opacity: .62; }
  .mark-row.done .mark-note { text-decoration: line-through; }
  .num { width: 18px; height: 18px; border-radius: 50%; background: #e11d48; color: #fff; font-size: 10.5px; font-weight: 750; display: grid; place-items: center; flex: none; }
  .mark-row.done .num { background: var(--mirador-muted, #8d909a); }
  .mark-time { font: 11px var(--mirador-mono, ui-monospace, Menlo, monospace); padding: 1px 6px; border-radius: 4px; background: var(--mirador-panel-2, #f6f6f8); color: var(--mirador-muted, #62656e); }
  .tick { margin-left: auto; width: 22px; height: 22px; border-radius: 5px; border: 1px solid var(--mirador-border, #e7e7eb); background: var(--mirador-panel-2, #f6f6f8); color: var(--mirador-muted, #62656e); display: grid; place-items: center; cursor: pointer; font-size: 11px; }
  .mark-row.done .tick { color: var(--mirador-ok, #2e9e6b); border-color: color-mix(in srgb, var(--mirador-ok, #2e9e6b) 45%, transparent); }
`;
document.head.append(style);

const root = document.createElement("div");
document.body.append(root);

const DURATION = 30.0;
let data = null;
let viewMode = "preview"; // "preview" | "source" | "rendered"
let currentTime = 8.4;
let playing = false;
let rafId = null;
let lastFrameAt = 0;
let dragOnFrame = true;
let rangeMode = false;
let draftBox = null;
let dragStart = null;
let noteDraft = "";

function esc(s) {
  return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function fmt(sec) {
  const s = Math.max(0, Math.min(DURATION, sec));
  const m = Math.floor(s / 60);
  const rem = (s - m * 60).toFixed(2).padStart(5, "0");
  return `${m}:${rem}`;
}

function drawHarbourFrame(canvas, sec, lifted) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const horizon = h * 0.56;
  const t = sec / DURATION;

  // Sunset sky gradient (brighter/warmer when +0.50 EV exposure edit is active)
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, lifted ? "#5368a8" : "#3a497a");
  sky.addColorStop(0.55, lifted ? "#9d89ae" : "#766789");
  sky.addColorStop(1, lifted ? "#ffcf9e" : "#e6a87c");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizon);

  // Sun disk + glow
  const sunX = w * 0.62;
  const sunY = horizon - h * 0.16 + t * 14;
  const glow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, w * 0.24);
  glow.addColorStop(0, lifted ? "rgba(255,248,225,0.95)" : "rgba(255,235,205,0.85)");
  glow.addColorStop(0.3, lifted ? "rgba(255,198,142,0.52)" : "rgba(242,164,110,0.40)");
  glow.addColorStop(1, "rgba(255,180,120,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, horizon);

  ctx.beginPath();
  ctx.arc(sunX, sunY, 19, 0, Math.PI * 2);
  ctx.fillStyle = lifted ? "#fff8e8" : "#fbe8cf";
  ctx.fill();

  // Water gradient
  const sea = ctx.createLinearGradient(0, horizon, 0, h);
  sea.addColorStop(0, lifted ? "#9c7c9a" : "#745973");
  sea.addColorStop(0.45, lifted ? "#6b5f86" : "#4b4363");
  sea.addColorStop(1, lifted ? "#484566" : "#2f2d45");
  ctx.fillStyle = sea;
  ctx.fillRect(0, horizon, w, h - horizon);

  // Shimmering sun reflection ripples
  for (let i = 0; i < 18; i++) {
    const y = horizon + 4 + i * ((h - horizon) / 18);
    const spread = 24 + i * 5 + Math.sin(sec * 3 + i) * 6;
    ctx.fillStyle = `rgba(255, 224, 185, ${Math.max(0.06, 0.34 - i * 0.015)})`;
    ctx.fillRect(sunX - spread / 2, y, spread, 2);
  }

  // Sailboat gliding across the horizon with time
  const boatX = w * (0.18 + t * 0.62);
  const boatY = horizon + Math.sin(sec * 2.2) * 1.5;
  ctx.fillStyle = lifted ? "#252638" : "#161722";
  // Hull
  ctx.beginPath();
  ctx.moveTo(boatX - 38, boatY - 2);
  ctx.lineTo(boatX + 42, boatY - 2);
  ctx.lineTo(boatX + 30, boatY + 11);
  ctx.lineTo(boatX - 28, boatY + 11);
  ctx.closePath();
  ctx.fill();
  // Main sail
  ctx.beginPath();
  ctx.moveTo(boatX - 2, boatY - 68);
  ctx.lineTo(boatX + 26, boatY - 6);
  ctx.lineTo(boatX - 2, boatY - 6);
  ctx.closePath();
  ctx.fill();
  // Foresail
  ctx.beginPath();
  ctx.moveTo(boatX - 6, boatY - 56);
  ctx.lineTo(boatX - 24, boatY - 6);
  ctx.lineTo(boatX - 6, boatY - 6);
  ctx.closePath();
  ctx.fill();
}

function redrawCanvas() {
  const canvas = root.querySelector("#frame-canvas");
  if (!canvas || !data) return;
  const lifted = viewMode !== "source" && data.editsApplied && currentTime >= 6 && currentTime <= 15.5;
  drawHarbourFrame(canvas, currentTime, lifted);
  const tc = root.querySelector("#tc-now");
  if (tc) tc.textContent = fmt(currentTime);
  const ph = root.querySelector("#playhead");
  if (ph) ph.style.left = `calc(70px + (100% - 70px) * ${currentTime / DURATION})`;
  const at = root.querySelector("#at-pill");
  if (at) at.textContent = rangeMode ? `${fmt(currentTime)}–${fmt(Math.min(DURATION, currentTime + 3))}` : `at ${fmt(currentTime)}`;
}

function tick(ts) {
  if (!playing) return;
  if (lastFrameAt) {
    let dt = (ts - lastFrameAt) / 1000;
    if (viewMode !== "source" && data?.editsApplied && currentTime >= 14.5 && currentTime <= 18.0) dt *= 0.5;
    currentTime += dt;
    // Skip cut segment (0:19–0:22) in preview/rendered mode
    if (viewMode !== "source" && data?.editsApplied && currentTime >= 19.0 && currentTime < 22.0) currentTime = 22.0;
    if (currentTime >= DURATION) currentTime = 0;
  }
  lastFrameAt = ts;
  redrawCanvas();
  rafId = requestAnimationFrame(tick);
}

function setPlaying(next) {
  playing = next;
  lastFrameAt = 0;
  if (rafId) cancelAnimationFrame(rafId);
  const btn = root.querySelector("#play-btn");
  if (btn) btn.textContent = playing ? "⏸" : "▶";
  if (playing) rafId = requestAnimationFrame(tick);
}

function render() {
  if (!data) return;
  const activeBoxes = data.marks.filter((m) => m.box && !m.done && Math.abs(m.at - currentTime) < 4);
  const stripColors = Array.from({ length: 12 }, (_, i) => {
    const shade = 48 + Math.round(Math.sin((i / 11) * Math.PI) * 18);
    return `<div style="background:linear-gradient(180deg, hsl(228,36%,${shade}%) 0%, hsl(26,75%,72%) 56%, hsl(268,24%,36%) 100%)"></div>`;
  }).join("");

  root.innerHTML = `
    <div class="head">
      <div class="file-meta">
        <b>${esc(data.file)}</b>
        <span>1280×720 · 25 fps · ${fmt(DURATION)}</span>
      </div>
      <div class="head-right">
        <div class="seg" role="group">
          <button type="button" data-view="preview" class="${viewMode === "preview" ? "active" : ""}">Preview</button>
          <button type="button" data-view="source" class="${viewMode === "source" ? "active" : ""}">Source</button>
          <button type="button" data-view="rendered" class="${viewMode === "rendered" ? "active" : ""}" ${data.rendered ? "" : "disabled"}>Rendered</button>
        </div>
        <button type="button" class="btn primary" id="apply-cut">${data.rendered ? "✓ Rendered" : "Render"}</button>
      </div>
    </div>
    ${
      data.editsApplied
        ? `<div class="chips">
             <span class="chip"><b>Exposure</b> +0.50 EV (0:06–0:15)</span>
             <span class="chip"><b>Cut</b> 0:19–0:22</span>
             <span class="chip"><b>Volume</b> fade out 0:26–0:30</span>
           </div>`
        : ""
    }
    <div class="stage ${dragOnFrame ? "drawing" : ""}" id="stage">
      <canvas id="frame-canvas" width="640" height="360"></canvas>
      ${activeBoxes
        .map(
          (m) =>
            `<div class="box" style="left:${m.box.x}%;top:${m.box.y}%;width:${m.box.w}%;height:${m.box.h}%"><span class="box-tag">${data.marks.indexOf(m) + 1}</span></div>`,
        )
        .join("")}
      ${
        draftBox
          ? `<div class="box draft" style="left:${draftBox.x}%;top:${draftBox.y}%;width:${draftBox.w}%;height:${draftBox.h}%"><span class="box-tag">+</span></div>`
          : ""
      }
    </div>
    <div class="transport">
      <button type="button" class="tbtn" id="step-back" title="Previous frame">⏮</button>
      <button type="button" class="tbtn play" id="play-btn" title="Play / Pause">${playing ? "⏸" : "▶"}</button>
      <button type="button" class="tbtn" id="step-fwd" title="Next frame">⏭</button>
      <span class="tc"><span id="tc-now" style="color:inherit">${fmt(currentTime)}</span> <span>/ ${fmt(DURATION)}</span></span>
      <span class="hint-keys">Space plays · ← → step a frame</span>
    </div>
    <div class="timeline-card">
      <div class="tl-grid">
        <div></div>
        <div class="tl-ruler"><span>0:00</span><span>0:10</span><span>0:20</span><span>0:30</span></div>
        <div class="tl-label">Video</div>
        <div class="tl-track" id="video-track">
          <div class="filmstrip">${stripColors}</div>
          ${data.editsApplied ? `<div class="hatch" style="left:63.3%;width:10%"></div>` : ""}
        </div>
        ${
          data.editsApplied
            ? `
          <div class="tl-label">Exposure</div>
          <div class="tl-track lane"><div class="bar-pill exp" style="left:20%;width:31.6%">+0.50 EV</div></div>
          <div class="tl-label">Speed</div>
          <div class="tl-track lane"><div class="bar-pill spd" style="left:48.3%;width:11.6%">0.5×</div></div>
          <div class="tl-label">Volume</div>
          <div class="tl-track lane"><div class="bar-pill vol" style="left:86.6%;width:13.4%">0% fade</div></div>`
            : ""
        }
        <div class="tl-label">Marks</div>
        <div class="tl-track lane" id="marks-lane">
          ${data.marks
            .map((m, i) => {
              const left = (m.at / DURATION) * 100;
              const range = m.end ? `<span class="mark-range" data-jump="${m.at}" style="left:${left}%;width:${((m.end - m.at) / DURATION) * 100}%"></span>` : "";
              return `${range}<span class="mark-pin ${m.done ? "done" : ""}" data-jump="${m.at}" style="left:${left}%">${i + 1}</span>`;
            })
            .join("")}
        </div>
        <div class="playhead" id="playhead" style="left:calc(70px + (100% - 70px) * ${currentTime / DURATION})"></div>
      </div>
    </div>
    <div class="composer">
      <textarea id="note-input" placeholder="What's wrong here? (Enter to send, Shift+Enter for a new line)">${esc(noteDraft)}</textarea>
      <div class="composer-bar">
        <span class="pill" id="at-pill">${rangeMode ? `${fmt(currentTime)}–${fmt(Math.min(DURATION, currentTime + 3))}` : `at ${fmt(currentTime)}`}</span>
        <button type="button" class="btn" id="range-btn">${rangeMode ? "✓ Range" : "↔ Range"}</button>
        <label class="check-lbl"><input type="checkbox" id="drag-cb" ${dragOnFrame ? "checked" : ""}> drag on the frame</label>
        <button type="button" class="btn primary" id="send-note" style="margin-left:auto">Send ↵</button>
      </div>
    </div>
    <div class="marks">
      ${data.marks
        .map(
          (m, i) => `
        <div class="mark-row ${m.done ? "done" : ""}" data-jump="${m.at}">
          <span class="num">${i + 1}</span>
          <span class="mark-time">${m.end ? `${fmt(m.at)}–${fmt(m.end)}` : fmt(m.at)}</span>
          <span class="mark-note">${esc(m.note)}</span>
          <button type="button" class="tick" data-tick="${m.id}" title="Toggle done">✓</button>
        </div>`,
        )
        .join("")}
    </div>
  `;
  redrawCanvas();
}

function submitNote() {
  const input = root.querySelector("#note-input");
  const text = (input?.value ?? noteDraft).trim();
  if (!text && !draftBox) return;
  const note = text || "Lift shadows in marked region";
  const box = draftBox;
  noteDraft = "";
  draftBox = null;
  window.mirador.send({
    op: "add-mark",
    at: Number(currentTime.toFixed(2)),
    end: rangeMode ? Number(Math.min(DURATION, currentTime + 3).toFixed(2)) : undefined,
    box: box ?? undefined,
    note,
  });
}

root.addEventListener("input", (ev) => {
  if (ev.target.id === "note-input") noteDraft = ev.target.value;
});

root.addEventListener("keydown", (ev) => {
  if (ev.target.id === "note-input" && ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    submitNote();
  }
});

root.addEventListener("change", (ev) => {
  if (ev.target.id === "drag-cb") {
    dragOnFrame = ev.target.checked;
    render();
  }
});

root.addEventListener("pointerdown", (ev) => {
  const stage = ev.target.closest("#stage");
  if (!stage || !dragOnFrame) return;
  const rect = stage.getBoundingClientRect();
  dragStart = {
    x: ((ev.clientX - rect.left) / rect.width) * 100,
    y: ((ev.clientY - rect.top) / rect.height) * 100,
  };
  draftBox = { x: dragStart.x, y: dragStart.y, w: 0, h: 0 };
});

root.addEventListener("pointermove", (ev) => {
  if (!dragStart) return;
  const stage = root.querySelector("#stage");
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  const cx = Math.max(0, Math.min(100, ((ev.clientX - rect.left) / rect.width) * 100));
  const cy = Math.max(0, Math.min(100, ((ev.clientY - rect.top) / rect.height) * 100));
  draftBox = {
    x: Math.min(dragStart.x, cx),
    y: Math.min(dragStart.y, cy),
    w: Math.abs(cx - dragStart.x),
    h: Math.abs(cy - dragStart.y),
  };
  const existing = stage.querySelector(".box.draft");
  if (existing) {
    existing.style.left = `${draftBox.x}%`;
    existing.style.top = `${draftBox.y}%`;
    existing.style.width = `${draftBox.w}%`;
    existing.style.height = `${draftBox.h}%`;
  } else {
    render();
  }
});

window.addEventListener("pointerup", () => {
  if (!dragStart) return;
  dragStart = null;
  if (draftBox && (draftBox.w < 3 || draftBox.h < 3)) {
    draftBox = { x: Math.max(0, draftBox.x - 10), y: Math.max(0, draftBox.y - 10), w: 20, h: 20 };
  }
  render();
  root.querySelector("#note-input")?.focus();
});

root.addEventListener("click", (ev) => {
  if (!data) return;
  const viewBtn = ev.target.closest("[data-view]");
  if (viewBtn && !viewBtn.disabled) {
    viewMode = viewBtn.dataset.view;
    render();
    return;
  }
  if (ev.target.closest("#apply-cut")) {
    viewMode = "rendered";
    window.mirador.send({ op: "apply" });
    return;
  }
  if (ev.target.closest("#play-btn")) {
    setPlaying(!playing);
    return;
  }
  if (ev.target.closest("#step-back")) {
    setPlaying(false);
    currentTime = Math.max(0, currentTime - 0.4);
    render();
    return;
  }
  if (ev.target.closest("#step-fwd")) {
    setPlaying(false);
    currentTime = Math.min(DURATION, currentTime + 0.4);
    render();
    return;
  }
  if (ev.target.closest("#range-btn")) {
    rangeMode = !rangeMode;
    render();
    return;
  }
  if (ev.target.closest("#send-note")) {
    submitNote();
    return;
  }
  const tickBtn = ev.target.closest("[data-tick]");
  if (tickBtn) {
    ev.stopPropagation();
    window.mirador.send({ op: "toggle-done", id: tickBtn.dataset.tick });
    return;
  }
  const jumpEl = ev.target.closest("[data-jump]");
  if (jumpEl) {
    setPlaying(false);
    currentTime = Number(jumpEl.dataset.jump);
    render();
    return;
  }
  const track = ev.target.closest("#video-track");
  if (track) {
    const rect = track.getBoundingClientRect();
    currentTime = Math.max(0, Math.min(DURATION, ((ev.clientX - rect.left) / rect.width) * DURATION));
    render();
  }
});

let lastDataKey = "";
window.mirador.onItem((item) => {
  const key = JSON.stringify(item.data);
  if (key === lastDataKey) return;
  lastDataKey = key;
  data = item.data;
  if (data.rendered && viewMode === "preview") viewMode = "rendered";
  render();
});
