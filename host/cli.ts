import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { windowsPidOf } from "./command-shell.ts";
import { loadConfig } from "./config.ts";
import { DeviceService } from "./devices.ts";
import { JoinRequestService } from "./join-requests.ts";
import { SIGN_IN_CODE_LIFETIME_MINUTES, SignInCodes, signInLink } from "./sign-in-codes.ts";
import { exportSettings, SettingsImportCommand } from "./settings-file/command-line.ts";
import { Store } from "./store.ts";
import { connectedFrom, deviceStatus, joinedOn, whoseDevice, type DevicesAndPeople } from "../shared/devices.ts";
import type { JoinRequest, PlanWindowName } from "../shared/model.ts";
import { isContainerName, isPid, isSshHost, waitSetUpReply, type JobWaitRequest } from "../shared/job-waits.ts";
import { inviteLink } from "../shared/machines.ts";
import { printableInTerminal } from "../shared/written-text.ts";
import { UsageData } from "./usage-data.ts";
import { toolReport, usageReport, UsageQueryError, type Finding, type ToolReport, type Totals, type UsageReport } from "./usage-stats.ts";

const usage = `usage: mirador <command>

  sign-in          Make a one-time link a browser on this machine signs in to Mirador with
  invite           Make a one-time code another browser or app joins this Mirador with
  approve          Let in the devices that ask to join this Mirador, by typing the number each shows
  devices          List the devices that joined this Mirador, and which are connected now
  when-done        Have Mirador wait for a job an agent left running, then send the agent a message (run it from the agent)
  when-usage       Have Mirador tell an agent when its plan's five-hour or weekly usage limit reaches a percent (run it from the agent)
  message          Send the agent's conversation a message as your next one (run it from the agent, or a script it started)
  usage            Show how you work with Mirador's agents: their tools and how often each succeeds, permissions, turns, tokens
  export-settings  Write profiles, prompt templates, workspaces, plugins and preferences to a file, to bring into another Mirador
  import-settings  Bring the settings of such a file into the running Mirador, asking before it overwrites any`;

const exportSettingsUsage = `usage: mirador export-settings [--out <file>] [--include-secrets]

  Writes this Mirador's settings as JSON, to the file or else to the terminal: profiles, prompt templates, workspaces
  and their groups, which plugins are installed with their settings and exported workspace data, and the preferences
  Mirador keeps for every browser. Conversations, devices and sign-ins are no part of it.
  Without --include-secrets, the values of the profiles' environments, plugins' secret settings, plugin workspace
  secrets and voice API keys are left out, each marked as needing a value. It works with Mirador stopped too.`;

const importSettingsUsage = `usage: mirador import-settings <file> [--dry-run] [--overwrite]

  Brings a file of mirador export-settings into the running Mirador. Profiles and prompt templates are matched by name
  and workspaces by folder: what is not here is added, and you are asked before anything that differs is overwritten,
  or, with --overwrite, nothing is asked and the file's counts. A workspace whose folder is not here is left out, and
  so is a plugin you don't agree to install. --dry-run only shows what would happen.
  Profiles run commands on this machine, so import only files you trust.`;

const usageUsage = `usage: mirador usage [--since <12h|7d|2w|date>] [--until <date>] [--workspace <name or folder>] [--profile <name>] [--tool <name>] [--compare] [--json]

  How you worked with Mirador's agents over a period, the last 30 days unless told otherwise, in every workspace and
  profile or one: what to improve, each profile's numbers, the tools agents call most and how often each succeeds, why
  calls fail, where tools come from, permission prompts, how long you take to reply, turns, tokens and speed per model,
  and the busiest conversations and those left untouched longest. --tool looks into one tool. --compare adds the numbers
  of the period before. --json prints the report as JSON, with the definitions of its numbers and samples of what you
  ask and what agents ask you, for agents and scripts.`;

const whenDoneUsage = `usage: mirador when-done (--pid <pid> | --container <name>) [--host <user@host>] [--no-resume] [--session <agent session id>] ["<message>"]

  Mirador waits for the process or Docker/Podman container to end, on this machine or, with --host, on another one over ssh.
  Then the message goes to the agent's conversation as your next message, so the agent carries on;
  with --no-resume only you are told. Without a message, it says the job ended.
  Run it from an agent in Mirador: it needs MIRADOR_URL, MIRADOR_SCRIPT_TOKEN and CLAUDE_CODE_SESSION_ID, PI_SESSION_ID or CODEX_SESSION_ID (or --session).`;

const whenUsageUsage = `usage: mirador when-usage <percent> [--window five-hour|weekly] [--deliver next-step|after-turn|interrupt] [--when-idle wake|next-message] [--session <agent session id>] ["<message>"]
       mirador when-usage --cancel [--window five-hour|weekly] [--session <agent session id>]

  Mirador tells the agent once, when its plan's usage limit (the five-hour one unless --window weekly) is at or over the percent:
  a number from 1 to 100, written without a % sign. It fires once, also after the window starts over; run it again after that for another.
  --deliver says how it reaches the agent while it works: next-step (default) joins its running turn at its next step, after-turn
  comes once its turn ends, interrupt stops its turn. --when-idle says what happens if it is idle then: wake starts a turn,
  next-message (default) goes with the next message it gets. Without a message, the agent is told to wrap up.
  Arming the same window again replaces the alert; --cancel removes it. Only Claude Code and Codex conversations report their limits.
  Run it from an agent in Mirador: it needs MIRADOR_URL, MIRADOR_SCRIPT_TOKEN and CLAUDE_CODE_SESSION_ID, PI_SESSION_ID or CODEX_SESSION_ID (or --session).`;

const messageUsage = `usage: mirador message [--session <agent session id>] ["<message>"]   (no message: read it from stdin)

  The message goes to the agent's conversation as your next message: right away when the agent is idle, else queued behind its turn.
  A job the agent left running can end with it, so the agent picks up where the job leaves off.
  Run it from an agent in Mirador, or a script it started: it needs MIRADOR_URL, MIRADOR_SCRIPT_TOKEN and CLAUDE_CODE_SESSION_ID, PI_SESSION_ID or CODEX_SESSION_ID (or --session).
  opencode gives its commands no session id, so its conversations can only be reached with --session.`;

async function exportSettingsCommand(args: string[]) {
  const options = { out: { type: "string" }, "include-secrets": { type: "boolean" } } as const;
  const parsed = parsedOrUsage("export-settings", exportSettingsUsage, () => parseArgs({ args, options }).values);
  if (!parsed) return;
  await endingOnProblem("export-settings", () => exportSettings(loadConfig(), { out: parsed.out, includeSecrets: parsed["include-secrets"] ?? false }));
  // Plugins loaded for workspaceTransfer may leave timers or sockets open at module level.
  process.exit(process.exitCode ?? 0);
}

async function importSettingsCommand(args: string[]) {
  const options = { "dry-run": { type: "boolean" }, overwrite: { type: "boolean" } } as const;
  const parsed = parsedOrUsage("import-settings", importSettingsUsage, () => {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    if (positionals.length !== 1) throw new Error("name one file");
    return { ...values, file: positionals[0]! };
  });
  if (!parsed) return;
  const { file, overwrite = false, "dry-run": dryRun = false } = parsed;
  await endingOnProblem("import-settings", () => new SettingsImportCommand(loadConfig(), prompt).run(file, { overwrite, dryRun }));
}

function parsedOrUsage<Parsed>(command: string, usage: string, parse: () => Parsed): Parsed | null {
  try {
    return parse();
  } catch (error) {
    fail(command, `${(error as Error).message}\n\n${usage}`, 2);
    return null;
  }
}

const endingOnProblem = (command: string, work: () => Promise<void>) => work().catch((error: Error) => fail(command, error.message, 1));

/** The host prints a sign-in link only to a terminal, and each link works once, so a new browser needs a new link. */
function signIn() {
  const config = loadConfig();
  const store = new Store(config.databasePath);
  const code = new SignInCodes(store).mint();
  store.close();
  console.log(`Open this link in the browser to sign in (it works once, for ${SIGN_IN_CODE_LIFETIME_MINUTES} minutes):\n\n  ${signInLink(config.appOrigin, code)}\n`);
}

/** Makes an invite on this machine, for the first device to join it; joined devices invite more from Settings → Devices. */
function invite() {
  const config = loadConfig();
  const store = new Store(config.databasePath);
  const { code, expiresAt } = new DeviceService(store).invite();
  const publicOrigin = config.publicOrigin ?? store.rememberedPublicAddress()?.origin ?? null;
  const authorityFingerprint = store.rememberedAuthorityFingerprint();
  store.close();

  console.log(`Invite code: ${code} (works once, for ${minutesLeft(expiresAt)} minutes)`);
  if (publicOrigin) console.log(`Open it on the device that joins: ${inviteLink(publicOrigin, code, authorityFingerprint)}`);
  else console.log("Type it where the machine asks for an invite code. To get a link, give this machine its address in Settings → Devices.");
}

const minutesLeft = (until: number) => Math.max(1, Math.round((until - Date.now()) / 60_000));

function describe({ name, fromAddress, tailscaleUser, expiresAt }: JoinRequest) {
  const signedInAs = tailscaleUser ? `, signed in to Tailscale as ${tailscaleUser}` : "";
  return `${name} asks to join, from ${fromAddress}${signedInAs} (${minutesLeft(expiresAt)} minutes left).`;
}

/** Answers each waiting request in turn, on this machine, e.g. over ssh while no page of it is open anywhere. */
async function approve() {
  const store = new Store(loadConfig().databasePath);
  const requests = new JoinRequestService(store, new DeviceService(store), store.rememberedAuthorityFingerprint());
  const waiting = requests.waiting();
  if (waiting.length === 0) console.log("No device is asking to join this Mirador.");
  for (const request of waiting) {
    console.log(describe(request));
    const answer = prompt("Type the number it shows to approve it, d to deny it, or Enter to leave it waiting:")?.trim();
    if (!answer) console.log("Left waiting.");
    else if (answer.toLowerCase() === "d") {
      requests.deny(request.id);
      console.log("Denied.");
    } else if (await requests.approve(request.id, answer)) console.log(`Approved. ${request.name} gets in when it next checks, within seconds.`);
    else console.log("That is not the number it shows, so its request was denied. It can ask again.");
  }
  store.close();
}

/** The running host knows who is connected; without it, the database still knows when each device was last seen. */
async function listDevices() {
  const config = loadConfig();
  const response = await fetch(`${config.appOrigin}/devices`, { headers: { Authorization: `Bearer ${config.browserToken}` } }).catch(() => null);
  if (!response) console.log(`Mirador is not running at ${config.appOrigin}, so no device is connected to it.`);
  else if (!response.ok) console.log(`Mirador at ${config.appOrigin} would not say which devices are connected (${response.status} ${await response.text()}).`);
  const listed = response?.ok ? ((await response.json()) as DevicesAndPeople) : storedDevices(config.databasePath);
  if (listed.devices.length === 0) return console.log("No device has joined this Mirador yet. Let one in with mirador invite.");
  printColumns(
    listed.devices.map((device) => [
      device.name,
      whoseDevice(device, listed),
      deviceStatus(device),
      device.connection ? connectedFrom(device.connection) : "",
      `joined ${joinedOn(device.joinedAt)}`,
    ]),
  );
}

function storedDevices(databasePath: string): DevicesAndPeople {
  const store = new Store(databasePath);
  const devices = new DeviceService(store).list().map((device) => ({ ...device, connection: null }));
  const listed = { devices, people: store.listPeople(), ownerId: store.ownerId() };
  store.close();
  return listed;
}

/** Lined up, leaving out a column nobody has a value in; a name a device or person gave can hold what a terminal acts on. */
function printColumns(written: string[][]) {
  const rows = written.map((row) => row.map(printableInTerminal));
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  const filled = (row: string[]) => row.flatMap((cell, column) => (widths[column] ? [cell.padEnd(widths[column])] : []));
  rows.forEach((row) => console.log(filled(row).join("   ").trimEnd()));
}

const startedFromGitBash = process.platform === "win32" && process.env.MSYSTEM !== undefined;

function jobWaitRequest(args: string[]): { session: string | undefined; request: JobWaitRequest } {
  const { values, positionals } = parseArgs({
    args,
    options: { pid: { type: "string" }, container: { type: "string" }, host: { type: "string" }, "no-resume": { type: "boolean" }, session: { type: "string" } },
    allowPositionals: true,
  });
  const { pid, container, host = null, session } = values;
  if ((pid === undefined) === (container === undefined)) throw new Error("name the job with either --pid or --container");
  if (pid !== undefined && !isPid(Number(pid))) throw new Error(`"${pid}" is not a process id`);
  if (container !== undefined && !isContainerName(container)) throw new Error(`"${container}" is not a container name or id`);
  if (host !== null && !isSshHost(host)) throw new Error(`"${host}" is not a host ssh can reach: give user@host or a name from your ssh config`);
  const pidOnThisMachine = (pid: number) => (startedFromGitBash && host === null ? windowsPidOf(pid) : pid);
  const job = pid !== undefined ? { kind: "process" as const, pid: pidOnThisMachine(Number(pid)) } : { kind: "container" as const, name: container! };
  return { session, request: { job, sshHost: host, message: positionals.join(" ") || null, resume: !values["no-resume"] } };
}

/** Plain, unlike console.error, which Bun colours red on a terminal: agents read this. */
function fail(command: string, problem: string, exitCode: number) {
  process.stderr.write(`mirador ${command}: ${problem}\n`);
  process.exitCode = exitCode;
}

class NotFromAnAgent extends Error {}

const problemWithUsage = (error: unknown, usage: string) => (error instanceof NotFromAnAgent ? error.message : `${(error as Error).message}\n\n${usage}`);

/** Mirador gives its agents the URL and token, and Claude Code and pi give every command they run its session id; a script started from there inherits all three. */
function agentConversation(session: string | undefined) {
  const { MIRADOR_URL: url, MIRADOR_SCRIPT_TOKEN: token } = process.env;
  if (!url || !token) throw new NotFromAnAgent("MIRADOR_URL and MIRADOR_SCRIPT_TOKEN are not set; run it from an agent in Mirador, or a script it started");
  const sessionId = session ?? (process.env.CLAUDE_CODE_SESSION_ID || process.env.PI_SESSION_ID || process.env.CODEX_SESSION_ID);
  if (!sessionId) throw new NotFromAnAgent("none of CLAUDE_CODE_SESSION_ID, PI_SESSION_ID and CODEX_SESSION_ID is set; pass --session");
  const post = (path: string, contentType: string, body: string) =>
    fetch(`${url}/sessions/${encodeURIComponent(sessionId)}/${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType }, body }).catch(() => null);
  return { post, unreachable: `could not reach Mirador at ${url}` };
}

/** Lets the agent end its turn instead of polling: the host checks on the job, and the agent hears back when it ends. */
async function whenDone(args: string[]) {
  let parsed: ReturnType<typeof jobWaitRequest>;
  let conversation: ReturnType<typeof agentConversation>;
  try {
    parsed = jobWaitRequest(args);
    conversation = agentConversation(parsed.session);
  } catch (error) {
    return fail("when-done", problemWithUsage(error, whenDoneUsage), 2);
  }
  const response = await conversation.post("job-waits", "application/json", JSON.stringify(parsed.request));
  if (!response?.ok) return fail("when-done", response ? await response.text() : conversation.unreachable, 1);
  const { wait } = await response.json();
  console.log(waitSetUpReply(wait));
}

const WINDOW_NAMES: Record<string, PlanWindowName> = { "five-hour": "fiveHour", weekly: "sevenDay" };

function planUsageAlertArguments(args: string[]): { session: string | undefined; body: Record<string, unknown> } {
  const { values, positionals } = parseArgs({
    args,
    options: { window: { type: "string" }, deliver: { type: "string" }, "when-idle": { type: "string" }, cancel: { type: "boolean" }, session: { type: "string" } },
    allowPositionals: true,
  });
  const windowName = values.window ?? "five-hour";
  const window = Object.hasOwn(WINDOW_NAMES, windowName) ? WINDOW_NAMES[windowName] : undefined;
  if (window === undefined) throw new Error(`"${values.window}" is not a window: give five-hour or weekly`);
  if (values.cancel) return { session: values.session, body: { window, cancel: true } };
  const [typedPercent, ...words] = positionals;
  const percent = typedPercent !== undefined && /^\d+(\.\d+)?$/.test(typedPercent) ? Number(typedPercent) : NaN;
  if (!(percent >= 1 && percent <= 100)) throw new Error(`give the percent to hear at, a number from 1 to 100 without a % sign${typedPercent === undefined ? "" : `, not "${typedPercent}"`}`);
  return { session: values.session, body: { window, percent, deliver: values.deliver, whenIdle: values["when-idle"], message: words.join(" ") || null } };
}

/** Lets the agent end its turn instead of polling its limit: Mirador tells it when the limit reaches the percent. */
async function whenUsage(args: string[]) {
  let parsed: ReturnType<typeof planUsageAlertArguments>;
  let conversation: ReturnType<typeof agentConversation>;
  try {
    parsed = planUsageAlertArguments(args);
    conversation = agentConversation(parsed.session);
  } catch (error) {
    return fail("when-usage", problemWithUsage(error, whenUsageUsage), 2);
  }
  const response = await conversation.post("plan-usage-alerts", "application/json", JSON.stringify(parsed.body));
  if (!response?.ok) return fail("when-usage", response ? await response.text() : conversation.unreachable, 1);
  const { reply } = await response.json();
  console.log(reply);
}

/** Like command substitution in a shell, which drops the newline a piped message ends with. */
const withoutFinalNewlines = (text: string) => text.replace(/[\r\n]+$/, "");

/** The message is the user's next one, sent right away when the agent is idle, else queued behind its turn. */
async function message(args: string[]) {
  let typed: string;
  let conversation: ReturnType<typeof agentConversation>;
  try {
    const { values, positionals } = parseArgs({ args, options: { session: { type: "string" } }, allowPositionals: true });
    typed = positionals.join(" ");
    conversation = agentConversation(values.session);
    if (!typed && process.stdin.isTTY) throw new Error("no message given");
  } catch (error) {
    return fail("message", problemWithUsage(error, messageUsage), 2);
  }
  const text = typed || withoutFinalNewlines(await Bun.stdin.text());
  if (!text) return fail("message", `the message is empty\n\n${messageUsage}`, 2);
  const response = await conversation.post("messages", "text/plain; charset=utf-8", text);
  if (!response?.ok) return fail("message", response ? await response.text() : conversation.unreachable, 1);
}

/** Reads the database directly, so it works with Mirador stopped too, read-only, so it never holds up Mirador's writes. */
function showUsage(args: string[]) {
  let values: { since?: string; until?: string; workspace?: string; profile?: string; tool?: string; compare?: boolean; json?: boolean };
  try {
    ({ values } = parseArgs({
      args,
      options: {
        since: { type: "string" },
        until: { type: "string" },
        workspace: { type: "string" },
        profile: { type: "string" },
        tool: { type: "string" },
        compare: { type: "boolean" },
        json: { type: "boolean" },
      },
    }));
  } catch (error) {
    return fail("usage", problemWithUsage(error, usageUsage), 2);
  }
  const { databasePath } = loadConfig();
  if (!existsSync(databasePath)) return fail("usage", `there is no Mirador database at ${databasePath} yet`, 1);
  const data = UsageData.open(databasePath);
  try {
    const { tool } = values;
    const report = tool ? toolReport(data, { ...values, tool }) : usageReport(data, values);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else if ("tool" in report) printToolUsage(report);
    else printUsage(report);
  } catch (error) {
    if (!(error instanceof UsageQueryError)) throw error;
    fail("usage", error.message, 2);
  } finally {
    data.close();
  }
}

const count = (value: number) => value.toLocaleString("en-US");
const counted = (value: number, thing: string) => `${count(value)} ${thing}${value === 1 ? "" : "s"}`;
const share = (value: number | null) => (value === null ? "-" : `${value}%`);

function duration(seconds: number | null) {
  if (seconds === null) return "-";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function totalsLine(totals: Totals) {
  return `${counted(totals.conversations, "conversation")}, ${counted(totals.turns, "turn")}, ${counted(totals.toolCalls, "tool call")}, ${share(totals.successPercent)} of them succeeded`;
}

function printFindings(findings: Finding[]) {
  if (findings.length === 0) return;
  console.log("\nWhat to improve");
  for (const { seen, suggestion } of findings) console.log(`- ${seen}\n  ${suggestion}`);
}

function printUsage(report: UsageReport) {
  const { period, workspace, profile, totals, previousPeriod, findings, profiles, tools, otherTools, sources, permissions, responses, turns, models, conversations } = report;
  console.log(`Mirador usage from ${period.from} to ${period.to}, ${workspace}, ${profile}`);
  console.log(totalsLine(totals));
  if (previousPeriod) console.log(`Before, from ${previousPeriod.from}: ${previousPeriod.totals ? totalsLine(previousPeriod.totals) : "nothing"}`);
  const before = <T>(column: T[]) => (previousPeriod ? column : []);
  printFindings(findings);
  if (profiles.length > 0) {
    console.log("");
    printColumns([
      ["Profile", "Agent", "Turns", "Calls", "Success", ...before(["Before"]), "Turn", "Your reply", "Output/s"],
      ...profiles.map((each) => [
        each.profile,
        each.agent,
        count(each.totals.turns),
        count(each.totals.toolCalls),
        share(each.totals.successPercent),
        ...before([share(each.before?.successPercent ?? null)]),
        duration(each.totals.medianTurnSeconds),
        duration(each.totals.medianReplySeconds),
        each.totals.outputTokensPerSecond === null ? "-" : String(each.totals.outputTokensPerSecond),
      ]),
    ]);
  }
  if (tools.length > 0) {
    console.log("");
    printColumns([
      ["Tool", "Calls", "Succeeded", "Failed", "Denied", "Cancelled", "Success", ...before(["Before"]), "Median", "90%"],
      ...tools.map((tool) => [
        tool.tool,
        count(tool.calls),
        count(tool.succeeded),
        count(tool.failed),
        count(tool.denied),
        count(tool.cancelled),
        share(tool.successPercent),
        ...before([share(tool.before?.successPercent ?? null)]),
        duration(tool.medianSeconds),
        duration(tool.p90Seconds),
      ]),
    ]);
    if (otherTools) console.log(`and ${counted(otherTools.tools, "more tool")}, with ${counted(otherTools.calls, "call")}`);
  }
  const failing = tools.filter(({ failureReasons }) => failureReasons.length > 0);
  if (failing.length > 0) {
    console.log("\nWhy calls failed");
    printColumns(failing.map(({ tool, failureReasons }) => [tool, failureReasons.map(({ reason, calls }) => `${reason} (${calls})`).join(", ")]));
  }
  if (sources.length > 0) console.log(`\nWhere tools come from: ${sources.map(({ source, sharePercent }) => `${source} ${share(sharePercent)}`).join(", ")}`);
  console.log(
    `\nPermissions: asked ${counted(permissions.asked, "time")}; allowed once ${count(permissions.allowedOnce)}, always ${count(permissions.allowedAlways)}, rejected ${count(permissions.rejected)}, unanswered ${count(permissions.unanswered)}; answered in ${duration(permissions.medianSecondsToAnswer)} (median)`,
  );
  const { afterTurns, toQuestions } = responses;
  console.log(
    `You: replied ${counted(afterTurns.replies, "time")} within an hour of a turn's end, in ${duration(afterTurns.medianSeconds)} (median), ${duration(afterTurns.p90Seconds)} at 90%, and came back later ${counted(afterTurns.cameBackLater, "time")}; answered ${count(toQuestions.answered)} of ${counted(toQuestions.asked, "question")} in ${duration(toQuestions.medianSeconds)} (median)${toQuestions.timedOut > 0 ? `, ${count(toQuestions.timedOut)} timed out` : ""}`,
  );
  const endedBy = Object.entries(turns.endedBy).map(([reason, times]) => `${reason} ${times}`);
  console.log(
    `Turns: ${count(turns.count)}, ${duration(turns.medianSeconds)} median, ${duration(turns.p90Seconds)} at 90%, ${turns.medianToolCalls ?? "-"} tool calls median${endedBy.length > 0 ? `; ended by ${endedBy.join(", ")}` : ""}`,
  );
  if (models.length > 0) {
    console.log("");
    printColumns([
      ["Model", "Turns", "Input", "Output", "Cache read", "Cache write", "Cache hits", "Output/s"],
      ...models.map((model) => [
        model.model,
        count(model.turns),
        count(model.inputTokens),
        count(model.outputTokens),
        count(model.cachedReadTokens),
        count(model.cachedWriteTokens),
        share(model.cacheHitPercent),
        model.outputTokensPerSecond === null ? "-" : String(model.outputTokensPerSecond),
      ]),
    ]);
  }
  if (conversations && conversations.busiest.length > 0) {
    console.log("\nBusiest conversations");
    printColumns(conversations.busiest.map(({ title, workspace, profile, turns, toolCalls }) => [title, workspace, profile, counted(turns, "turn"), counted(toolCalls, "tool call")]));
  }
  if (conversations && conversations.untouchedLongest.length > 0) {
    console.log("\nUntouched longest");
    printColumns(conversations.untouchedLongest.map(({ title, workspace, profile, lastActivity, idleDays }) => [title, workspace, profile, `${counted(idleDays, "day")}, since ${lastActivity}`]));
  }
  console.log("\nFor agents and scripts: mirador usage --json, which adds samples of what you ask and what agents ask you");
}

function printToolUsage({ period, workspace, profile, tool, findings }: ToolReport) {
  console.log(`${tool.tool} from ${period.from} to ${period.to}, ${workspace}, ${profile}`);
  console.log(
    `${counted(tool.calls, "call")}: ${count(tool.succeeded)} succeeded, ${count(tool.failed)} failed, ${count(tool.denied)} denied, ${count(tool.cancelled)} cancelled; ${share(tool.successPercent)} success${tool.before ? `, ${share(tool.before.successPercent)} before` : ""}; ${duration(tool.medianSeconds)} median, ${duration(tool.p90Seconds)} at 90%`,
  );
  console.log("");
  printColumns([["Profile", "Calls", "Failed", "Success"], ...tool.byProfile.map((each) => [each.profile, count(each.calls), count(each.failed), share(each.successPercent)])]);
  if (tool.failureReasons.length > 0) console.log(`\nWhy calls failed: ${tool.failureReasons.map(({ reason, calls }) => `${reason} (${calls})`).join(", ")}`);
  if (tool.failureExamples.length > 0) {
    console.log("\nFailed calls");
    printColumns(tool.failureExamples.map(({ at, input, result }) => [at, input, result]));
  }
  if (tool.slowestCalls.length > 0) {
    console.log("\nSlowest calls");
    printColumns(tool.slowestCalls.map(({ input, seconds, at }) => [duration(seconds), at, input]));
  }
  printFindings(findings);
}

const commands = new Map<string, (args: string[]) => void | Promise<void>>([
  ["sign-in", signIn],
  ["invite", invite],
  ["approve", approve],
  ["devices", listDevices],
  ["when-done", whenDone],
  ["when-usage", whenUsage],
  ["message", message],
  ["usage", showUsage],
  ["export-settings", exportSettingsCommand],
  ["import-settings", importSettingsCommand],
]);
const asksForHelp = (command: string | undefined) => command === undefined || ["help", "--help", "-h"].includes(command);

const [command] = process.argv.slice(2);
const run = command === undefined ? undefined : commands.get(command);
if (run) await run(process.argv.slice(3));
else if (asksForHelp(command)) console.log(usage);
else {
  console.error(`mirador: unknown command "${command}"\n\n${usage}`);
  process.exitCode = 2;
}
