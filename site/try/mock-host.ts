import type { SessionConfigOption, ToolCallUpdate } from "@agentclientprotocol/sdk/unstable";
import type {
  AppDocumentState,
  CatalogPlugin,
  ConversationPlugin,
  InstalledApp,
  OpenApp,
  PluginInfo,
  PluginLook,
  PluginOffer,
} from "../../shared/apps.ts";
import type { AgentProgram, UpdatableHarness } from "../../shared/agent-updates.ts";
import { APP_PLUGIN_API } from "../../shared/apps.ts";
import type { ChangeList, ChangeScope, FileChanges, ProjectFiles } from "../../shared/changes.ts";
import { CUSTOM_ORDER } from "../../shared/conversation-order.ts";
import {
  DEFAULT_CONVERSATIONS_SHOWN,
  DEFAULT_OLDER_AFTER,
  DEFAULT_SIDE_CHAT_ACCESS,
  type AskItem,
  type CanvasItem,
  type Conversation,
  type ConversationEvent,
  type Person,
  type PluginCanvasItem,
  type ShowItem,
  type ShownProfile,
  type StatuslineRender,
  type StoredEvent,
  type Workspace,
} from "../../shared/model.ts";
import type { ClientMessage, ServerMessage } from "../../shared/protocol.ts";
import { DEFAULT_MORNING_MINUTES } from "../../shared/reminders.ts";
import {
  isCommentable,
  type EditDiff,
  type FindingDecision,
  type PostAs,
  type Review,
  type ReviewFile,
  type SubmittedAs,
} from "../../shared/review.ts";
import { DEFAULT_GIF_SEARCH_SETTING } from "../../shared/room-gifs.ts";
import { NO_SANDBOX, NO_SANDBOX_ENGINES } from "../../shared/sandbox.ts";
import { DEFAULT_SHARE_LASTING } from "../../shared/shares.ts";
import type { ConnectionStatus, ConnectionTransport } from "../../web/connection.ts";
import { askOptionPreview, checkoutDiagramPage, delegateSummaryPage, settingsResultPage } from "./diagrams.ts";
import type { ScenarioId, TryCopy } from "./types.ts";

export const SCENARIO_CONVERSATION_IDS: Record<ScenarioId, string> = {
  ask: "demo-ask",
  show: "demo-show",
  delegate: "demo-delegate",
  review: "demo-review",
  checklist: "demo-checklist",
  plugins: "demo-plugins",
};

const CHILD_DELEGATE_ID = "demo-delegate-child";
const WORKSPACE_SHOP = "ws-shop-api";
const WORKSPACE_MEDIA = "ws-launch-media";
const PROFILE_CLAUDE = "prof-claude";
const PROFILE_LOCAL = "prof-local-qwen";
const OWNER_ID = "person-you";
const MANUSCRIPT_DOC_ID = "doc-paper-md";

/** What Settings › Host lists under Agents: the programs the demo's two profiles run. */
const DEMO_AGENT_PROGRAMS: AgentProgram[] = [
  { harness: "claude", program: "/usr/local/bin/claude", version: "2.1.0", newer: "2.1.3", profileId: PROFILE_CLAUDE },
  { harness: "opencode", program: "opencode", version: "1.0.92", newer: null, profileId: PROFILE_LOCAL },
];

export function scenarioForConversation(conversationId: string | null): ScenarioId {
  if (conversationId === CHILD_DELEGATE_ID) return "delegate";
  for (const [scenario, id] of Object.entries(SCENARIO_CONVERSATION_IDS) as [ScenarioId, string][]) {
    if (id === conversationId) return scenario;
  }
  return "ask";
}

const DEMO_REVIEW_FILES: Record<string, string[]> = {
  "src/checkout.ts": [
    'import { inventory } from "./services/inventory";',
    'import { withRetries } from "./retry";',
    'import { mail } from "./services/mail";',
    'import { orders } from "./services/orders";',
    'import { payments } from "./services/payments";',
    'import type { Card, Cart } from "./types";',
    "",
    "export async function checkout(cart: Cart, card: Card) {",
    "  const reservation = await inventory.reserve(cart.items);",
    "  try {",
    "    const payment = await withRetries(() => payments.capture(card, cart.total), { attempts: 3 });",
    "    const order = await orders.create(cart, reservation, payment);",
    "    await mail.sendConfirmation(order);",
    "    return order;",
    "  } catch (error) {",
    "    await inventory.release(reservation);",
    "    throw error;",
    "  }",
    "}",
  ],
  "src/retry.ts": [
    "export async function withRetries<T>(run: () => Promise<T>, { attempts }: { attempts: number }): Promise<T> {",
    "  for (let attempt = 1; ; attempt++) {",
    "    try {",
    "      return await run();",
    "    } catch (error) {",
    "      if (attempt >= attempts) throw error;",
    "      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));",
    "    }",
    "  }",
    "}",
  ],
};

/** The real Checklist plugin's item data (mirador-checklist's checklist.ts), as its pinned view reads it. */
interface ChecklistItemEntry {
  id: string;
  text: string;
  owner: "agent" | "user" | "both";
  done: boolean;
  heardDone: boolean;
  detail?: string;
}

interface ChecklistItemData {
  sections: { title?: string; items: ChecklistItemEntry[] }[];
  agentChanged?: string[];
}

const checklistCount = (data: ChecklistItemData) => {
  const items = data.sections.flatMap((section) => section.items);
  return `${items.filter((item) => item.done).length}/${items.length}`;
};

interface MediaMark {
  id: string;
  at: number;
  end?: number;
  box?: { x: number; y: number; w: number; h: number };
  note: string;
  done: boolean;
}

interface MediaItemData {
  file: string;
  editsApplied: boolean;
  rendered: boolean;
  marks: MediaMark[];
}

interface TodoEntry {
  id: string;
  text: string;
  done: boolean;
  tag: string;
}

interface ManuscriptDoc {
  title: string;
  source: string;
  compiledPages: number;
  lastCompiledAt: number | null;
}

const CHECKOUT_EDIT_DIFF: EditDiff = {
  path: "src/checkout.ts",
  change: "modified",
  added: 7,
  removed: 1,
  hiddenBecause: null,
  located: true,
  lineCount: 18,
  hunks: [
    {
      header: "@@ -3,8 +3,14 @@ export async function checkout(cart: Cart, card: Card) {",
      newStart: 3,
      rows: [
        { kind: "context", oldLine: 3, newLine: 3, text: "export async function checkout(cart: Cart, card: Card) {" },
        { kind: "context", oldLine: 4, newLine: 4, text: "  const reservation = await inventory.reserve(cart.items);" },
        { kind: "removed", oldLine: 5, newLine: null, text: "  const payment = await payments.capture(card, cart.total);" },
        { kind: "added", oldLine: null, newLine: 5, text: "  try {" },
        { kind: "added", oldLine: null, newLine: 6, text: "    const payment = await withRetries(" },
        { kind: "added", oldLine: null, newLine: 7, text: "      () => payments.capture(card, cart.total, { idempotencyKey: cart.id })," },
        { kind: "added", oldLine: null, newLine: 8, text: "      { attempts: 3 }," },
        { kind: "added", oldLine: null, newLine: 9, text: "    );" },
        { kind: "context", oldLine: 6, newLine: 10, text: "    const order = await orders.create(cart, reservation, payment);" },
        { kind: "context", oldLine: 7, newLine: 11, text: "    await queue.enqueue(\"order-confirmation\", { orderId: order.id });" },
        { kind: "context", oldLine: 8, newLine: 12, text: "    return order;" },
        { kind: "added", oldLine: null, newLine: 13, text: "  } catch (error) {" },
        { kind: "added", oldLine: null, newLine: 14, text: "    await inventory.release(reservation);" },
        { kind: "added", oldLine: null, newLine: 15, text: "    throw error;" },
        { kind: "added", oldLine: null, newLine: 16, text: "  }" },
        { kind: "context", oldLine: 9, newLine: 17, text: "}" },
      ],
    },
  ],
};

const RETRY_DIFF: EditDiff = {
  path: "src/retry.ts",
  change: "added",
  added: 10,
  removed: 0,
  hiddenBecause: null,
  located: true,
  lineCount: 10,
  hunks: [
    {
      header: "@@ -0,0 +1,10 @@",
      newStart: 1,
      rows: [
        { kind: "added", oldLine: null, newLine: 1, text: "export async function withRetries<T>(run: () => Promise<T>, { attempts }: { attempts: number }): Promise<T> {" },
        { kind: "added", oldLine: null, newLine: 2, text: "  for (let attempt = 1; ; attempt++) {" },
        { kind: "added", oldLine: null, newLine: 3, text: "    try {" },
        { kind: "added", oldLine: null, newLine: 4, text: "      return await run();" },
        { kind: "added", oldLine: null, newLine: 5, text: "    } catch (error) {" },
        { kind: "added", oldLine: null, newLine: 6, text: "      if (attempt >= attempts) throw error;" },
        { kind: "added", oldLine: null, newLine: 7, text: "      const jitter = Math.random() * 80;" },
        { kind: "added", oldLine: null, newLine: 8, text: "      await new Promise((r) => setTimeout(r, 100 * 2 ** attempt + jitter));" },
        { kind: "added", oldLine: null, newLine: 9, text: "    }" },
        { kind: "added", oldLine: null, newLine: 10, text: "  }" },
      ],
    },
  ],
};

const CLAUDE_CONFIG_OPTIONS: SessionConfigOption[] = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "claude-sonnet-4-6",
    options: [
      { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      { value: "claude-opus-4-6", name: "Claude Opus 4.6" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: "default",
    options: [
      { value: "default", name: "Default" },
      { value: "plan", name: "Plan" },
    ],
  },
];

const LOCAL_CONFIG_OPTIONS: SessionConfigOption[] = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "qwen2.5-coder:32b",
    options: [
      { value: "qwen2.5-coder:32b", name: "qwen2.5-coder:32b (local)" },
      { value: "deepseek-r1:32b", name: "deepseek-r1:32b (local)" },
    ],
  },
];

const PLUGIN_ICONS = {
  review: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/></svg>`,
  checklist: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>`,
  delegate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.5 8.5L15.5 15.5"/><path d="M15 6h3v3"/></svg>`,
  media: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9"/></svg>`,
  todo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>`,
  manuscript: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>`,
  race: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/></svg>`,
};

function makeInitialState(copy: TryCopy) {
  const now = Date.now();
  const minute = 60_000;

  const profiles: ShownProfile[] = [
    {
      id: PROFILE_CLAUDE,
      name: "Claude Code",
      harness: "claude",
      environment: "",
      prelaunch: "",
      model: "claude-sonnet-4-6",
      mode: "default",
      effort: null,
      bypassPermissions: false,
      askMode: "wait",
      color: "lavender",
      pluginSettings: { delegate: { profile: PROFILE_LOCAL, model: "qwen2.5-coder:32b" } },
      pluginsOff: [],
      createdAt: now - 60 * minute,
    },
    {
      id: PROFILE_LOCAL,
      name: "Local · Qwen 32B",
      harness: "opencode",
      environment: "OLLAMA_HOST=http://127.0.0.1:11434",
      prelaunch: "",
      model: "qwen2.5-coder:32b",
      mode: null,
      effort: null,
      bypassPermissions: true,
      askMode: "wait",
      freeModel: true,
      color: "mint",
      pluginsOff: [],
      createdAt: now - 59 * minute,
    },
  ];

  const workspaces: Workspace[] = [
    {
      id: WORKSPACE_SHOP,
      name: "shop-api",
      path: "~/projects/shop-api",
      defaultLaunch: { harness: "claude", profileId: PROFILE_CLAUDE },
      color: "lavender",
      position: 0,
      groupId: null,
      newConversationsIn: "folder",
      worktreeSetup: "",
      sandbox: NO_SANDBOX,
      sandboxPlugins: [],
      sideChatAccess: null,
      createdAt: now - 50 * minute,
    },
    {
      id: WORKSPACE_MEDIA,
      name: "launch-media",
      path: "~/projects/launch-media",
      defaultLaunch: { harness: "claude", profileId: PROFILE_CLAUDE },
      color: "peach",
      position: 1,
      groupId: null,
      newConversationsIn: "folder",
      worktreeSetup: "",
      sandbox: NO_SANDBOX,
      sandboxPlugins: [],
      sideChatAccess: null,
      createdAt: now - 49 * minute,
    },
  ];

  const askItem: AskItem = {
    id: "item-ask-1",
    conversationId: SCENARIO_CONVERSATION_IDS.ask,
    kind: "ask",
    title: copy.ask.q1,
    status: "waiting",
    createdAt: now - 6 * minute,
    question: copy.ask.q1,
    questions: [
      {
        question: copy.ask.q1,
        allowOther: true,
        optionWidth: 210,
        options: [
          { label: copy.ask.q1Options.split.label, description: copy.ask.q1Options.split.desc, html: askOptionPreview("split"), recommended: true },
          { label: copy.ask.q1Options.tabs.label, description: copy.ask.q1Options.tabs.desc, html: askOptionPreview("tabs") },
          { label: copy.ask.q1Options.single.label, description: copy.ask.q1Options.single.desc, html: askOptionPreview("single") },
        ],
      },
      {
        question: copy.ask.q2,
        multiple: true,
        allowOther: true,
        options: [
          { label: copy.ask.q2Options.livePreview.label, description: copy.ask.q2Options.livePreview.desc, recommended: true },
          { label: copy.ask.q2Options.shortcuts.label, description: copy.ask.q2Options.shortcuts.desc, recommended: true },
          { label: copy.ask.q2Options.jsonExport.label, description: copy.ask.q2Options.jsonExport.desc },
        ],
      },
    ],
  };

  const showItemV1: ShowItem = {
    id: "item-show-v1",
    conversationId: SCENARIO_CONVERSATION_IDS.show,
    kind: "show",
    title: copy.show.titleV1,
    status: "shown",
    createdAt: now - 14 * minute,
    html: checkoutDiagramPage(copy, "v1"),
  };

  const delegateSummaryItem: ShowItem = {
    id: "item-delegate-summary",
    conversationId: SCENARIO_CONVERSATION_IDS.delegate,
    kind: "show",
    title: copy.delegate.tableTitle,
    status: "shown",
    createdAt: now - 11 * minute,
    html: delegateSummaryPage(copy, 42),
  };

  const reviewFiles: ReviewFile[] = [
    {
      path: "src/checkout.ts",
      oldPath: null,
      change: "modified",
      added: 9,
      removed: 4,
      hiddenBecause: null,
      hunks: [
        {
          header: "@@ -1,14 +1,19 @@ export async function checkout(cart: Cart, card: Card)",
          newStart: 1,
          rows: [
            { kind: "context", oldLine: 1, newLine: 1, text: 'import { inventory } from "./services/inventory";' },
            { kind: "added", oldLine: null, newLine: 2, text: 'import { withRetries } from "./retry";' },
            { kind: "context", oldLine: 2, newLine: 3, text: 'import { mail } from "./services/mail";' },
            { kind: "context", oldLine: 3, newLine: 4, text: 'import { orders } from "./services/orders";' },
            { kind: "context", oldLine: 4, newLine: 5, text: 'import { payments } from "./services/payments";' },
            { kind: "context", oldLine: 5, newLine: 6, text: 'import type { Card, Cart } from "./types";' },
            { kind: "context", oldLine: 6, newLine: 7, text: "" },
            { kind: "context", oldLine: 7, newLine: 8, text: "export async function checkout(cart: Cart, card: Card) {" },
            { kind: "context", oldLine: 8, newLine: 9, text: "  const reservation = await inventory.reserve(cart.items);" },
            { kind: "removed", oldLine: 9, newLine: null, text: "  const payment = await payments.capture(card, cart.total);" },
            { kind: "removed", oldLine: 10, newLine: null, text: "  const order = await orders.create(cart, reservation, payment);" },
            { kind: "removed", oldLine: 11, newLine: null, text: "  await mail.sendConfirmation(order);" },
            { kind: "removed", oldLine: 12, newLine: null, text: "  return order;" },
            { kind: "added", oldLine: null, newLine: 10, text: "  try {" },
            { kind: "added", oldLine: null, newLine: 11, text: "    const payment = await withRetries(() => payments.capture(card, cart.total), { attempts: 3 });" },
            { kind: "added", oldLine: null, newLine: 12, text: "    const order = await orders.create(cart, reservation, payment);" },
            { kind: "added", oldLine: null, newLine: 13, text: "    await mail.sendConfirmation(order);" },
            { kind: "added", oldLine: null, newLine: 14, text: "    return order;" },
            { kind: "added", oldLine: null, newLine: 15, text: "  } catch (error) {" },
            { kind: "added", oldLine: null, newLine: 16, text: "    await inventory.release(reservation);" },
            { kind: "added", oldLine: null, newLine: 17, text: "    throw error;" },
            { kind: "added", oldLine: null, newLine: 18, text: "  }" },
            { kind: "context", oldLine: 13, newLine: 19, text: "}" },
          ],
        },
      ],
    },
    {
      path: "src/retry.ts",
      oldPath: null,
      change: "added",
      added: 10,
      removed: 0,
      hiddenBecause: null,
      hunks: [
        {
          header: "@@ -0,0 +1,10 @@",
          newStart: 1,
          rows: DEMO_REVIEW_FILES["src/retry.ts"]!.map((text, index) => ({
            kind: "added" as const,
            oldLine: null,
            newLine: index + 1,
            text,
          })),
        },
      ],
    },
  ];

  const reviewData: Review = {
    repository: "~/projects/shop-api",
    base: "main",
    baseCommit: "a1b2c3d4e5f60011223344556677889900aabbcc",
    headCommit: "9f8e7d6c5b4a0011223344556677889900ddeeff",
    pullRequest: {
      url: "https://github.com/acme/shop-api/pull/184",
      host: "github.com",
      owner: "acme",
      repo: "shop-api",
      number: 184,
    },
    verdict: "Request changes: retrying payments.capture() without an idempotencyKey can double-charge cards.",
    summary: copy.review.summary,
    files: reviewFiles,
    flow: [
      {
        title: "Capture the payment with retries",
        at: { path: "src/checkout.ts", line: 11, endLine: 11 },
        say: "Checkout reserves stock first, then calls `payments.capture` inside `withRetries` up to 3 times.",
        excerpt: { startLine: 8, lines: DEMO_REVIEW_FILES["src/checkout.ts"]!.slice(7, 19) },
      },
      {
        title: "Back off exponentially between tries",
        at: { path: "src/retry.ts", line: 1, endLine: 10 },
        say: "New helper retries any thrown error up to `attempts` times with `100 * 2 ** attempt` ms backoff.",
        excerpt: { startLine: 1, lines: DEMO_REVIEW_FILES["src/retry.ts"]! },
      },
      {
        title: "Release reserved stock on failure",
        at: { path: "src/checkout.ts", line: 15, endLine: 18 },
        say: "When all retry attempts fail, `inventory.release(reservation)` frees stock instead of waiting for nightly cleanup.",
        excerpt: { startLine: 10, lines: DEMO_REVIEW_FILES["src/checkout.ts"]!.slice(9, 19) },
      },
    ],
    findings: [
      {
        id: "finding-1",
        severity: "blocker",
        checked: "confirmed",
        at: { path: "src/checkout.ts", line: 11, endLine: 11 },
        title: "Retried payment capture has no idempotencyKey",
        body: "If the bank captures the card but the HTTP response times out, retrying `payments.capture(card, cart.total)` without `{ idempotencyKey: cart.id }` charges the customer twice.",
        evidence: "Verified in `src/services/payments.ts:86` — `capture()` sends `Idempotency-Key` only when the third argument is provided.",
        excerpt: { startLine: 8, lines: DEMO_REVIEW_FILES["src/checkout.ts"]!.slice(7, 19) },
        decision: "keep",
      },
      {
        id: "finding-2",
        severity: "issue",
        checked: "plausible",
        at: { path: "src/retry.ts", line: 7, endLine: 7 },
        title: "Every error is retried without jitter",
        body: "A declined card is retried 3 times, and fixed `100 * 2 ** attempt` delays synchronize retries during a bank hiccup. Retry only transient 5xx/network errors with jitter.",
        evidence: "Observed catch-all retry loop and deterministic `100 * 2 ** attempt` delay in `src/retry.ts:5-7`.",
        excerpt: { startLine: 1, lines: DEMO_REVIEW_FILES["src/retry.ts"]! },
        decision: "keep",
      },
      {
        id: "finding-3",
        severity: "nit",
        checked: "confirmed",
        at: { path: "src/checkout.ts", line: 11, endLine: 11 },
        title: "Extract retry attempt count into a named constant",
        body: "Consider naming `MAX_PAYMENT_ATTEMPTS = 3` so tests and config can reference it.",
        evidence: "Inline literal `attempts: 3` at `src/checkout.ts:11`.",
        excerpt: { startLine: 9, lines: DEMO_REVIEW_FILES["src/checkout.ts"]!.slice(8, 15) },
        decision: "drop",
      },
    ],
    posting: false,
    pendingReviewUrl: null,
    postAs: "draft",
  };

  const reviewItem: PluginCanvasItem = {
    id: "item-review-1",
    conversationId: SCENARIO_CONVERSATION_IDS.review,
    kind: "plugin",
    plugin: "review",
    type: "review",
    icon: "⇄",
    placement: "page",
    outcome: copy.review.verdictLabel,
    title: copy.review.title,
    status: "shown",
    createdAt: now - 16 * minute,
    data: reviewData,
  };

  const checklistData: ChecklistItemData = {
    sections: [
      {
        title: "Agent steps",
        items: [
          { id: "c1", text: "Add idempotencyKey to payment capture", owner: "agent", done: true, heardDone: true, detail: "Updated `src/checkout.ts`" },
          { id: "c2", text: "Add jitter to retry backoff helper", owner: "agent", done: true, heardDone: true, detail: "Updated `src/retry.ts`" },
          { id: "c3", text: "Run checkout unit & retry test suite", owner: "agent", done: false, heardDone: false, detail: "Waiting for edit approval" },
        ],
      },
      {
        title: "Your checks",
        items: [
          { id: "u1", text: "Approve src/checkout.ts diff on canvas", owner: "user", done: false, heardDone: false, detail: "Click **Allow** on the canvas diff" },
          { id: "u2", text: "Confirm staging webhook secret is rotated", owner: "user", done: false, heardDone: false, detail: "Tick when verified — the agent hears your tick" },
        ],
      },
    ],
  };

  const checklistItem: PluginCanvasItem = {
    id: "item-checklist-1",
    conversationId: SCENARIO_CONVERSATION_IDS.checklist,
    kind: "plugin",
    plugin: "checklist",
    type: "checklist",
    icon: "☑",
    placement: "tab",
    count: checklistCount(checklistData),
    title: copy.checklist.title,
    status: "shown",
    createdAt: now - 8 * minute,
    data: checklistData,
  };

  const mediaData: MediaItemData = {
    file: "harbour.mp4",
    editsApplied: false,
    rendered: false,
    marks: [
      { id: "m1", at: 8.4, box: { x: 31, y: 20, w: 38, h: 42 }, note: "Too dark here, lift the shadows", done: false },
      { id: "m2", at: 19.0, end: 22.0, note: "Cut this part, it drags", done: false },
      { id: "m3", at: 26.5, note: "Fade the sound out", done: false },
    ],
  };

  const mediaItem: PluginCanvasItem = {
    id: "item-media-1",
    conversationId: SCENARIO_CONVERSATION_IDS.plugins,
    kind: "plugin",
    plugin: "media",
    type: "media",
    icon: "▶",
    placement: "page",
    title: copy.plugins.mediaTitle,
    status: "shown",
    createdAt: now - 4 * minute,
    data: mediaData,
  };

  const editToolCall: ToolCallUpdate = {
    toolCallId: "tool-edit-checkout",
    title: "Edit src/checkout.ts",
    kind: "edit",
    status: "pending",
    rawInput: { file_path: "src/checkout.ts" },
  };

  const permissionOptions = [
    { optionId: "allow", name: "Allow", kind: "allow_once" as const },
    { optionId: "allow-always", name: "Always allow", kind: "allow_always" as const },
    { optionId: "reject", name: "Reject", kind: "reject_once" as const },
  ];

  const makeConv = (partial: Partial<Conversation> & Pick<Conversation, "id" | "workspaceId" | "title" | "position">): Conversation => ({
    harness: "claude",
    profileId: PROFILE_CLAUDE,
    titleSetByUser: true,
    acpSessionId: `sess-${partial.id}`,
    askMode: "wait",
    bypassPermissions: false,
    status: "idle",
    statusDetail: null,
    openInTerminal: null,
    contextUsage: { used: 24_800, size: 200_000, cost: { amount: 0.14, currency: "USD" } },
    queuedMessages: [],
    usageLimit: null,
    jobWaits: [],
    planUsageAlerts: [],
    asyncTasks: [],
    waitingFor: null,
    pendingRequest: null,
    lastWords: null,
    activity: null,
    configOptions: CLAUDE_CONFIG_OPTIONS,
    createdAt: now - 30 * minute,
    updatedAt: now - partial.position * minute,
    ...partial,
  });

  const conversations: Conversation[] = [
    makeConv({
      id: SCENARIO_CONVERSATION_IDS.ask,
      workspaceId: WORKSPACE_SHOP,
      title: copy.scenarios.ask.title,
      position: 0,
      waitingFor: "question",
      pendingRequest: {
        kind: "ask",
        itemId: askItem.id,
        question: copy.ask.q1,
        choices: askItem.questions![0]!.options.map(({ label, description, recommended }) => ({ label, description, recommended })),
        allowOther: true,
        multiple: false,
        questions: 2,
        previews: true,
      },
      contextUsage: { used: 18_400, size: 200_000, cost: { amount: 0.09, currency: "USD" } },
    }),
    makeConv({
      id: SCENARIO_CONVERSATION_IDS.show,
      workspaceId: WORKSPACE_SHOP,
      title: copy.scenarios.show.title,
      position: 1,
      contextUsage: { used: 22_100, size: 200_000, cost: { amount: 0.12, currency: "USD" } },
    }),
    makeConv({
      id: SCENARIO_CONVERSATION_IDS.delegate,
      workspaceId: WORKSPACE_SHOP,
      title: copy.scenarios.delegate.title,
      position: 2,
      contextUsage: { used: 16_200, size: 200_000, cost: { amount: 0.08, currency: "USD" } },
    }),
    makeConv({
      id: CHILD_DELEGATE_ID,
      workspaceId: WORKSPACE_SHOP,
      harness: "opencode",
      profileId: PROFILE_LOCAL,
      title: copy.delegate.childTitle,
      position: 3,
      configOptions: LOCAL_CONFIG_OPTIONS,
      contextUsage: { used: 68_400, size: 128_000, cost: { amount: 0, currency: "USD" } },
      startedBy: {
        conversationId: SCENARIO_CONVERSATION_IDS.delegate,
        plugin: "delegate",
        reply: { ended: "finished", opening: copy.delegate.childReply.slice(0, 120) },
        dismissed: false,
      },
    }),
    makeConv({
      id: SCENARIO_CONVERSATION_IDS.review,
      workspaceId: WORKSPACE_SHOP,
      title: copy.scenarios.review.title,
      position: 4,
      contextUsage: { used: 31_500, size: 200_000, cost: { amount: 0.19, currency: "USD" } },
    }),
    makeConv({
      id: SCENARIO_CONVERSATION_IDS.checklist,
      workspaceId: WORKSPACE_SHOP,
      title: copy.scenarios.checklist.title,
      position: 5,
      waitingFor: "permission",
      pendingRequest: {
        kind: "permission",
        permissionId: "perm-edit-checkout",
        title: "Edit src/checkout.ts",
        toolKind: "edit",
        command: null,
        description: "Add idempotencyKey and release inventory on catch",
        options: permissionOptions,
      },
      contextUsage: { used: 27_900, size: 200_000, cost: { amount: 0.16, currency: "USD" } },
    }),
    makeConv({
      id: SCENARIO_CONVERSATION_IDS.plugins,
      workspaceId: WORKSPACE_MEDIA,
      title: copy.scenarios.plugins.title,
      position: 0,
      contextUsage: { used: 14_300, size: 200_000, cost: { amount: 0.06, currency: "USD" } },
    }),
  ];

  const seqEvents = (startAt: number, raw: ConversationEvent[]): StoredEvent[] =>
    raw.map((event, index) => ({ seq: index + 1, at: startAt + index * 2000, event }));

  const eventsByConversation = new Map<string, StoredEvent[]>([
    [
      SCENARIO_CONVERSATION_IDS.ask,
      seqEvents(now - 6 * minute, [
        { type: "user-message", text: copy.ask.userPrompt, authorId: OWNER_ID },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-ask-read",
            title: "Read src/settings/WorkspaceSettings.tsx",
            kind: "read",
            status: "completed",
            rawInput: { file_path: "src/settings/WorkspaceSettings.tsx" },
            content: [{ type: "content", content: { type: "text", text: "export function WorkspaceSettings() { /* 14 settings fields */ }" } }],
          },
        },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.ask.agentIntro } } },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-ask-canvas",
            title: "mcp__canvas__ask",
            kind: "other",
            status: "in_progress",
            rawInput: { questions: 2 },
          },
        },
      ]),
    ],
    [
      SCENARIO_CONVERSATION_IDS.show,
      seqEvents(now - 14 * minute, [
        { type: "user-message", text: copy.show.userPrompt, authorId: OWNER_ID },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-show-read",
            title: "Read src/checkout.ts",
            kind: "read",
            status: "completed",
            rawInput: { file_path: "src/checkout.ts" },
            content: [{ type: "content", content: { type: "text", text: "export async function checkout(cart, card) {\n  const reservation = await inventory.reserve(cart.items);\n  const payment = await payments.capture(card, cart.total);\n  const order = await orders.create(cart, reservation, payment);\n  await mail.sendConfirmation(order);\n  return order;\n}" } }],
          },
        },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-show-canvas",
            title: "mcp__canvas__show",
            kind: "other",
            status: "completed",
            rawInput: { title: copy.show.titleV1 },
            content: [{ type: "content", content: { type: "text", text: "Shown on the canvas." } }],
          },
        },
        {
          type: "acp",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: `${copy.show.agentIntro}\n\n${copy.show.followUpHint}`,
            },
          },
        },
        { type: "turn-end", stopReason: "end_turn" },
      ]),
    ],
    [
      SCENARIO_CONVERSATION_IDS.delegate,
      seqEvents(now - 12 * minute, [
        { type: "user-message", text: copy.delegate.userPrompt, authorId: OWNER_ID },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.delegate.agentDelegating } } },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-delegate-start",
            title: "mcp__canvas__delegate",
            kind: "other",
            status: "completed",
            rawInput: { profile: "Local · Qwen 32B", model: "qwen2.5-coder:32b", task: copy.delegate.childPrompt },
            content: [{ type: "content", content: { type: "text", text: "Delegated task started on Local · Qwen 32B (opencode)." } }],
          },
        },
        { type: "turn-end", stopReason: "end_turn" },
        { type: "user-message", text: copy.delegate.childReply, fromPlugin: "Delegate" },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-delegate-verify",
            title: "Read src/routes/orders.ts, src/routes/carts.ts",
            kind: "read",
            status: "completed",
            rawInput: { files: ["src/routes/orders.ts", "src/routes/carts.ts"] },
            content: [{ type: "content", content: { type: "text", text: "Confirmed missing requireAuth on POST /api/orders/export and requireAdmin on DELETE /api/carts/expired." } }],
          },
        },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.delegate.agentVerified } } },
        { type: "turn-end", stopReason: "end_turn" },
      ]),
    ],
    [
      CHILD_DELEGATE_ID,
      seqEvents(now - 12 * minute + 1000, [
        { type: "user-message", text: copy.delegate.childPrompt, fromPlugin: "Delegate" },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-local-grep",
            title: "Scan 42 route handlers under src/routes/",
            kind: "execute",
            status: "completed",
            rawInput: { command: "grep -rn 'router\\.' src/routes/" },
            content: [{ type: "content", content: { type: "text", text: "42 routes scanned · 2 missing auth middleware · 1 public health route" } }],
          },
        },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.delegate.childReply } } },
        { type: "turn-end", stopReason: "end_turn" },
      ]),
    ],
    [
      SCENARIO_CONVERSATION_IDS.review,
      seqEvents(now - 16 * minute, [
        { type: "user-message", text: copy.review.userPrompt, authorId: OWNER_ID },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-review-publish",
            title: "mcp__canvas__review",
            kind: "other",
            status: "completed",
            rawInput: { base: "main", head: "retry-payments" },
            content: [{ type: "content", content: { type: "text", text: "Review published on the canvas." } }],
          },
        },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.review.agentIntro } } },
        { type: "turn-end", stopReason: "end_turn" },
      ]),
    ],
    [
      SCENARIO_CONVERSATION_IDS.checklist,
      seqEvents(now - 8 * minute, [
        { type: "user-message", text: copy.checklist.userPrompt, authorId: OWNER_ID },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-checklist-pub",
            title: "mcp__canvas__checklist",
            kind: "other",
            status: "completed",
            rawInput: { title: copy.checklist.title },
            content: [{ type: "content", content: { type: "text", text: "Checklist published in the canvas tab." } }],
          },
        },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.checklist.agentIntro } } },
        {
          type: "permission",
          permissionId: "perm-edit-checkout",
          toolCall: editToolCall,
          options: permissionOptions,
          edits: [CHECKOUT_EDIT_DIFF],
        },
      ]),
    ],
    [
      SCENARIO_CONVERSATION_IDS.plugins,
      seqEvents(now - 4 * minute, [
        { type: "user-message", text: copy.plugins.userPrompt, authorId: OWNER_ID },
        {
          type: "acp",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-media-open",
            title: "mcp__canvas__app_open (media · harbour.mp4)",
            kind: "other",
            status: "completed",
            rawInput: { app: "media", file: "harbour.mp4" },
            content: [{ type: "content", content: { type: "text", text: "Opened harbour.mp4 in Media on the canvas." } }],
          },
        },
        { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: copy.plugins.agentIntro } } },
        { type: "turn-end", stopReason: "end_turn" },
      ]),
    ],
  ]);

  const canvasByConversation = new Map<string, CanvasItem[]>([
    [SCENARIO_CONVERSATION_IDS.ask, [askItem]],
    [SCENARIO_CONVERSATION_IDS.show, [showItemV1]],
    [SCENARIO_CONVERSATION_IDS.delegate, [delegateSummaryItem]],
    [CHILD_DELEGATE_ID, []],
    [SCENARIO_CONVERSATION_IDS.review, [reviewItem]],
    [SCENARIO_CONVERSATION_IDS.checklist, [checklistItem]],
    [SCENARIO_CONVERSATION_IDS.plugins, [mediaItem]],
  ]);

  const todosByWorkspace = new Map<string, TodoEntry[]>([
    [
      WORKSPACE_SHOP,
      [
        { id: "t1", text: "Add Idempotency-Key header to payments.capture()", done: false, tag: "blocker" },
        { id: "t2", text: "Move order confirmation emails to background queue", done: false, tag: "perf" },
        { id: "t3", text: "Audit remaining 42 Express routes with local model", done: true, tag: "security" },
      ],
    ],
    [
      WORKSPACE_MEDIA,
      [
        { id: "m1", text: "Lift shadows (+0.50 EV) and cut 0:19–0:22 in harbour.mp4", done: false, tag: "video" },
        { id: "m2", text: "Tighten abstract in docs/architecture.md", done: false, tag: "docs" },
      ],
    ],
  ]);

  const manuscriptDoc: ManuscriptDoc = {
    title: copy.plugins.manuscriptTitle,
    source: [
      "# Visual Agent Interfaces",
      "",
      "## Abstract",
      "Coding agents generate multi-file changes in seconds, shifting the developer bottleneck from writing code to understanding and verifying it. Mirador pairs existing CLI coding agents with an interactive canvas beside the conversation.",
      "",
      "## Key Results",
      "- **Canvas Ask**: Visual option previews reduce back-and-forth layout clarification from 4 turns to 1 click.",
      "- **Delegation**: Offloading repetitive route sweeps to local models saves ~68k frontier tokens per audit.",
      "- **Guided Reviews**: Step-by-step execution tours anchor findings directly to verified diff lines.",
    ].join("\n"),
    compiledPages: 2,
    lastCompiledAt: now - 3 * minute,
  };

  const installedPlugins: PluginInfo[] = [
    {
      folder: "review",
      name: "review",
      title: "Code review",
      version: "1.0.19",
      source: { kind: "git", remote: "https://github.com/getmirador/mirador-review.git", branch: null, release: "1.0.19", commit: "3085c9b", subject: "Guided code reviews and tours" },
      problem: null,
      waitsForRestart: false,
      kinds: ["canvas"],
      tools: [
        { name: "review", description: "Publish an interactive code review with flow tour and findings" },
        { name: "tour", description: "Walk through code in execution order" },
      ],
      icon: PLUGIN_ICONS.review,
      updatesByItself: true,
      description: "Guided code reviews and execution-order code tours on the canvas, with one-click GitHub PR posting.",
      tagline: "Guided code tours and PR reviews",
      screenshots: [],
    },
    {
      folder: "checklist",
      name: "checklist",
      title: "Checklist",
      version: "1.0.6",
      source: { kind: "git", remote: "https://github.com/getmirador/mirador-checklist.git", branch: null, release: "1.0.6", commit: "db96375", subject: "Shared agent/user checklists" },
      problem: null,
      waitsForRestart: false,
      kinds: ["canvas"],
      tools: [
        { name: "checklist", description: "Publish a shared step-by-step checklist beside the canvas" },
        { name: "update_checklist", description: "Tick, reword, or hand over items in place" },
      ],
      icon: PLUGIN_ICONS.checklist,
      updatesByItself: true,
      description: "Shared checklists beside the canvas that both you and the agent can tick as work progresses.",
      tagline: "Live shared checklists for multi-step work",
      screenshots: [],
    },
    {
      folder: "delegate",
      name: "delegate",
      title: "Delegate",
      version: "1.2.0",
      source: { kind: "git", remote: "https://github.com/getmirador/mirador-delegate.git", branch: null, release: "1.2.0", commit: "a41c920", subject: "Hand tasks to another profile or local model" },
      problem: null,
      waitsForRestart: false,
      kinds: ["canvas"],
      tools: [{ name: "delegate", description: "Hand a task to another agent profile (e.g. a local model) and wake up with its answer" }],
      icon: PLUGIN_ICONS.delegate,
      updatesByItself: true,
      description: "Let a frontier coding agent hand long, repetitive tasks to a local model or another profile and verify the result.",
      tagline: "Hand tasks to another agent or local model",
      screenshots: [],
    },
    {
      folder: "media",
      name: "media",
      title: "Media",
      version: "1.1.2",
      source: { kind: "git", remote: "https://github.com/getmirador/mirador-media.git", branch: null, release: "1.1.2", commit: "7f03b11", subject: "Frame markup and video cuts" },
      problem: null,
      waitsForRestart: false,
      kinds: ["canvas"],
      tools: [{ name: "media_open", description: "Show a video on the canvas for frame markup and cuts" }],
      icon: PLUGIN_ICONS.media,
      updatesByItself: true,
      description: "Mark directly on a video frame what needs cutting or blurring, and let your agent edit and render it.",
      tagline: "Mark video frames and cut clips with your agent",
      screenshots: [],
    },
    {
      folder: "todo",
      name: "todo",
      title: copy.plugins.todoTabTitle,
      version: "1.0.4",
      source: { kind: "git", remote: "https://github.com/getmirador/mirador-todo.git", branch: null, release: "1.0.4", commit: "92e14a0", subject: "Per-workspace to-do tab" },
      problem: null,
      waitsForRestart: false,
      kinds: ["canvas"],
      tools: [{ name: "todo_list", description: "Read and update the workspace to-do list" }],
      icon: PLUGIN_ICONS.todo,
      updatesByItself: true,
      description: "Keep project to-dos right in the canvas bar, and hand any item straight to the agent with one click.",
      tagline: "Workspace to-dos right in the canvas bar",
      screenshots: [],
    },
    {
      folder: "neo-manuscript",
      name: "neo-manuscript",
      title: "NeoManuscript",
      version: "1.0.8",
      source: { kind: "git", remote: "https://github.com/akanto/neo-manuscript.git", branch: null, release: "1.0.8", commit: "55d8b21", subject: "Live Markdown/LaTeX editor with PDF preview" },
      problem: null,
      waitsForRestart: false,
      kinds: ["app"],
      tools: [{ name: "app_open", description: "Open a Markdown or LaTeX document for live collaborative editing" }],
      icon: PLUGIN_ICONS.manuscript,
      updatesByItself: true,
      description: "Collaborative Markdown & LaTeX editor with a live typeset preview that both you and your agent edit together.",
      tagline: "Live Markdown & LaTeX editor with preview",
      screenshots: [],
    },
  ];

  const officialCatalog: CatalogPlugin[] = [
    ...installedPlugins.map((p) => ({
      name: p.name!,
      title: p.title!,
      description: p.description!,
      recommendWhen: p.tagline!,
      repo: p.source.kind === "git" ? p.source.remote! : "",
      release: p.version!,
      commit: p.source.kind === "git" ? p.source.commit : "0000000",
      api: APP_PLUGIN_API,
      icon: p.icon ?? undefined,
      tagline: p.tagline ?? undefined,
      kinds: p.kinds,
    })),
    {
      name: "race",
      title: "Race",
      description: "Run the same prompt across two or more agent profiles in parallel git worktrees and compare their diffs side by side.",
      recommendWhen: "you want two models or agents to solve a tricky task in parallel and pick the best result",
      repo: "https://github.com/getmirador/mirador-race.git",
      release: "1.0.3",
      commit: "3c91f44",
      api: APP_PLUGIN_API,
      icon: PLUGIN_ICONS.race,
      tagline: "Race multiple agents in parallel worktrees",
      kinds: ["canvas"],
    },
  ];

  return {
    profiles,
    workspaces,
    conversations,
    eventsByConversation,
    canvasByConversation,
    todosByWorkspace,
    manuscriptDoc,
    installedPlugins,
    officialCatalog,
    openApps: [
      {
        conversationId: SCENARIO_CONVERSATION_IDS.plugins,
        documentId: MANUSCRIPT_DOC_ID,
        workspaceId: WORKSPACE_MEDIA,
        app: "neo-manuscript",
        title: "NeoManuscript",
        file: "docs/architecture.md",
      },
    ] satisfies OpenApp[],
    pluginTabSeq: 1,
    manuscriptSeq: 1,
    reviewPaneShares: null as Record<string, number> | null,
    reviewPlace: null as Record<string, unknown> | null,
    agentsWithoutUpdateNotices: [] as UpdatableHarness[],
    offers: new Map<string, { offer: PluginOffer; plugin: CatalogPlugin }>(),
    terminals: new Map<string, { tabId: string; conversationId: string; cwd: string; branch: string; buffer: string; log: string }>(),
  };
}

export function createMockHost(copy: TryCopy, assetsOrigin: string, onSelect?: (conversationId: string) => void) {
  let state = makeInitialState(copy);
  let dispatch: (message: ServerMessage) => void = () => {};
  let setStatus: (status: ConnectionStatus) => void = () => {};
  let timers: ReturnType<typeof setTimeout>[] = [];

  const later = (ms: number, fn: () => void) => {
    const id = setTimeout(fn, ms);
    timers.push(id);
  };

  const clearTimers = () => {
    timers.forEach((id) => clearTimeout(id));
    timers = [];
  };

  const findConv = (id: string) => state.conversations.find((c) => c.id === id);

  const appendEvent = (conversationId: string, event: ConversationEvent) => {
    const list = state.eventsByConversation.get(conversationId) ?? [];
    const stored: StoredEvent = { seq: list.length + 1, at: Date.now(), event };
    state.eventsByConversation.set(conversationId, [...list, stored]);
    dispatch({ type: "conversation.event", conversationId, event: stored });
    return stored;
  };

  const upsertConv = (conv: Conversation) => {
    conv.updatedAt = Date.now();
    dispatch({ type: "conversation.upserted", conversation: { ...conv } });
  };

  const upsertCanvas = (item: CanvasItem) => {
    const list = state.canvasByConversation.get(item.conversationId) ?? [];
    const index = list.findIndex((existing) => existing.id === item.id);
    const next = index >= 0 ? list.map((existing, i) => (i === index ? item : existing)) : [...list, item];
    state.canvasByConversation.set(item.conversationId, next);
    dispatch({ type: "canvas.upserted", item });
  };

  const streamAgentTurn = (conversationId: string, text: string, onDone?: () => void) => {
    const conv = findConv(conversationId);
    if (!conv) return;
    conv.status = "running";
    conv.activity = { kind: "working", title: "Thinking…" };
    upsertConv(conv);

    const words = text.split(" ");
    const chunkSize = Math.max(4, Math.ceil(words.length / 5));
    let offset = 0;
    const step = () => {
      const slice = words.slice(offset, offset + chunkSize).join(" ");
      offset += chunkSize;
      appendEvent(conversationId, {
        type: "acp",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: offset < words.length ? `${slice} ` : slice } },
      });
      if (offset < words.length) {
        later(90, step);
      } else {
        appendEvent(conversationId, { type: "turn-end", stopReason: "end_turn" });
        conv.status = "idle";
        conv.activity = null;
        conv.lastReplyAt = Date.now();
        upsertConv(conv);
        onDone?.();
      }
    };
    later(180, step);
  };

  const sendSnapshot = () => {
    const owner: Person = { id: OWNER_ID, name: "You", color: "lavender", number: 1 };
    const installedApps: InstalledApp[] = [{ name: "neo-manuscript", title: "NeoManuscript", viewPath: "/plugins/neo-manuscript.js" }];
    const canvasViews: Record<string, string> = {
      review: "/plugins/review.js",
      checklist: "/plugins/checklist.js",
      media: "/plugins/media.js",
      todo: "/plugins/todo.js",
    };
    const pluginLooks: Record<string, PluginLook> = Object.fromEntries(
      state.installedPlugins.map((p) => [p.name!, { icon: p.icon ?? null, tagline: p.tagline ?? null }]),
    );
    const pluginTitles: Record<string, string> = Object.fromEntries(state.installedPlugins.map((p) => [p.name!, p.title!]));
    const conversationPlugins: ConversationPlugin[] = state.installedPlugins.map((p) => ({
      plugin: p.name!,
      title: p.title!,
      tools: (p.tools ?? []).map((tool) => tool.name),
    }));

    dispatch({
      type: "snapshot",
      workspaces: [...state.workspaces],
      workspaceGroups: [],
      conversations: state.conversations.map((c) => ({ ...c })),
      rooms: [],
      roomApprovals: [],
      roomTasksWaiting: [],
      roomWorkspaceWaiting: [],
      heldChanges: [],
      networkQuestions: [],
      sandboxesHoldingTooMany: [],
      sandboxFolders: [],
      sandboxImageFiles: [],
      roomInvites: [],
      roomJoiners: [],
      broughtAgents: [],
      broughtTasks: [],
      profiles: state.profiles,
      promptTemplates: [
        { id: "tpl-review", name: "Deep PR review", text: "Review the current branch against main and publish findings on the canvas.", createdAt: Date.now() },
        { id: "tpl-tour", name: "Code tour", text: "Walk me through {{area}} in execution order on the canvas.", createdAt: Date.now() },
      ],
      canvasUse: "often",
      agentsWithoutUpdateNotices: state.agentsWithoutUpdateNotices,
      claudeProgram: { configured: "", found: "/usr/local/bin/claude", version: "2.1.0", installFolders: "~/.local/bin", installCommand: "curl -fsSL https://claude.ai/install.sh | bash" },
      scriptProgram: "",
      sandboxEngines: NO_SANDBOX_ENGINES,
      sandboxBaseImage: null,
      editor: { setting: { editor: "code" }, found: ["code", "idea"], opensIn: "VS Code" },
      terminalShells: { setting: null, defaultLabel: "zsh", found: [{ id: "zsh", label: "zsh" }, { id: "bash", label: "bash" }] },
      machineName: "Mirador Demo",
      computerName: "mirador-demo",
      pushRelay: { address: null, tokenSet: false, grantRelay: null, miradorRelay: null },
      gifSearch: DEFAULT_GIF_SEARCH_SETTING,
      avatar: null,
      people: [owner],
      ownerId: OWNER_ID,
      you: OWNER_ID,
      installedAgents: ["claude", "opencode", "pi", "codex"],
      canvasAssetsOrigin: assetsOrigin,
      agentsCanvasAssetsOrigin: assetsOrigin,
      machines: [],
      machineStatuses: [],
      hiddenMachines: [],
      hostId: "mirador-demo-host",
      homeDir: "/Users/demo",
      hostRunId: "demo-run-1",
      hostCodeChanged: false,
      desktopAppOutdated: false,
      version: "demo",
      answersPings: true,
      newerVersion: null,
      installedApps,
      openApps: state.openApps,
      canvasViews,
      pluginToolTitles: {
        review: "Code review",
        tour: "Code review",
        checklist: "Checklist",
        delegate: "Delegate",
        media_open: "Media",
      },
      pluginTitles,
      pluginCommands: [
        { name: "delegate", plugin: "delegate", description: "Hand a task to another profile", hint: "<task>" },
      ],
      conversationPlugins,
      pluginLooks,
      workspaceTabs: { todo: copy.plugins.todoTabTitle },
      keepAwake: "never",
      keepDeletedCanvas: "30-days",
      reminderMorning: DEFAULT_MORNING_MINUTES,
      conversationOrder: CUSTOM_ORDER,
      configFile: null,
      olderAfter: DEFAULT_OLDER_AFTER,
      shareLasting: DEFAULT_SHARE_LASTING,
      conversationsShown: DEFAULT_CONVERSATIONS_SHOWN,
      sideChatAccess: DEFAULT_SIDE_CHAT_ACCESS,
    });
  };

  const sendPluginsListed = () => {
    dispatch({
      type: "plugins.listed",
      folder: "~/.mirador/plugins",
      plugins: state.installedPlugins,
      official: state.officialCatalog,
      restartNeeded: false,
    });
  };

  const sendManuscriptState = (task: AppDocumentState["task"] = null) => {
    dispatch({
      type: "app.state",
      state: {
        documentId: MANUSCRIPT_DOC_ID,
        workspaceId: WORKSPACE_MEDIA,
        app: "neo-manuscript",
        file: "docs/architecture.md",
        document: state.manuscriptDoc,
        lastChange: { seq: state.manuscriptSeq, author: { kind: "you" }, summary: "Updated manuscript", touched: ["docs/architecture.md"], at: Date.now() },
        history: [],
        problem: null,
        task,
      },
    });
  };

  const sendTodoTabState = (workspaceId: string) => {
    const items = state.todosByWorkspace.get(workspaceId) ?? [];
    state.pluginTabSeq += 1;
    dispatch({
      type: "plugin-tab.state",
      plugin: "todo",
      workspaceId,
      seq: state.pluginTabSeq,
      shown: true,
      state: { title: copy.plugins.todoTabTitle, items },
      problem: null,
    });
  };

  const runLiveDelegation = (parentId: string, promptText: string) => {
    const parent = findConv(parentId);
    const child = findConv(CHILD_DELEGATE_ID);
    if (!parent || !child) return;

    parent.status = "running";
    parent.activity = { kind: "tool", title: "Delegating to Local · Qwen 32B…" };
    upsertConv(parent);

    child.status = "running";
    child.activity = { kind: "tool", title: "Scanning routes on qwen2.5-coder:32b…" };
    child.startedBy = { conversationId: parentId, plugin: "delegate", reply: null, dismissed: false };
    upsertConv(child);

    appendEvent(CHILD_DELEGATE_ID, { type: "user-message", text: promptText, fromPlugin: "Delegate" });

    later(1200, () => {
      const replyText = `Local · Qwen 32B finished in 1.2s ($0.00): scanned all 42 routes for "${promptText.slice(0, 60)}" — found 2 routes missing auth middleware (POST /api/orders/export, DELETE /api/carts/expired).`;
      appendEvent(CHILD_DELEGATE_ID, { type: "acp", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: replyText } } });
      appendEvent(CHILD_DELEGATE_ID, { type: "turn-end", stopReason: "end_turn" });
      child.status = "idle";
      child.activity = null;
      child.startedBy = { conversationId: parentId, plugin: "delegate", reply: { ended: "finished", opening: replyText }, dismissed: false };
      upsertConv(child);

      appendEvent(parentId, { type: "user-message", text: replyText, fromPlugin: "Delegate" });
      upsertCanvas({
        id: `item-delegate-${Date.now()}`,
        conversationId: parentId,
        kind: "show",
        title: copy.delegate.tableTitle,
        status: "shown",
        createdAt: Date.now(),
        html: delegateSummaryPage(copy, 42),
      });
      streamAgentTurn(parentId, copy.delegate.agentVerified);
    });
  };

  const handleMessage = (message: ClientMessage) => {
    switch (message.type) {
      case "ping":
        dispatch({ type: "pong" });
        return;

      case "presence": {
        if (message.conversationId) onSelect?.(message.conversationId);
        return;
      }

      case "conversation.subscribe": {
        const events = [...(state.eventsByConversation.get(message.conversationId) ?? [])];
        const canvas = [...(state.canvasByConversation.get(message.conversationId) ?? [])];
        dispatch({ type: "conversation.history", conversationId: message.conversationId, events, canvas, hasEarlier: false });
        return;
      }

      case "statusline.render": {
        const conv = findConv(message.conversationId);
        const isLocal = conv?.profileId === PROFILE_LOCAL;
        const statusline: StatuslineRender = {
          gitBranch: conv?.workspaceId === WORKSPACE_MEDIA ? "main" : "retry-payments",
          command: null,
          output: null,
          error: null,
          quotas: isLocal ? null : { fiveHour: { usedPercent: 28, resetsAt: Date.now() + 3 * 3600_000 }, sevenDay: { usedPercent: 19, resetsAt: Date.now() + 4 * 86400_000 } },
          account: null,
          pluginChips:
            message.conversationId === SCENARIO_CONVERSATION_IDS.delegate
              ? [{ plugin: "delegate", title: "Delegate", chips: [{ text: "delegate → Local · Qwen 32B" }], hasWindow: false }]
              : [],
          contextHints: [],
          promptCache: isLocal ? null : { expiresAt: Date.now() + 4 * 60_000, lifetimeMs: 5 * 60_000 },
          promptCacheStats: null,
          keptWarm: null,
        };
        dispatch({ type: "statusline.rendered", requestId: message.requestId, statusline });
        return;
      }

      case "ask.answer": {
        const list = state.canvasByConversation.get(SCENARIO_CONVERSATION_IDS.ask) ?? [];
        const target = list.find((item): item is AskItem => item.id === message.itemId && item.kind === "ask");
        if (!target) return;

        const answers = message.answers;
        const firstLabel = answers?.[0]?.label ?? message.label;
        const secondPicked = answers?.[1]?.picked?.options ?? (answers?.[1]?.label ? [answers[1].label] : []);
        const summaryLabel = answers ? answers.map((a) => a.label).join(" · ") : message.label;

        const updated: AskItem = {
          ...target,
          status: "answered",
          updatedAt: Date.now(),
          answer: {
            label: summaryLabel,
            picked: message.picked,
            note: message.note,
            answers: answers?.map((entry, idx) => ({ ...entry, question: target.questions?.[idx]?.question ?? target.question ?? "" })),
            deliveredAs: "tool-result",
            answeredBy: OWNER_ID,
          },
        };
        upsertCanvas(updated);

        const conv = findConv(target.conversationId);
        if (conv) {
          conv.waitingFor = null;
          conv.pendingRequest = null;
          upsertConv(conv);
        }

        appendEvent(target.conversationId, {
          type: "acp",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-ask-canvas",
            status: "completed",
            content: [{ type: "content", content: { type: "text", text: summaryLabel } }],
          },
        });

        later(260, () => {
          const previewItem: ShowItem = {
            id: `item-ask-result-${Date.now()}`,
            conversationId: target.conversationId,
            kind: "show",
            title: `${copy.ask.previewTitle}: ${firstLabel}`,
            status: "shown",
            createdAt: Date.now(),
            html: settingsResultPage(copy, firstLabel, secondPicked, message.note ?? answers?.[0]?.note),
          };
          upsertCanvas(previewItem);
          const extraText = secondPicked.length > 0 ? ` (${secondPicked.join(", ")})` : "";
          const noteText = message.note ? ` — "${message.note}"` : "";
          streamAgentTurn(target.conversationId, `${copy.ask.replyDone} **${firstLabel}**${extraText}${noteText}.`);
        });
        return;
      }

      case "conversation.prompt": {
        const conv = findConv(message.conversationId);
        if (!conv) return;
        appendEvent(message.conversationId, { type: "user-message", text: message.text, authorId: OWNER_ID });

        if (message.conversationId === SCENARIO_CONVERSATION_IDS.show) {
          later(220, () => {
            const v2: ShowItem = {
              id: `item-show-v2-${Date.now()}`,
              conversationId: message.conversationId,
              kind: "show",
              title: copy.show.titleV2,
              status: "shown",
              createdAt: Date.now(),
              html: checkoutDiagramPage(copy, "v2", `${copy.show.replyUpdated} (${message.text.slice(0, 90)})`),
            };
            upsertCanvas(v2);
            streamAgentTurn(message.conversationId, copy.show.replyUpdated);
          });
          return;
        }

        if (message.conversationId === SCENARIO_CONVERSATION_IDS.delegate) {
          runLiveDelegation(message.conversationId, message.text);
          return;
        }

        if (message.conversationId === SCENARIO_CONVERSATION_IDS.review) {
          const items = state.canvasByConversation.get(message.conversationId) ?? [];
          const review = items.find((i): i is PluginCanvasItem => i.kind === "plugin" && i.plugin === "review");
          if (review) {
            const data = review.data as Review;
            const editedAt = Date.now();
            const nextFindings = data.findings.map((f, idx) =>
              idx === 0
                ? {
                    ...f,
                    body: `${f.body}\n\nRe-checked after your question: passing \`{ idempotencyKey: cart.id }\` prevents duplicate charges on all retry paths.`,
                  }
                : f,
            );
            upsertCanvas({
              ...review,
              data: { ...data, findings: nextFindings, agentEdit: { at: editedAt, parts: ["finding-1"] } },
              updatedAt: editedAt,
              agentEditedAt: editedAt,
            });
          }
          streamAgentTurn(message.conversationId, copy.review.findingUpdatedReply);
          return;
        }

        if (message.conversationId === SCENARIO_CONVERSATION_IDS.plugins) {
          if (/manuscript|abstract|tighten|paper/i.test(message.text)) {
            state.manuscriptSeq += 1;
            state.manuscriptDoc = {
              ...state.manuscriptDoc,
              source: state.manuscriptDoc.source.replace(
                "Coding agents generate multi-file changes in seconds, shifting the developer bottleneck from writing code to understanding and verifying it.",
                "Coding agents write multi-file changes in seconds; understanding and reviewing them is now the bottleneck.",
              ),
            };
            sendManuscriptState();
            streamAgentTurn(message.conversationId, copy.plugins.manuscriptTightened);
            return;
          }
          const items = state.canvasByConversation.get(message.conversationId) ?? [];
          const media = items.find((i): i is PluginCanvasItem => i.kind === "plugin" && i.plugin === "media");
          if (media) {
            const data = media.data as MediaItemData;
            const nextData: MediaItemData = {
              ...data,
              editsApplied: true,
              rendered: true,
              marks: data.marks.map((m) => ({ ...m, done: true })),
            };
            upsertCanvas({ ...media, data: nextData, updatedAt: Date.now(), agentEditedAt: Date.now() });
          }
          streamAgentTurn(message.conversationId, copy.plugins.mediaAppliedReply);
          return;
        }

        if (conv.sideChatOf) {
          streamAgentTurn(message.conversationId, copy.checklist.sideChatAnswer);
          return;
        }

        streamAgentTurn(message.conversationId, copy.genericReply);
        return;
      }

      case "permission.respond": {
        const conv = findConv(SCENARIO_CONVERSATION_IDS.checklist);
        if (!conv) return;
        appendEvent(conv.id, { type: "permission-resolved", permissionId: message.permissionId, optionId: message.optionId });
        conv.waitingFor = null;
        conv.pendingRequest = null;
        upsertConv(conv);

        const rejected = message.optionId === "reject";
        const items = state.canvasByConversation.get(conv.id) ?? [];
        const cl = items.find((i): i is PluginCanvasItem => i.kind === "plugin" && i.plugin === "checklist");
        if (cl && !rejected) {
          const data = cl.data as ChecklistItemData;
          const tickedByAgent = ["u1", "c3"];
          const detailsAfterApproval: Record<string, string> = { c3: "All 14 checkout tests pass" };
          const next: ChecklistItemData = {
            sections: data.sections.map((section) => ({
              ...section,
              items: section.items.map((item) =>
                tickedByAgent.includes(item.id) ? { ...item, done: true, heardDone: true, detail: detailsAfterApproval[item.id] ?? item.detail } : item,
              ),
            })),
            agentChanged: tickedByAgent,
          };
          upsertCanvas({ ...cl, count: checklistCount(next), data: next, updatedAt: Date.now(), agentEditedAt: Date.now() });
        }
        streamAgentTurn(conv.id, rejected ? copy.checklist.editRejectedReply : copy.checklist.editAllowedReply);
        return;
      }

      case "conversation.side-chat.start": {
        const parent = findConv(message.conversationId);
        if (!parent) return;
        const sideId = `side-${Date.now()}`;
        const sideConv: Conversation = {
          ...parent,
          id: sideId,
          title: message.text.slice(0, 48) || copy.checklist.sideChatQuestion,
          sideChatOf: parent.id,
          waitingFor: null,
          pendingRequest: null,
          status: "idle",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        state.conversations.push(sideConv);
        state.eventsByConversation.set(sideId, []);
        state.canvasByConversation.set(sideId, []);
        upsertConv(sideConv);
        dispatch({ type: "conversation.side-chat.started", requestId: message.requestId, sideChatId: sideId });
        appendEvent(sideId, { type: "user-message", text: message.text, authorId: OWNER_ID });
        streamAgentTurn(sideId, copy.checklist.sideChatAnswer);
        return;
      }

      case "canvas.item-action": {
        let found: PluginCanvasItem | undefined;
        for (const items of state.canvasByConversation.values()) {
          const match = items.find((i): i is PluginCanvasItem => i.id === message.itemId && i.kind === "plugin");
          if (match) {
            found = match;
            break;
          }
        }
        if (!found) {
          dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: null, problem: "Item not found." });
          return;
        }
        const action = (message.action ?? {}) as Record<string, unknown>;

        if (found.plugin === "review") {
          const data = found.data as Review;
          const kind = typeof action.kind === "string" ? action.kind : "";
          if (kind === "recall") {
            dispatch({
              type: "canvas.item-acted",
              requestId: message.requestId,
              reply: { paneShares: state.reviewPaneShares, place: state.reviewPlace },
              problem: null,
            });
            return;
          }
          if (kind === "remember-pane-shares") {
            state.reviewPaneShares = (action.shares ?? null) as Record<string, number> | null;
            dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
            return;
          }
          if (kind === "leave-place") {
            state.reviewPlace = (action.place ?? null) as Record<string, unknown> | null;
            dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
            return;
          }
          if (kind === "check-github-cli") {
            dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: null, problem: null });
            return;
          }
          if (kind === "read-file" && typeof action.path === "string") {
            const lines = DEMO_REVIEW_FILES[action.path] ?? [];
            dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: lines, problem: null });
            return;
          }
          if (kind === "open-in-editor" || kind === "review-again") {
            dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
            return;
          }
          let next: Review = data;
          if (kind === "update-finding" && typeof action.findingId === "string") {
            const decision = action.decision === "keep" || action.decision === "drop" ? (action.decision as FindingDecision) : undefined;
            const body = typeof action.body === "string" ? action.body : undefined;
            next = {
              ...data,
              findings: data.findings.map((f) =>
                f.id === action.findingId ? { ...f, ...(decision ? { decision } : {}), ...(body !== undefined ? { body } : {}) } : f,
              ),
            };
          } else if (kind === "choose-post") {
            const as =
              action.as === "draft" || action.as === "comment" || action.as === "approve" || action.as === "request-changes"
                ? (action.as as PostAs)
                : undefined;
            const body = typeof action.body === "string" ? action.body : undefined;
            next = { ...data, ...(as ? { postAs: as } : {}), ...(body !== undefined ? { postBody: body } : {}) };
          } else if (kind === "post") {
            const postAs =
              action.as === "draft" || action.as === "comment" || action.as === "approve" || action.as === "request-changes"
                ? (action.as as PostAs)
                : (data.postAs ?? "draft");
            const submittedAs: SubmittedAs | undefined = postAs === "draft" ? data.submittedAs : postAs;
            const nextFindings = data.findings.map((f, index) => {
              const file = data.files.find((each) => each.path === f.at.path);
              if (f.decision === "keep" && !f.postedAs && isCommentable(file, f.at)) {
                return { ...f, postedAs: { threadId: `demo-thread-${index + 1}` } };
              }
              return f;
            });
            next = {
              ...data,
              postAs,
              ...(typeof action.body === "string" ? { postBody: action.body } : {}),
              findings: nextFindings,
              pendingReviewUrl: data.pullRequest?.url ?? "https://github.com/acme/shop-api/pull/184",
              ...(submittedAs ? { submittedAs } : {}),
            };
          }
          upsertCanvas({ ...found, data: next, updatedAt: Date.now() });
          dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
          return;
        }

        if (found.plugin === "checklist") {
          const data = found.data as ChecklistItemData;
          if (action.kind === "tick" && typeof action.itemId === "string" && typeof action.done === "boolean") {
            const { itemId, done } = action;
            const ticked = data.sections.flatMap((section) => section.items).find((item) => item.id === itemId);
            const next: ChecklistItemData = {
              ...data,
              sections: data.sections.map((section) => ({ ...section, items: section.items.map((item) => (item.id === itemId ? { ...item, done } : item)) })),
            };
            upsertCanvas({ ...found, count: checklistCount(next), data: next, updatedAt: Date.now() });
            if (ticked?.owner === "user" && done) {
              streamAgentTurn(found.conversationId, `${copy.checklist.userTickAck} **${ticked.text}**.`);
            }
          }
          dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
          return;
        }

        if (found.plugin === "media") {
          const data = found.data as MediaItemData;
          let next = data;
          if (action.op === "add-mark" && typeof action.at === "number") {
            const mark: MediaMark = {
              id: `m-${Date.now()}`,
              at: action.at,
              end: typeof action.end === "number" ? action.end : undefined,
              box: typeof action.box === "object" && action.box !== null ? (action.box as MediaMark["box"]) : undefined,
              note: typeof action.note === "string" && action.note.trim() ? action.note.trim() : "Lift shadows here",
              done: false,
            };
            next = { ...data, editsApplied: true, marks: [...data.marks, mark] };
            streamAgentTurn(found.conversationId, `Added edit for **${mark.note}** at \`${mark.at.toFixed(2)}s\` — preview updated live on the timeline.`);
          } else if (action.op === "toggle-done" && typeof action.id === "string") {
            next = { ...data, marks: data.marks.map((m) => (m.id === action.id ? { ...m, done: !m.done } : m)) };
          } else if (action.op === "apply") {
            next = { ...data, editsApplied: true, rendered: true, marks: data.marks.map((m) => ({ ...m, done: true })) };
            streamAgentTurn(found.conversationId, copy.plugins.mediaAppliedReply);
          }
          upsertCanvas({ ...found, data: next, updatedAt: Date.now(), agentEditedAt: Date.now() });
          dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
          return;
        }

        dispatch({ type: "canvas.item-acted", requestId: message.requestId, reply: { ok: true }, problem: null });
        return;
      }

      case "plugin-tab.subscribe": {
        sendTodoTabState(message.workspaceId);
        return;
      }

      case "plugin-tab.action": {
        const list = state.todosByWorkspace.get(message.workspaceId) ?? [];
        const action = (message.action ?? {}) as Record<string, unknown>;
        if (action.op === "toggle" && typeof action.id === "string") {
          state.todosByWorkspace.set(
            message.workspaceId,
            list.map((t) => (t.id === action.id ? { ...t, done: !t.done } : t)),
          );
        } else if (action.op === "add" && typeof action.text === "string" && action.text.trim()) {
          state.todosByWorkspace.set(message.workspaceId, [{ id: `t-${Date.now()}`, text: action.text.trim(), done: false, tag: "new" }, ...list]);
        }
        sendTodoTabState(message.workspaceId);
        dispatch({ type: "plugin-tab.acted", requestId: message.requestId, reply: { ok: true }, problem: null });
        return;
      }

      case "app.subscribe": {
        dispatch({ type: "app.storage", workspaceId: message.workspaceId, app: message.app, items: {} });
        sendManuscriptState();
        return;
      }

      case "app.apply": {
        const op = (message.op ?? {}) as Record<string, unknown>;
        if (op.op === "set-source" && typeof op.source === "string") {
          state.manuscriptSeq += 1;
          state.manuscriptDoc = { ...state.manuscriptDoc, source: op.source };
          sendManuscriptState();
        }
        return;
      }

      case "app.run": {
        const startedAt = Date.now();
        sendManuscriptState({
          name: message.task,
          title: "Compile PDF",
          runId: startedAt,
          state: "running",
          author: { kind: "you" },
          done: 0.45,
          text: "Typesetting docs/architecture.md…",
          summary: null,
          problem: null,
          startedAt,
          endedAt: null,
        });
        later(650, () => {
          state.manuscriptDoc = { ...state.manuscriptDoc, lastCompiledAt: Date.now() };
          sendManuscriptState({
            name: message.task,
            title: "Compile PDF",
            runId: startedAt,
            state: "done",
            author: { kind: "you" },
            done: 1,
            text: null,
            summary: "Compiled 2 pages cleanly (0 warnings).",
            problem: null,
            startedAt,
            endedAt: Date.now(),
          });
        });
        return;
      }

      case "changes.list": {
        const list: ChangeList = {
          scope: message.scope as ChangeScope,
          base: "head",
          inRepository: true,
          project: [
            { path: "src/checkout.ts", status: "modified", added: 7, removed: 1, byAgent: true },
            { path: "src/retry.ts", status: "added", added: 10, removed: 0, byAgent: true },
          ],
          committed: [],
          outside: [],
        };
        dispatch({ type: "changes.listed", requestId: message.requestId, list });
        return;
      }

      case "changes.diff": {
        const diff = message.path === "src/retry.ts" ? RETRY_DIFF : CHECKOUT_EDIT_DIFF;
        const changes: FileChanges = { path: message.path, source: "files", diffs: [diff] };
        dispatch({ type: "changes.diffed", requestId: message.requestId, changes });
        return;
      }

      case "changes.files": {
        const files: ProjectFiles = {
          paths: ["README.md", "package.json", "src/checkout.ts", "src/retry.ts", "src/services/payments.ts", "src/routes/orders.ts", "src/routes/carts.ts"],
        };
        dispatch({ type: "changes.files-listed", requestId: message.requestId, files });
        return;
      }

      case "agents.look-up-programs": {
        dispatch({ type: "agents.programs", requestId: message.requestId, programs: DEMO_AGENT_PROGRAMS });
        return;
      }

      case "terminal.open-agent-update": {
        dispatch({ type: "agent-update.failed", requestId: message.requestId, message: copy.agentUpdateUnavailable });
        return;
      }

      case "settings.set-agent-update-notices": {
        const others = state.agentsWithoutUpdateNotices.filter((harness) => harness !== message.harness);
        state.agentsWithoutUpdateNotices = message.notices ? others : [...others, message.harness];
        dispatch({ type: "settings.agents-without-update-notices", harnesses: state.agentsWithoutUpdateNotices });
        return;
      }

      case "plugins.list": {
        sendPluginsListed();
        return;
      }

      case "plugins.offer": {
        const match = state.officialCatalog.find((p) => p.repo === message.url);
        if (!match) {
          dispatch({ type: "plugins.offered", requestId: message.requestId, offer: null, problem: "Demo catalog includes official plugins only." });
          return;
        }
        const offer: PluginOffer = {
          id: `offer-${Date.now()}`,
          name: match.name,
          title: match.title,
          version: match.release,
          remote: match.repo,
          branch: null,
          release: match.release,
          commit: match.commit,
          subject: match.tagline ?? match.title,
          build: null,
          hostCode: [{ part: "canvas", file: "host.ts" }],
          replaces: null,
        };
        state.offers.set(offer.id, { offer, plugin: match });
        dispatch({ type: "plugins.offered", requestId: message.requestId, offer, problem: null });
        return;
      }

      case "plugins.install": {
        const entry = state.offers.get(message.offerId);
        if (entry && !state.installedPlugins.some((p) => p.name === entry.plugin.name)) {
          state.installedPlugins = [
            ...state.installedPlugins,
            {
              folder: entry.plugin.name,
              name: entry.plugin.name,
              title: entry.plugin.title,
              version: entry.plugin.release,
              source: {
                kind: "git",
                remote: entry.offer.remote,
                branch: entry.offer.branch,
                release: entry.offer.release,
                commit: entry.offer.commit,
                subject: entry.offer.subject,
              },
              problem: null,
              waitsForRestart: false,
              kinds: entry.plugin.kinds ?? ["canvas"],
              tools: [{ name: entry.plugin.name, description: entry.plugin.description }],
              icon: entry.plugin.icon ?? null,
              updatesByItself: true,
              description: entry.plugin.description,
              tagline: entry.plugin.tagline ?? null,
              screenshots: [],
            },
          ];
          state.offers.delete(message.offerId);
          sendPluginsListed();
        }
        dispatch({ type: "plugins.changed", requestId: message.requestId, problem: null });
        return;
      }

      case "profile.turn-plugin": {
        const profile = state.profiles.find((p) => p.id === message.profileId);
        if (profile) {
          profile.pluginsOff = message.on ? profile.pluginsOff.filter((n) => n !== message.plugin) : [...new Set([...profile.pluginsOff, message.plugin])].sort();
          dispatch({ type: "profile.upserted", profile: { ...profile } });
        }
        return;
      }

      case "slash-commands.list": {
        dispatch({
          type: "slash-commands.listed",
          requestId: message.requestId,
          commands: [
            { name: "btw", description: "Ask a read-only side question without interrupting the turn", hint: "<question>" },
            { name: "delegate", description: "Delegate a task to Local · Qwen 32B", hint: "<task>" },
            { name: "clear", description: "Start afresh", hint: null },
          ],
        });
        return;
      }

      case "mentions.suggest": {
        const all = ["src/checkout.ts", "src/retry.ts", "src/services/payments.ts", "src/routes/orders.ts", "docs/architecture.md"];
        const q = message.query.toLowerCase();
        dispatch({
          type: "mentions.suggested",
          requestId: message.requestId,
          suggestions: all.filter((path) => path.toLowerCase().includes(q)).map((path) => ({ path, directory: false })),
        });
        return;
      }

      case "prompt-history.list": {
        dispatch({ type: "prompt-history.listed", requestId: message.requestId, prompts: [copy.show.userPrompt, copy.ask.userPrompt] });
        return;
      }

      case "conversation.check-fork": {
        dispatch({ type: "conversation.fork-checked", requestId: message.requestId, forkable: true });
        return;
      }

      case "conversation.create": {
        const id = `conv-custom-${Date.now()}`;
        const created: Conversation = {
          id,
          workspaceId: message.workspaceId,
          harness: message.launch?.harness ?? "claude",
          profileId: message.launch?.profileId ?? PROFILE_CLAUDE,
          title: message.prompt?.slice(0, 48) || "New conversation",
          titleSetByUser: false,
          acpSessionId: `sess-${id}`,
          askMode: "wait",
          bypassPermissions: false,
          status: "idle",
          statusDetail: null,
          openInTerminal: null,
          contextUsage: { used: 0, size: 200_000, cost: { amount: 0, currency: "USD" } },
          queuedMessages: [],
          usageLimit: null,
          jobWaits: [],
          planUsageAlerts: [],
          asyncTasks: [],
          waitingFor: null,
          pendingRequest: null,
          lastWords: null,
          activity: null,
          configOptions: CLAUDE_CONFIG_OPTIONS,
          position: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        state.conversations.unshift(created);
        state.eventsByConversation.set(id, []);
        state.canvasByConversation.set(id, []);
        upsertConv(created);
        if (message.prompt) {
          appendEvent(id, { type: "user-message", text: message.prompt, authorId: OWNER_ID });
          streamAgentTurn(id, copy.genericReply);
        }
        return;
      }

      case "conversation.rename": {
        const conv = findConv(message.conversationId);
        if (conv) {
          conv.title = message.title;
          conv.titleSetByUser = true;
          upsertConv(conv);
        }
        return;
      }

      case "conversation.set-favourite": {
        const conv = findConv(message.conversationId);
        if (conv) {
          conv.favourite = message.favourite;
          upsertConv(conv);
        }
        return;
      }

      case "conversation.set-ask-mode": {
        const conv = findConv(message.conversationId);
        if (conv) {
          conv.askMode = message.askMode;
          upsertConv(conv);
        }
        return;
      }

      case "conversation.set-bypass-permissions": {
        const conv = findConv(message.conversationId);
        if (conv) {
          conv.bypassPermissions = message.bypassPermissions;
          upsertConv(conv);
        }
        return;
      }

      case "conversation.set-config": {
        const conv = findConv(message.conversationId);
        if (conv) {
          conv.configOptions = conv.configOptions.map((opt) =>
            opt.id === message.configId && opt.type === "select" && typeof message.value === "string" ? { ...opt, currentValue: message.value } : opt,
          );
          upsertConv(conv);
        }
        return;
      }

      case "subagent-usage.get": {
        dispatch({ type: "subagent-usage.got", requestId: message.requestId, usage: {} });
        return;
      }

      case "terminals.attach": {
        if (!message.conversationId) return;
        const list = [...state.terminals.entries()]
          .filter(([, term]) => term.conversationId === message.conversationId)
          .map(([terminalId, term]) => ({
            id: term.tabId,
            name: "zsh",
            terminals: [{ id: terminalId, title: `${term.cwd} — zsh` }],
            layout: { kind: "leaf" as const, terminalId },
          }));
        dispatch({ type: "terminals.listed", conversationId: message.conversationId, tabs: list });
        return;
      }

      case "terminal.open": {
        const conv = findConv(message.conversationId);
        const isMedia = conv?.workspaceId === WORKSPACE_MEDIA;
        const cwd = isMedia ? "~/projects/launch-media" : "~/projects/shop-api";
        const branch = isMedia ? "main" : "retry-payments";
        const prompt = `\x1b[36m${cwd}\x1b[0m \x1b[35m(${branch})\x1b[0m \x1b[32m❯\x1b[0m `;
        const welcome = [
          `${prompt}\x1b[1mgit status -sb\x1b[0m`,
          `\x1b[32m## ${branch}...origin/${branch}\x1b[0m`,
          ` \x1b[33mM\x1b[0m src/checkout.ts`,
          `\x1b[31m??\x1b[0m src/retry.ts`,
          `${prompt}\x1b[1mbun test\x1b[0m`,
          `\x1b[32m✓\x1b[0m checkout retries failed capture with idempotencyKey \x1b[90m[4.2ms]\x1b[0m`,
          `\x1b[32m✓\x1b[0m releases inventory reservation when retries exhaust \x1b[90m[2.8ms]\x1b[0m`,
          `\x1b[90mType help, git status, git log, bun test, ls, or clear.\x1b[0m`,
          prompt,
        ].join("\r\n");
        const tabId = `tab-${Date.now()}`;
        const terminalId = `term-${Date.now()}`;
        state.terminals.set(terminalId, { tabId, conversationId: message.conversationId, cwd, branch, buffer: "", log: welcome });
        dispatch({
          type: "terminals.listed",
          conversationId: message.conversationId,
          tabs: [...state.terminals.entries()]
            .filter(([, term]) => term.conversationId === message.conversationId)
            .map(([id, term]) => ({
              id: term.tabId,
              name: "zsh",
              terminals: [{ id, title: `${term.cwd} — zsh` }],
              layout: { kind: "leaf" as const, terminalId: id },
            })),
        });
        dispatch({ type: "terminal.opened", requestId: message.requestId, tabId, terminalId });
        return;
      }

      case "terminal.replay": {
        const term = state.terminals.get(message.terminalId);
        if (term) dispatch({ type: "terminal.replayed", terminalId: message.terminalId, data: term.log });
        return;
      }

      case "terminal.input": {
        const term = state.terminals.get(message.terminalId);
        if (!term) return;
        const prompt = `\x1b[36m${term.cwd}\x1b[0m \x1b[35m(${term.branch})\x1b[0m \x1b[32m❯\x1b[0m `;
        let out = "";
        for (const ch of message.data) {
          if (ch === "\r" || ch === "\n") {
            const cmd = term.buffer.trim();
            term.buffer = "";
            out += "\r\n";
            if (cmd === "clear") {
              term.log = prompt;
              dispatch({ type: "terminal.cleared", terminalId: message.terminalId });
              dispatch({ type: "terminal.output", terminalId: message.terminalId, data: prompt });
              return;
            }
            if (cmd === "help") {
              out += `\x1b[36mAvailable demo commands:\x1b[0m git status · git log · bun test · ls · clear\r\n`;
            } else if (cmd.startsWith("git status")) {
              out += `\x1b[32m## ${term.branch}\x1b[0m\r\n \x1b[33mM\x1b[0m src/checkout.ts\r\n\x1b[31m??\x1b[0m src/retry.ts\r\n`;
            } else if (cmd.startsWith("git log")) {
              out += `\x1b[33m99d56c4\x1b[0m Retry failed card payments and release stock\r\n\x1b[33m4a21b0c\x1b[0m Checkout reserves stock and captures payment\r\n`;
            } else if (cmd.startsWith("bun test")) {
              out += `\x1b[32m 14 pass\x1b[0m  \x1b[90m0 fail  [38.0ms]\x1b[0m\r\n`;
            } else if (cmd === "ls") {
              out += `\x1b[34msrc/\x1b[0m  \x1b[34mdocs/\x1b[0m  package.json  README.md\r\n`;
            } else if (cmd) {
              out += `\x1b[90mzsh (demo):\x1b[0m ${cmd} \x1b[90m— try 'help', 'git status', or 'bun test'\x1b[0m\r\n`;
            }
            out += prompt;
          } else if (ch === "\x7f" || ch === "\b") {
            if (term.buffer.length > 0) {
              term.buffer = term.buffer.slice(0, -1);
              out += "\b \b";
            }
          } else if (ch >= " ") {
            term.buffer += ch;
            out += ch;
          }
        }
        if (out) {
          term.log += out;
          dispatch({ type: "terminal.output", terminalId: message.terminalId, data: out });
        }
        return;
      }

      case "terminal.clear": {
        const term = state.terminals.get(message.terminalId);
        if (!term) return;
        const prompt = `\x1b[36m${term.cwd}\x1b[0m \x1b[35m(${term.branch})\x1b[0m \x1b[32m❯\x1b[0m `;
        term.log = prompt;
        dispatch({ type: "terminal.cleared", terminalId: message.terminalId });
        dispatch({ type: "terminal.output", terminalId: message.terminalId, data: prompt });
        return;
      }

      case "terminal.close": {
        const term = state.terminals.get(message.terminalId);
        if (!term) return;
        const conversationId = term.conversationId;
        state.terminals.delete(message.terminalId);
        dispatch({
          type: "terminals.listed",
          conversationId,
          tabs: [...state.terminals.entries()]
            .filter(([, entry]) => entry.conversationId === conversationId)
            .map(([id, entry]) => ({
              id: entry.tabId,
              name: "zsh",
              terminals: [{ id, title: `${entry.cwd} — zsh` }],
              layout: { kind: "leaf" as const, terminalId: id },
            })),
        });
        return;
      }

      case "terminal.close-tab": {
        let conversationId: string | null = null;
        for (const [id, entry] of state.terminals.entries()) {
          if (entry.tabId === message.tabId) {
            conversationId = entry.conversationId;
            state.terminals.delete(id);
          }
        }
        if (conversationId) {
          dispatch({
            type: "terminals.listed",
            conversationId,
            tabs: [...state.terminals.entries()]
              .filter(([, entry]) => entry.conversationId === conversationId)
              .map(([id, entry]) => ({
                id: entry.tabId,
                name: "zsh",
                terminals: [{ id, title: `${entry.cwd} — zsh` }],
                layout: { kind: "leaf" as const, terminalId: id },
              })),
          });
        }
        return;
      }

      default:
        return;
    }
  };

  const transport: ConnectionTransport = {
    connect(onMessage, onStatus) {
      dispatch = onMessage;
      setStatus = onStatus;
      setStatus("open");
      sendSnapshot();
    },
    send(message) {
      handleMessage(message);
    },
  };

  const reset = () => {
    clearTimers();
    state = makeInitialState(copy);
    sendSnapshot();
    for (const conv of state.conversations) {
      dispatch({
        type: "conversation.history",
        conversationId: conv.id,
        events: [...(state.eventsByConversation.get(conv.id) ?? [])],
        canvas: [...(state.canvasByConversation.get(conv.id) ?? [])],
        hasEarlier: false,
      });
    }
    sendTodoTabState(WORKSPACE_SHOP);
    sendTodoTabState(WORKSPACE_MEDIA);
    sendManuscriptState();
  };

  return { transport, reset };
}
