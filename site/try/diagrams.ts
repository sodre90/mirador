import type { ScenarioId, TryCopy } from "./types.ts";

const esc = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const BASE_CSS = `
  * { box-sizing: border-box; }
  html {
    background: light-dark(#ffffff, #15161a);
    color: light-dark(#1a1b20, #e4e5e9);
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 13px;
    line-height: 1.45;
  }
  body { margin: 0; padding: 14px; }
  .eyebrow {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: light-dark(#5b5bd6, #a5a8ff);
    margin: 0 0 4px;
  }
  h2 { margin: 0 0 8px; font-size: 16px; letter-spacing: -0.02em; }
  p.sub { margin: 0 0 14px; color: light-dark(#62656e, #8d909a); font-size: 12.5px; }
`;

/** Mini HTML preview inside each Canvas Ask option card. */
export function askOptionPreview(variant: "split" | "tabs" | "single"): string {
  const frameStyle = `
    <style>
      html { background: light-dark(#f8f8fb, #1c1d22); color: light-dark(#1a1b20, #e4e5e9); font-family: Inter, system-ui, sans-serif; }
      body { margin: 0; padding: 8px; }
      .shell { border: 1px solid light-dark(#dcdce6, #2e3040); border-radius: 8px; background: light-dark(#fff, #14151a); overflow: hidden; height: 112px; display: flex; flex-direction: column; }
      .top { height: 18px; border-bottom: 1px solid light-dark(#ececf2, #25262c); display: flex; align-items: center; gap: 4px; padding: 0 8px; background: light-dark(#f5f5fa, #191a22); }
      .dot { width: 5px; height: 5px; border-radius: 50%; background: light-dark(#c7c8d6, #3d3f50); }
      .body { flex: 1; display: flex; min-height: 0; }
      .nav { width: 58px; border-right: 1px solid light-dark(#ececf2, #25262c); padding: 6px 5px; display: flex; flex-direction: column; gap: 4px; background: light-dark(#fafafd, #171820); }
      .nav-item { height: 10px; border-radius: 3px; background: light-dark(#e7e7f0, #282a38); }
      .nav-item.on { background: light-dark(#5b5bd6, #7272ea); }
      .pane { flex: 1; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
      .row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
      .line { height: 7px; border-radius: 3px; background: light-dark(#e3e4ee, #2c2e3c); flex: 1; }
      .line.short { max-width: 55%; }
      .toggle { width: 18px; height: 10px; border-radius: 99px; background: light-dark(#5b5bd6, #7272ea); flex: none; }
      .toggle.off { background: light-dark(#d8d9e4, #333545); }
      .tabbar { display: flex; gap: 4px; padding: 6px 8px 0; border-bottom: 1px solid light-dark(#ececf2, #25262c); }
      .tab { font-size: 9px; font-weight: 600; padding: 3px 6px; border-radius: 4px 4px 0 0; color: light-dark(#62656e, #8d909a); }
      .tab.on { background: light-dark(#efeffc, #242449); color: light-dark(#4a4ac4, #b5b7ff); border-bottom: 2px solid light-dark(#5b5bd6, #7272ea); }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 8px; flex: 1; }
      .card { border: 1px solid light-dark(#e5e5ef, #2a2c3a); border-radius: 6px; padding: 6px; display: flex; flex-direction: column; gap: 4px; }
    </style>
  `;
  if (variant === "split") {
    return `${frameStyle}<div class="shell"><div class="top"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div><div class="body"><div class="nav"><div class="nav-item on"></div><div class="nav-item"></div><div class="nav-item"></div><div class="nav-item"></div></div><div class="pane"><div class="row"><div class="line short"></div><div class="toggle"></div></div><div class="row"><div class="line"></div><div class="toggle"></div></div><div class="row"><div class="line short"></div><div class="toggle off"></div></div></div></div></div>`;
  }
  if (variant === "tabs") {
    return `${frameStyle}<div class="shell"><div class="tabbar"><span class="tab on">General</span><span class="tab">Canvas</span><span class="tab">Keys</span></div><div class="grid"><div class="card"><div class="line short"></div><div class="toggle"></div></div><div class="card"><div class="line short"></div><div class="toggle off"></div></div><div class="card"><div class="line"></div></div><div class="card"><div class="line short"></div></div></div></div>`;
  }
  return `${frameStyle}<div class="shell"><div class="top"><span class="dot"></span><span class="dot"></span></div><div class="pane"><div class="row"><div class="line"></div><div class="toggle"></div></div><div class="row"><div class="line short"></div><div class="toggle"></div></div><div class="row"><div class="line"></div><div class="toggle off"></div></div><div class="row"><div class="line short"></div><div class="toggle"></div></div></div></div>`;
}

/** Built live on the canvas right after the visitor submits their Canvas Ask choices. */
export function settingsResultPage(copy: TryCopy, layoutLabel: string, extras: string[], note?: string): string {
  const isTabs = /tab|fül|pestaña|标签|reiter/i.test(layoutLabel);
  const isSingle = /single|egy|única|单|einzel/i.test(layoutLabel);
  const pills = extras.map((extra) => `<span class="chip">✓ ${esc(extra)}</span>`).join("");
  return `<!doctype html><html><head><style>${BASE_CSS}
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
    .chip { font-size: 11.5px; font-weight: 600; padding: 3px 9px; border-radius: 99px; background: light-dark(#efeffc, #202040); color: light-dark(#4444c8, #b9b7ff); border: 1px solid light-dark(#d6d6f7, #36366e); }
    .note { margin: 0 0 12px; padding: 8px 10px; border-radius: 8px; background: light-dark(#fdf4e8, #2a2116); color: light-dark(#8b5212, #f2b463); font-size: 12px; }
    .app { border: 1px solid light-dark(#dcdce6, #2b2d3c); border-radius: 10px; overflow: hidden; background: light-dark(#fff, #121317); }
    .head { padding: 10px 14px; border-bottom: 1px solid light-dark(#e7e7eb, #25262c); display: flex; justify-content: space-between; align-items: center; font-weight: 650; }
    .body { display: grid; grid-template-columns: ${isTabs || isSingle ? "1fr" : "150px 1fr"}; min-height: 190px; }
    .sidebar { border-right: 1px solid light-dark(#e7e7eb, #25262c); padding: 10px; display: flex; flex-direction: column; gap: 4px; background: light-dark(#f8f8fb, #16171d); }
    .tabbar { display: flex; gap: 6px; padding: 8px 14px 0; border-bottom: 1px solid light-dark(#e7e7eb, #25262c); }
    .navbtn { padding: 6px 9px; border-radius: 6px; font-size: 12px; cursor: pointer; border: none; background: transparent; color: light-dark(#62656e, #8d909a); text-align: left; }
    .navbtn.on { background: light-dark(#efeffc, #202040); color: light-dark(#4444c8, #b9b7ff); font-weight: 600; }
    .content { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
    .setting { display: flex; justify-content: space-between; align-items: center; padding: 9px 11px; border: 1px solid light-dark(#ececf2, #25262c); border-radius: 8px; }
    .setting b { display: block; font-size: 12.5px; }
    .setting span { font-size: 11.5px; color: light-dark(#62656e, #8d909a); }
    .sw { width: 32px; height: 18px; border-radius: 99px; background: light-dark(#5b5bd6, #7272ea); position: relative; border: none; cursor: pointer; }
    .sw::after { content: ""; position: absolute; right: 2px; top: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; transition: transform .15s; }
    .sw[data-off="1"] { background: light-dark(#cfd0dc, #363848); }
    .sw[data-off="1"]::after { transform: translateX(-14px); }
  </style></head><body>
    <p class="eyebrow">${esc(copy.ask.previewTitle)}</p>
    <h2>${esc(layoutLabel)}</h2>
    <p class="sub">${esc(copy.ask.previewSubtitle)}</p>
    ${pills ? `<div class="chips">${pills}</div>` : ""}
    ${note ? `<p class="note">“${esc(note)}”</p>` : ""}
    <div class="app">
      <div class="head"><span>Workspace Settings</span><span style="font-size:11px;color:light-dark(#2e9e6b,#5cd69a)">● Live preview</span></div>
      ${isTabs ? `<div class="tabbar"><button class="navbtn on">General</button><button class="navbtn">Canvas</button><button class="navbtn">Shortcuts</button></div>` : ""}
      <div class="body">
        ${!isTabs && !isSingle ? `<div class="sidebar"><button class="navbtn on">General</button><button class="navbtn">Canvas</button><button class="navbtn">Shortcuts</button><button class="navbtn">JSON</button></div>` : ""}
        <div class="content">
          <div class="setting"><div><b>Auto-open canvas on diagrams</b><span>Show visual answers beside chat immediately</span></div><button class="sw" onclick="this.dataset.off = this.dataset.off === '1' ? '0' : '1'"></button></div>
          <div class="setting"><div><b>Keep diff approvals on canvas</b><span>Review line changes in Unified or Split view</span></div><button class="sw" onclick="this.dataset.off = this.dataset.off === '1' ? '0' : '1'"></button></div>
          <div class="setting"><div><b>Delegate long sweeps to local model</b><span>Route repetitive codebase scans to opencode</span></div><button class="sw" data-off="1" onclick="this.dataset.off = this.dataset.off === '1' ? '0' : '1'"></button></div>
        </div>
      </div>
    </div>
  </body></html>`;
}

/** Interactive Checkout flow diagram: v1 shows 3 bottlenecks, v2 shows the fix after Point & ask. */
export function checkoutDiagramPage(copy: TryCopy, version: "v1" | "v2", focusNote?: string): string {
  const fixed = version === "v2";
  return `<!doctype html><html><head><style>${BASE_CSS}
    .flow { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin: 14px 0; align-items: stretch; }
    .node { border: 1px solid light-dark(#dcdce6, #2d2f40); border-radius: 10px; padding: 10px; background: light-dark(#fafafd, #1b1c24); position: relative; display: flex; flex-direction: column; gap: 5px; }
    .node.warn { border-color: light-dark(#d9822b, #eba24a); background: light-dark(#fff9f2, #261e15); }
    .node.danger { border-color: light-dark(#d93d42, #ec5d62); background: light-dark(#fff5f5, #2a1719); }
    .node.ok { border-color: light-dark(#2e9e6b, #3fb57f); background: light-dark(#effaf4, #14261c); }
    .step { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: light-dark(#62656e, #8d909a); }
    .node b { font-size: 13px; }
    .node code { font-family: ui-monospace, Menlo, monospace; font-size: 11px; color: light-dark(#5b5bd6, #a5a8ff); }
    .tag { align-self: flex-start; margin-top: auto; font-size: 10.5px; font-weight: 650; padding: 2px 7px; border-radius: 99px; }
    .tag.warn { background: light-dark(#fde7c9, #3c2c18); color: light-dark(#9a5a12, #f5b96b); }
    .tag.danger { background: light-dark(#fbd8da, #421d21); color: light-dark(#b92b30, #f5888c); }
    .tag.ok { background: light-dark(#d4f3e2, #1b3d2b); color: light-dark(#1a6e47, #6be3a8); }
    .callout { border: 1px solid light-dark(#e5e5ef, #2a2c3a); border-radius: 10px; padding: 11px 13px; background: light-dark(#f8f8fb, #181920); }
    .callout h3 { margin: 0 0 6px; font-size: 13px; }
    .callout ul { margin: 0; padding-left: 18px; display: grid; gap: 4px; color: light-dark(#3b3d48, #c9cad4); font-size: 12px; }
    .banner { margin-top: 12px; padding: 8px 11px; border-radius: 8px; font-size: 12px; background: light-dark(#efeffc, #202040); color: light-dark(#4444c8, #b9b7ff); border: 1px solid light-dark(#d8d8f7, #34346c); }
    @media (max-width: 620px) { .flow { grid-template-columns: 1fr 1fr; } }
  </style></head><body>
    <p class="eyebrow">POST /api/checkout · src/checkout.ts</p>
    <h2>${esc(fixed ? copy.show.titleV2 : copy.show.titleV1)}</h2>
    <p class="sub">${esc(fixed ? copy.show.diagramV2Note : copy.show.diagramV1Note)}</p>
    <div class="flow">
      <div class="node ${fixed ? "ok" : "warn"}">
        <span class="step">1 · Inventory</span>
        <b>Reserve stock</b>
        <code>inventory.reserve()</code>
        <span class="tag ${fixed ? "ok" : "warn"}">${fixed ? "✓ Released on catch" : "⚠ Held until nightly job"}</span>
      </div>
      <div class="node ${fixed ? "ok" : "danger"}">
        <span class="step">2 · Payments</span>
        <b>Capture card</b>
        <code>payments.capture()</code>
        <span class="tag ${fixed ? "ok" : "danger"}">${fixed ? "✓ Idempotency-Key: cart.id" : "✕ Double-charge risk"}</span>
      </div>
      <div class="node ok">
        <span class="step">3 · Orders</span>
        <b>Create order</b>
        <code>orders.create()</code>
        <span class="tag ok">✓ Atomic write</span>
      </div>
      <div class="node ${fixed ? "ok" : "warn"}">
        <span class="step">4 · Mailer</span>
        <b>${fixed ? "Enqueue email" : "Send confirmation email"}</b>
        <code>${fixed ? "queue.enqueue('mail')" : "await mail.send()"}</code>
        <span class="tag ${fixed ? "ok" : "warn"}">${fixed ? "✓ Async worker (12ms)" : "⚠ Blocks response (1.8s)"}</span>
      </div>
    </div>
    <div class="callout">
      <h3>${esc(copy.show.bottlenecksTitle)}</h3>
      <ul>
        <li>${esc(copy.show.b1)}</li>
        <li>${esc(copy.show.b2)}</li>
        <li>${esc(copy.show.b3)}</li>
      </ul>
    </div>
    <div class="banner">${esc(focusNote ?? (fixed ? copy.show.replyUpdated : copy.show.followUpHint))}</div>
  </body></html>`;
}

/** Delegate summary page showing frontier vs local model sweep results. */
export function delegateSummaryPage(copy: TryCopy, routesScanned: number): string {
  return `<!doctype html><html><head><style>${BASE_CSS}
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 14px; }
    .stat { border: 1px solid light-dark(#e4e4ee, #292b39); border-radius: 9px; padding: 10px; background: light-dark(#fafafd, #1a1b23); }
    .stat span { display: block; font-size: 11px; color: light-dark(#62656e, #8d909a); }
    .stat b { font-size: 18px; letter-spacing: -0.02em; }
    .stat b.ok { color: light-dark(#1e8453, #5cd69a); }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid light-dark(#ececf2, #25262c); }
    th { font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; color: light-dark(#62656e, #8d909a); }
    code { font-family: ui-monospace, Menlo, monospace; font-size: 11.5px; }
    .pill { font-size: 10.5px; font-weight: 650; padding: 2px 7px; border-radius: 99px; }
    .pill.bad { background: light-dark(#fbd8da, #421d21); color: light-dark(#b92b30, #f5888c); }
    .pill.ok { background: light-dark(#d4f3e2, #1b3d2b); color: light-dark(#1a6e47, #6be3a8); }
  </style></head><body>
    <p class="eyebrow">Delegate plugin · Claude Code → Local · Qwen 32B (opencode)</p>
    <h2>${esc(copy.delegate.tableTitle)}</h2>
    <div class="stats">
      <div class="stat"><span>Routes scanned (local)</span><b>${routesScanned} files</b></div>
      <div class="stat"><span>Delegated cost</span><b class="ok">$0.00</b></div>
      <div class="stat"><span>Frontier tokens saved</span><b class="ok">~68,400</b></div>
    </div>
    <table>
      <thead><tr><th>Route</th><th>File</th><th>Middleware</th><th>Verified by Claude</th></tr></thead>
      <tbody>
        <tr><td><code>POST /api/orders/export</code></td><td><code>src/routes/orders.ts:84</code></td><td><span class="pill bad">Missing requireAuth</span></td><td>Confirmed · high</td></tr>
        <tr><td><code>DELETE /api/carts/expired</code></td><td><code>src/routes/carts.ts:119</code></td><td><span class="pill bad">Missing requireAdmin</span></td><td>Confirmed · medium</td></tr>
        <tr><td><code>GET /api/health</code></td><td><code>src/routes/health.ts:12</code></td><td><span class="pill ok">Intentionally public</span></td><td>Skipped</td></tr>
        <tr><td>39 other routes</td><td><code>src/routes/*.ts</code></td><td><span class="pill ok">requireAuth present</span></td><td>Spot-checked</td></tr>
      </tbody>
    </table>
  </body></html>`;
}

export type TerminalLineKind = "zsh" | "banner" | "user" | "tool" | "tool-out" | "agent" | "agent-dim" | "diff-hdr" | "diff-add" | "diff-rem" | "warn";

export interface TerminalTranscript {
  cwd: string;
  branch: string;
  model: string;
  tokens: string;
  lines: { kind: TerminalLineKind; text: string }[];
  missingNote: string;
}

/** Authentic zsh + Claude Code CLI transcript for each scenario in the "Plain terminal vs Mirador" toggle. */
export function terminalTranscriptFor(scenario: ScenarioId, copy: TryCopy): TerminalTranscript {
  const cwd = scenario === "plugins" ? "~/projects/launch-media" : "~/projects/shop-api";
  const branch = scenario === "plugins" ? "main" : "retry-payments";
  const base = { cwd, branch, model: "claude-sonnet-4-6" };

  switch (scenario) {
    case "ask":
      return {
        ...base,
        tokens: "18.4k / 200k (9%)",
        lines: [
          { kind: "user", text: copy.ask.userPrompt },
          { kind: "tool", text: "Read(src/settings/WorkspaceSettings.tsx)" },
          { kind: "tool-out", text: "Read 142 lines (14 settings controls)" },
          { kind: "agent", text: `I have two questions before editing src/settings/WorkspaceSettings.tsx.\n\nQuestion 1: ${copy.ask.q1}` },
          {
            kind: "agent-dim",
            text: [
              `  1. ${copy.ask.q1Options.split.label} (Recommended) — ${copy.ask.q1Options.split.desc}`,
              "     Imagine a 220px left nav rail (General, Canvas, Shortcuts, JSON) beside toggle switches…",
              `  2. ${copy.ask.q1Options.tabs.label} — ${copy.ask.q1Options.tabs.desc}`,
              "     Picture a top tab strip above a 2-column grid of rounded cards…",
              `  3. ${copy.ask.q1Options.single.label} — ${copy.ask.q1Options.single.desc}`,
              "     Everything stacked vertically with dividers.",
              "",
              `Question 2 (pick any): ${copy.ask.q2}`,
              `  A. ${copy.ask.q2Options.livePreview.label}`,
              `  B. ${copy.ask.q2Options.shortcuts.label}`,
              `  C. ${copy.ask.q2Options.jsonExport.label}`,
            ].join("\n"),
          },
          { kind: "agent", text: 'Reply with something like "1, A+B" and any notes:' },
        ],
        missingNote: "Without Mirador's Canvas Ask, you have to imagine UI layouts from prose and reply with cryptic codes like \"1, A+B\".",
      };
    case "show":
      return {
        ...base,
        tokens: "22.1k / 200k (11%)",
        lines: [
          { kind: "user", text: copy.show.userPrompt },
          { kind: "tool", text: "Read(src/checkout.ts)" },
          { kind: "tool-out", text: "Read 34 lines" },
          { kind: "tool", text: 'Bash(grep -rn "reserve|capture|release" src)' },
          { kind: "tool-out", text: "3 matches across src/checkout.ts, jobs/nightly.ts" },
          {
            kind: "agent",
            text: [
              "Checkout touches four services sequentially inside one HTTP request:",
              "",
              "  Client -> POST /api/checkout -> inventory.reserve(cart.items)",
              "    -> payments.capture(card, cart.total)",
              "      -> orders.create(cart, reservation, payment)",
              "        -> await mail.sendConfirmation(order) -> 200 OK",
              "",
              `${copy.show.bottlenecksTitle}:`,
              `  1. ${copy.show.b1}`,
              `  2. ${copy.show.b2}`,
              `  3. ${copy.show.b3}`,
            ].join("\n"),
          },
        ],
        missingNote: "No interactive diagram, no Point & ask to click a bottleneck directly, and no ‹ › visual history to compare v1 vs v2.",
      };
    case "delegate":
      return {
        ...base,
        tokens: "158.2k / 200k (79%)",
        lines: [
          { kind: "user", text: copy.delegate.userPrompt },
          { kind: "tool", text: "Read(src/routes/auth.ts)" },
          { kind: "tool", text: "Read(src/routes/orders.ts)" },
          { kind: "tool", text: "Read(src/routes/carts.ts)" },
          { kind: "tool", text: "Read(src/routes/payments.ts)" },
          { kind: "tool-out", text: "… 38 more Read tool calls burning ~68,400 frontier input tokens ($0.84) …" },
          { kind: "warn", text: "⚠ Context window 79% full · Auto-compacting earlier conversation…" },
          { kind: "agent", text: "Finished reading all 42 routes. Found 2 routes missing auth middleware: POST /api/orders/export and DELETE /api/carts/expired." },
        ],
        missingNote: "Without the Delegate plugin, repetitive codebase sweeps bloat your frontier context window instead of running free on a local model in a nested conversation.",
      };
    case "review":
      return {
        ...base,
        tokens: "31.5k / 200k (16%)",
        lines: [
          { kind: "user", text: copy.review.userPrompt },
          { kind: "tool", text: "Bash(git diff main...retry-payments)" },
          { kind: "diff-hdr", text: "diff --git a/src/checkout.ts b/src/checkout.ts\n@@ -4,7 +5,14 @@ export async function checkout(cart: Cart, card: Card) {" },
          { kind: "diff-rem", text: "-  const payment = await payments.capture(card, cart.total);" },
          { kind: "diff-add", text: "+  try {\n+    const payment = await withRetries(() => payments.capture(card, cart.total), { attempts: 3 });" },
          { kind: "tool-out", text: "… 114 more lines of unified diff scrolled off screen …" },
          {
            kind: "agent",
            text: [
              "Review summary:",
              "  - BLOCKER (src/checkout.ts:6): payments.capture is retried without an idempotencyKey.",
              "  - ISSUE   (src/retry.ts:7): Fixed exponential backoff has no jitter.",
              "  - NIT     (src/checkout.ts:6): Extract attempts: 3 into a named constant.",
            ].join("\n"),
          },
        ],
        missingNote: "No step-by-step execution flow tour, no Keep/Drop/Reword curation, no in-place finding updates, and manual copy-pasting to GitHub PR #184.",
      };
    case "checklist":
      return {
        ...base,
        tokens: "27.9k / 200k (14%)",
        lines: [
          { kind: "user", text: copy.checklist.userPrompt },
          { kind: "agent", text: "I'm ready to update src/checkout.ts to pass idempotencyKey and release inventory on failure." },
          { kind: "tool", text: "Edit(src/checkout.ts)" },
          { kind: "diff-hdr", text: "@@ -5,6 +5,10 @@" },
          { kind: "diff-rem", text: "-  const payment = await payments.capture(card, cart.total);" },
          { kind: "diff-add", text: "+  const payment = await withRetries(() => payments.capture(card, cart.total, { idempotencyKey: cart.id }), { attempts: 3 });" },
          { kind: "warn", text: "Allow Edit(src/checkout.ts)?  [y] Allow   [a] Always allow   [n] Reject" },
        ],
        missingNote: "No Unified/Split canvas diff, no shared Checklist tab where the agent hears your ticks, and no /btw side chat without interrupting this turn.",
      };
    case "plugins":
      return {
        ...base,
        tokens: "14.3k / 200k (7%)",
        lines: [
          { kind: "user", text: copy.plugins.userPrompt },
          { kind: "agent", text: "I can't play harbour.mp4 in a terminal. Tell me the exact timestamps and pixel coordinates for the exposure lift, cut, and fade." },
          { kind: "user", text: "Around 0:08.4 lift the shadows (+0.5 EV), cut from 0:19.0 to 0:22.0 where the boat drags, and fade audio out from 0:26.5." },
          { kind: "tool", text: "Bash(ffmpeg -i harbour.mp4 -filter_complex … harbour.edited.mp4)" },
          { kind: "tool-out", text: "Rendered guess — open QuickTime to check whether the cut and exposure look right, then repeat." },
        ],
        missingNote: "No live video preview, no drag-to-box frame markup, no multi-lane filmstrip timeline, no To-do tab, and no NeoManuscript split preview.",
      };
  }
}
