/**
 * The website's text in English, which every other language follows key by key.
 * Values may hold inline HTML, except those under `attributes` and `diagrams`, which go into attributes and drawings and must be plain text.
 */
export const en = {
  attributes: {
    title: "Mirador: a canvas for your coding agent",
    description:
      "Mirador gives your coding agent a canvas beside the conversation: it draws what it means, asks you with pictures, and walks you through its changes and reviews. Free and open source, for macOS, Linux and Windows.",
    ogDescription: "Your coding agent draws what it means, asks you with pictures, and walks you through its changes and reviews, right beside the conversation.",
    sections: "Sections",
    language: "Language",
    copy: "Copy",
    copied: "Copied",
    trailer: "Trailer",
    trailerAlt: "The trailer: no more walls of text, your agent draws now",
    trailerPlayer: "Mirador trailer",
    canvasAlt: "A conversation about a checkout flow, with the agent's sequence diagram on the canvas beside it",
    askAlt: "The agent asks which settings layout to build, with a mockup preview for each option",
    tourAlt: "The agent's tour of its fix: the steps on the left, the changed line of src/checkout.ts marked on the right",
    reviewAlt: "A code review open on its flow tour: the steps beside the current step's explanation, and the diff below them with the step's lines marked",
    changesAlt: "The Changes view: the uncommitted files of a project, with the agent's edit open under its row",
    terminalsAlt: "Two terminals side by side under the conversation",
    privacyTitle: "Privacy policy · Mirador",
    privacyDescription: "What Mirador and Mirador for Android do with your data: it stays on your own devices.",
  },
  nav: { features: "Features", install: "Install", faq: "FAQ" },
  hero: {
    eyebrow: "Free and open source · macOS, Linux and Windows",
    title: 'See what your coding agent <span class="gradient">means.</span>',
    lede: "Mirador gives your coding agent a canvas beside the conversation. It draws what it means, asks you with pictures, and walks you through its changes and reviews, so you understand them at a glance.",
    or: "or",
    windows: "Windows",
    download: "Download",
    star: "Star on GitHub",
  },
  trailerCaption: "Watch the trailer (2:33)",
  why: {
    title: "Writing code is no longer the slow part. Reading it is.",
    body: "In a few minutes an agent reads a codebase, changes ten files and explains what it did in a long stream of text, all in one font, at the speed it types. People understand pictures far faster than text: a sequence diagram explains a request path at a glance, where the same in prose takes a page. Mirador isn't another agent: it runs the ones you already use, with your own settings, and gives them a place to show you.",
  },
  show: {
    kicker: "Show",
    title: "Your agent draws what it means.",
    body: "Diagrams, mockups, charts, comparisons, even 3D scenes, on a canvas next to the chat instead of a page of prose. Mermaid, D3 and three.js are built in and work offline. When a page has a script error, the agent hears about it and fixes it.",
  },
  ask: {
    kicker: "Ask",
    title: "Decisions come with pictures.",
    body: "Instead of a numbered list in text, the agent asks on the canvas: up to eight options, each with a preview. Click one, or type your own answer and add a note. Several questions come at once, a page each, with a review before you send.",
  },
  tour: {
    kicker: "Tour",
    title: "A walk through the code, in the order it runs.",
    body: "How something works, or what the agent just changed: a short summary and steps through the code, each with its lines, and the changed ones marked. Ask about any lines, or open them in IntelliJ IDEA.",
  },
  review: {
    kicker: "Review",
    title: "A code review you can walk through.",
    body: "The verdict and summary, a guided tour of the change, every diff, and findings pinned to their lines, each marked as confirmed or only suspected. Keep the findings you agree with, reword them, and post them to the GitHub pull request as your pending review.",
  },
  more: {
    title: "And the rest of your day with an agent",
    changes: {
      title: "Every change, even outside the project",
      body: "What this turn or this conversation changed, or all uncommitted work, with each file's diff a click away.",
    },
    terminals: { title: "A shell beside every conversation", body: "Tabs and splits that keep running while you switch, and come back after a restart." },
    approve: { title: "Approve each edit with its diff", body: "A requested edit shows on the canvas, with the file's own line numbers, before you allow it." },
    needsYou: { title: "See who needs you", body: "Every project in one sidebar, marking the conversations that wait for you, are done or failed." },
    resume: { title: "Pick up where the terminal left off", body: "Continue a session you started in a terminal, with its whole history." },
    point: { title: "Point and ask", body: "Point at any part of a page the agent drew, and ask about it or have it changed." },
    agents: {
      title: "Your agents, together",
      body: "The real agents with your hooks and MCP servers. One can hand a long, easy task to another, like a local model, and check what comes back.",
    },
    jobs: {
      title: "It waits for long jobs",
      body: "The agent leaves a build or a test run going, even on a build server over ssh or in a container, and Mirador wakes it when the job ends.",
    },
    plugins: {
      title: "Plugins",
      body: "Official plugins add tools to the canvas, like Media: mark what's wrong on a video's frame, and the agent cuts it and renders it.",
    },
    talk: { title: "Talk to it", body: "Dictate your message, hear the gist of the reply, and keep talking, hands free." },
  },
  together: {
    kicker: "Experimental",
    title: "Work with people, and let agents work freely",
    rooms: {
      title: "Rooms: people and agents in one chat",
      body: "Invite people to a room on your Mirador. They join from their own, peer to peer and encrypted end to end, each with a role from guest to approver. Your agents work on one of your workspaces and answer when someone tags them, each task in a thread of its own.",
    },
    sandbox: {
      title: "Sandboxes: agents work freely, kept apart",
      body: "A workspace or a room can run its Claude Code and pi agents in a sandbox: a light VM of its own on a Mac, and on Linux where krun is installed; elsewhere on Linux, a container. It sees only the workspace and reaches only what you allow. Your API key stays outside, and the files that would run by themselves wait for your OK.",
    },
    safety: {
      title: "What it stops, and what it doesn't",
      body: 'Six layers keep the agents in. A few things they can still do, so you know what to review. The <a href="https://github.com/sodre90/mirador#sandboxes-experimental">README</a> has the details.',
    },
  },
  diagrams: {
    room: {
      label: "A room: people you invite and your agents in one conversation on your Mirador",
      people: "People",
      you: { initial: "Y", name: "You · owner", note: "change the room, let people in" },
      mia: { name: "Mia · approver", note: "on their own Mirador" },
      sam: { name: "Sam · member", note: "on their own Mirador" },
      invite: ["an invite link, pasted into their Mirador;", "peer to peer, encrypted end to end"],
      theRoom: "The room",
      onYourMirador: "runs on your Mirador",
      builder: "Builder",
      reviewer: "Reviewer",
      messages: { ask: "@Builder add a CSV export?", onIt: "On it, see my thread ▸", check: "@Reviewer check it after", fine: "Looks good, one nit" },
      whenTagged: ["an agent works only when tagged,", "in a thread of its own"],
      agents: "Agents",
      claudeCode: "Claude Code · your profile",
      pi: "pi · your profile",
      broughtName: "Builder (Mia)",
      broughtNote: "brought by Mia · on Mia's computer",
      yoursRunHere: ["your agents run on your computer,", "in the room's sandbox when it has one"],
      rolesTitle: "Roles, each with what the one before has",
      roles: [
        { name: "Guest", adds: "writes in the room" },
        { name: "Member · the default", adds: "+ asks the agents" },
        { name: "Collaborator", adds: "+ sees the agents' work" },
        { name: "Approver", adds: "+ approves their requests" },
      ],
    },
    sandboxInside: {
      label: "Inside a sandbox: what an agent can reach",
      yourMac: "Your Mac",
      notInside: "Not in the sandbox",
      outside: ["~/.ssh, ~/.gitconfig", "~/.claude, the keychain", "your API keys", "other projects", "other conversations", "your LAN, localhost", "ssh, ping, raw sockets"],
      newHome: ["the agents get a new", "HOME each time"],
      vm: "VM · Apple's container tool",
      vmNote: "its own Linux kernel · no network of its own",
      agent: "Claude Code or pi",
      agentNotes: ["user 1000 · no capabilities", "no new privileges · 3 GB of memory"],
      guard: "Mirador's guard (FUSE)",
      workspace: "Your workspace · read and write",
      readOnly: "git config and hooks: read only",
      held: "CLAUDE.md, .mcp.json…: held for you",
      noRepository: "no new repository, no HEAD file",
      watched: "git's config changes: the VM stops",
      folders: "Folders you add: read only, or read and write",
      modelProxy: { name: "Model proxy", notes: ["adds your key; the VM", "holds kept-by-mirador;", "your profile's models"] },
      webProxy: { name: "Web proxy", notes: ["closed, internet or", "everything; a change", "holds at once"] },
      canvas: { name: "Canvas", notes: ["show, ask and", "plugins' tools"] },
      withKey: "+ your key",
      model: { name: "Model", note: "provider" },
      internet: { name: "Internet", note: "as you allow" },
      linux: "On Linux it is a light VM too where krun and KVM are there; else a Podman or Docker container sharing the kernel, once you allow it.",
    },
    sandboxSecurity: {
      label: "A sandbox's layers of security, and what they don't stop",
      layers: [
        { title: "1 · A VM of its own", note: "its own kernel on a Mac, and on Linux with krun; else a container sharing it" },
        { title: "2 · No network of its own", note: "only Mirador's proxies; never localhost, link-local or cloud metadata" },
        { title: "3 · Keys stay out", note: "the model proxy adds them, for your profile's models alone" },
        { title: "4 · The workspace alone, through a guard", note: "git config and hooks read only; an unprivileged user" },
        { title: "5 · Agent config held for you", note: "CLAUDE.md, .mcp.json, .claude… wait for your Allow" },
        { title: "6 · Watched", note: "when what git reads or runs changes, the VM stops" },
      ],
      gapsTitle: "What it doesn't stop",
      gaps: [
        { title: "The agent can spend your key", note: "it can't read the key, but can use your models" },
        { title: "Internet lets files leave", note: "anything in the workspace can be sent out" },
        { title: "Changed files may run later", note: "tests, scripts, Makefiles: review them first" },
        { title: "Links can point anywhere", note: "harmless inside; on the host they may lead out" },
        { title: "Containers share the kernel", note: "without krun, Linux keeps agents in less well" },
        { title: "The Terminal tab is on your computer", note: "a shell there, not in the sandbox, for now" },
        { title: "Experimental", note: "macOS 26 on Apple silicon, or Linux" },
      ],
    },
  },
  install: {
    title: "Install",
    unix: "On a Mac with Apple Silicon, or on Linux (x64 or arm64), this downloads the app, installs it and starts it:",
    windows: "On Windows (x64, experimental), in PowerShell:",
    brew: "Or with Homebrew, on macOS and Linux:",
    notes:
      'The macOS app is signed and notarized by Apple. The Windows app isn\'t signed yet, so SmartScreen warns when you run its installer by hand. Linux needs a few system libraries, and the <a href="https://github.com/sodre90/mirador#get-it">README</a> lists them, along with installing by hand and running from source. Or download the files from the <a href="https://github.com/sodre90/mirador/releases/latest">latest release</a>. After that, the app updates itself.',
  },
  faq: {
    title: "Questions",
    cost: {
      question: "What does it cost?",
      answer: "Nothing. Mirador is open source under the MIT license, with no account to create. You use your agent's own plan or API key, as you do now.",
    },
    agents: {
      question: "Which coding agents does it work with?",
      answer: "Claude Code, opencode, pi, Codex, Copilot and Antigravity (the last four experimental) today, through the Agent Client Protocol (ACP). More agents are coming.",
    },
    privacy: {
      question: "Does my code leave my computer?",
      answer:
        "Mirador runs on your computer, and your agent talks to its model provider as it always does. Mirador itself asks GitHub for newer releases and plugins, and other servers only for what you use: voice models, a sandbox's images and programs, and the peer-to-peer broker for rooms and phones. In a room, what people write and what the agents answer reach everyone in it, and what an agent someone brought reads in your workspace goes to their computer. There is no telemetry.",
    },
    terminal: {
      question: "Does it replace my terminal?",
      answer: "No. It runs the same agent with your settings, hooks and MCP servers, and it can continue a session you started in a terminal.",
    },
    phones: { question: "What about phones?", answer: "Android and iOS apps are coming." },
  },
  footer: { madeBy: "Mirador · MIT license · Made by Péter Erdős", releases: "Releases", trailer: "Trailer", privacy: "Privacy" },
  privacy: {
    title: "Privacy policy",
    updated: "Last updated 28 November 2026",
    englishPrevails: 'This is a translation. If it differs from the <a href="../privacy.html">English privacy policy</a>, the English one applies.',
    intro:
      "This policy covers Mirador, the app you run on your computer, and Mirador for Android, the phone app that connects to it. Both are made by Péter Erdős. In short: your data stays on your own devices. Neither app has accounts, analytics, advertising or crash reporting. The only things that pass through servers we run are the optional notification and peer-to-peer services below, and they can't read what you send.",
    computerTitle: "Mirador on your computer",
    computer:
      "Mirador keeps your conversations, settings and the devices you invited in a database on your computer. The coding agents you run with it talk to their own model providers, under those providers' terms, as they do without Mirador. Mirador itself reaches GitHub, to see whether a newer release is out and to download the plugins and the peer-to-peer program it installs. Other servers it reaches only for what you use: Hugging Face and PyPI, for the voice models and programs you install; Docker Hub and npm, for the images and agent programs a sandbox is built from, or the registry of a base image you name, while on a Mac Apple's container tool downloads a Linux kernel the first time; pi.dev, to learn of a newer pi as a pi conversation starts; and the peer-to-peer broker below, for rooms and phones. A voice model that goes through a profile sends the replies it sums up to that profile's model provider, and the broker passes on traffic it can't read; none of the others gets your conversations or your code. In a room you share, its messages and the agents' answers go to the Mirador of each person in it, and what an agent someone brought reads in your workspace goes to their computer and its model provider.",
    androidTitle: "Mirador for Android",
    android:
      "The phone app connects only to the Mirador computers you pair it with, directly, through a network you choose, such as Tailscale, or peer to peer as described below. Every connection is encrypted between the phone and your computer. What it shows comes from them, and what you send goes to them:",
    messages: "<strong>Messages and answers</strong> you write go to the computer the conversation runs on.",
    photos: "<strong>Photos and screenshots</strong> you attach, from the camera, your gallery or another app's share, are uploaded to that computer.",
    camera: "<strong>The camera</strong> scans the QR code that pairs the phone with a computer, and takes photos you choose to attach.",
    microphone:
      "<strong>The microphone</strong> is used only while you hold the send button to dictate. Where the phone has its own speech recognition, what you say stays on the phone. Otherwise Android's voice typing service turns it into text, and that service may process it on its servers under its own privacy policy.",
    replies: "<strong>Replies read aloud</strong> are made on your computer and played on the phone.",
    phoneStorage:
      "The phone keeps the computers it is paired with, your settings and unsent drafts in its own storage, with the computers' access tokens in Android's secure storage. Fingerprint or face unlock, when you turn the app lock on, is checked by Android; the app never sees it.",
    notificationsTitle: "Notifications while the app is closed",
    notifications:
      "The phone gives the computers it is paired with its notification token from Firebase Cloud Messaging, Google's push service, and they keep it. While notifications are on in the app, the phone also sends the token to our push relay, which answers with a grant in a notification only that phone receives; the phone passes the grant on to its computers. To notify you, a computer sends the token, the grant and the notification, sealed with a key only your phone and that computer hold, to the push relay, which passes them on to Google to deliver. A computer set to a relay you run yourself sends them there instead, with no grant. The relay, ours or yours, doesn't store or log tokens, grants or notifications. The relay and Google see the token and when a notification was sent, but can't read what it says. Google handles the token under its own privacy policy.",
    peerToPeerTitle: "Peer to peer",
    peerToPeer:
      "Mirador uses it once something needs it: a phone paired peer to peer, or a room whose people connect peer to peer. Then the two computers, or the phone and the computer, find each other through our broker, which sees their public keys and network addresses while they are connected. When they can't reach each other directly, their traffic passes through the broker, encrypted so that it can't read it.",
    deletingTitle: "Deleting your data",
    deleting:
      "Uninstalling the app deletes everything it stored. To stop a phone reaching a computer, remove it in Mirador's <strong>Settings → Devices</strong>; that also deletes the phone's notification token from that computer.",
    sharingTitle: "Sharing and selling",
    sharing:
      "We don't sell your data or share it with anyone, and we don't use it for anything but delivering notifications and connections. Google Play may collect data about installs and app crashes under Google's own privacy policy.",
    childrenTitle: "Children",
    children: "Mirador is a tool for software developers and isn't meant for children.",
    changesTitle: "Changes and questions",
    changes:
      'Changes to this policy are published on this page with a new date. For questions, open an issue at <a href="https://github.com/sodre90/mirador/issues">github.com/sodre90/mirador/issues</a>.',
  },
};

export type SiteWords = typeof en;
