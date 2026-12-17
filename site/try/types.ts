export type ScenarioId = "ask" | "show" | "delegate" | "review" | "checklist" | "plugins";

export interface TryCopy {
  /** Top bar chrome around the real Mirador app. */
  bar: {
    badge: string;
    backHome: string;
    modeMirador: string;
    modeTerminal: string;
    reset: string;
    install: string;
    themeDark: string;
    themeLight: string;
    scenariosLabel: string;
    hint: Record<ScenarioId, string>;
  };
  /** Plain-terminal comparison banner and footer copy. */
  terminal: {
    eyebrow: string;
    title: string;
    body: string;
    switchBack: string;
    promptHint: string;
  };
  /** Short pill labels in the top bar + conversation titles in the sidebar. */
  scenarios: Record<ScenarioId, { pill: string; title: string }>;
  /** Conversation content localized into each of the 5 website languages. */
  ask: {
    userPrompt: string;
    agentIntro: string;
    q1: string;
    q1Options: {
      split: { label: string; desc: string };
      tabs: { label: string; desc: string };
      single: { label: string; desc: string };
    };
    q2: string;
    q2Options: {
      livePreview: { label: string; desc: string };
      shortcuts: { label: string; desc: string };
      jsonExport: { label: string; desc: string };
    };
    replyDone: string;
    previewTitle: string;
    previewSubtitle: string;
  };
  show: {
    userPrompt: string;
    agentIntro: string;
    titleV1: string;
    titleV2: string;
    bottlenecksTitle: string;
    b1: string;
    b2: string;
    b3: string;
    followUpHint: string;
    replyUpdated: string;
    diagramV1Note: string;
    diagramV2Note: string;
  };
  delegate: {
    userPrompt: string;
    agentDelegating: string;
    childTitle: string;
    childPrompt: string;
    childReply: string;
    agentVerified: string;
    tableTitle: string;
    runAgainPrompt: string;
    runningLabel: string;
  };
  review: {
    userPrompt: string;
    agentIntro: string;
    title: string;
    verdictLabel: string;
    summary: string;
    findingUpdatedReply: string;
    postedBanner: string;
    tabs: { overview: string; flow: string; files: string; findings: string };
    actions: { keep: string; drop: string; reword: string; askAgent: string; postPr: string; prev: string; next: string };
  };
  checklist: {
    userPrompt: string;
    agentIntro: string;
    title: string;
    editAllowedReply: string;
    editRejectedReply: string;
    userTickAck: string;
    sideChatQuestion: string;
    sideChatAnswer: string;
  };
  plugins: {
    userPrompt: string;
    agentIntro: string;
    mediaTitle: string;
    mediaHint: string;
    mediaAppliedReply: string;
    todoTabTitle: string;
    manuscriptTitle: string;
    manuscriptTightened: string;
  };
  genericReply: string;
  agentUpdateUnavailable: string;
}
