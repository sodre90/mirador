# Mirador

**See what your coding agent means.**

<a href="https://getmirador.app/try/"><img src="docs/try-it-live.svg" width="880" alt="Try Mirador in your browser: a live interactive demo, nothing to install. Open the playground"></a>

Mirador runs your coding agents (Claude Code, opencode, pi, Codex, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness) and gives them a **canvas** beside the conversation. On the canvas they draw what they mean, ask you with pictures, walk you through code, and hand you code reviews you can walk through. It runs on your own computer, with your own agent settings.

[![The trailer: no more walls of text, your agent draws now. A chat transcript crossed out beside a checkout sequence diagram on the canvas](docs/screenshots/trailer.jpg)](https://youtu.be/WXC6VZq3JaQ)

▶ [Watch the trailer](https://youtu.be/WXC6VZq3JaQ) (1:46) · [Try it live](https://getmirador.app/try/) · [Website](https://getmirador.app/)

```bash
curl -fsSL https://github.com/getmirador/mirador/releases/latest/download/install.sh | sh
```

That installs the desktop app on a Mac with Apple Silicon, or on Linux (x64 or arm64), and starts it. On Windows (x64, experimental), `irm https://github.com/getmirador/mirador/releases/latest/download/install.ps1 | iex` in PowerShell does the same. It runs the Claude Code, opencode, pi, Codex, Copilot, Antigravity, Mistral Vibe or DeepSeek Harness you already have. [More ways to get it](#get-it).

*A mirador is a lookout: the place you climb to see the whole landscape at once.*

## Why Mirador exists

Coding agents changed the pace of our work. In a few minutes an agent reads a codebase, changes ten files and explains what it did in a long stream of text. Writing code is no longer the slow part. **We are**: reading what the agent did, understanding it and reviewing it fast enough to stay in control.

And we do that reading in a terminal. A terminal is a wall of text scrolling by: tool calls, diffs and explanations, all in one font, all at the speed the agent types. But people understand pictures far faster than text. A sequence diagram explains a request path at a glance, where the same in prose takes a page. A mockup settles a layout question in a second, where three paragraphs describing the options don't.

Mirador was born from that gap. It keeps everything that makes a coding agent powerful (the real Claude Code, opencode, pi, Codex, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness, with your own settings, hooks, extensions and MCP servers) and gives the agent a canvas next to the conversation:

- **It shows you** what it means: architecture, flows, data, mockups, charts, even 3D scenes, instead of describing them.
- **It asks you** with pictures: two to eight options, each with a preview, and you click one.
- **It walks you through code**: how something works, or what it just changed, as a tour of the code in the order it runs, with the changed lines marked.
- **It hands you a review** to walk through: the change as a guided tour of the code in the order it runs, with findings pinned to the lines they are about, ready to post to the pull request.

Understanding gets faster. Reviewing gets far, far faster. And you stay the one who decides.

**Mirador is a tool for developers, built by a developer**, to make our lives easier in the AI era: the agents are fast, and this is how we keep up with them.

## The four ideas

### Show: the agent draws what it means

![The agent draws a checkout sequence diagram on the canvas beside the conversation; the user clicks Point and ask on a bottleneck card and asks to move email to a queue, and the diagram updates live](docs/gifs/show-and-point.gif)

The agent renders a page on the canvas: a diagram, a mockup, a chart, a comparison, a 3D scene. Pages are self-contained HTML in a sandbox, with Mermaid, D3 and three.js built in and working offline. Click **Point and ask** on anything the agent drew to ask about it or have it changed in place. If a page throws a script error, the agent is told and fixes it. Every page stays in the conversation's canvas history.

### Ask: questions you answer with a click

![The agent asks how car mode should look on a phone with three visual iPhone mockups; the user compares them, picks one and clicks Submit](docs/gifs/ask.gif)

Instead of a numbered list of options in text, the agent asks on the canvas: a question, an optional page explaining it, and up to eight options with a preview each. You click one, or type your own answer under *Something else…*, and add a note if you like. Several questions come at once, a page each, with a review before you send. The answer goes back to the agent, either as the tool's result or as your next message.

### Tour: the agent walks you through code

![The agent publishes a guided code tour of its fix; the user steps through the Flow in execution order with changed lines marked, then opens the Files tab](docs/gifs/tour.gif)

Instead of a long summary in text, the agent walks you through the code on the canvas: how something works, or what it just changed. A tour is a short summary and steps in the order the code runs, each with its lines. When it shows a change, the changed lines are marked and a *Files* tab holds the diff. Ask the agent about any lines, or open them in your editor (IntelliJ IDEA, VS Code, Cursor, Zed, Sublime Text, or a command of your own).

### Review: a guided tour of the change

![A full-screen code review: overview, guided Flow tour, Findings tab with a blocker pinned to its line, and asking a question that updates the blocker in place](docs/gifs/review.gif)

The agent publishes its code review as a page you work through, not a wall of comments:

- **Overview**: the verdict, the summary and the findings by severity.
- **Flow**: a tour of the change in the order the code runs, one step at a time, with the lines marked.
- **Files**: every diff, with syntax colours.
- **Findings**: pinned to their lines. Each shows its severity and whether the agent confirmed it or only suspects it.

Keep or drop each finding, reword it, ask the agent about any lines, and open them in your editor. When you ask about a finding, the agent updates only what changed in place. Then post the findings you kept to the GitHub pull request — as a pending review, or submitted directly as a comment, approval or request for changes.

### Beyond the canvas

Mirador also brings [sandboxes](#sandboxes-experimental) (run agents freely inside a light VM while your keys stay outside), [rooms](#rooms-experimental) (work with teammates and agents together, peer to peer), [voice](#voice) (hands-free dictation and spoken replies, locally on Apple Silicon or via your own servers), [side chats](#conversations-and-agents) (`/btw`), [worktrees per conversation](#sidebar-and-workspaces), and a [plugin gallery](#plugins).

## Get it

Mirador runs on **macOS** (Apple Silicon), **Linux** (x64 and arm64) and **Windows** (x64, experimental), and in any browser on your network. Android and iOS apps are coming.

### The desktop app

```bash
curl -fsSL https://github.com/getmirador/mirador/releases/latest/download/install.sh | sh
```

The script downloads the latest release for your computer, installs it and starts it. Run it again to update.

- **macOS** (Apple Silicon): the app goes where it already is, else in `~/Applications`, which needs no admin rights. Quit a Mirador running from there first.
- **Linux** (x64 or arm64): the app needs glibc 2.36 or newer (Ubuntu 24.04, Debian 12, Fedora 37 or later), and the script says so on an older system. The libraries the app needs (GTK 3, WebKitGTK 4.1, Ayatana AppIndicator and librsvg) are installed first, with `sudo apt-get` or `sudo dnf`; on other distributions the script names them. The app goes in `~/.local/share/com.sodre90.mirador`, with an entry in your applications menu.

**Windows** (x64, experimental), in PowerShell:

```powershell
irm https://github.com/getmirador/mirador/releases/latest/download/install.ps1 | iex
```

The app goes in `%LOCALAPPDATA%\com.sodre90.mirador`, and starts. To run the script again, quit Mirador from its tray icon first, with *Run host in the background* off.

The app carries Mirador and the Bun it runs on, so it doesn't require Bun or a checkout. It runs the agents you have installed: Claude Code (`curl -fsSL https://claude.ai/install.sh | bash`, or `irm https://claude.ai/install.ps1 | iex` on Windows), opencode, pi (`npm install -g @earendil-works/pi-coding-agent`, on Node 22.19 or later), Codex (`npm install -g @openai/codex`), Copilot (`npm install -g @github/copilot`), Antigravity (its CLI, `agy`), Mistral Vibe (`uv tool install --python 3.12 mistral-vibe`) and DeepSeek Harness (`npm install -g @deepseek-ai/dsh@latest`, on Node 24 or later). The script tells you when none of them is there.

### Your first minute

1. **Pick a profile:** Mirador detects the agents you already have and starts with a default profile — add more under *Profiles…* for work gateways, local models or separate accounts.
2. **Add a workspace:** click *Add workspace* (`⌥⇧T`), pick a project folder and start a conversation (`⌥T`).
3. **Try the canvas:** ask *"draw how auth works here"*, *"give me 3 options for this layout"* or *"review this branch"*, then click **Point and ask** on anything it draws.

**With Homebrew**, on macOS or Linux:

```bash
brew install --cask getmirador/tap/mirador
```

The app updates itself, so `brew upgrade` leaves it alone. On Linux, Homebrew doesn't install the libraries the app needs; it prints the `apt` and `dnf` commands for them. `brew uninstall --cask mirador` quits the app and removes it (on Linux, turn off *Run host in the background* first), and `--zap` also removes its window's data. Your conversations in `~/.mirador` stay.

**By hand**, from the [releases](https://github.com/getmirador/mirador/releases):

**macOS**: `Mirador-macos-arm64.zip`. The app is signed with a Developer ID and notarized by Apple:

```bash
ditto -x -k Mirador-macos-arm64.zip ~/Applications
open ~/Applications/Mirador.app
```

**Linux**: `Mirador-linux-x64-Setup.tar.gz` or `Mirador-linux-arm64-Setup.tar.gz` (`uname -m` says which). It needs glibc 2.36 or newer (Ubuntu 24.04, Debian 12, Fedora 37 or later), GTK 3, WebKitGTK 4.1, the Ayatana AppIndicator library and librsvg ([details](desktop/README.md#install-on-linux)):

```bash
sudo apt install libgtk-3-0 libwebkit2gtk-4.1-0 libayatana-appindicator3-1 librsvg2-2   # Debian, Ubuntu
sudo dnf install gtk3 webkit2gtk4.1 libayatana-appindicator-gtk3 librsvg2              # Fedora
mkdir mirador-setup && tar -xzf Mirador-linux-*-Setup.tar.gz -C mirador-setup && mirador-setup/installer
```

The installer starts Mirador, and puts it in your applications menu.

**Windows**: `Mirador-windows-x64-Setup.zip`. Extract it and run `Mirador-Setup.exe`. The app is not signed yet, so SmartScreen warns when the installer first runs: *More info*, then *Run anyway*. The installer installs without a click, then waits at "Installation complete" for *Close*, and starts Mirador.

**Signing in**: Mirador runs the `claude` on your PATH (or in `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`; on Windows in `%USERPROFILE%\.local\bin`), or the program set in *Settings › Host*, so it uses the sign-in and version you already have. Without a sign-in, a conversation offers *Log in*, which opens that Claude Code's own sign-in in a terminal tab. For opencode, install [opencode](https://opencode.ai) and Mirador finds it on `PATH` (or in `/opt/homebrew/bin`, `/usr/local/bin` or `~/.opencode/bin`); *Log in* runs `opencode auth login` in a terminal tab. For pi, install it (`npm install -g @earendil-works/pi-coding-agent`) and Mirador finds it on your `PATH`; *Log in* opens pi itself in a terminal tab, where `/login` signs in. For Codex, install it (`npm install -g @openai/codex`) and Mirador finds it on your `PATH` or in `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`; *Log in* runs Codex's own sign-in in a terminal tab: the browser sign-in when the page is on the host's own machine, a code to enter at OpenAI's site from anywhere else. For Copilot, install it (`npm install -g @github/copilot`) and Mirador finds it on `PATH` or in `/opt/homebrew/bin`, `/usr/local/bin` or `~/.local/bin` (skipping VS Code's shim); *Log in* runs `copilot login` in a terminal tab. For Antigravity, install `agy` and Mirador finds it on `PATH` or in `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`; *Log in* opens `agy` in a terminal tab. For Mistral Vibe, install it (`uv tool install --python 3.12 mistral-vibe`) and Mirador finds its `vibe-acp` on `PATH` or in `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`, or runs the one a profile names in `VIBE_ACP_PATH`; *Log in* runs `vibe-acp --setup` in a terminal tab. For DeepSeek Harness, install it (`npm install -g @deepseek-ai/dsh@latest`, on Node 24 or later) and Mirador finds `dsh` on `PATH` or in `/opt/homebrew/bin`, `/usr/local/bin` or `~/.local/bin`; *Log in* opens `dsh web` in a terminal tab on the host machine (its browser sign-in is localhost-only), or set `DEEPSEEK_API_KEY` in the profile's environment.

### From source

```bash
bun install
bun start
```

Open the `http://127.0.0.1:4600/auth?code=…` link the host prints in a browser on this computer; it signs that browser in with a cookie, works once, and expires after 10 minutes. `bin/mirador sign-in` makes a new link for the next browser here. Sign-in links work only on the computer Mirador runs on: other devices join with an invite from *Settings → Devices*. Ctrl+C stops the host, and the agents with it.

### On Windows

Windows support is new and experimental: expect rough edges, and please report what breaks in an [issue](https://github.com/getmirador/mirador/issues).

- **Shells**: as Claude Code does, Mirador runs `!` commands, the status line, the pre-launch command and the sign-in tab in Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, else where Git is installed), or in PowerShell when there is no Git Bash. Terminal tabs open PowerShell: PowerShell 7 when it is installed, else Windows PowerShell.
- **The `mirador` command**: PowerShell and cmd run `bin\mirador.cmd`, and Git Bash runs the `bin/mirador` script beside it; to run `mirador` from a checkout, put its `bin` folder on your PATH. `mirador.cmd` goes through cmd, which reads `&`, `%…%` and `"` in its arguments as its own, so a PowerShell script the agent runs pipes such text in instead, as UTF-8 for accents and symbols:

  ```powershell
  $OutputEncoding = [Text.UTF8Encoding]::new($false)
  'Build done: 3 warnings & 1 "flaky" test' | mirador message
  ```

  In Git Bash, any text arrives as typed.
- **The data folder**, `%USERPROFILE%\.mirador`, is kept to your account, SYSTEM and Administrators at every host start, as `chmod 700` keeps it to you on macOS and Linux. Access someone gave the folder itself stays, and the host warns about it when it starts.
- **Before you uninstall**, turn off *Run host in the background* and *Open at login*: uninstalling doesn't remove them yet.

## Everything Mirador does

- **Canvas & review:** [The canvas](#the-canvas) · [Questions](#questions) · [Edit approvals](#edit-approvals) · [Code tours](#code-tours) · [Code review](#code-review)
- **Conversations & tools:** [Conversations and agents](#conversations-and-agents) · [The message box](#the-message-box) · [Voice](#voice) · [The transcript](#the-transcript) · [Sidebar and workspaces](#sidebar-and-workspaces) · [Layout](#layout) · [Find and search](#find-and-search) · [Terminals](#terminals) · [Jobs and scripts](#jobs-left-running-and-messages-from-scripts)
- **Collaboration & safety:** [Notifications and waiting for you](#notifications-and-waiting-for-you) · [Devices, other machines and the network](#devices-other-machines-and-the-network) · [Rooms (experimental)](#rooms-experimental) · [Sandboxes (experimental)](#sandboxes-experimental) · [Security](#security)
- **Setup & reference:** [Plugins](#plugins) · [Settings](#settings) · [Keyboard](#keyboard) · [The desktop app](#the-desktop-app-1) · [Moving your settings](#moving-your-settings) · [Command line and environment](#command-line-and-environment) · [Working on Mirador in Mirador](#working-on-mirador-in-mirador)

### The canvas

![Approving an agent edit right on the canvas with its diff, then inspecting the uncommitted changes and inline diff in Changes](docs/gifs/changes.gif)

- **`show`**: the agent renders a page next to the conversation: diagrams, mockups, charts, comparisons, 3D scenes.
- **Libraries built in**: three.js (with OrbitControls), D3 v7 and Mermaid load from Mirador itself, so pages work offline.
- **Errors come back**: the agent hears either "rendered without script errors" or the list of what went wrong, script errors and Mermaid diagrams that can't be drawn alike, and can fix its page. A question whose pages have errors stays open for you to answer, and one the agent asks again with its pages fixed takes its place.
- **Pages follow the theme**: a page is light when Mirador is light and dark when it is dark, from its first paint, and changes with the theme without reloading. Agents are told to colour their pages with `light-dark()`.
- **Changes**: *Changes* in the canvas bar lists the files this turn changed, this conversation changed, or the workspace's uncommitted work (*This turn*, *This session* or *Uncommitted*), and marks the ones the agent's edit tools changed. Files outside the project the agent edited are listed apart. *All files* shows every file of the project in its folders with the changed ones marked, and only the folders holding a change start open; *Tree* shows just the changed files in their folders, and *List* each with its whole path. A folder holding just one folder shares its row with it, and a click folds a folder to its count and line totals; *Fold all* folds them all. An unchanged file opens in your editor (*Settings → Files and links → Editor*: IntelliJ IDEA, VS Code, Cursor, Zed, Sublime Text or a custom command). Click a file for its line changes right under its row, Unified or Split, and open it in your editor at its first change. The list shows at once when you come back to it, and refreshes as the agent works.
  - *This session* lists every file the agent's edit tools changed in this conversation, even where a later turn changed it back, and the files written while its commands ran, build output included, and the files of the commits they made.
  - In a folder that is not a git repository, *This turn* lists the files written since the turn began, a script's included, along with the agent's edits. Mirador checks up to 50,000 files there, and says when a folder holds more.
  - Changes leaves out the folders beads, Dolt and IntelliJ IDEA keep their own state in.
  - *Commit…* in a git repository commits files from there, with a message you write. This conversation's uncommitted changes start ticked, except a file another conversation may have written; the folder's other uncommitted changes, such as your own or a file one of the agent's commands deleted, are listed apart, unticked. The ticked files are committed whole, as they are now, on the branch that is checked out, and the commit is yours: your git identity, signing and hooks apply. What you staged yourself for other files stays staged. When git refuses, say because a hook failed, the dialog shows what git said.
- **The canvas bar** holds what the canvas can show as tabs on its left: what the agent showed, *Changes*, the checklist, plugins' workspace tabs, and open apps. The tab in front is raised, and the first one brings the agent's page back from any other. Its *‹* and *›* step to the older and newer page. What is done with the shown item is in the bar's *⋯* menu: find, export (for pages), a window of its own (for plugin items such as reviews, tours and checklists), and clear. In a narrow pane the arrows, *Point and ask*, and the tabs fold into that menu too.
- **Export** (in the canvas bar's *⋯* menu): copy the page as an image, without its blank sides, or save the image to the project; copy it as HTML, download it (in a browser) or save it to the project; or ask the agent to write it as Markdown, in the chat or as a file in the project.
- **As you left it**: coming back to a conversation brings its canvas back as it was, with *Changes* still open or the page still shown.
- **History**: everything shown or asked is kept per conversation, across reloads and restarts. The tab of what the agent showed opens the history, newest first, with each question's outcome. *‹* and *›* on the bar step through it, and *Clear the canvas* in the *⋯* menu empties the canvas without deleting anything.
- **Hide, show and full screen**: the canvas keeps receiving pages while hidden.
- **Claude Code, pi, Codex, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness use the canvas** (*Settings → Canvas*): *As needed*, or *Often* (the default), which adds guidance to Claude Code's, pi's, Codex's and Antigravity's system prompts, to Copilot's and DeepSeek Harness's canvas instructions and to those Mistral Vibe gets with the first message of each session, such as ending a larger coding task with a tour of what changed. The canvas tools are always loaded, so Claude Code's tool search never hides them. opencode follows the canvas's own instructions, without this guidance.

### Questions

- **`ask`**: a question with 2 to 8 options, each with a description and an optional HTML preview, plus an optional page explaining the question. The option the agent recommends is tagged *Recommended*, or several of them where you can tick several.
- **Several questions at once**: up to ten in one call, each with its own options. You answer them page by page, can change any answer on a review page, and send them together. Agents are told to ask this way rather than fold several questions into one.
- **Previews are shown whole**: option columns widen to the widest preview, and a page wider than the canvas is scaled down to fit.
- **Your own answer**: every question the agent asks on the canvas has *Something else…*, which takes a typed answer, over several lines with Shift+Enter; every answer can carry a note. (A question from an MCP server's form has it only where the form asks for a note.) With several questions, the review page before *Submit* also takes one note on all your answers.
- **Context stays**: a page the agent showed just before asking stays above the question.
- **Two ways to answer**, chosen per conversation: *Agent waits for my answer* returns your choice as the tool's result. *My answer is sent as the next message* lets the agent end its turn, and your choice arrives later as your message.
- **Answered or withdrawn** questions leave a short note in place of the question.

### Edit approvals

- **The edit takes the canvas**: when the agent asks to edit or write a file, the change shows on the canvas with the agent's own *Allow*, *Always allow* and *Reject*. The chat keeps a small card with the `+`/`−` counts and the same buttons.
- **The file's own line numbers**: Claude Code sends only the snippet it replaces, so Mirador finds it in the file, reading only the file the request names, and shows three lines around each change. A snippet it can't find shows as sent, without line numbers.
- **Unified or Split**: a toggle switches between one column and old-beside-new; the browser remembers the choice.
- **One at a time**: several waiting edits show oldest first, with how many more wait. *Clear the canvas* or the history sets them aside, and *N edits waiting* in the canvas bar brings them back. Once answered, the canvas clears with a short note of the answer. Edits don't go into the canvas history.
- **Or in the chat**: switch off *Settings → Canvas → Show edits waiting for approval in the canvas* to keep the diff in the chat card, as it also is while the canvas is hidden.

### Code tours

- **`tour`**: the agent walks you through code without reviewing it: a title, a summary and steps in the order the code runs, each anchored to its lines. It explains how something works, or shows what a task changed.
- **The code as it was shown**: each step's lines are read from the files when the tour is published, from gitignored files and folders outside git too, so later edits don't change the tour.
- **What the task changed**: given a git ref to count from (such as `HEAD` for uncommitted work), the steps mark added and removed lines, and a *Files* tab shows the diff, new files included. Mirador keeps the files the tour was made from in the folder's git repository, under refs of its own, so *Show the rest of the file* works on older tours too, for each repository's newest 100 tours; your branches, history and staging area are untouched.
- **Checked before shown**: wrong anchors send the whole list of problems back to the agent, and nothing is shown.
- **Read it like a review**: the Overview with the summary, the Flow one step at a time, and the Files; ask the agent about any lines or open them in your editor, with the same keys. There is no verdict, findings or posting.
- **When the agent makes one**: with *Often*, Claude Code, pi, Codex, Copilot, Antigravity and DeepSeek Harness end a larger coding task with a tour of what they changed instead of a summary page. With *As needed*, when you ask, or when they explain how code works.

### Code review

- **`review`**: the agent publishes a review of `base...head` in a checkout, like a pull request: a title, a verdict, a summary, a tour of the code flow and findings. The diff comes from git, so the agent never pastes code.
- **Checked before shown**: anchors outside the diff, or unknown conversations, send the whole list of problems back to the agent, and nothing half-wrong is shown.
- **Full screen or beside the chat**: *Plugins… → Code review → Open reviews* sets the default for every browser, and a button switches it. A new review brings a hidden canvas back.
- **Overview**: verdict, `+`/`−` counts, commit range, the summary (Markdown, tables included), the flow as a list and the findings by severity.
- **Flow**: the tour in the order the code runs, one step at a time, with the step's lines marked. ←/→ move between steps.
- **Files**: a filter box, the tour's files first, every diff with syntax colours, and the lines between changes shown 20 at a time or all at once.
- **Findings**: severity (blocker, issue, question, nit) and *✓ confirmed* or *? plausible*. *How it was checked* holds the agent's evidence, which is for you and is never posted.
- **Curate**: keep or drop each finding, reword it, ask the agent about it, or open it in your editor.
- **Ask about any lines**: click line numbers (Shift+click extends), then `a` asks the agent with the code attached and `o` opens your editor at that line. *Ask and update the review* (⌘Enter) has the agent republish when its answer changes anything.
- **Post to GitHub**: kept findings become comments on the pull request through `gh` (GitHub Enterprise too), either left as your pending review to submit on GitHub, or submitted directly from Mirador as a comment, approval or request for changes with an editable summary. Findings outside the pull request's diff stay in the review, marked as such, and GitHub refusals are reported per finding.
  - Posting needs the [GitHub CLI](https://cli.github.com) installed and logged in to the pull request's host: `gh auth login --hostname <host>`. Mirador uses the account gh has active there, so a work GitHub Enterprise and your personal github.com each post as their own account.
  - The Post panel checks this when it first shows. If gh is missing or not logged in, it says what to run and leaves Post off until *Check again* finds gh ready.
  - Reviews of a local branch, and of a pull request with findings only, are shown without gh. Answering the pull request's conversations reads them through gh, so it needs gh too.
- **Updates in place**: when you ask about a finding, the agent changes only what its answer changes: a comment's wording, severity or lines, a finding added or taken out, an answer, the tour, the summary or the verdict. You stay on your tab and finding, your choices stay, and each changed part flashes once. A comment you are editing takes the agent's rewording until you type; after that your draft stays, with the agent's version under it and *Use its wording*.
- **Re-review**: when the code under review changed, the agent publishes the whole review again. That keeps your keep/drop choices and rewordings, and the agent is told which findings you dropped or already posted.
- **Answer the pull request's conversations**: on a re-review the agent can reply to existing review threads, shown as GitHub has them (outdated, resolved). You keep, edit or drop each answer, and choose *Resolve when posted*.
- **Keys**: `1`–`5` tabs, `j`/`k` changes, `n`/`p` findings, `f` files, `a` ask, `o` open in editor.

### Conversations and agents

![Asking a side question with /btw opens a read-only side chat beside the conversation without disturbing the main thread](docs/gifs/side-chat.gif)

- **Side chats (`/btw` or `⌥B`)**: ask a quick question about the conversation in a panel beside it without interrupting the active turn, with the conversation's context carried over and read-only by default (enforced for Claude Code, Codex and Antigravity; advisory for opencode, pi, Copilot, Mistral Vibe and DeepSeek Harness). Quote an answer back into the main chat with one click, or promote it to a conversation of its own.

- **Eight agents over ACP**, in the workspace's folder, with your normal settings (pi, Codex, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness support is new and experimental). With every agent, the canvas tools that only show things in Mirador (`show`, `ask`, `when_done`, and plugins' tools such as `tour` and `checklist`) run without asking:

  | Agent | Config & discovery | Capabilities & notes |
  | --- | --- | --- |
  | **Claude Code** | `~/.claude` (`PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`) | Rewind, steering, sandboxes, custom `statusLine`, enforced read-only side chats; `claude-notifier` muted for Mirador sessions |
  | **opencode** | `~/.config/opencode` (`PATH`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.opencode/bin`) | Undo files, room workspace brought agents; Mirador leaves opencode's own permission defaults untouched |
  | **pi** *(exp.)* | `~/.pi/agent` (`PATH`; via bundled [pi-acp](https://github.com/svkozak/pi-acp)) | Rewind, steering, sandboxes, room workspace brought agents |
  | **Codex** *(exp.)* | `~/.codex` (`PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`; via bundled [codex-acp](https://github.com/agentclientprotocol/codex-acp)) | Rewind, steering, enforced read-only side chats; Plan mode (*Collaboration mode* in the settings popover) asks questions on the canvas |
  | **Copilot** *(exp.)* | `~/.copilot` (`PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`; via `copilot --acp`) | Undo files, Copilot credits in statusline; runs with `--allow-all-mcp-server-instructions` so canvas instructions reach it |
  | **Antigravity** *(exp.)* | `~/.gemini` (`PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`; via `agy acp`) | Undo files, enforced read-only side chats, per-conversation process; canvas instructions injected into its system prompt |
  | **Mistral Vibe** *(exp.)* | `~/.vibe` (`PATH`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`; via `vibe-acp`) | Undo files; canvas instructions sent with the first message of each session, as Vibe passes neither a system prompt nor MCP server instructions to its model; not yet in sandboxes or a room's own workspace |
  | **DeepSeek Harness** *(exp.)* | `~/.dsh` (`PATH`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`; via `dsh --profile acp`, on Node 24 or later) | Undo files, room workspace brought agents, session resume across restarts; canvas instructions reach it over MCP; MCP tools run without permission prompts; `dsh-acp` caps every MCP tool call at 60 s (canvas questions are capped below it; longer `room_run` commands in a room workspace can time out on `dsh`'s side while continuing on the room's machine) |
- **Antigravity on a personal Google account**: Google's [terms](https://antigravity.google/terms) (updated December 2026; see also the [FAQ](https://antigravity.google/docs/faq)) allow running the unmodified `agy` harness through supported interfaces — wrapping it in a third-party UI over ACP, configuring it with MCP servers and supported prompt extensions, and calling it as a tool or subagent from another harness (so plugins such as delegate, race and Spectra Council are allowed). They still forbid sharing or pooling an individual entitlement across users, so keep a personal sign-in out of rooms with other people: violations can suspend Antigravity access (with an appeal path, and without affecting the rest of your Google account). For a room, use a Gemini API key instead; a maintainer of `agy` [notes](https://github.com/google-antigravity/antigravity-cli/issues/1542) that `GEMINI_API_KEY` alone doesn't replace a Google sign-in `agy` already has, and to set `"modelProvider": "gemini"` in `~/.gemini/antigravity-cli/settings.json` (which applies to every `agy` on the computer, moving your own conversations to the key and its billing too). Check Google's current terms yourself.
- **Profiles** (*Profiles…*): an agent plus the environment it starts with, e.g. Claude Code through a work gateway or a local llama.cpp server, or opencode with another config (`OPENCODE_CONFIG=…`, or inline `OPENCODE_CONFIG_CONTENT='{…}'`), or pi with another agent folder (`PI_CODING_AGENT_DIR=…`) or another pi (`PI_ACP_PI_COMMAND=…`), or Codex with another home (`CODEX_HOME=…`) or settings (`CODEX_CONFIG='{…}'`), or Copilot with another home (`COPILOT_HOME=…`) or another Copilot (`COPILOT_PATH=…`), or Antigravity with another `agy` (`AGY_PATH=…`) or an OpenAI-compatible endpoint (`AGY_LLM_GATEWAY_URL=…`, `AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai`), or DeepSeek Harness with another home (`DSH_HOME=…`), another `dsh` (`DSH_PATH=…`), or an API key (`DEEPSEEK_API_KEY=…`).
  - Every conversation runs on a profile. On first start Mirador asks for an agent and a name only, filled in: an installed agent as it is set up on this machine, with an empty environment. *More options* shows the rest. Conversations from before profiles move onto such a profile per agent.
  - A profile's settings sit on tabs. *Launch* has its name, colour, environment, pre-launch command, sandbox sign-in status (with *Remove* for Claude subscriptions signed in for sandboxes), and a *Test* button; *Defaults* what a conversation starts with; and *Plugins* what installed plugins let a profile set and toggles to turn individual plugins off for that profile. The list of profiles and *Save* stay in place while a tab scrolls, and most explanations show on hover.
  - Edits you haven't saved stay while the dialog is open, with a dot on their tab and on their profile in the list, and closing the dialog asks before dropping them.
  - The last profile stays until you create another; the workspaces of a deleted profile move to another one.
  - A profile can take a colour. A dot in it goes before the profile's name on a workspace's chip, in a conversation's header and in the statusline, and its conversations get an edge of it in the sidebar, so a workspace or conversation on the wrong profile stands out.
  - Environment lines are `KEY=value`, `-u KEY` and `# comment`, so the lines of a `claude_env=( … )` alias paste as they are. `KEY=$(command)` runs the command as the agent starts and sets what it prints, so a token can come from a keychain (`$(security find-generic-password -s gateway -w)`) or a vault instead of being stored; when the command fails, the agent doesn't start and you see its output. Agents start with `GIT_OPTIONAL_LOCKS=0`, so a `git status` cut off by a timeout or a cancel leaves no `.git/index.lock` behind; `GIT_OPTIONAL_LOCKS=1` in a profile takes that back.
  - An optional pre-launch command can start a proxy first; if it fails, you see its output.
  - Each profile has defaults for model, mode, effort, YOLO and questions, and for Claude Code whether idle conversations compact and whether to keep the 5-minute prompt cache warm; model, mode and effort show when the agent offers a choice. A conversation takes them when it starts with the profile or moves to it; its own settings popover changes them after that. Each profile runs its own agent process (with Antigravity, rooms and sandboxed workspaces each getting a process per conversation) and log (`logs/<agent>-<name>-<id>.log`). Saving a profile with a changed environment or pre-launch command restarts its agent, and the dialog says so once one of them changed.
  - Profiles, including their tokens, are stored in the SQLite database with owner-only permissions. Secrets are masked on screen.
- **Switch profile mid-conversation** (*Profile* in the conversation's settings popover, opened from the `Profile · Model ▾` button in the header, even after the profile was deleted): the new profile's agent resumes the same session, on the model the new profile names, or on the agent's own where it names none. pi keeps the session's own model when the new profile has it. Switching while the agent works stops the turn, and once the session is back the agent continues where it left off. A profile that keeps sessions elsewhere (another `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME`, `DSH_HOME`, or opencode's `XDG_DATA_HOME`) starts a fresh session instead. A deleted profile's folder is unknown: the session resumes where Mirador finds it in the new profile's store, and starts fresh otherwise. If the agent can't resume the session it kept (for example its folder changed on disk), Mirador starts a fresh session too. pi goes on in the same session even with another `PI_CODING_AGENT_DIR`: pi-acp finds its sessions through a map of its own in `~/.pi/pi-acp`. The menu also offers the other agents' profiles: picking one moves the conversation to that agent, in a fresh session. A fresh session, whether of another agent, of a profile that keeps sessions elsewhere, or after a resume failed, can't continue the earlier one; once the conversation has begun, the next message carries the conversation so far as text (the newest 60,000 characters of messages and tool titles, since the last `/clear`), and the turn a switch stopped goes out again. Moving back is another such move. The conversation can't be taken back or forked to a turn from before the move. Side chats and a room's conversations stay on their agent.
- **Every agent option** in the conversation's settings popover: model, mode, effort and whatever else the agent offers. Lists of more than 20 choices get a search box (opencode has 500+ models).
- **Plugins' profile settings** in the same popover, such as the delegate plugin's *Delegate to* and *Delegate model*: *Profile's* follows what the profile sets, and another choice holds for that conversation only, until it switches profile. A setting such as *Delegate model* lists the models of the profile chosen in the one beside it, with *Agent's default* for that agent's own, and goes back to it when another profile is chosen there. The agent hears of a change with your next message. A conversation a plugin started, such as a delegated task, shows none.
- **YOLO** (off by default): Mirador approves every permission request of that conversation without asking, including requests already waiting. Claude Code's own *Bypass permissions* mode is separate.
- **Continue a session…** (the clock icon in each workspace's heading, shown while the pointer is on the heading) lists the sessions the agent recorded for that folder, including ones started in a terminal, and replays the chosen one into a new conversation (agents without `session/load`, such as DeepSeek Harness, continue project-folder sessions without replaying earlier turns into the timeline). *Continue* keeps the same session; *Fork* copies it.
- **A session still open in a terminal** is flagged (header badge, sidebar dot, a note above the message box), with what it is doing there: working, waiting for you, or idle. Mirador reads this from Claude Code's session registry (`~/.claude/sessions`, or the profile's `CLAUDE_CONFIG_DIR`). The turns you take in the terminal join the conversation once the terminal is idle, and the agent goes on from them.
- **Status**: idle, starting, running or error, with what each means on hover.
- **Stop**: Esc twice in the message box, or the Stop button. *Settings › Conversations*, under *Sending while the agent works*, makes Esc stop right away, or never. When the agent hasn't stopped within a few seconds, the button becomes *Force stop*, which ends the agent's process; other conversations on the same profile go on.
- **Rewind to here** (Claude Code, pi and Codex; Codex only to a message that began a turn, not one that joined a running turn): hover one of your messages. That turn and every turn after it leave the conversation, the agent goes on in a session that holds only what came before, and in a git repository the files go back to how they were when the turn began. The palette offers it too. A turn from before a `/clear`, a move to another agent, or a move to a profile that keeps sessions elsewhere can't be gone back to, as the agent's session since holds none of it, except the conversation's first turn, which starts the agent afresh.
- **Undo files**: puts the workspace's files back to how they were before a turn began, and keeps the conversation; the agent hears about it with your next message. It's on the message for agents that can't rewind (opencode, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness), and in the palette for every agent. Mirador keeps the files of each workspace's newest 100 turns in a bare git store of its own (`~/.mirador/checkpoints/<workspace-id>.git`), so the workspace's git repository, branches, history and staging area are untouched. A submodule that changed stays as it is, and the dialog says so. In a workspace below its repository's top, only that folder's files go back.
- **`/clear`** starts the agent afresh while the transcript stays on screen. It works queued, and across restarts.
- **`/reload`** starts the agent again on the same session, so it picks up settings changed since it started, such as an MCP server you added. Claude Code, pi, Codex and Copilot reopen only that conversation's session. opencode, Antigravity and DeepSeek Harness start their agent process again, and with opencode and DeepSeek Harness a turn running in another conversation on the same profile stops and then continues where it left off. Like `/clear`, it waits for a running turn.
- **Log in again**: when the agent's sign-in expires, *Log in* (or `/login`) opens the agent's own sign-in in a terminal tab, with the conversation's profile.
- **Usage limits**: when Claude's or Antigravity's usage limit is reached, queued messages wait, and Mirador asks the agent to continue about a minute after the limit resets (at most twice in a row). *Continue now* and *Stop waiting* are there too. It survives a host restart.
- **Fork**: *Fork* in the header, *Fork conversation…* in the palette, a right-click on the conversation in the sidebar, or *Fork from here* on an earlier message (Claude Code, pi and Codex) opens a small dialog, and *Fork* (or Enter) there copies the agent session into a new conversation on the same profile, *Fork: …* or the name typed in the dialog, and leaves the original as it was, also while its agent works. Claude Code's fork holds the turns that had finished; pi's also holds the running turn's message, unanswered. The canvas history is copied into the fork as well (up to the chosen turn when forking from an earlier message). Under its title, the fork's header says *Forked from* the original, which it opens; once the original is deleted, its name stays there as plain text. *Start from a summary* (off each time; greyed out where the agent offers no `/compact`) has the fork's agent run `/compact` first, with the *Focus* typed for it where the agent's `/compact` takes instructions, so the fork starts small instead of as large as the original; it costs least right after the original's last turn, while its prompt cache is warm. The fork shows that it is summarizing, and messages sent meanwhile wait for it; *Stop* skips the summary. *Fork* in *Continue a session…* stays a plain fork.
- **Rename**: click the title in the header, double-click it in the sidebar, or *Rename conversation…* in the palette. A name you choose sticks; otherwise the title is your first message until the agent names the session.
- **Delete** with a two-click confirm; deleting while the agent works ends the turn quietly.
- **Nothing is lost**: conversations survive reloads and host restarts, and the agent's session resumes.

### The message box

- **Images**: paste or drag them in; each lands as `[Image #n]` where the caret is, and shows as a chip while it uploads. Deleting the marker drops the image, and a pasted image you never send is deleted from the host.
- **`@` paths**: completes workspace files, folder by folder, as well as absolute and `~` paths, anywhere in the message.
- **`/` commands**: the agent's commands plus Mirador's `/clear`, `/reload`, `/login`, `/btw`, `/later`, `/remind` and enabled plugins' commands. Tab or Enter writes the picked one out so you can add arguments, Enter on a name typed in full runs it unless it asks for arguments, Esc closes the list.
- **Claude Code's panels**: `/plugin`, `/hooks`, `/permissions`, `/memory`, `/status`, `/help` and the other commands Claude Code shows only in its own terminal open a terminal tab running Claude Code with the conversation's profile.
- **Edit a stopped message**: press ↑ after stopping an answer. Enter replaces the message, its answer and the files it changed; Esc keeps them, and your edit goes out as a new message after them.
- **`!` shell commands**: run in the workspace's folder with your login shell. The output shows inline with Run/Stop, and goes to the agent with your next message unless you drop it.
- **Prompt history**: ↑/↓ step through earlier messages, this conversation's first and then the workspace's, images included.
- **Prompt templates** with `{{parameters}}`: *Templates* sends one or inserts it, with a form for the parameters. Or press `⌘J` in the message box: typing narrows the list, Enter puts the template in at the caret with its first value selected, and Tab / Shift+Tab go through its values. Add, edit and delete them in *Settings → Templates*; *Deep PR review*, *Start on a ticket* and *Code tour* come with Mirador, and a template added to Mirador later shows up once on an existing install too.
- **Queue while the agent works**: with Claude Code, pi and Codex each message either joins the running turn (steering: at once, or once the tools it runs finish) or waits until after the turn; Enter and ⌥Enter pick, and Settings can swap them. opencode, Copilot, Antigravity, Mistral Vibe and DeepSeek Harness can't be steered, so their messages wait. Drag queued messages to reorder them, *Edit* one back into the box, or press ↑ in an empty box to pull back the last. The queue lives in the database, so it survives reloads and restarts.
- **Drafts**: text and images are kept per conversation.
- **Resizable**: drag the box's top edge; double-click resets it.
- **Check spelling** underlines misspelled words in the message boxes; right-click one for suggestions. In the macOS and Linux desktop apps it also turns spell checking on or off for the app's other text fields. The Linux desktop app lets you choose its spelling languages from the dictionaries your system has, and with none chosen checks your system's language if it has a dictionary; elsewhere the browser or macOS picks them.
- **macOS keys**: fn+←/→ go to the start and end of the line; spelling autocorrection and inline predictions are off by default and can be switched on.

### Voice

- **Dictate**: the mic button beside the message box, or `⌘⇧Space` anywhere in the window, also while a canvas page has focus. A tap listens until you pause or tap again, a hold until you let go, and Esc cancels. What you said goes in at the caret, or is sent at once with *Send right away*. It works in the desktop app, which asks for the microphone once, in a browser, and in another machine's Mirador in the rail, through that machine's speech recognition.
- **Any language, in English**: the voice model translates what you said into English, keeping code, file names and commands as they are, and *You said:* under the box shows your own words. Naming the language you speak helps on short clips. Turn *Translate into English* off to keep what was heard as it is.
- **Spoken replies**: after a message you dictated, the voice model sums the reply up in one to three sentences and reads them aloud as the turn ends, in the browser you dictated in. With a reply voice set, every reply has a button that reads it, and hearing it again starts at once, in the same words. Replies are read in English or Hungarian, whatever language the agent wrote in.
- **Keep talking**: with it on, once the reply to what you dictated has been read aloud, the microphone opens again with a rising chime, and what you say next is sent right away, with a falling chime once it has heard you, so a conversation goes on without the keyboard. While the agent works, a clock goes tick-tock every 15 seconds, and two low tones tell when the page loses the host. Esc, two minutes of quiet, or saying *stop* or *thanks* ends it, and *repeat that* reads the last reply again, in the same words; said on their own, in English, in Hungarian or translated into English, neither goes to the agent. It says so aloud when a turn ends without a reply, when there is no reply to repeat yet, and once when the agent waits for an approval on the screen. Only the part that sounded like speech goes to speech recognition, and what it makes up from noise, such as "Thanks for watching!", is not sent: the microphone listens on.
- **Questions by voice**: in Keep talking, a question the agent asks on the canvas is read aloud. With an option the agent recommends, that one is read in full first: say *yes* to take it, or *the others* to hear the rest by number. A number ("the second one") or an option's words choose one; anything else goes to the agent as your answer, marked as said aloud, so it can make sense of it or ask again, even for a question the canvas offers no box of your own for. Several questions are asked one at a time and sent together.
- **Words Mirador takes itself**: *stop* (or *that's all*, *thanks*) ends the conversation, *repeat that* says the last thing again, and *help* says what you can say. While the microphone listens, the line under the message box shows them too. "Hmm", "um" or "well" on their own aren't sent: the microphone listens on while you think.
- **Voice on this Mac** (Apple silicon, macOS 14 or later): *Settings → Voice* sets up a speech engine in `~/.mirador/voice`, and nothing you say leaves the Mac. Whisper large-v3 turbo hears you; a Gemma 4 voice model translates and sums up, from those that fit in half the Mac's memory (E4B, 12B or 26B-A4B); Kokoro reads English replies, and OmniVoice Hungarian ones, under a licence that allows only non-commercial use. A model loads when first needed, in 5 to 15 seconds, and unloads after 30 minutes unused. *Models on this Mac* lists what is on disk, and removes what you no longer use.
- **Servers of your own**: each part can be an OpenAI-style server instead: speech recognition (`/audio/transcriptions`), the voice model (`/chat/completions`) and the reply voice (`/audio/speech`, with one of its voices). The voice model can also call a profile's Anthropic or OpenAI API with its keys, without starting its agent. On Linux and Windows, voice uses these.

### The transcript

- **Grouped by author**, with avatars and times. Point at a line for its time, or switch on *Show timestamps* for every line.
- **Markdown** with tables, links that open in a new tab, and code blocks with a *Copy* button.
- **File links**: a file path the agent writes in backticks, and each file in a tool card, opens the file with the system's default program, on the machine Mirador runs on, if it is in the workspace or the agent changed it. A script opens as text, in the system's text editor or a program named in *Settings → Files and links → File links*, since the program for its type could run it. A program, or a link that leads to one, opens nothing. On another computer or a phone, the file shows on the canvas there instead: text and code, Markdown, images, HTML in a sealed frame, and PDFs (text in fonts a PDF does not embed may look different), each with a *Download*; any other file, and a program, is only a download.
- **Thinking** (folded), the agent's **plan** as a checklist, mode changes, turn ends and errors.
- **What a longer turn did**: a turn that ended by itself after two minutes or more leaves a line under its reply, such as *Took 18 min · 9 files edited*: how long the turn took, waits for you included, and how many files its edit tools changed, its subagents' included. Files a command changed are not counted; *Changes → This turn* lists those too.
- **Permission requests** show the tool and its command, with the agent's own allow and reject options, and the outcome afterwards. Edits show on the canvas (see [Edit approvals](#edit-approvals)).
- **Tool calls** with diffs for edits, raw input and output a click away, and readable MCP tool names.
- **Shell commands** look like a terminal. *Settings → Transcript → Shell commands* picks how much shows: the command with its output a click away, the command with its output open when it failed, one line, or the command and its output.
- **Subagents** nest under their Agent card, which shows the prompt each got. While they work, a count shows in the header and a strip above the message box says what each is doing ("now: Read", elapsed time), with its model and tokens; a click opens its latest work.
- **Images** show inline, also in replayed sessions and the agent's replies; click for full size.
- **Long conversations** load the newest 200 entries and the earlier ones as you scroll up. Switching between recent conversations is instant and keeps your scroll position, and resizing panes keeps your place.
- **Statusline**: git branch, model, context used (tokens and share of the window), your plan's 5-hour and weekly usage and when each starts over (each meter turns amber past 75% and red past 90%), Copilot credits, cost and profile. Or, in an unsandboxed Claude Code conversation, run your own Claude Code `statusLine` command, exactly as Claude Code would; the other agents and sandboxed Claude Code conversations keep the built-in one. A Claude Code conversation also shows how long its prompt cache still lasts (*cache 42m*, or *kept warm* when keep-alives are enabled), counted from its last request to the model by the lifetime Claude Code's session file records for it, 5 minutes or 1 hour; *cache cold* says the next message reads the whole conversation at full price again. It shows beside your own statusline's output too.

### Sidebar and workspaces

- **Workspaces** are project folders (*Add workspace*, Tab completes paths), each a card with new conversations on top. Its heading holds *+* for a new conversation and the profile chip; while the pointer is on the heading, or the keyboard on one of its buttons, it also shows icons for *Continue a session…*, *Where conversations work…*, *Sandbox…* and *Remove workspace* (a trash, which asks again before it removes); a touch screen shows them all the time. A path that isn't there yet, in a folder that is, makes a new folder; when its name begins an existing folder's, which Enter would take, ⇧Enter or *+ New folder* makes it. ⇧Enter always adds the path as typed. The chip under the name chooses the profile for new conversations, and each workspace remembers it. With more than one profile, adding a workspace asks which one its conversations start on, with none picked, so pressing Enter twice can't skip the choice. Removing a workspace never touches its files.
- **A worktree per conversation**: *Where conversations work…*, the branch icon in the card's heading, chooses where a workspace's new conversations work. In *the project folder* they share its files, as before. With *a worktree of their own*, each gets a git worktree in Mirador's data folder (`~/.mirador/worktrees/<project>-<workspace-id>/<id>`) on a new branch, `mirador/<id>`, so conversations working at once don't change each other's files; the agent, its `!` commands, terminals, Changes and undo all work there, and the sidebar marks the conversation with the branch icon. A worktree holds only what git tracks, so the workspace's *setup command* runs in each new one before its agent starts, as a command card in the conversation, with `$MIRADOR_WORKSPACE` naming the project folder: install dependencies there, and copy what git ignores, such as `.env`. Its output goes to the agent only when it fails. The same dialog starts one conversation in the other place without changing the choice. Forks, and conversations a plugin starts, work in their caller's worktree. *Merge n commits into ‹branch›…* in Changes brings a worktree's commits onto the branch the project folder has checked out, rebased onto it first when it moved on: as they are, or squashed into one commit with a message of yours, starting with what the workspace chose last. When the rebase conflicts nothing changes, and *Ask the agent to resolve them* sends the agent the conflicted files. Once merged, it offers to remove the worktree and its branch; the conversation stays, and gets a new worktree when you go on with it. Deleting the last conversation in a worktree deletes the worktree, after asking when it holds uncommitted files, and its branch unless the branch has commits of its own. Removing a workspace asks first when its worktrees hold uncommitted files, and removes them with it if you agree; the project folder and the commits made in the worktrees stay. A worktree needs a git repository with a commit.
- **Drag to reorder** workspaces (by their heading), groups (by theirs) and conversations (within their workspace). The workspaces and groups in a group, or in none, share one order, so a workspace can sit between two groups or below them. New workspaces, groups and conversations go first. Every window and reload keeps the order.
- **Order conversations automatically**: ↕ at the top of the sidebar lists each workspace's conversations by last activity, your last message, the agent's last reply, date created or title, either way round, or in your custom order, the only one you can drag in. Every window keeps the choice.
- **Favourites**: the star next to a conversation's title, or its right-click menu, keeps it at the top of its workspace whatever the order.
- **Older**: a conversation nobody wrote in and no agent answered for a week (or for as long as *Settings › Conversations* says, from a day to a month, or never) folds under *Older · n* at the foot of its workspace, where a click shows it again; writing in it brings it back into the list. Favourites, conversations waiting for you, ones with a reminder, ones still at work or waiting for a job, ones whose agent's background task still runs, and ones open in a terminal stay in the list, and a task listed under a conversation stays with it. The keys that step through conversations pass the folded ones. The trash on the *Older* line, while the pointer is on it, lists what the fold holds and deletes them once you confirm, asking in the same place when their worktrees hold uncommitted files. Each browser folds by its own clock, and nothing is stored.
- **More**: a workspace lists its 8 most recently active conversations (or 5, 12 or all of them, as *Settings › Conversations* says) and folds the rest under *More · n*, below the list, where a click shows them; writing in one brings it back. Favourites, conversations waiting for you, ones with a reminder, ones still at work or waiting for a job, ones whose agent's background task still runs, and ones open in a terminal always stay in the list and take its places first, and a task listed under a conversation goes with it. More has no trash of its own, and the keys that step through conversations pass what it holds.
- **Groups**: ⊞ next to + adds a group, e.g. per client, named in place; ⊞ on a group's heading adds one inside it, e.g. per project, as deep as you like. Drag a workspace or group by its heading into a group, out of it or within it: dropped on the top edge of a group's heading it lands above the group, and lower on the heading last in it, folded or not. What a group holds is indented a little, and its heading counts every workspace under it. Hover a group's heading to rename or delete the group; what it held stays where it was. A group folds to its heading, which then counts what waits in it, in the groups inside it too; opening a conversation in a folded group unfolds it and every group around it. The palette has *New group…*, and moves a workspace or group into a group or out of its own, to just below it. Every window keeps the groups; folding is per browser.
- **Icons**: a workspace shows its project's own icon in place of its initials when its folder holds one: `.mirador/icon.svg` or `.png`, `.idea/icon.svg` or `.png` as in IntelliJ IDEA, or a web project's `favicon.svg`, `.ico` or `.png` in the root, `public/` or `static/`, or Next.js `app/icon` in any of these formats, the first that it can show. In a dark theme an `icon_dark` beside `icon` takes its place. It shows PNG and ICO up to 256 KB and 2048 pixels across, and SVG up to 256 KB drawn with plain shapes, at most 64 KB of it besides their outlines. An SVG's filters, such as a shadow, are left out, and one with embedded images or scripts is passed over, as it could freeze the page. The host's log says why an icon was passed over. A changed icon shows after a reload.
- **Colours**: eight pastels, picked from the workspace's initials or icon or the palette, drawn as a tinted card, a heading or an edge stripe.
- **Waiting marks**: *Needs you*, *Done* and *Failed* (see [Notifications](#notifications-and-waiting-for-you)). When waiting conversations are scrolled out of view, a chip at the sidebar's top or bottom edge says so; a click shows the nearest.
- **Devices connected**: a line at the bottom says how many devices are connected; it can be switched off.
- **Resizable**, remembering its width; double-click restores it.

### Layout

- **Three panes**: conversation, canvas and terminals, in six arrangements. Drag a pane's grip onto another to swap them, or pick *Swap* in the palette.
- **Per conversation**: each conversation remembers its arrangement, split sizes, hidden panes and full screen. *Settings → Layout* sets the default for new ones; the palette resets it.
- **Full screen** any pane (button, or double-click its bar); Esc comes back.
- **Show or hide** the canvas and terminals from the header or the palette, the canvas with ⌘\ and the terminals with `` ⌃` ``.
- **Text size** across the app, from 50% to 200%: *Settings → Appearance*, or ⌘+ and ⌘− (⌘0 resets). The canvas can have a size of its own: *Canvas text size* in the same place, or ⌘+ and ⌘− with a canvas page or question focused (⌘0 there makes it follow the app's again; when it already does, ⌘0 resets the app's as anywhere else).

### Find and search

- **⌘F** finds in the open conversation, including entries not loaded yet and folded cards, which it unfolds. It shows the match count; Enter goes to the older match and Shift+Enter to the newer. *Aa* matches case.
- **⌘⇧F** searches every conversation in every workspace, newest first, with snippets. Opening a result jumps to it with the find bar on it.

### Terminals

![Two terminals side by side under the conversation: git log on the left, git diff --stat on the right](docs/screenshots/terminals.png)

- **Each conversation's own shells**, in the workspace's folder, in tabs, each with up to four splits side by side (*Split right*) or stacked (*Split down*); drag a divider to resize. They keep running while another conversation is shown, while hidden and across reloads, every window shows the same ones, and they close when the conversation is deleted. Each tab keeps where it was scrolled to.
- **Back after a restart**: a conversation's tabs and splits come back with what their shells printed, and a new shell under that output.
- **In the sandbox**: a sandboxed conversation's shells run in its sandbox's VM, as its agents do: the same user, folders and network. They never run on this computer: where the sandbox can't start, the terminal says why, and they close once the conversation moves out or its VM stops. The VM keeps running while one of them is open. A conversation in a worktree keeps its shells on this computer. In a sandbox that runs on krun no shell opens yet.
- **From the keyboard and the palette**: `` ⌃` `` shows or hides them and ⌘⇧↓ focuses them; the palette also opens a tab, splits, and fills the window with the terminal. ⌘+ and ⌘− change their font size (11 to 24 px).
- **macOS keys**, the ones cmux and iTerm2 share: `⌘D` splits right and `⌘⇧D` down, `⌥⌘←→↑↓` move between splits, `⌘[`/`⌘]` go to the previous or next split, `⌘T` opens a tab, `⌘⇧[`/`⌘⇧]`, `⌘1…⌘9` and `⌃1…⌃9` switch tabs, and `⌘⇧↩` zooms the focused split (*Show all* brings the others back). In Chrome, `⌘T`, `⌘W`, `⌘⇧[`/`⌘⇧]` and `⌥⌘←→` stay Chrome's.
- **Closing**: `⌘W` closes the focused shell, and a middle click closes a tab. Either asks first while a command runs: Enter ends it, and so does `⌘W` again when `⌘W` asked; Esc keeps it.
- **Line editing** as in a macOS terminal: `⌘←`, `⌘→`, `⌘⌫`, `⌥←`, `⌥→`, and `⌘K` clears for good.
- **Find** with `⌘F` (`Ctrl+Shift+F` on Linux and Windows, where `Ctrl+F` stays the shell's) searches the focused split's scrollback. Every match is highlighted. Enter goes to the match further up, Shift+Enter further down. Match case, whole word and regular expression are toggles, as in VS Code. Esc, or `⌘W` in the desktop app, closes it and puts the cursor back in the shell.
- **Copy on select** (*Settings → Terminal*), also of a selection dragged past the terminal's edge, which scrolls the terminal as you drag. On Linux and Windows, `Ctrl+Shift+C` and `Ctrl+Shift+V` copy and paste, and `Ctrl+C` stays the interrupt.
- **On a touch screen**, a finger scrolls the output, and a quick swipe keeps it going until a touch stops it. In a full-screen program such as less or vim it scrolls as a wheel does there.
- **Nerd Font aware**, with a dark terminal in both themes.

### Jobs left running and messages from scripts

- **`mirador when-done`**: instead of polling a job it started in the background, the agent runs `mirador when-done --pid <pid> "<message>"` (or `--container <name>` for Docker and Podman, and `--host <user@host>` for a job on another machine, over ssh) and ends its turn, which then neither notifies you nor marks the conversation *Done*. When the job ends, the message arrives as your next message, so the agent carries on; with `--no-resume` only you get notified. Agents can also call the canvas server's `when_done` tool, which does the same; opencode, pi, Codex, Copilot, Antigravity and DeepSeek Harness use that.
  - Mirador checks a process every second, a container every 5 seconds and another machine every 20 seconds. Over ssh it gives up after 30 failed checks in a row, saying the job may still run. A mistyped pid or a missing container is refused at once.
  - Waits are kept in the database, so they go on after a host restart, and a job that ended meanwhile is noticed then.
  - While it waits, the conversation shows the job above the message box, with *Stop waiting*.
  - **Click the job to follow it** in a terminal tab, locally or over ssh: its command line and how long it has run, then its output file (`tail -f`) or the container's logs, until it ends. Clicking again shows the same tab. Ctrl+C closes the tab and leaves the job running.
- **`mirador when-usage`**: an agent that wants to wrap up before its plan's limit runs out runs `mirador when-usage 80 "<message>"` (the percent without a `%`; `--window weekly` for the weekly limit instead of the five-hour one) and carries on. When a reading of its plan reaches that percent, Mirador tells that conversation once, then the alert is gone; arm it again for another. `--deliver next-step|after-turn|interrupt` says how it reaches the agent while it works, `--when-idle wake|next-message` whether it starts a turn when the agent is idle, and `--cancel` removes the alert. Agents can also call the canvas server's `plan_usage_alert` tool. Only Claude Code and Codex report their limits, and not when signed in with an API key or going through a model server. The conversation shows its armed alerts with a Stop button.
- **`mirador message "<text>"`** (or text on stdin) sends text to the agent's conversation as your next message: at once if the agent is idle, else queued. It shows as *From a script*. It finds the conversation by the session id every command the agent runs inherits (`CLAUDE_CODE_SESSION_ID` from Claude Code, `PI_SESSION_ID` from pi, `CODEX_SESSION_ID` from Codex), with the `MIRADOR_URL` and `MIRADOR_SCRIPT_TOKEN` Mirador gives its agents. Commands from opencode, Copilot, Antigravity and DeepSeek Harness carry no session id, so they, and anything else, need `--session <agent session id>`. The script token survives restarts, and unknown sessions or empty messages are refused with the reason.

### Notifications and waiting for you

- **System notifications** for a question, a permission request, a finished turn or an error, unless that conversation is on screen in a focused window. In a browser, switch them on in *Settings → Notifications*; clicking one opens the conversation. The desktop app shows them natively instead, and browser tabs on that computer then stay quiet so nothing arrives twice. Every joined device gets its own.
- **Waiting for you**: the sidebar marks each conversation whose agent waits for you. *Needs you* means a permission request or a question is unanswered. *Done* (or *Failed*) means a turn ended while you looked elsewhere, until you open it. *Settings → Appearance → Waiting for you* picks the look: a pill and a count per workspace, only a dot and a bold title, or the pills plus a list of everything waiting above the workspaces. Every window shows the same marks, and they survive host restarts. The browser tab's title counts the conversations waiting for you, and on macOS so do the desktop app's menu bar icon and its Dock icon's badge. The desktop app also shows a dot, red while a conversation needs you or failed and green while one is done: before the count in the macOS menu bar, and on the tray icon on Linux and Windows. Its menu lists the conversations waiting for you, most urgent first; choosing one opens it.

### Devices, other machines and the network

- **Devices** (*Settings → Devices*): other devices join with an invite (*Invite a device*: valid once, for 15 minutes), a QR code for a phone or a link and a code for a browser or another computer, or they ask to join and are let in by typing the number they show, on any open page or with `mirador approve`. With no page or app of the machine open, its host shows the request through `notify-send` where libnotify is installed, and the notification's *Open Mirador* signs in a browser there. The list shows which devices are connected, with how many pages each has open (or *in the background*, while only its app listens for notifications), and where they connect from, including the Tailscale login. Revoke any of them at once.
- **How other devices reach Mirador** (*Settings → Devices → Connection*): phones with the app, other computers running Mirador, and people in your rooms connect peer to peer; browsers connect at an address. *Change…* picks the address, one way at a time, and the host uses the chosen one from its next start. **A proxy's address** — *Find the address* asks each candidate whether it answers as this Mirador, on its own port and on the canvas port, and offers the ones that do: this machine's name on its tailnet, and the addresses devices have already reached it at. Where Tailscale is installed but nothing answers yet, *Expose Mirador on Tailscale* runs `tailscale serve` for both ports itself. **This network** — Mirador serves HTTPS itself on its own port, with a certificate authority of its own (download `mirador-ca.pem`) or your certificate (`MIRADOR_TLS_CERTIFICATE`, `MIRADOR_TLS_KEY`). Or **No address**, with only peer to peer left.
- **Other machines, side by side**: *Machines…* adds another Mirador computer by address or invite link, opening its view in this window from the rail on the left with a waiting badge, its notifications arriving here, and a colour of its own.
  - **Chains of machines**: machines your machines have joined show dashed in the rail; a click adds one and offers *Ask to join*. Each Mirador has an id of its own, so a machine known at two addresses shows once and this computer never offers itself.
  - **Managing the rail**: right-click a machine you added to open, rename or remove it, or a peer machine to hide it. *Machines…* lists hidden machines to show again and renames any listed machine.
  - **Invited rooms**: the rail holds your own machines alone; a room on someone else's opens beside your sidebar from *Rooms → Invited* under a line naming whose room it is (with *⋯* to leave). If its owner signs your computer out, it stays listed there to rejoin with a new invite or remove.
  - **Certificate pinning**: a joining machine pins the certificate authority named in the invite and refuses any other.

### Rooms (experimental)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/room-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/room.svg">
  <img alt="A room runs on your Mirador: you own it, people join from their own Mirador with an invite, each with a role, and agents answer when tagged, each in a thread of its own" src="docs/diagrams/room.svg">
</picture>

A room is a chat on your Mirador where other people work with your agents on one of your workspaces. Everyone stays in their own Mirador: nobody signs in to yours.

- **Making one**: *New room or join one → New room* in the sidebar, with a name, the workspace the agents work in, and the agents, each from one of your profiles. *Room settings* changes any of it later, on the pages *General*, *People*, *Agents*, *Plugins*, *Permissions*, *Sandbox* and *Usage*.
- **Inviting someone**: *Invite someone* makes an invite for 1, 5, 10 or 25 people, which lets them in *At once* or *After my OK* (the default from 5 seats up), and works for 15 minutes up to 7 days (1 day by default). Send it in any chat; they paste it into their Mirador under *Rooms → Join a room*. Only you let people in, and *Remove* takes someone out.
- **How they connect**: peer to peer, encrypted end to end between the two Miradors, with the broker at p2p.getmirador.app only introducing them; or at this machine's address over HTTPS, with its certificate pinned in the invite.
- **Roles**, each with what the one before has: a *Guest* writes in the room, a *Member* (the default) asks the agents, a *Collaborator* sees the agents' work, and an *Approver* approves their requests, other people's tasks and agents brought into the room's workspace.
- **Agents work only when tagged**: `@Builder` gives an agent a task, which it works on in a thread of its own; a follow-up in the thread, or another agent's tag (8 in a row at most), wakes it too. A task from someone who isn't an approver waits for an OK by default. Everyone reads the agents' answers; only you see *Usage*.
- **Permissions**: a preset for what the agents may do unasked: *Ask for everything*, *Reading the workspace is free, the rest asks* (the default), *Work freely inside the workspace*, or *Never ask, anywhere on this computer*. The room's sandbox has its own *Sandbox* page: see [Sandboxes](#sandboxes-experimental).
- **Bringing an agent**: with *Members may bring agents of their own* on, anyone above a guest can bring up to 3 agents of their own with *Bring an agent…*. It runs on their computer, in their workspace, and its answers come into the room; or, once an approver lets it in, in the room's workspace on your computer (Claude Code, pi and opencode), where each change and command asks first unless the room's sandbox has *Work freely* on (and under *Ask for everything*, reads ask too). An agent can't be brought from a sandboxed workspace.
- **Leaving**: *⋯ → Leave room*. Rooms are kept in Mirador's database, and don't go into the settings file.

### Sandboxes (experimental)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/sandbox-inside-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/sandbox-inside.svg">
  <img alt="On a Mac the agent runs in a light VM of its own, as user 1000, seeing only the workspace through Mirador's guard and the folders you add; it reaches the model, the internet and the canvas only through Mirador's proxies, and your key stays outside" src="docs/diagrams/sandbox-inside.svg">
</picture>

A sandbox keeps an agent apart from the rest of your computer, so it can work freely without asking. A workspace has one under *Sandbox…* in its menu (*Run this workspace's agents in a sandbox*), and a room has its own under *Room settings → Sandbox*.

- **Where it runs**: on a Mac, a light VM of its own, with its own Linux kernel, made with Apple's [container](https://github.com/apple/container) tool (macOS 26 on Apple silicon). On Linux, a light VM of its own too, made with Podman and [krun](https://github.com/containers/crun/blob/main/krun.1.md), where krun is installed and KVM is there; else a Podman or Docker container, which shares the computer's kernel and so keeps the agents in less well, and which Mirador uses only once you allow it.
- **What it sees**: the workspace, the folders you add from your home folder, read only or read and write, and a folder of its own for the agents' settings and sessions; nothing else of your computer. The agents run as an unprivileged user with a new home each time, with 3 GB of memory.
- **Which agents**: Claude Code and pi. A Claude Code profile that signs in with an API key, a `CLAUDE_CODE_OAUTH_TOKEN`, or a Claude subscription (signed in for sandboxes in-app via `claude setup-token`, removable in *Profiles…*) can run there, and so can a pi profile whose model `models.json` sets up with a key. Conversations in worktrees stay on your computer.
- **Your key stays out**: the agents reach their model through Mirador, which adds the profile's key on the way, for that profile's models alone. Inside, the key is a placeholder.
- **Mirador's guard** stands between the agents and the workspace. Git config and hooks are read only, and so is any file a repository's config includes; no new repository and no `HEAD` file can be made. The files agents load settings and MCP servers from, and those that run by themselves (`.claude`, `.mcp.json`, `CLAUDE.md`, `AGENTS.md`, `.husky`, `.githooks`, `.vscode`, `.envrc` and more), are held: a change waits for your *Allow* or *Discard*. While a workspace is sandboxed, and for 7 days after, Mirador's own commits, lands and worktrees there skip the repository's hooks.
- **The network**: the sandbox has no network of its own. Everything goes through Mirador's web proxy, which lets through what you choose, and a change holds at once, in turns under way too. You can also list extra hosts, wildcards, IPs or CIDRs under *Also reach*, inspect connections and refusals in *Network activity*, and allow or refuse unlisted connections live when Mirador holds them for up to 30 seconds to ask you:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/sandbox-network-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/sandbox-network.svg">
  <img alt="What each network choice reaches: Closed, the default, reaches only the model; Internet adds the public internet; Everything adds your LAN, tailnet and this computer's addresses. None reaches SSH, ping, localhost, link-local or cloud metadata" src="docs/diagrams/sandbox-network.svg">
</picture>

- **Working freely**: by default the agents ask for nothing, as the sandbox keeps them in; or choose *Their profile's permission mode still applies* (in a room, *The room's permission preset still applies*).
- **The image**: Mirador's own, Debian with git, built on your computer the first time, or one of yours with glibc, `sh`, `bash` and `git`, per workspace or as *Default base image* in *Settings → Host*. Mirador's own programs (the guard, Bun, Node.js, Claude Code and pi) come in beside it, read only. The first setup takes a few minutes; its steps show in the dialog and in the conversation waiting for it.
- **Setup commands and variables** turn the base image into the one the sandbox runs on, such as `apt-get install -y openjdk-17-jdk` with `JAVA_HOME=…`. The commands run as one script, as root, with the internet, whatever the network choice; the build gets no files from your computer, and Mirador checks that the image still has what the agents need. It is built once, and again when the commands, the variables or the base image change. Variables go into the image, so keep secrets out of them.
- **mirador-sandbox.json** in the workspace's folder, `{"baseImage": "…", "setup": ["…"], "env": {"NAME": "value"}}` with each field optional, sets up the image of the workspace's sandbox and its rooms' in the place of those fields, which *Copy as mirador-sandbox.json* gives as such a file. The dialog shows it read only, with what can't be used in it. Mirador builds each new image it describes only after you say so: *The repository's sandbox setup changed* shows the change in the dialog, the conversation and the room, with *Build* or *Keep the current image*, and until then the sandbox runs on the image it has. An agent's change to the file is held for you like one to CLAUDE.md, and the file is never read through a link.
- **Download caches**: what Gradle, Maven, npm, Bun and pip download in a sandbox (`~/.gradle/caches`, `~/.gradle/wrapper/dists`, `~/.m2/repository`, `~/.npm`, `~/.bun/install/cache` and `~/.cache`) is kept for that sandbox on your computer, in Mirador's data folder, so a build need not download everything again each time the sandbox starts. The rest of the agents' home there is gone with each VM, dotfiles such as `.gitconfig`, `.npmrc` and `~/.gradle/init.d` too. *Keep download caches* under *Folders* in the sandbox's settings, on by default, shows the room they take, with *Clear* to delete them. Turning it off deletes them too, and the sandbox starts without them from its next start on. A build with the network closed works only after it ran once with the internet on. The caches go with their workspace or room.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/sandbox-image-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/sandbox-image.svg">
  <img alt="The base image, then the setup commands, then a check that the agents still run on it, then the VM runs on the image they made" src="docs/diagrams/sandbox-image.svg">
</picture>

**How safe it is.** Six layers keep the agents in, and some things they don't stop:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/sandbox-security-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/diagrams/sandbox-security.svg">
  <img alt="Six layers: a VM of its own, no network of its own, keys stay out, the workspace alone through a guard, agent config held for you, and a VM that stops when what git reads or runs changes. What it doesn't stop: an agent can spend your key, the internet lets files leave, changed files may run later, links can point anywhere, and containers without krun share the kernel" src="docs/diagrams/sandbox-security.svg">
</picture>

- **Good for** letting an agent work without approving each command, on code you'd rather it couldn't reach past, with a key it can use but never read.
- **Not a guarantee**: what the agents change in the workspace may run when you run it, so review it before you run tests, scripts or a commit from your own terminal. With the internet on, anything in the workspace can leave. On Linux without krun, a container shares the host kernel, so a kernel flaw could let the agents out. Kept download caches outlive the VM: what an agent left in one, a changed package for instance, is there for the next build in that sandbox, so clear them or turn *Keep download caches* off where that matters.
- **Not yet**: Codex, opencode, Copilot and Antigravity can't run in it; and where the sandbox runs on krun, a sandboxed conversation's Terminal tab opens no shell.

### Plugins

![Claude Code delegates a codebase sweep to a local model on opencode through the Delegate plugin, tracking the nested task until it finishes and verifying the answer](docs/gifs/delegate.gif)

- **Gallery and Discover**: *Plugins…* in the sidebar shows *Installed* plugins and *Discover* for official ones from the [mirador-plugins](https://github.com/getmirador/mirador-plugins) catalog. Each tile shows its icon (from `plugin.json`, the catalog, or a coloured initial), whether it adds canvas tools or an app, its state (*Official*, *Update available*, *Didn't load*), and *Install* / *Update*. Clicking a tile opens its page with catalog screenshots (zoomable with arrow keys), its tools, host-kept settings (such as where reviews open), per-profile on/off toggles, updates, and *Details* (name, version, source, *Remove*).
- **Built-in defaults & recommendations**: at first start Mirador installs the checklist and code review plugins by itself (remove either and it stays removed). An agent can recommend an official plugin when it would help and installs it only after you answer *Install* to its question; new plugins load on the next restart.
- **Official pinning & git installs**: official plugins install and update only to the commit the catalog pins for this Mirador's plugin API (a moved tag is refused, and plugins needing a newer API stay hidden). *Add from git…* without a branch installs the newest release for this API; Mirador checks for newer releases or branch commits at start and every six hours.
- **Revocations**: the catalog can revoke a release with a reason. Mirador never installs or updates to a revoked release, skips loading it on the next start (explaining why in *Plugins…*), and shows a banner with *Restart host* while a revoked one is running. When the catalog pins another release, even an older one, *Plugins…* and the banner offer it: a plugin at a revoked release rolls back only once you agree, never by itself.
- **Updates and auto-updates**: a badge on *Plugins…* counts available updates, each plugin lists its version range (`1.2.0 → 1.3.0`) and commits, and *Update all* / *Check for updates* manage them. *Plugin updates* chooses when official plugins with *Update by itself* on update automatically: *Ask me* (default), *With Mirador updates* (a new commit counts in a checkout), or *At any restart*.
- **Safety approvals & Undo**: auto-updates clone and build in the background before installing. Any update whose `build` command or host module paths in `plugin.json` changed, that renames the plugin, comes from a non-official repo, or previously failed to load waits for your approval with the reason shown. After a start that installed updates, a notice offers *Undo* (and any plugin that fails to load rolls back automatically).

### Settings

*Settings…* opens a dialog of pages (Up/Down switch between them, and a search box filters across every page). A badge beside a heading says where its settings are kept: *This browser*, or *Host* for every browser and device.

- **Appearance**: your profile (name, colour and picture), language, text size, canvas text size, theme (Light, Dark, Match system), *Waiting for you* style, workspace colours, machine colours, and pulsing status dots. Many choices come with pictures.
- **Conversations**: *Sending while the agent works* (Enter or ⌥Enter to steer), message box style and formatting buttons, room GIF search, reminders (morning time), long lists (conversations per workspace) and older conversations fold, how long shared conversations last, side chat access (read-only vs write), check spelling (and spelling languages on Linux), and macOS typing aids.
- **Transcript**: how shell commands show (style, colours, font and text size), timestamps, and whether long lines in code blocks wrap.
- **Templates**: your prompt templates.
- **Files and links**: the program scripts open in from file links, your editor (for *Open in…* links), and images from other sites.
- **Host**: which Claude Code program the host runs when not the one it finds, keeping the computer awake while agents work, which sandbox engine to use, the default base image of sandboxes, and disk space kept for sandboxes (with removal of unused images and tools).
- **Voice**: speech recognition, the voice model and the reply voice, each on this Mac, on a server of your own, or off (the voice model can also go through a profile); the language you speak, *Translate into English*, *Send right away* and *Keep talking*; the models on this Mac. See [Voice](#voice).
- **Terminal**: colour preset, font, font size, copy on select, and reset to defaults; line height, letter spacing, cursor style and blink, bold weight and scrollback are under *Advanced*.
- **Canvas**: how often Claude Code, pi, Codex, Copilot, Antigravity and DeepSeek Harness use it, whether edits waiting for approval show on it, keeping a deleted conversation's canvas, and libraries for copied and saved pages.
- **Layout**: the default arrangement for new conversations, and whether the canvas and terminals start hidden.
- **Devices** (including this machine's name) and **Notifications** (including the push relay for phones away from Mirador), as above.
- **Export and import**: your settings as a file for another machine, an exported file brought in here, and what the config file did when Mirador started. See [Moving your settings](#moving-your-settings).
- **About**: the Mirador version, update check, and the Claude Code it runs.
- **Newer versions**: the downloaded app checks GitHub's latest published release when the host starts and every 6 hours; a host running from a checkout fetches the branch it follows and counts the commits it lacks. A banner says so until you dismiss it, and *Settings › About* and the tray menu show it too. *Check for updates* in *Settings › About* looks now, and says whether Mirador is up to date or why it couldn't tell. A release build of the desktop app then downloads the release itself, shows *Downloading…* and offers *Restart to update*; a checkout offers *Pull* (`git pull --ff-only`, after which the source watcher offers a restart); elsewhere, or where the app cannot replace itself (it says why), they link to the download.

Hovering almost any control explains what it does behind the scenes, together with its keyboard shortcut.

### Keyboard

| Keys | What they do |
| --- | --- |
| `⌘K` | The palette: any conversation, new conversation, continue a session, rewind or undo a turn's files, workspace colour and group, rename, canvas and terminal, layout reset, machines, search, settings, restart the host |
| `⌥↑` `⌥↓` / `⌥⇧↑` `⌥⇧↓` | Previous or next conversation / workspace |
| `⌥1`…`⌥9` | The n-th conversation of the current workspace |
| `⌥T` / `⌥⇧T` | New conversation / add a workspace |
| `⌥B` | Open or toggle a side chat beside the conversation |
| `⌘⇧Y` | The conversation that most needs you: a question or approval (including sandbox network approvals) first, then a failed turn, then a finished one, then unread; again for the next. The palette has it too |
| `⌘⇧U` / `⌘⇧L` | Mark the open conversation unread / set a reminder on it |
| `⌘⇧S` / `⌘\` / `` ⌃` `` | Show or hide the sidebar / the canvas / the terminals |
| `⌘⇧←` `⌘⇧→` `⌘⇧↓` | Focus the message box / the canvas / the terminal |
| `⌘↑` `⌘↓` | Your previous or next message in the open conversation, earlier ones loading as you reach them; past your last one, the latest reply (not while editing text) |
| `⌘F` / `⌘⇧F` | Find in the conversation, canvas page, review, or terminal (`Ctrl+Shift+F` in a terminal off macOS) / search everywhere |
| `⌘J` | In the message box, find a prompt template and put it in |
| `⌘B` `⌘I` `⌘⇧X` `⌘E` | Format text in the message box: bold, italic, strikethrough, inline code |
| `⌘⇧Space` | Dictate: a tap listens until you pause, a hold until you let go |
| `⌘+` `⌘−` / `⌘0` | Text size bigger or smaller / back to 100% (in a terminal, its font size; on a canvas page, the canvas's text alone, and ⌘0 makes it follow the app's again) |
| `⌘R` / `⌘⇧R` | Reload the page / restart the host |
| `?` | Every shortcut, terminal keys included |

Off macOS, Ctrl stands in for ⌘ and Alt for ⌥. The ⌥ bindings go by physical key, so they work on layouts where ⌥ types characters, but they then shadow those characters (e.g. ⌥1…9 on the Hungarian layout). They also work while a canvas page has focus, except those that create, reload, restart, or open/focus terminals: a page the agent wrote can't start conversations or jump into your shell.

### The desktop app

A native window around Mirador, for macOS, Linux and Windows ([full details](desktop/README.md)).

- **Menu bar or tray app**: closing the window leaves it running, and on macOS the Dock icon hides until the window comes back. On macOS *Settings…* in the Mirador menu, `⌘,`, opens Settings, and `⌘W` closes the open dialog, else the focused terminal's shell, and asks before it closes the window. The menu lists conversations waiting for you (up to 10, clicking opens one), the Mirador version and the host's status, a newer version when there is one, *Open*, *Restart host*, *Run host in the background*, *Open at login* and *Quit*. On Linux, *Desktop app…* in the sidebar has the same menu.
- **Uses a host that is already running** and never stops one it didn't start. Otherwise it starts one through your login shell, so agents see the same environment as in your terminal.
- **Run the host in the background**: a LaunchAgent on macOS, a systemd user service on Linux, or a scheduled task on Windows, so the host keeps running without the app and starts at login.
- **Open at login** (on by default).
- **Native notifications**, also while the window is closed (on Linux through `notify-send`).
- **One window, one app**: a second launch hands over to the running app. Links to other sites open in your browser.

### Working on Mirador in Mirador

- **The host watches its own source.** `⌘R` reloads the page with the UI code as it is now (the bundle rebuilds a moment after `web/` or `shared/` stops changing), also in the desktop window. Once the host's own code changed too, as after a `git pull`, the page stays the one the running host goes with until it restarts.
- **Restart in place**: when `host/`, `shared/` or `plugins/` changed, a banner offers a restart (also `⌘⇧R`, or *Restart the host* in the palette). The host stops working agents' turns the way Stop does, re-executes itself in the same process (so the desktop app, launchd or your terminal keeps seeing the same host), and then asks those agents to continue. Terminal shells start again, under the output they had. Queued messages and waiting marks survive any restart, and open pages reload by themselves.
- **A desktop app older than its checkout** shows a banner until it quits, so you know to rebuild it: `bun run app` in the checkout, then quit the app, and it opens again with the new build.
- **`bun run dev`** hot-reloads the UI, for working on `web/`. It rebuilds the page from every edit, a pull's half-written files and code newer than the host among them, so leave `MIRADOR_DEV` off for a host that runs a checkout you pull.

### Security

- **Signed-in browsers only**: a token cookie, set by a one-time sign-in link so the token itself never sits in browser history or a log, and origin checks that turn away other sites and clients.
- **The host's own token works only on its computer**: in a sign-in link, a cookie or a command, it signs in only a browser or program on the computer Mirador runs on, never one that reaches it through `tailscale serve`, a proxy that says it passed the request on, the network port, the peer-to-peer tunnel or another Mirador. A bare TCP forward to Mirador's port, such as `ssh -L` or `tailscale serve --tcp`, can't be told apart from this computer, so don't put one in front of it. Every other device signs in with a token of its own, from an invite or by asking to join.
- **Canvas pages are sandboxed** on a separate origin: they can't reach the host, the page around them or the network.
- **Agents can run in a sandbox**, apart from the rest of your computer: see [Sandboxes](#sandboxes-experimental).
- **Per-device tokens**, revocable at once. Other sites can't make your machine join them.
- **The network port** exposes no sign-in link, no MCP endpoint and no script-message route.
- **Secrets stay local**: profile environments are stored owner-only and masked on screen.

### Moving your settings

A file takes your profiles, prompt templates, workspaces and their groups, plugins with their settings, and preferences to Mirador on another machine. *Settings → Export and import* does both halves, and so do two commands:

```bash
mirador export-settings --out settings.json     # without --out, it prints them
mirador import-settings --dry-run settings.json # what would change
mirador import-settings settings.json           # asks before overwriting; --overwrite skips prompts
```

- **Secrets stay out** unless you tick *Include secrets* (`--include-secrets`): environment values, secret plugin settings, plugin workspace secrets (such as database passwords) and voice API keys are left out by name, and the import lists them for you to fill in. Commands of an environment (`KEY=$(…)`) and pre-launch commands go in as written. The export command makes the file readable by you alone.
- **An import adds what is new and asks before it overwrites anything.** Profiles are matched by name and agent, prompt templates by name, workspaces by folder, and groups by name within the same parent group (or to the only unclaimed group of that name nested inside it); importing the same file twice changes nothing. Folders in your home folder are written as `~/…`; a workspace whose folder isn't there is left out, and no folder is made. A profile stays out when one of its name runs another agent here and the file doesn't also name that agent.
- **Plugins** that aren't installed are offered one by one, with what they run, as in *Plugins…*; one linked from a folder of yours is only named.
- **Not in the file**: conversations, rooms and the people in them, devices and sign-in codes, push registrations and push relay settings, machine name and avatar, the network address, non-exported plugin data, sandbox engine and per-workspace host-trust settings (shared kernel, network/also-reach and extra folders), the paths of programs, and what a browser remembers (theme, language, layout).
- `export-settings` also works while Mirador is stopped; `import-settings` needs it running. Profiles and workspaces run commands, so import only a file you trust.

A **config file** at `~/.config/mirador/config.json` (`$XDG_CONFIG_HOME`, or the path in `MIRADOR_CONFIG_FILE`; `off` turns it off) has the same format, for dotfiles. Mirador reads it as it starts, and adds or overwrites the profiles, prompt templates and workspaces it names; it never removes any, and ignores plugins, plugin data, preferences and sidebar order in it. A field left out stays as it is in Mirador. What you change in Mirador in a profile or template the file names lasts until the next start, and their editors say so.

```json
{
  "schemaVersion": 1,
  "profiles": [
    {
      "name": "gateway",
      "harness": "claude",
      "model": "opus",
      "environment": {
        "ANTHROPIC_BASE_URL": "https://gateway.example.com",
        "ANTHROPIC_AUTH_TOKEN": { "command": "security find-generic-password -s gateway -w" },
        "ANTHROPIC_API_KEY": { "unset": true }
      }
    }
  ],
  "promptTemplates": [{ "name": "Standup", "text": "Summarise what changed since {{day}}." }],
  "workspaces": [{ "path": "~/code/notes" }, { "group": "Work", "workspaces": [{ "path": "~/code/shop-api", "profile": "gateway" }] }]
}
```

### Command line and environment

- `mirador sign-in` prints a one-time sign-in link for a browser on this machine. `mirador invite` prints a one-time invite code (and a link once the machine has an address). `mirador approve` lets in a device that asked to join. `mirador devices` lists devices, even while Mirador is stopped. `mirador usage` reports tool success rates, permissions, turns, tokens and model speed from the database (works while stopped too). `mirador when-done` waits for a job, `mirador when-usage` tells an agent when its plan limit reaches a percent, and `mirador message` sends the agent's conversation a message. `mirador export-settings` and `mirador import-settings` [move your settings](#moving-your-settings). Put `bin/mirador` on your `PATH` with a link: `ln -s "$PWD/bin/mirador" ~/.local/bin/mirador`.
- **Environment**: `MIRADOR_PORT` (default 4600; canvas assets use the next port), `MIRADOR_CANVAS_PORT`, `MIRADOR_DATA_DIR` (default `~/.mirador`), `MIRADOR_CONFIG_FILE` (default `~/.config/mirador/config.json`, or `off`), `MIRADOR_NETWORK` and `MIRADOR_NETWORK_PORT` (default `MIRADOR_PORT + 2`, with its canvas assets on the next port), `MIRADOR_PUBLIC_ORIGIN` and `MIRADOR_PUBLIC_CANVAS_ORIGIN`, `MIRADOR_TLS_CERTIFICATE` and `MIRADOR_TLS_KEY`, `MIRADOR_SANDBOX` (`container`, `podman`, `docker`, or `off`), `MIRADOR_PUSH_RELAY`, `MIRADOR_P2P` (`off` disables P2P), `MIRADOR_DEFAULT_PLUGINS`, `MIRADOR_PLUGIN_CATALOG`, `MIRADOR_TAILSCALE`, `MIRADOR_STATUSLINE` (`off` disables Claude Code statusline), `MIRADOR_DEV`, `MIRADOR_BUN`.
- **State** lives in the data directory: the SQLite database, browser and script tokens, `owner-key.pem`, `config.json` (address and network), `logs/`, `plugins/`, `worktrees/`, `checkpoints/`, `sandbox/`, `voice/`, `images/`, `tls/`, `p2p/` and `brought-agents/`.

## Develop

```bash
bun run typecheck
bun run test            # unit tests
bun run app             # builds the desktop app that runs this checkout and installs it over the one you run (see desktop/README.md)
scripts/e2e.sh          # e2e in an isolated copy of the tree: Claude Code (FakeClaudeApi or haiku against your model server), opencode, pi, Copilot, Antigravity, DeepSeek Harness (and Codex with `MIRADOR_E2E_CODEX=1`); installed Google Chrome on macOS, Playwright's Chromium elsewhere, plus WebKit specs
bunx playwright test    # the same against the live checkout (keep for MIRADOR_SCREENSHOTS=1)
MIRADOR_E2E_MINIMAL_ENV=1 bunx playwright test e2e/agent-flow.spec.ts   # host started with a bare environment
MIRADOR_EXPERIMENT=1 MIRADOR_TEST_MODEL=default MIRADOR_TEST_EFFORT=default bunx playwright test e2e/experiment-unprompted.spec.ts
MIRADOR_SCREENSHOTS=1 bunx playwright test e2e/readme-screenshots.spec.ts   # retakes the website's screenshots from a demo
(cd video && bun run gifs)   # retakes this README's feature GIFs from a scripted demo (no API key needed)
```

The e2e specs' Claude Code never uses your Claude login, and keeps its settings and sessions in each test host's own folder, out of your `~/.claude`. Specs that wait for a real reply need a model server that speaks the Anthropic API: export `LLM_SERVER_URL` and `LLM_SERVER_KEY`, or write them to `~/.config/mirador/e2e-model-server.env`. Without one, those specs fail. The experiment and the screenshots above are the exceptions: they run on your login and `~/.claude`.

On Linux, from any machine with Docker (`MIRADOR_LINUX_ARCH=x64` or `arm64`, default this machine's; the other one runs emulated and slowly):

```bash
scripts/linux-test.sh                      # type check, unit and e2e tests in Ubuntu 24.04
scripts/test-spec.sh e2e/<spec>.spec.ts    # just the named e2e specs in Ubuntu 24.04
scripts/linux-desktop.sh                   # builds the desktop app's installer, installs it and checks it starts, opens at login and stays single-instance
MIRADOR_LINUX_RELEASE=1 scripts/linux-desktop.sh   # the same for the release installer, which carries Mirador
```

Releasing Mirador (versioning, `make release`, `publish`, `tap`, platform builds, patches and forward-merge policy): see [docs/releasing.md](docs/releasing.md).

Layout: `host/` (Bun server, ACP client, canvas MCP server, SQLite store), `web/` (React UI bundled by Bun), `shared/` (types and logic both sides use), `desktop/` (the Electrobun app), `plugins/` (default plugins manifest and authoring docs), `push-relay/` (self-hostable APNs/FCM push relay), `site/` (the website, assembled with the website's screenshots and translated diagrams by `bun scripts/build-site.ts` and published to GitHub Pages by `.github/workflows/site.yml`), `video/` (Remotion trailer and README GIF capture), `bin/` (`mirador` CLI wrappers), `scripts/` (build, test and release tooling), `docs/` (README diagrams, GIFs, screenshots and release docs), `e2e/` (Playwright specs), `tests/` (unit tests), `spike/` (throwaway feasibility spike, see `spike/FINDINGS.md`). Work is tracked in beads (`bd ready`).

## License

MIT, see [LICENSE](LICENSE).
