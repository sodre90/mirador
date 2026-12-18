import type { ConversationStatus, KeptWarmStopReason, WaitingFor } from "../../../shared/model.ts";

export const hints = {
  voiceRecognition:
    "What turns your speech into text. A server of your own is anything that speaks OpenAI's speech-to-text API (POST /audio/transcriptions): OpenAI itself, or a Whisper server on this or another machine. Mirador sends it 16 kHz WAV.",
  voiceModel:
    "The language model that translates what you say into English before it goes into the message box, and sums up replies to read aloud. A server of your own speaks OpenAI's chat API (POST /chat/completions); a profile's API is the one its environment names, ANTHROPIC_BASE_URL with ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN, or OPENAI_BASE_URL with OPENAI_API_KEY. Mirador calls it directly, without starting the profile's agent.",
  voiceModelThinkingOff:
    "For a local server running a model that thinks before it answers, such as Gemma 4 or Qwen 3: thinking makes a translation take far longer and can use up the answer. Mirador sends chat_template_kwargs with enable_thinking false, which servers such as mlx_lm, vLLM and llama.cpp understand. Leave it off for OpenAI's API.",
  voiceEngineVoiceModel:
    "The voice model translates what you say into English, and later sums up replies to read aloud. Bigger ones translate better and need more memory: Mirador offers those that hold at most half of this Mac's memory while loaded. Without one, what you say goes into the message box in the language you spoke, unless another voice model is set below.",
  thisMacModel:
    "Mirador's models for this service. Best, good and fair are how each did in Mirador's comparison on a Mac; one that isn't on this Mac yet downloads with the button beside it. Mirador offers those that hold at most half of this Mac's memory while loaded.",
  voiceEngineIdle: "A loaded model holds memory, a voice model up to 15 GB, so each unloads once unused this long. Loading it again makes the next dictation wait.",
  voiceEngineLoaded: (minutes: number) => `Loaded, so it answers at once. It unloads after ${minutes} minute${minutes === 1 ? "" : "s"} unused, set under Models on this Mac.`,
  voiceEngineUnloaded: "Not holding memory now. It loads when next needed, usually in 5 to 15 seconds.",
  voiceEngineDownloadWaits: "Another download is going on. This one can start once it ends.",
  voiceEngineRemoveWaits: "A download is going on. Removing can start once it ends.",
  spokenVoiceKept: "Kokoro comes with voice on this Mac for English replies, and goes only with Remove all.",
  removeVoiceEngineArmed: "Click again to delete the speech engine and its models from this Mac. Setting up again downloads them again.",
  removeVoiceEngineModelArmed: "Click again to delete this model from this Mac. Choosing it again downloads it again.",
  voiceModelProfile: "Mirador calls this profile's API with its keys. Its agent doesn't start.",
  voiceAddress: "The API's address up to and including its version, as in https://api.openai.com/v1. Mirador adds the path of each call.",
  voiceLanguage:
    "The language you speak. Naming it helps on short clips, where telling languages apart by sound alone often goes wrong; this Mac's engine still hears English as English. With any language, the speech server decides, and the voice model translates whatever isn't English.",
  translateToEnglish: "What you say goes into the message box in English, with what you said under it, so you can check it before sending.",
  translateNeedsVoiceModel: "Translating needs a voice model. Pick one below.",
  replyVoice:
    "What reads replies aloud, once the voice model has summed each up in a few sentences. This Mac's engine speaks English with Kokoro, and Hungarian with OmniVoice, a download of its own whose licence allows only non-commercial use. A server of your own speaks OpenAI's text-to-speech API (POST /audio/speech) with one of its voices. After a message you dictated, its reply is read as the turn ends, in the browser you dictated in.",
  replyLanguage: "The language replies are read in. The voice model sums them up in it, whatever language the agent wrote in.",
  replyVoiceName: "One of the server's voices, as alloy is one of OpenAI's.",
  readAloud: "Reads a short summary of this reply aloud.",
  stopReadingAloud: "Stops reading this reply aloud.",
  copyReply: "Copies this turn's reply as formatted text, without the tools it ran.",
  copyReplyAsMarkdown: "Copies this turn's reply as Markdown, without the tools it ran.",
  copyLastMessage: "Copies only the agent's last message in this turn, as formatted text.",
  copyLastMessageAsMarkdown: "Copies only the agent's last message in this turn, as Markdown.",
  keepTalking: "Once the reply to what you dictated has been read aloud, the microphone opens again and what you say next is sent right away. Saying \"stop\" or \"thanks\", or Esc, ends it. A question the agent asks meanwhile is read aloud for you to answer by voice; say \"help\" to hear what you can say.",
  sendMessage: "Sends the message. Shift+Enter starts a new line, / lists the agent's commands, @ completes a path, and ! runs a shell command.",
  sendRightAway: "Sends what you said as soon as it is text, instead of leaving it in the message box for you to check first.",
  dictate: "Speak instead of typing. Tap to start, and it stops when you pause or tap again; or hold it while you talk. What you said goes in at the caret.",
  dictateOff: "Dictating needs speech recognition. Settings → Voice can turn it on.",
  yolo:
    "Approve everything without asking.\n\nWhen the agent asks for permission to run a tool, the host answers with the agent's own \"allow\" option at once instead of showing you a card. Switching it on also approves a request that is already waiting. Requests that offer no allow option still ask you.\n\nThis is separate from the agent's Mode: tools that the Mode already allows never ask at all. Saved per conversation.",
  conversationSettings:
    "Profile, agent, model and the rest of this conversation's settings.\n\nThe profile only gives them their first values: changing them here leaves the profile as it is.",
  yoloOn: "YOLO is on: the agent's tool calls are approved without asking. Turn it off in this conversation's settings.",
  profile:
    "The profile (environment variables and pre-launch command) the agent runs with.\n\nEach profile runs its own agent process. Switching closes this session on the current process and resumes it on the new one, so the agent keeps the whole conversation, unless the new profile keeps the agent's sessions in another folder. The model goes back to the new profile's default.\n\nSwitching while the agent works stops its turn, moves the session, and asks the agent to continue where it left off; messages you queued go out after that.\n\nA profile that keeps the agent's sessions in another folder starts a fresh session, as does a profile of another agent (pi goes on in the same session even with another PI_CODING_AGENT_DIR). Once the conversation has begun, the agent can't continue the earlier session, so it gets the conversation so far as text with the next message, and the turn the switch stopped goes out again. A side chat, and a conversation that works for a room, stay on their agent.",
  questions:
    "What happens when the agent asks you something on the canvas.\n\nAgent waits: the agent's ask call stays open until you press Submit, and your answer comes back as its result, mid-turn.\n\nNext message: the ask call returns at once, the agent ends its turn, and your answer is sent later as your next message. Good for questions you want to think about.",
  pluginTextSetting: "Write $NAME to use a variable of this profile's environment, e.g. $LLM_GATEWAY_KEY.",
  conversationPluginSetting:
    "For this conversation only. “From the profile” follows what the profile sets in Profiles. A choice under “This conversation only” holds until you switch profile or press ×.",
  conversationPluginSwitch:
    "For this conversation only. Picking what the profile sets in Profiles follows the profile again. Another choice holds until you switch profile or press ×.",
  configOption:
    "The agent offers this setting for the session. Changing it sends the new value to the agent (ACP session/set_config_option), which applies it to this conversation.",
  dismissNewerVersion: "Hides this until there is something newer still. Settings › About keeps showing it.",
  pullToUpdate: "Pulls the new commits into this checkout, fast-forward only, so your own commits and uncommitted work are left as they are. Then the host restarts to run them; running turns continue after it.",
  restartHost:
    "Starts the host again in place, so it runs its code as it is now. Agents that are working stop, then continue where they left off; queued messages are kept. Terminals come back as new shells under the output they had. Open pages reload by themselves.",
  stop: "Asks the agent to stop its turn. When it has not stopped within a few seconds, this becomes Force stop, which ends the agent process instead; other conversations on the same profile continue where they left off.",
  stopEndsCommands: (commands: string[]) =>
    `Asks the agent to stop its turn, which also ends ${commands.length === 1 ? "the command it runs" : "the commands it runs"}:\n${commands.join("\n")}\n\nThis agent can't take your messages while it works. Stop asks again first.`,
  stopEndsCommandsArmed: (commands: string[]) =>
    `Click again or press Enter to stop the agent and end ${commands.length === 1 ? "the command it runs" : "the commands it runs"}:\n${commands.join("\n")}\n\nEsc keeps it running.`,
  promptTemplates: "Messages you send often, with the values you fill in each time. Settings adds, changes and deletes them.",
  deleteTemplateArmed: "Click again to delete this template. Defaults deleted here do not come back.",
  findAddress:
    "Asks what address other devices reach Mirador at: this machine's name on its tailnet, and the addresses devices have already used. Each one is checked before it is offered — it has to answer as this Mirador, on its own port and on the canvas libraries' port. The host uses the address you pick from its next start.",
  exposeOnTailscale:
    "Runs tailscale serve for Mirador's two ports, mirrored, so the tailnet reaches Mirador over HTTPS at https://<this machine on the tailnet>:<its port> and the canvas libraries at the same name on the canvas port. Nothing else on the tailnet is changed; the host uses the addresses from its next start.",
  address:
    "Where other devices open Mirador: http://127.0.0.1:4600 on this machine alone, or an address a proxy forwards to it, such as https://macbook.example.ts.net:4600. The port is Mirador's own, 4600 unless the host was started with another.",
  canvasAddress:
    "Where a canvas page loads D3, Mermaid and three from. Mirador serves them on a port of their own (4601), an origin separate from the app's, so a page an agent wrote cannot reach this Mirador's own storage. A proxy has to forward that port as well: https://macbook.example.ts.net:4601.",
  reachRoute:
    "Browsers and other computers reach Mirador one way at a time. Picking a choice only shows it; Save applies it and takes the other one back, so nothing here is set that the host does not use. The host reads it from its next start. An address it can be reached at has to be given by a proxy, such as tailscale serve, or the host serves HTTPS on the network itself with a certificate it makes.",
  proxyElsewhere:
    "For a proxy such as Nginx Proxy Manager on another machine of your network, which can't reach this machine's own ports. Saving the address then also has Mirador serve HTTPS on the network, and the proxy forwards to those ports.",
  networkReachability:
    "Mirador serves HTTPS itself on this port, with a certificate authority it makes, so devices on the same network need no proxy and no address. Each browser warns once about the certificate (or trusts it for good once it installs mirador-ca.pem).",
  useThisNetwork:
    "Lets devices on the same network reach this Mirador over HTTPS, as This network under Connection does. The host uses it from its next start.",
  inviteDevice:
    "Makes a one-time code another browser or app joins this Mirador with, within 15 minutes. A joined device can do everything here, including run commands in terminals.",
  inviteJoins:
    "A phone or another computer running Mirador joins peer to peer where that works: from most networks, with no VPN. A browser joins at this machine's address. The QR code and the link change with the choice.",
  removeMachineArmed: "Click again to remove this machine from the list. It keeps running, and this computer stays among its devices until you revoke it there.",
  removeSomeoneElsesMachineArmed: "Click again to remove this machine from the list. You stay in your rooms there until its owner takes you out of them.",
  removeMachineNotJoinedArmed: "Click again to remove this machine from the list. You can add it again later.",
  thisComputer: "This computer's own workspaces and conversations",
  manageMachines: "Add or remove machines",
  machineColor: "Give this machine a colour, to tell it apart. Kept on this computer.",
  machineEditor: "Choose how Open in editor opens this machine's files on this computer, over SSH or with a command of your own.",
  machineColorStyle:
    "Where a machine you gave a colour shows it: on its rail button only, or also as a strip along the top of its view, so you can tell at a glance which machine you work on. Give a machine a colour in Machines….",
  machines: "Other computers running Mirador, such as a server whose agents keep working while this one sleeps.",
  plugins: "Plugins give the agent tools of its own on the canvas, or bring apps such as a video or a Google Docs editor. Install, update and set them up here.",
  revokeDeviceArmed: "Click again to sign this device out. It needs a new invite code to join again.",
  officialPlugin: "One of the official Mirador plugins, listed in the getmirador/mirador-plugins catalog.",
  installOfficialPlugin: "Clones the plugin's repo and shows what of it runs. Nothing of it runs until you agree.",
  addPlugin: "Clones the repo and shows what of it runs: its build command and host code. Nothing of it runs until you agree.",
  agreeToPlugin: "Runs the build command, then puts the plugin in Mirador's plugins folder. Mirador loads it, host code included, from its next start.",
  checkForUpdates: "Looks for a newer Mirador now, rather than at the next look by itself, which comes every 6 hours.",
  checkPluginUpdates:
    "Looks for a newer release of the plugin, or for a plugin that follows a branch, the branch's new commits. Nothing changes until you update.",
  pluginUpdatesWaiting:
    "Plugins from git repos with a newer release or new commits. Mirador checks when it starts and every 6 hours. It installs nothing by itself unless Plugin updates is set to; otherwise update them in Settings › Plugins.",
  pluginUpdateMode:
    "Ask me: every update waits for your approval. With Mirador updates: plugins that update by themselves get their new releases when Mirador itself is updated, or, for a Mirador run from a git checkout, at a new commit. At any restart: they get them whenever Mirador starts. Mirador downloads a new release as soon as it finds it and runs its build then. An update still waits for your approval when its plugin.json names another build command or other host module files, or when it comes from a repo other than the official one; what those files contain isn't compared.",
  pluginUpdatesByItself: "Installs this plugin's new releases without asking, when Plugin updates says. On by default for official plugins.",
  undoPluginUpdate:
    "Brings back the version this update replaced, from the next restart. This release then won't install by itself again, but you can still update to it by hand.",
  updateAllPlugins: "Clones every plugin's newer release or new commits and shows what of each runs, then asks once for all of them.",
  updatePlugin:
    "Clones the release shown, or the branch as it is now, and shows what of it runs. Once you agree it builds it, and only then replaces the plugin, so a failed update leaves it as it was.",
  rollBackPlugin:
    "Clones the release the list of official plugins names in place of the revoked one, and shows what of it runs. Once you agree it builds it, and only then replaces the plugin, from the next restart.",
  removePluginArmed: "Click again to remove this plugin. Mirador stops loading it from its next start.",
  unlinkPluginArmed: "Click again to remove the link. The folder it points to stays as it is.",
  copyOnSelect: "Text you select in a terminal, by dragging or double- or triple-clicking, goes to the clipboard at once, as in iTerm2 and Linux terminals.",
  terminalLink: (click: string) => `${click} to open the link in your browser.`,
  terminalPreset: "Built-in colours for terminals: background, foreground and ANSI palette.",
  terminalFontSize: "Font size in terminal splits and tabs (11 to 24 px). ⌘+ and ⌘− step it when a terminal is focused.",
  terminalFontFamily:
    "Any font installed on this machine, by name, e.g. JetBrains Mono. Terminals and the statusline switch to it at once, with the usual fonts as fallback. Empty, or a font this machine lacks, shows the usual font.",
  terminalLineHeight: "Height of a terminal line, as a multiple of the font size.",
  terminalLetterSpacing: "Extra space between terminal characters, in pixels.",
  terminalCursorStyle: "The shape of the terminal cursor.",
  terminalCursorBlink: "Whether the terminal cursor blinks.",
  terminalFontWeightBold: "How heavy bold text in terminals is.",
  terminalScrollback: "How many lines a terminal keeps after they scroll off the top.",
  connectedDevicesInSidebar: "While devices are connected, a line at the bottom of the sidebar says how many; click it to see which. Remembered in this browser.",
  connectedDevices: (names: string[]) => `Connected now: ${names.join(", ")}. Click to see all devices in Settings → Devices.`,
  pageLibrariesSetting:
    "Where a page you copy or save out of the canvas loads D3, Mermaid and three.js from. The canvas serves them itself, which a page outside Mirador cannot reach. three.js always comes from the CDN.",
  editsInCanvasSetting:
    "On, an edit the agent waits for you to allow takes the canvas, with a Unified / Split toggle and the file's line numbers, and the chat keeps a small card. Off, the chat card shows the diff and the canvas stays as it is.",
  askPageBefore: "The agent showed this page just before asking, in the same turn. It stays above the question so you can read both; it is also in History on its own.",
  canvasToggle: "Hide or show the canvas pane. Drawings and questions still arrive while it's hidden and stay in History.",
  runCommand: "Runs the command after ! in this workspace's folder with your login shell, without input. Its output shows here and goes to the agent with your next message, as with ! in Claude Code. For interactive programs, use the terminal.",
  undoFiles:
    "Puts this workspace's files back to how they were before this turn began: what the turn changed is restored, what it created is deleted. Mirador kept them because this workspace is a git repository; your own commits, branches and history are untouched.\n\nThe conversation stays as it is. The agent is told with your next message that the files no longer hold that turn.",
  undoFilesConfirm:
    "Writes the files of the workspace back to how they were when the turn began. What the turn and everything after it did to the files is lost; the conversation keeps its record of it. Files that commits changed since, such as a pull's, stay as committed. Use the terminal if you want the files as they are now.",
  rewind:
    "Takes the conversation and this workspace's files back to how they were before this turn began: the turn and every turn after it leave the conversation, and the agent goes on in a session that holds only what came before them.\n\nThe turns that leave are not offered back, in the timeline or anywhere else. The agent's own session file stays on disk, where its own resume (Claude Code's --resume, pi's /resume) can still reach it. Your commits, branches and history are untouched.",
  rewindConfirm:
    "The conversation loses this turn and every turn after it, and the agent's own history with them; the files go back to how they were when it began, unless you keep them as they are. Files that commits changed since, such as a pull's, stay as committed. Neither comes back from here.",
  revertFiles: "Lists the files behind the counts above: those created since, which are deleted; those put back as they were when this turn began; and those commits changed since, which stay as they are.",
  rewindPutFilesBack:
    "On: the files go back to how they were when this turn began, but for those commits changed since. Off: only the conversation goes back, and every file stays as it is now, with what the turns that leave did to it. The agent is not told; it finds the files as they are.",
  commandDelivery: "Commands you run with ! go to the agent with your next message, in the tags Claude Code uses for its own ! commands.",
  commandOutputsAttached: "These outputs of commands you ran with ! go ahead of your next message to the agent. ✕ keeps them out of it.",
  terminalToggle: "Hide or show this conversation's terminals, which run in its workspace's folder. Their shells keep running while the pane is hidden or another conversation is shown, and reloading the page reattaches to them.",
  terminalHide: "Hide the terminals. Their shells keep running; show them again from the conversation header or the command palette.",
  terminalNewTab: "Open a shell in a new tab of this conversation's terminals, in its workspace's folder. Every window shows the same tabs for this conversation.",
  terminalNewTabWithShell: "Open a new terminal tab with another shell found on this computer, without changing Settings.",
  terminalShell: "The shell new terminal tabs start on this computer. Open tabs keep theirs.",
  terminalSplit: "Open another shell beside the focused one, in the same tab (up to 4).",
  terminalSplitDown: "Open another shell below the focused one, in the same tab (up to 4).",
  terminalFindWholeWord: "Match whole word: only where the text stands on its own, not inside a longer word.",
  terminalFindRegex: "Use regular expression: the text is a JavaScript regular expression, such as error|warn.",
  terminalShowAll: "Show this tab's other terminals again; this one stopped filling the tab.",
  terminalCloseBusy: (command: string) => `${command} runs in this terminal. Click again, or press Enter or ⌘W, to end it and close the terminal; Esc keeps it.`,
  terminalCloseTab: "Close this tab and end its shells. A middle-click on the tab closes it too, asking first when a command runs in it.",
  terminalCloseTabBusy: (command: string) =>
    `${command} runs in this tab. Click again, middle-click the tab again, or press Enter, to end it and close the tab; Esc keeps it.`,
  terminalCloseTabArmed: "Click again to end the shells in this tab, and whatever they are running.",
  terminalCloseSplit: "End this shell and close its split.",
  terminalCloseSplitArmed: "Click again to end this shell and whatever it is running.",
  subagentsRunning:
    "Subagents the agent started that are still at work, also listed above the message box; click to open the first one. One started in the background counts until the turn that started it ends, since nothing tells when it finished before that.",
  find: "Find text anywhere in this conversation: in earlier entries not loaded yet, and in folded cards, which unfold where it is found.",
  findInRoom: "Find text anywhere in this room, including its threads, which open where it is found.",
  fork: "Copy this conversation into a new one on the same profile and leave this one as it is. A turn running here goes on; the copy holds what the agent has saved of it so far. Possible once the agent has worked on a message here.",
  forkThroughTurn: "Copy this conversation, through this turn and its reply, into a new one on the same profile, with what the canvas showed until then, and leave this one as it is. The copy works on the same files, as they are now.",
  forkFromSummary:
    "The fork's agent first sums up the conversation with /compact, so the fork starts small and each message costs less. Fork right after the original's last turn, while its prompt cache is warm, and the summary costs little.",
  forkCannotSummarize: "This agent offers no /compact, so it can't start a fork from a summary.",
  forkOrigin: "Open the conversation this fork was made from",
  forkOriginDeleted: "The conversation this fork was made from, deleted since",
  findOlder: "Previous match, further up (Enter)",
  findNewer: "Next match, further down (Shift+Enter)",
  findMatchCase: "Match case: capital and small letters count as different.",
  runningSubagent: "A subagent at work. Click to open its card in the conversation and see what it has done so far.",
  approvalWaiting: "The agent, or one of its subagents, waits for your approval further up the conversation. Click to go to it.",
  roomAllowForTask: "Allows this request, and lets the agent's requests of the same kind inside the workspace, or the same command, through by themselves until its turn ends.",
  jumpToLatest: "Go to the end of the conversation, and follow what comes in from there.",
  subagentTokens: (read: string, written: string, fresh: string) =>
    `Input tokens: ${read} read from the cache, ${written} written to it, ${fresh} new. Counted from Claude Code's transcript of the subagent.`,
  inTerminal:
    "This Claude Code session is also running in a terminal. The host sees that in Claude Code's session registry (<config dir>/sessions/<pid>.json) and shows what the terminal is doing.",
  launch:
    "The profile new conversations in this workspace start on, and with it their agent. Remembered per workspace. Existing conversations keep the profile they run on until you move them.",
  setUpProfile: "Every conversation runs on a profile. Set up your first one in the main pane; with nothing more set, it runs the agent as it is set up on this machine.",
  sessionProfile: "Choose which profile's sessions to show and continue on, or All profiles to look across every agent.",
  sessionSearch:
    "Find sessions in this directory by what was said in them, however old. The search reads the agent's own records of every session here, so it finds sessions the list does not show.",
  sessionInWorktree: "Started in a worktree of this workspace. Continuing or forking it opens a new worktree of its own.",
  profiles: "Named setups for an agent: environment variables and a pre-launch command, applied to the agent process the profile starts. Every conversation runs on one.",
  shellOutputStyle:
    "How each shell command the agent runs shows in a conversation until you open or close it: its command with the output a click away, the output open only when the command failed, one line with the command too a click away, or everything open. Commands you run with ! always show their output.",
  shellLook:
    "The colours of shell blocks in a conversation: the agent's commands, yours, and commands waiting for your approval. Follow the theme matches the rest of the app; Custom takes the background, text and prompt colours you pick.",
  shellFont: "Any font installed on this machine, by name, e.g. JetBrains Mono. Empty, or a font this machine lacks, shows the app's monospace font.",
  shellFontSize: "The size of shell blocks' text, against the app's text size.",
  timestamps: "Off: the time shows next to each author's name, and on a later line while you point at it.\nOn: every line shows its time.",
  codeWrap: "Off: a code block's long lines scroll sideways.\nOn: they break to fit the width. Copy, and copying a selection, still take each line as written.",
  pulses:
    "The dots of working conversations, and of ones waiting on a job, pulse. On Linux they change a few times a second, as each change makes the window redraw.\nOff: they stay still. They also stay still when your system asks for reduced motion.",
  textSize: "Text size across the app: 50%, 70%, 100%, 140%, or 200%. ⌘+ and ⌘− step it, ⌘0 resets; on a canvas page they size only the canvas.",
  canvasTextSize: "Text size of the pages and questions agents show on the canvas: the same as the app's, or a size of its own. With a canvas page or question focused, ⌘+ and ⌘− step it and ⌘0 returns it to the app's.",
  theme: "Light, dark, or follow the system setting.",
  waitingStyle:
    "How the sidebar marks a conversation whose agent waits for you: for an approval or an answer (Needs you), or because its turn ended while you looked elsewhere (Done, or Failed after an error).\n\nPill and count: a pill on the row and a count on its workspace. Dot only: a coloured dot and a bold title. Pills and a list on top: also lists every waiting conversation above the workspaces.",
  conversationOrder: "Choose how each workspace's conversations are ordered, and which way. Favourites stay on top.",
  addFavourite: "Add to favourites: it stays at the top of its workspace, whatever the order.",
  removeFavourite: "Remove from favourites: it goes back to its place in the order.",
  waitingCount: "Conversations in this workspace waiting for you.",
  workspaceColor: "Give this workspace a colour, to tell it apart in the sidebar. Every window shows it.",
  workspaceColorStyle:
    "How a workspace you gave a colour shows it: on its whole card, on its heading only, or as a stripe down its edge over a softer tint. Click a workspace's initials or icon to give it a colour.",
  newConversation: "Start a conversation in this workspace, on the profile picked in this card.",
  continueSession: "Continue a session that was started in a terminal, as a conversation in this workspace.",
  whereConversationsWork: "Choose whether new conversations work in the project folder or each in a git worktree of its own.",
  workspacePlugins: "Choose which plugins run in this workspace: its workspace tabs, agent tools, apps and slash commands.",
  workspaceSandbox: "Choose whether this workspace's agents run in a sandbox, apart from the rest of this computer.",
  applySandboxFoldersNow: "Stops the turns at work in the sandbox and restarts it with its folders now. The agents keep their context.",
  removeWorkspace:
    "Remove this workspace. Its conversations and its worktrees under Mirador's data folder go with it, but the project directory stays. A second click confirms.",
  addWorkspace: "Add a project directory. Its conversations run with it as the working directory.",
  hideSidebar: "Hide the sidebar, to give the conversation, canvas and terminal the whole width. Remembered in this browser.",
  showSidebar: "Show the sidebar with the workspaces and conversations again.",
  addWorkspaceGroup: "Add a group: a heading that folds, to gather workspaces under, e.g. per client, with a group per project inside it. Drag a workspace or group by its heading into a group, and workspaces and groups into any order.",
  addWorkspaceGroupInside: "Add a group inside this one, e.g. a project's inside its client's.",
  foldWorkspace: "Fold this workspace to its heading. Opening one of its conversations unfolds it.",
  unfoldWorkspace: "Show this workspace's conversations again.",
  olderConversations: (after: string) =>
    `Conversations nobody wrote in for ${after}; Settings sets how long. Favourites, ones waiting for you, ones with a reminder and ones still at work stay in the list. Writing in one brings it back.`,
  moreConversations: (atMost: string) =>
    `More of this workspace's conversations: its list holds the ${atMost} most recently active; Settings sets how many. Favourites, ones waiting for you, ones with a reminder and ones still at work always stay in the list. Writing in one brings it back.`,
  workspaceGroupCount: "Workspaces in this group, those in the groups inside it too.",
  waitingInGroup: "Conversations waiting for you in this group's workspaces, those in the groups inside it too.",
  waitingAbove: "Conversations waiting for you, scrolled out of view above. Click to show the nearest.",
  waitingBelow: "Conversations waiting for you, scrolled out of view below. Click to show the nearest.",
  renameWorkspaceGroup: "Rename this group.",
  deleteWorkspaceGroup: "Delete this group. Its workspaces and groups stay where it is.",
  deleteWorkspaceGroupArmed: "Click again to delete this group. Its workspaces and groups stay where it is.",
  removeWorkspaceArmed:
    "Click again to remove this workspace and its conversations from the app. Its worktrees under Mirador's data folder go too, but the project directory stays. A worktree holding uncommitted files asks first.",
  deleteConversation: "Delete this conversation, its timeline and its canvas history from the app. The agent's own session files stay on disk. A worktree of its own goes too; one that holds uncommitted files asks first.",
  deleteConversationArmed: "Click again to delete this conversation. The agent's own session files stay on disk.",
  deleteOlder:
    "Delete every conversation under Older, as × deletes one: their timelines and canvas history go from the app, and the agent's own session files stay on disk. It lists them first, for you to confirm. Worktrees of their own go too; if any hold uncommitted files, it asks there.",
  deleteFold:
    "Delete every conversation in this fold, as × deletes one: their timelines and canvas history go from the app, and the agent's own session files stay on disk. It lists them first, for you to confirm. Worktrees of their own go too; if any hold uncommitted files, it asks there.",
  pluginFold: "Conversations a plugin started and keeps here, such as a routine's runs. One it brings up, one that asks you something, or one you write in moves into the list.",
  deleteProfileArmed: "Click again to delete this profile. Its conversations can continue with another profile.",
  profileColour: "A dot in this colour goes before the profile's name wherever it shows, and its conversations get an edge of it in the sidebar.",
  profilePrelaunch: "Optional. Runs with your shell and this environment before the agent starts. It must finish within a minute; start long-running proxies in the background.",
  profileTest:
    "Starts the agent with these settings, without saving them, and lists what it offers: models, modes and other settings. When it cannot start, it says which part failed.",
  profileModel: "The model a conversation takes when it starts with this profile or moves to it; its own header changes it after that.\n\nThe models are the ones the agent offers: Mirador asks it each time you open the profile. A model the agent no longer offers leaves the conversation on the agent's own, and the conversation says why.",
  profileMode: "The mode a conversation takes when it starts with this profile or moves to it; its own header changes it after that.\n\nThe modes are the ones the agent offers: Mirador asks it each time you open the profile.",
  profileEffort: "The effort a conversation takes when it starts with this profile or moves to it; its own header changes it after that.\n\nThe levels are the ones the agent offers: Mirador asks it each time you open the profile. A conversation whose model does not offer the level keeps its own effort.",
  profileYolo: "Approve whatever the agent asks permission for. A conversation takes this when it starts with this profile or moves to it; its own header changes it after that.",
  profileIdleCompaction: "Claude Code summarizes a long conversation that has sat idle for about an hour, just before its prompt cache expires, so your next message costs less. Conversations take this when they start or are reopened.",
  profileKeepCacheWarm: "Claude Code uses the five-minute prompt cache, which costs less to write than the one-hour one. While you're away, Mirador keeps it warm with a short message every few minutes that the conversation doesn't show, for up to an hour and only while that costs less than writing the cache again; then it compacts a long conversation, where idle compaction is on. Your hooks run on each of these messages. Conversations take this when they start or are reopened.",
  profileKeepCacheWarmOther:
    "While you're away, Mirador keeps the prompt cache warm with a short message every few minutes that the conversation doesn't show, for up to an hour and only while that costs less than reading the conversation uncached again; then it compacts a long conversation where the agent offers /compact.",
  profileFreeModel:
    "Ignore the dollar cost the agent estimates for this profile, e.g. when Claude Code talks to a free local server: the statusline hides the estimate and room usage counts it as $0.00.",
  onlyProfile: "This is your only profile, and every conversation needs one, so it stays until you create another.",
  unsavedProfileEdits: "Changes that are not saved yet. They stay while Profiles is open; Save keeps them.",
  splitter: "Drag to resize, double-click to reset.",
  composerGrip: "Drag up to make the message box taller, down to make it smaller; it still grows with longer text. Every conversation in this browser uses the same height. Double-click to let it fit the text again.",
  paneGrip: "Drag onto another pane to swap the two, or use Swap in the palette. Each conversation remembers its own layout; Settings picks the one new conversations start with.",
  paneGripPopOut:
    "Drag onto another pane to swap the two, or outside the window to open the canvas in its own window (for example on another monitor).",
  paneFullscreen: "Fill the workspace with this pane. Double-clicking the bar does the same.",
  paneExitFullscreen: "Back to the other panes. Esc does the same, except in a terminal, which keeps Esc for itself.",
  canvasHide: "Hide the canvas. Drawings and questions still arrive and stay in History; show it again from the conversation header or the palette.",
  canvasMoveToWindow: "Moves the canvas into a window of its own, for example on another monitor. It follows whichever conversation you select in Mirador.",
  canvasDock: "Moves the canvas back into Mirador's main window.",
  settings: "The theme, timestamps, the layout new conversations start with, system notifications, and on macOS whether it corrects your spelling or predicts words as you type.",
  queue:
    "Messages you send while the agent works wait here.\n\nWith Claude Code, pi and Codex, a message tagged \"joins the turn\" waits here only while the agent runs tools: it goes into the running turn as soon as they finish, so the agent reads it before its next step. One tagged \"after the turn\" waits until the turn ends, then goes out as your next message. Enter and ⌥Enter (Alt+Enter) send one way each; Settings picks which. opencode can't take messages into a running turn, so with it they all wait.\n\nMessages that wait go out one at a time, each when the turn before it ends, also after you press Stop. Drag a message by its ⋮⋮ to change the order they go out in. Edit moves a message back into the message box; ↑ in an empty box does the same for the last one. The queue is kept by the host, so it survives a page reload and a host restart.",
  usageLimit:
    "The agent stopped at its usage limit. Instead of sending your queued messages into the same wall, the host keeps them, and asks the agent to continue where it left off a minute after the limit resets; your queued messages follow. It does that at most twice in a row by itself; after that, or when the message names no reset time, it waits for you.\n\nThe wait survives a host restart.",
  continueAfterUsageLimit: "Ask the agent to continue where it left off now, e.g. after switching to a profile that signs in to another account. Queued messages follow.",
  tryAgain: "Ask the agent to continue where it left off. It still has the message the failed turn began with.",
  stopWaitingForUsageLimit: "Stop waiting for the reset: the agent does not continue by itself, and messages you queued go out now.",
  jobWait:
    "The agent left this job running and ran mirador when-done, so it need not poll it. Mirador checks on it now and then: a process every second, a container every 5 seconds, a job on another machine every 20 seconds over ssh. When it ends, the message goes to the agent as your next message, or, if the agent asked so, only to you.\n\nThe wait survives a host restart.",
  followJob:
    "Follow it in a terminal tab of this conversation: what it runs, how long it has run, then its output as it comes, from the file a process writes to or from the container's logs. The tab says when the job ends. Ctrl+C closes it; the job keeps running.",
  stopWaitingForJob: "Stop waiting for this job: when it ends, nobody is told. It keeps running.",
  planUsageAlert:
    "The agent armed this alert with plan_usage_alert or mirador when-usage. When a reading of your plan's limit reaches the percent, Mirador tells the agent once, and the alert is gone. Claude Code and Codex are the agents that report their limits.\n\nThe alert survives a host restart.",
  stopPlanUsageAlert: "Remove this alert: nobody is told when the limit reaches that percent.",
  asyncTask:
    "Claude Code itself runs this in the background, so the agent need not wait for it: a command it started with run_in_background, or a workflow. Claude Code tells the agent when it ends.\n\nThe task lives and dies with the agent's process.",
  asyncTaskOutput: "Show what the task has written so far: the end of the file Claude Code keeps its output in, refreshed while this stays open. Click again to hide it.",
  stopAsyncTask: "Stop this task: Claude Code ends it and the agent hears of it. The turn that started it keeps running.",
  dismissAsyncTask: "Dismiss this task: remove it from above the message box.",
  clearFinishedAsyncTasks: "Clear all finished tasks from above the message box.",
  delegatedTask:
    "A plugin's tool, such as delegate, started this conversation on another profile to work on a task for this one. When its first turn ends, its agent's last message comes to this conversation's agent as your next message.\n\nThe reply survives a host restart.",
  openDelegatedTask: "Open the conversation working on this task, to watch it or answer what it asks.",
  stopDelegatedTask: "Stop its turn. The agent here hears that the task stopped, with whatever the other agent said so far.",
  dismissDelegatedTask: "Dismiss this task: remove it from above the message box, and its conversation from the sidebar. Search still finds the conversation.",
  clearFinishedDelegatedTasks: "Clear all finished delegated tasks from above the message box.",
  delegatedFold: "Conversations this one handed tasks to, such as with delegate. Click to show or hide them under it.",
  roomDelegatedFold: "Conversations this room's agents handed tasks to, such as with delegate. Click to show or hide them under it.",
  sideChatToggle: "Ask about this conversation beside it, without interrupting it. Unless the conversation, its workspace or Settings let side chats change files, the side chat's agent can read and search but not change anything, where the agent allows that.",
  sideChatReadOnly: "Its agent can read and search, but not change files or run commands.",
  sideChatCanChange: "This agent can't be held to reading: it is asked not to change files or run commands, but nothing stops it.",
  sideChatChangesFiles: "It works in its conversation's mode and can change files. The conversation's agent may be editing the same files right now.",
  sideChatAccess: "A side chat that can change files works in its conversation's mode, while that conversation's agent may be editing the same files.",
  sideChatSwitchAccess: "Choose what it may do from now on. The conversation's next side chats start the same way; its other ones stay as they are.",
  sideChatSwitchStopsTurn: "Switched to read-only while its agent works, the agent stops.",
  sideChatNew: "Ask another question in a new side chat. This one stays under its conversation in the sidebar.",
  sideChatClose: "Put the side chat away. It stays under its conversation in the sidebar.",
  sideChatPromote: "Make it a conversation of its own, in the main conversation's mode, so it can change files.",
  sideChatSendToMain: "Put this answer in the conversation's message box, quoted, to edit and send.",
  canvasOfMainChat: "Show the conversation's own canvas.",
  canvasOfSideChat: "Show the side chat's canvas. A question it asks comes to the front by itself.",
  askInSideChat: "Ask about this text beside the conversation, without interrupting it.",
  quoteInReply: "Put this text in the message box, quoted.",
  delegatedWorking: "Working: a delegated task is still running. Its reply comes as this agent's next message.",
  claudeProgram: (installFolders: string) =>
    `The claude program Mirador runs Claude Code with, on the host's computer. Empty: the claude on PATH, else in ${installFolders}.\n\nA profile can run another one through CLAUDE_CODE_EXECUTABLE in its environment.`,
  sandboxEngine:
    "Podman with krun runs each sandbox in a light VM of its own, with its own Linux kernel; it needs KVM. Without krun, Podman and Docker run each in a container of its own, which shares this computer's Linux kernel; Docker only rootless. Where you choose none, Mirador takes Podman with krun, else Podman, else Docker.\n\nA change applies when Mirador restarts.",
  keepAwake:
    "Stops the computer Mirador runs on from going to sleep while it is idle.\n\nWhile agents work: until every running turn ends, so long jobs finish.\n\nAlways: while Mirador runs, so your phone and other devices can reach it at any time.\n\nOn macOS and Linux.",
  canvasUse:
    "As needed: the agent decides from the canvas's own instructions.\n\nOften: the system prompts of Claude Code, pi, Codex and Antigravity, and the canvas instructions of Copilot, Mistral Vibe and DeepSeek Harness, also tell them to put explanations, comparisons, plans and the summary of a larger piece of work on the canvas, and to ask you choices there.\n\nPages cost more tokens than the same answer as text.",
  keepDeletedCanvas:
    "When you delete a conversation, its canvas is kept this long. Continuing its session from Continue a session… brings the canvas back as it was, reviews and tours too. After that, only what the session's own history holds comes back: pages, questions and checklists.",
  terminalCommand:
    "Claude Code shows this one only in its own terminal, so this opens it there: a terminal tab of this conversation, run by the Claude Code this conversation's profile uses. The panel is where the command happens; the agent's answer above is only its refusal.",
  updateAgentProgram: (program: string) => `Runs the updater of ${program} in a terminal, with the environment of a profile that runs it.`,
  dontCareAboutUpdates: (agent: string) => `New conversations stop telling you of newer ${agent} versions. Settings › Host turns this back on.`,
  updateAgent: (command: string) => `Runs ${command} here, as a ! command in the message box would. Conversations you start afterwards use the new version.`,
  signInForSandbox:
    "Runs claude setup-token in a terminal tab of this conversation. Approve it in the browser with the Claude account this profile should use in sandboxes. Mirador keeps the token it makes for sandboxes alone, hidden from the terminal, and your message goes again.",
  signInForSandboxDialog:
    "Runs claude setup-token here. Approve it in the browser with the Claude account this profile should use in sandboxes. Mirador keeps the token it makes for sandboxes alone, hidden from the terminal.",
  logIn:
    "Opens the agent's own sign-in in a terminal tab of this conversation, with its profile, so a profile with an account of its own signs that one in. Once it says you are signed in, send your message again.",
  queuedGrip: "Drag to change the order queued messages go out in: they leave from the top.",
  queuedDelivery: "How this message goes out: into the running turn once the agent's tools finish, or after the turn ends. Click to switch.",
  steerMessage: "Adds the message to the running turn: Claude Code reads it at once, cutting off what it is writing, or, while it runs tools, as soon as they finish. A subagent it waits for doesn't hold the message back: the subagent goes on in the background. pi reads it once it finishes writing or running its tools.",
  afterTurnMessage: "Keeps the message until the running turn ends (or you press Stop), then sends it as your next message.",
  spellCheck: "Underlines misspelled words in the message boxes. Right-click one for suggestions. In the macOS and Linux desktop apps it also turns spell checking on or off for the app's other text fields. Outside the Linux desktop app, your browser or system chooses the spelling languages.",
  messageBox: "Formats as you type turns **bold**, *italic*, ~~strike~~, `code`, ``` code blocks, > quotes and - lists into formatting as you type them, as in Slack; ⌘B, ⌘I, ⌘⇧X and ⌘E format a selection. The agent gets the same markdown either way.",
  formatBar: "Formatting buttons over the message box. Settings › Conversations can keep them shown.",
  formatBarSetting: "Whether the formatting buttons show over the formatted message box from the start, or only after Aa beside it is clicked. Aa shows and hides them either way.",
  formatBold: "Bold, or type **text**",
  formatItalic: "Italic, or type *text*",
  formatStrike: "Strikethrough, or type ~~text~~",
  formatCode: "Code, or type `text`",
  formatLink: "Link the selected text to an address, or type [text](address)",
  formatLinkAddress: "Enter links, an empty address unlinks, and Esc leaves it as it was.",
  formatBullets: "Bulleted list, or start a line with - and a space. Enter adds an item; ⌘Enter (Ctrl+Enter) sends.",
  formatNumbers: "Numbered list, or start a line with 1. and a space. Enter adds an item; ⌘Enter (Ctrl+Enter) sends.",
  formatQuote: "Quote, or start a line with > and a space",
  formatCodeBlock: "Code block, or type ``` at the start of a line. Enter adds a line, ↓ at its end steps out, ⌘Enter (Ctrl+Enter) sends.",
  escStops:
    "What Esc in the message box does while the agent works: stops the turn right away, stops it when pressed a second time within two seconds, or does nothing. The Stop button always stops at once.",
  enterWhileBusy: "What Enter does with a message while the agent works; ⌥Enter (Alt+Enter) does the other. With opencode, messages always wait for the turn to end.",
  openFile:
    "Opens the file in the program the host's system uses for it, on the machine Mirador runs on. A script opens as text, in the program Settings › Files and links choose. A program does not open. On another computer or a phone, the file shows on the canvas there instead, and can be downloaded.",
  pushRelayChoice: "Where this machine sends pushes for your phones: Mirador's relay, one you run yourself, or none.",
  pushRelayAddress: "Your relay's address: where this machine sends pushes for your phones. Phones get pushes only once they register with this machine.",
  pushRelayToken: "The token the relay's owner made for this machine. Mirador keeps it and never shows it again; leave it empty to keep the one set.",
  machineName: "What phones call this machine: they pick it up when they connect, and a phone can still give it a name of its own. It also joins other machines as Mirador on this name. Empty, it goes by its computer's name.",
  scriptProgram:
    "Where a file link to a script opens, as text, on the host's computer. The program for its type could run it: Git for Windows runs .sh files, Python's launcher .py files.\n\nThe system's text editor: on macOS the one you chose for text, on Windows Notepad. Linux has none of its own, so there xdg-open picks the program for the script's type, and an executable script, which that program could run, does not open.\n\nA program you name: its name on the host's PATH, such as code or subl, or its full path. It gets the file's path. On Windows name an .exe, such as Code.exe: a .cmd or .bat would run through cmd.exe, which could take part of a file's name for a command.",
  editor:
    "The editor Open in … uses, on the host's computer. Mirador looks for each one's command-line launcher (idea, code, cursor, zed, subl) on the host's PATH and where its installer puts it. The first one found goes in this order.",
  editorCommand:
    "A program and its arguments, run with no shell. {file} becomes the file's path and {line} its line; with no {file}, the path goes last. Quote a program's path that has spaces in it.",
  profilePicture:
    "Your picture, shown next to your messages. It is cut to a square and drawn at 128 pixels here, and kept by the host: every browser and device that opens this Mirador sees it.",
  blockedImage: "Opens the image in your browser. Mirador does not load images from other sites itself, so an agent cannot send them what it read; Settings → Files and links can change that.",
  scriptMessage:
    "A script the agent started sent this as your next message, so the agent picks up when the script is done. Scripts send with mirador message.",
  miradorMessage:
    "Mirador sent this to the agent when its turn ended: to go on with a step it announced but did not take, or to use the canvas when Settings ask for it often, such as asking you with ask rather than in chat.",
  pluginMessage: "A plugin sent this as your next message, such as Delegate with the reply of a task the agent handed off, so the agent picks up from there.",
  gitBranch: "The git branch checked out in the workspace directory.",
  model: "The model the agent uses, as chosen in the Model menu above.",
  compactNow: "Sends /compact, after the running turn if there is one: the agent replaces the conversation so far with a summary, so each message re-reads less.",
  cost: "What the conversation has cost so far, as the agent reports it.",
  credits: "AI credits this conversation has used, as GitHub Copilot counts them.",
  profileChip: "The profile this conversation's agent runs with.",
  accountChip: "The account this conversation's agent is signed in to.",
  promptCache: (lifetime: string) =>
    `Time left on the prompt cache: the model provider keeps this conversation so far for ${lifetime} after each request, and reads it from there at about a tenth of the price. Once it runs out, the next message is read in full again.`,
  promptCacheCold: "The prompt cache ran out: with the next message the model reads the whole conversation again at full price, and starts a new cache.",
  promptCacheStats: (percent: string, cached: string, total: string, ago: string) =>
    `Prompt cache hit rate across this conversation: ${percent} (${cached} of ${total} input tokens read from cache). Last model request was ${ago} ago. Antigravity's cache has no fixed expiry time.`,
  promptCacheWarmingArmed: (next: string) =>
    `Mirador will keep the prompt cache warm while you're away, with short messages the conversation doesn't show. First keep-alive in ${next}.`,
  promptCacheWarmingNow: (count: number) =>
    count > 0
      ? `Keeping the prompt cache warm with a short message the conversation doesn't show (${count} sent so far).`
      : "Keeping the prompt cache warm with a short message the conversation doesn't show.",
  promptCacheKeptWarmActive: (count: number, ago: string, next: string) =>
    `Mirador kept the prompt cache warm while you were away, with ${count} short ${count === 1 ? "message" : "messages"} the conversation doesn't show, the last ${ago} ago. Next in ${next}.`,
  promptCacheKeptWarmStopped: (count: number, ago: string, reason?: KeptWarmStopReason) => {
    const why: Record<KeptWarmStopReason, string> = {
      "cost-cap": " Stopped because another keep-alive would cost more than warming the cache again.",
      "time-cap": " Stopped after reaching the one-hour limit.",
      "cache-missed": " Stopped because the last keep-alive missed the cache.",
      unanswered: " Stopped because the agent did not answer the last keep-alive.",
      compacted: " Compacted the conversation once keeping it warm ended.",
    };
    return `Mirador kept the prompt cache warm while you were away, with ${count} short ${count === 1 ? "message" : "messages"} the conversation doesn't show, the last ${ago} ago.${reason ? why[reason] : ""}`;
  },
  quota: (limit: string, percent: string, resetsIn: string | null) =>
    `${limit} usage limit of your plan: ${percent} used${resetsIn ? `, starts over in ${resetsIn}` : ""}.\n\nThe agent reports it after each response, for the account of this conversation's profile.`,
  statuslineCommand: (command: string) =>
    `Your statusline, printed by ${command}.\n\nThe host runs it like Claude Code does: Claude Code's statusline JSON on stdin (model, cwd, session, transcript, context window, cost) and the conversation's profile environment. Switch to the built-in statusline here.`,
  statuslineBuiltIn: (command: string) =>
    `The built-in statusline.\n\nClaude Code's settings name a statusline command (${command}); switch to it here.`,
  canvasOlder: "Show the previous canvas item.",
  canvasNewer: "Show the next canvas item.",
  canvasHistory: "Everything the agent drew or asked in this conversation, newest first.",
  canvasPageTab: "Back to what the agent showed on the canvas.",
  canvasMore:
    "What you can do with what the canvas shows: find text on the page, copy or save it, open it in a window of its own, step to the older or newer item, or clear the canvas (nothing is deleted: it stays in the history). In a narrow pane the bar's other buttons are here too, and so are the apps other conversations of this workspace use.",
  canvasPoint:
    "Point at something on the page to ask the agent about it or have it changed: a click picks the outlined element under the mouse, instead of doing what the page does, and a drag draws a box around an area, which goes as a picture. Esc stops. To ask about text, just select it.",
  pageMarkChange: "Tell the agent what to change there: it shows the page again with the change made.",
  pageMarkAdd: "Put this comment on the list and stay in point mode: comments on several parts of the page go to the agent together, as one message.",
  pageMarkBatchChange: "Send them all at once and ask for the page again with every one of them made.",
  canvasMarkBatch: "The comments you have put on parts of this page, waiting to be sent to the agent together.",
  canvasQuestionsWaiting: "A question of the agent waits for your answer behind this file. Brings it back.",
  canvasEditsWaiting: "Show the edit the agent waits for you to allow or reject.",
  canvasChanges: "The files this turn changed, or all uncommitted changes, with their line changes.",
  canvasFile: "The file you opened from a link, as it was on the host's machine then.",
  shownFileDownload: "Downloads the file from the host's machine to this device.",
  canvasApp: "The app this conversation has open, which you and its agent change together. Another conversation of the workspace has a document of its own.",
  canvasWorkspaceTab: "A plugin's tab for this workspace, the same in each of its conversations.",
  canvasRoomTab: "A plugin's tab for this room, shared by everyone in it.",
  canvasChecklist:
    "The steps of the agent's work, ticked as it finishes them. You can tick any of them too: the agent hears of your ticks with your next message.",
  checklistDismiss: "Take the checklist off the canvas for good. It stays gone until the agent publishes a new one.",
  checklistPlan: "The agent's own to-do list, as it last updated it. Only the agent ticks these.",
  changesScope: {
    turn: "The files that differ from how they were when this turn began, as the agent or anything else left them.",
    uncommitted: "git status: the files that differ from the last commit, and the files outside the project the agent edited in this conversation.",
    session: "Every file the agent changed with its edit tools in this conversation, even where a later turn changed it back, and the files written while its commands ran, build output and its commits included. A file a command deleted, or a job it left running wrote later, is not listed, nor one another conversation in this folder wrote, as told by its tool calls naming the file while it ran.",
  },
  changesView: {
    list: "Each changed file on its own row, with its whole path. Remembered in this browser.",
    tree: "The changed files in their folders. Click a folder to fold it. Remembered in this browser.",
    all: "Every file of the project in its folders, the changed ones marked. Only the folders holding a change start open. Remembered in this browser.",
  },
  changesFoldAll: "Fold every folder, so only the top level shows. Click a folder to open it again.",
  changesIgnored: "Show or hide the files git ignores that the agent's commands wrote, such as build output. Remembered in this browser.",
  changesEditedByAgent: "The project's files this conversation's agent changed with its edit tools in this turn.",
  changesChangedOtherwise: "The project's files changed in this turn without the agent's edit tools: by commands the agent ran, by you, or by another conversation or tool working in this folder.",
  changesOthersMayHaveWritten:
    "Written while this conversation's commands ran, but also while another conversation in this folder ran a command or an edit, and what the two ran doesn't tell which wrote it. Files only another conversation's tool calls name are left out.",
  changesFromCommit: "A commit since the turn began changed this file, such as a pull's or the agent's own.",
  changesRefresh: "Load the list again. It also loads after each tool call the agent finishes and when the turn ends.",
  changesCommit: "Commit files of this folder with a message you write. This conversation's changes start ticked; what you staged yourself stays as it is.",
  mergeAskAgent: "Send the agent a message asking it to rebase its commits onto the branch and resolve the conflicts. Merge again once it is done.",
  changesMerge: "Bring this worktree's commits onto the branch the project folder has checked out, and move that folder's files along. If the branch moved on, they are rebased onto it first. Nothing changes when that conflicts or would overwrite uncommitted edits in the project folder.",
  commitOthers: "The folder's other uncommitted changes: yours, another conversation's, or a file a command of this conversation deleted, which nothing ties to it. Tick the ones this commit should take too.",
  commitConfirm: "Commit the ticked files as they are now, whole. The commit is yours: your git identity, signing and hooks apply. ⌘Enter does the same.",
  changesByAgent: "This conversation's agent changed this file with its edit tools.",
  changesOpenInEditor: "Open the file at its first changed line, in the editor Settings › Files and links choose.",
  editInEditor: "Open the file in the Editor app, beside this conversation.",
  changesCodeBack: "Back to where you came from (mouse back button, ⌘[ or Alt+←).",
  changesCodeForward: "Forward to the next place you visited (mouse forward button, ⌘] or Alt+→).",
  changesCodeViewDiff: "Return to this file's diff in Changes.",
  changesCodeClose: "Close this file and return to Changes (Esc).",
  editDiffStyle: "Unified shows the old and new lines in one column; Split shows the old version on the left and the new one on the right. Remembered in this browser.",
  roomGifPicker: "Pick, search, upload or link a GIF (or type /gif)",
  gifProvider: "Which GIF library rooms search when you open the GIF picker or run /gif.",
  gifFilter: "Content rating cap for GIF search. Unfiltered includes all ratings rather than Slack's G-only filter.",
  gifApiKey: "Your API key for the chosen GIF provider. Kept on this machine and never shown again; you can also set KLIPY_API_KEY or GIPHY_API_KEY in the host's environment.",
  attachFiles: "Attach files: images go in as pasted ones, other files as the path of a copy on this machine",
  emojiPicker: "Insert an emoji (or type :shortcode:)",
  roomReact: "Add a reaction",
  roomEditMessage: "Edit message",
};

export const waitingHints: Record<WaitingFor, string> = {
  permission: "Needs you: the agent waits for you to approve a tool.",
  question: "Needs you: the agent asked you a question on the canvas.",
  network: "Needs you: its sandbox holds a connection until you allow or refuse the place it wants to reach.",
  finished: "Done: the turn ended while you were looking elsewhere. Opening the conversation clears this.",
  error: "Failed: the turn stopped with an error while you were looking elsewhere. Opening the conversation clears this.",
  unread: "Unread: you marked it to come back to. Opening the conversation clears this.",
};

export const statusHints: Record<ConversationStatus, string> = {
  idle: "Idle: waiting for your next message.",
  starting: "Starting: the host is launching the agent process or resuming the session on it.",
  running: "Running: the agent is working on your message. Esc or Stop cancels the turn.",
  error: "Error: the agent could not start or resume. The details are under the header.",
};
