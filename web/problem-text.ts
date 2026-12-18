import type { AgentGone, HostProblem, PrelaunchFailure } from "../shared/host-problems.ts";
import { harnessLabels } from "../shared/model.ts";
import type { SandboxBlocker, SandboxNotReadyWhy, SandboxUnavailable, SetupImageProblem, UnusableBase } from "../shared/sandbox.ts";
import type { problems } from "./i18n/en/problems.ts";

export type ProblemWords = typeof problems;

export function goneText(gone: AgentGone, { gone: words }: ProblemWords) {
  switch (gone.kind) {
    case "no-answer":
      return words.noAnswer(gone.seconds);
    case "exited":
      return words.exited(gone.how);
    case "could-not-start":
      return words.couldNotStart(gone.cause);
    default:
      return words[gone.kind];
  }
}

const PATHS_NAMED_AT_MOST = 5;

const pathList = (paths: string[], words: ProblemWords) => {
  const named = paths.slice(0, PATHS_NAMED_AT_MOST).join(", ");
  return paths.length > PATHS_NAMED_AT_MOST ? `${named} ${words.andMorePaths(paths.length - PATHS_NAMED_AT_MOST)}` : named;
};

function prelaunchText(failure: PrelaunchFailure, { prelaunch: words }: ProblemWords) {
  switch (failure.kind) {
    case "timed-out":
      return words.timedOut(failure.seconds);
    case "exited":
      return words.exited(failure.how);
    case "could-not-run":
      return words.couldNotRun(failure.cause);
  }
}

export const sandboxUnavailableText = (why: SandboxUnavailable, words: ProblemWords) => words.sandboxUnavailable[why];

export function sandboxBlockerText(blocker: SandboxBlocker, words: ProblemWords) {
  switch (blocker.kind) {
    case "agent-kind-coming":
      return words.sandboxAgentKindComing(blocker.agent);
    case "agent-signs-in-elsewhere":
      return words.sandboxAgentSignsInElsewhere[blocker.how](blocker.agent);
    case "pi-model-elsewhere":
      return words.sandboxPiModelElsewhere[blocker.why](blocker.agent);
    case "opencode-model-elsewhere":
      return words.sandboxOpencodeModelElsewhere[blocker.why](blocker.agent);
    case "codex-model-elsewhere":
      return words.sandboxCodexModelElsewhere[blocker.why](blocker.agent);
    case "copilot-model-elsewhere":
      return words.sandboxCopilotModelElsewhere[blocker.why](blocker.agent);
    case "antigravity-model-elsewhere":
      return words.sandboxAntigravityModelElsewhere[blocker.why](blocker.agent);
    case "worktree-points-elsewhere":
      return words.sandboxWorktreePointsElsewhere(blocker.worktree);
    case "part-is-link":
      return words.sandboxPartIsLink(blocker.part);
    case "config-read-through-link":
      return words.sandboxConfigReadThroughLink(blocker.file, blocker.link);
    case "config-includes-missing-file":
      return words.sandboxConfigIncludesMissingFile(blocker.file);
    case "config-includes-not-a-file":
      return words.sandboxConfigIncludesNotAFile(blocker.file);
    case "hooks-folder-holds-repository":
      return words.sandboxHooksFolderHoldsRepository(blocker.folder);
    case "workspace-holds-computers-own":
      return words.sandboxWorkspaceHoldsComputersOwn(blocker.folder);
    case "workspace-overlaps-sandbox-folder":
      return words.sandboxWorkspaceOverlapsSandboxFolder(blocker.folder);
    case "workspace-overlaps-sandbox-workspace":
      return words.sandboxWorkspaceOverlapsSandboxWorkspace(blocker.folder);
    case "way-through-link-sandbox-left":
      return words.sandboxWayThroughLinkSandboxLeft(blocker.link);
    case "workspace-overlaps-other-mirador":
      return words.sandboxWorkspaceOverlapsOtherMirador(blocker.folder);
    default:
      return words.sandboxWorkspace[blocker.kind];
  }
}

/** Why the sandbox's base image is no use, in plain words. */
export function unusableBaseText({ image, problem }: UnusableBase, words: ProblemWords) {
  const said = words.sandboxBaseImageUnusable;
  switch (problem.kind) {
    case "lacks":
      return said.lacks(image, problem.needs.map((need) => words.baseImageNeeds[need]));
    case "agent-fails":
      return said["agent-fails"](image, harnessLabels[problem.harness], problem.version, problem.cause);
    default:
      return said[problem.kind](image, problem.cause);
  }
}

/** Why the image the sandbox's setup made is no use, in plain words. */
export function unusableSetupText(problem: SetupImageProblem, words: ProblemWords) {
  const said = words.sandboxSetupImageUnusable;
  switch (problem.kind) {
    case "build-failed":
      return said["build-failed"](problem.said);
    case "lacks":
      return said.lacks(problem.needs.map((need) => words.baseImageNeeds[need]));
    case "agent-fails":
      return said["agent-fails"](harnessLabels[problem.harness], problem.version, problem.cause);
    case "could-not-check":
      return said["could-not-check"](problem.cause);
  }
}

function sandboxNotReadyText(why: SandboxNotReadyWhy, words: ProblemWords) {
  switch (why.kind) {
    case "unavailable":
      return sandboxUnavailableText(why.why, words);
    case "blocked":
      return sandboxBlockerText(why.blocker, words);
    case "setup-failed":
      return words.sandboxSetupFailed(why.cause);
    case "could-not-start":
      return words.sandboxCouldNotStart(why.cause);
    case "base-image-unusable":
      return unusableBaseText(why, words);
    case "setup-image-unusable":
      return unusableSetupText(why.problem, words);
    case "not-ready-in-time":
      return words.sandboxNotReadyInTime(why.seconds);
    case "too-many-held-changes":
      return words.sandboxTooManyHeldChanges(why.most);
    case "no-agent-version":
      return words.sandboxNoAgentVersion(harnessLabels[why.harness]);
    default:
      return words.sandboxNotReadyFixed[why.kind];
  }
}

const AGENT_REFUSALS: SandboxBlocker["kind"][] = [
  "agent-kind-coming",
  "agent-signs-in-elsewhere",
  "pi-model-elsewhere",
  "opencode-model-elsewhere",
  "codex-model-elsewhere",
  "copilot-model-elsewhere",
  "antigravity-model-elsewhere",
];

const refusesTheAgent = (why: SandboxNotReadyWhy) => why.kind === "blocked" && AGENT_REFUSALS.includes(why.blocker.kind);

/** A sandboxed workspace's agent that can't run there is a matter of the profile picked, which the owner can change. */
const workspaceSandboxNotReadyText = (why: SandboxNotReadyWhy, words: ProblemWords) =>
  refusesTheAgent(why) ? words.workspaceSandboxRefusesAgent(sandboxNotReadyText(why, words)) : words.workspaceSandboxNotReady(sandboxNotReadyText(why, words));

const causeText = ({ cause, causeProblem }: { cause: string; causeProblem?: HostProblem }, words: ProblemWords): string =>
  causeProblem ? problemText(causeProblem, words) : cause;

/** A problem the host described, in the language of these words. */
export function problemText(problem: HostProblem, words: ProblemWords): string {
  switch (problem.code) {
    case "could-not-resume":
      return words.couldNotResume(causeText(problem, words));
    case "could-not-set-option":
      return words.couldNotSetOption(problem.option, problem.value, causeText(problem, words));
    case "room-agent-model-not-offered":
      return words.roomAgentModelNotOffered(problem.agent, problem.model, problem.heldBack);
    case "option-change-unanswered":
      return words.optionChangeUnanswered(problem.option, problem.current, problem.value, problem.seconds);
    case "agent-cannot-load-sessions":
      return words.agentCannotLoadSessions(problem.agent);
    case "agent-cannot-fork-sessions":
      return words.agentCannotForkSessions(problem.agent);
    case "claude-program-missing":
      return words.claudeProgramMissing(problem.program);
    case "claude-program-batch-file":
      return words.claudeProgramBatchFile(problem.program);
    case "claude-program-too-old":
      return words.claudeProgramTooOld(problem.program, problem.version, problem.oldest);
    case "deepseek-needs-newer-node":
      return words.deepseekNeedsNewerNode(problem.version);
    case "deepseek-room-unconfined":
      return words.deepseekRoomUnconfined(problem.plugins);
    case "claude-not-installed":
      return words.claudeNotInstalled(problem.installFolders, problem.installCommand);
    case "profile-environment-invalid":
      return words.profileEnvironmentInvalid(problem.profile, problem.errors);
    case "agent-not-running":
      return words.agentNotRunning(problem.agent);
    case "no-such-conversation":
      return words.noSuchConversation(problem.id);
    case "agent-cannot-search-sessions":
      return words.agentCannotSearchSessions(problem.agent);
    case "agent-cannot-list-sessions":
      return words.agentCannotListSessions(problem.agent);
    case "conversation-runs-on-other-agent":
      return words.conversationRunsOnOtherAgent(problem.agent, problem.profile, problem.profileAgent);
    case "files-no-longer-kept":
      return words.filesNoLongerKept(problem.turns);
    case "agent-cannot-leave-session-behind":
      return words.agentCannotLeaveSessionBehind(problem.agent);
    case "not-a-slash-command":
      return words.notASlashCommand(problem.line);
    case "agent-has-no-such-command":
      return words.agentHasNoSuchCommand(problem.agent, problem.line);
    case "agent-has-no-sandbox-sign-in":
      return words.agentHasNoSandboxSignIn(problem.agent);
    case "agent-update-running":
      return words.agentUpdateRunning(problem.program);
    case "unknown-agent":
      return words.unknownAgent(problem.agent);
    case "profile-is-for-other-agent":
      return words.profileIsForOtherAgent(problem.profile, problem.profileAgent, problem.agent);
    case "unknown-questions-setting":
      return words.unknownQuestionsSetting(problem.value);
    case "unknown-colour":
      return words.unknownColour(problem.value);
    case "not-a-directory":
      return words.notADirectory(problem.path);
    case "unknown-canvas-use":
      return words.unknownCanvasUse(problem.value);
    case "unknown-older-after":
      return words.unknownOlderAfter(problem.value);
    case "unknown-share-lasting":
      return words.unknownShareLasting(problem.value);
    case "unknown-share-visibility":
      return words.unknownShareVisibility(problem.value);
    case "unknown-conversations-shown":
      return words.unknownConversationsShown(problem.value);
    case "unknown-side-chat-access":
      return words.unknownSideChatAccess(problem.value);
    case "unknown-keep-awake":
      return words.unknownKeepAwake(problem.value);
    case "unknown-conversation-order":
      return words.unknownConversationOrder(problem.value);
    case "unknown-plugin-update-mode":
      return words.unknownPluginUpdateMode(problem.value);
    case "unknown-keep-deleted-canvas":
      return words.unknownKeepDeletedCanvas(problem.value);
    case "unknown-workspace-colour":
      return words.unknownWorkspaceColour(problem.value);
    case "unknown-sandbox-engine":
      return words.unknownSandboxEngine(problem.value);
    case "not-an-image-name":
      return words.notAnImageName(problem.value);
    case "not-a-machine-address":
      return words.notAMachineAddress(problem.address);
    case "machine-already-added":
      return words.machineAlreadyAdded(problem.origin, problem.name);
    case "unknown-machine-colour":
      return words.unknownMachineColour(problem.value);
    case "invalid-ssh-host":
      return words.invalidSshHost(problem.value);
    case "answer-all-questions":
      return words.answerAllQuestions(problem.count);
    case "room-message-too-long":
      return words.roomMessageTooLong(problem.most);
    case "workspace-has-rooms":
      return words.workspaceHasRooms(problem.rooms);
    case "tab-terminal-limit":
      return words.tabTerminalLimit(problem.count);
    case "unknown-workspace":
      return words.unknownWorkspace(problem.id);
    case "plugin-has-no-setting":
      return words.pluginHasNoSetting(problem.plugin, problem.setting);
    case "plugin-not-turnable":
      return words.pluginNotTurnable(problem.plugin);
    case "not-a-setting-choice":
      return words.notASettingChoice(problem.value, problem.setting);
    case "plugin-setting-not-per-conversation":
      return words.pluginSettingNotPerConversation(problem.setting);
    case "app-not-installed":
      return words.appNotInstalled(problem.app);
    case "app-storage-keeps-text":
      return words.appStorageKeepsText(problem.app);
    case "app-storage-full":
      return words.appStorageFull(problem.app, problem.characters, problem.key);
    case "file-leads-outside-workspace":
      return words.fileLeadsOutsideWorkspace(problem.path);
    case "agent-did-not-change-file":
      return words.agentDidNotChangeFile(problem.path);
    case "terminal-folder-gone":
      return words.terminalFolderGone(problem.path);
    case "not-a-workspace-file":
      return words.notAWorkspaceFile(problem.path);
    case "not-a-line-number":
      return words.notALineNumber(problem.line);
    case "file-does-not-exist":
      return words.fileDoesNotExist(problem.path);
    case "file-does-not-exist-in":
      return words.fileDoesNotExistIn(problem.path, problem.workspace);
    case "file-would-run":
      return words.fileWouldRun(problem.path);
    case "no-program-for-file":
      return words.noProgramForFile(problem.path);
    case "file-cannot-open-as-text":
      return words.fileCannotOpenAsText(problem.path);
    case "not-a-regular-file":
      return words.notARegularFile(problem.path);
    case "file-cannot-be-read":
      return words.fileCannotBeRead(problem.path);
    case "executable-not-opened":
      return words.executableNotOpened(problem.file);
    case "script-program-not-found":
      return words.scriptProgramNotFound(problem.program);
    case "editor-launcher-missing":
      return words.editorLauncherMissing(problem.editor, problem.launcher);
    case "editor-command-not-found":
      return words.editorCommandNotFound(problem.program);
    case "editor-cannot-open-remote":
      return words.editorCannotOpenRemote(problem.editor);
    case "file-name-unsafe-through-cmd":
      return words.fileNameUnsafeThroughCmd(problem.path, problem.program);
    case "script-program-through-cmd":
      return words.scriptProgramThroughCmd(problem.program);
    case "git-failed":
      return words.gitFailed(problem.command, problem.directory, problem.output);
    case "snapshot-blob-unreadable":
      return words.snapshotBlobUnreadable(problem.blob, problem.directory);
    case "not-in-git-repository":
      return words.notInGitRepository(problem.directory);
    case "commit-needs-message":
      return words.commitNeedsMessage;
    case "commit-needs-files":
      return words.commitNeedsFiles;
    case "not-an-uncommitted-change":
      return words.notAnUncommittedChange(problem.path);
    case "worktree-needs-repository":
      return words.worktreeNeedsRepository(problem.directory);
    case "landing-needs-branch":
      return words.landingNeedsBranch(problem.directory);
    case "nothing-to-land":
      return words.nothingToLand(problem.branch);
    case "landing-overlaps-uncommitted":
      return words.landingOverlapsUncommitted(problem.branch, pathList(problem.paths, words));
    case "landing-rebase-while-working":
      return words.landingRebaseWhileWorking(problem.branch);
    case "landing-worktree-edits-clash":
      return words.landingWorktreeEditsClash(problem.branch, pathList(problem.paths, words));
    case "landing-conflicts":
      return words.landingConflicts(problem.branch, pathList(problem.paths, words));
    case "landing-mid-operation":
      return words.landingMidOperation(problem.directory);
    case "save-path-absolute":
      return words.savePathAbsolute(problem.name);
    case "save-path-outside":
      return words.savePathOutside(problem.name);
    case "save-path-is-folder":
      return words.savePathIsFolder(problem.name);
    case "save-already-there":
      return words.saveAlreadyThere(problem.path);
    case "save-path-part-is-file":
      return words.savePathPartIsFile(problem.name);
    case "config-file-must-be-object":
      return words.configFileMustBeObject(problem.path);
    case "tailscale-serve-exited":
      return words.tailscaleServeExited(problem.exitCode);
    case "machine-certificate-not-its-own":
      return words.machineCertificateNotItsOwn(problem.machine, problem.hostname);
    case "machine-did-not-answer":
      return words.machineDidNotAnswer(problem.machine);
    case "machine-unreachable-now":
      return words.machineUnreachableNow(problem.machine);
    case "peer-to-peer-did-not-start-here":
      return problem.environmentBinary === null ? words.peerToPeerDidNotStartHere : words.environmentPeerToPeerDidNotStart(problem.environmentBinary);
    case "machine-needs-whole-invite":
      return words.machineNeedsWholeInvite(problem.machine);
    case "invite-from-another-machine":
      return words.inviteFromAnotherMachine(problem.machine);
    case "dial-folder-too-long":
      return words.dialFolderTooLong(problem.folder);
    case "dial-folder-unusable-character":
      return words.dialFolderUnusableCharacter(problem.folder);
    case "dial-folder-not-own":
      return words.dialFolderNotOwn(problem.folder);
    case "machine-certificate-untrusted":
      return words.machineCertificateUntrusted(problem.machine);
    case "machine-gave-no-token":
      return words.machineGaveNoToken(problem.machine);
    case "machine-joined-as-person":
      return words.machineJoinedAsPerson(problem.machine);
    case "machine-ignored-room-invite":
      return words.machineIgnoredRoomInvite(problem.machine);
    case "machine-authority-not-in-link":
      return words.machineAuthorityNotInLink(problem.machine);
    case "machine-authority-not-in-tunnel-link":
      return words.machineAuthorityNotInTunnelLink(problem.machine);
    case "invite-address-unprotected":
      return words.inviteAddressUnprotected(problem.address);
    case "machine-authority-changed":
      return words.machineAuthorityChanged(problem.machine);
    case "join-request-denied":
      return words.joinRequestDenied(problem.machine);
    case "join-request-timed-out":
      return words.joinRequestTimedOut(problem.machine);
    case "git-ls-remote-failed":
      return words.gitLsRemoteFailed(problem.output);
    case "plugin-renamed":
      return words.pluginRenamed(problem.name, problem.installedName, problem.folder);
    case "git-fetch-failed":
      return words.gitFetchFailed(problem.output);
    case "git-clone-failed":
      return words.gitCloneFailed(problem.output);
    case "repo-is-not-a-plugin":
      return words.repoIsNotAPlugin(causeText(problem, words));
    case "plugin-tag-version-mismatch":
      return words.pluginTagVersionMismatch(problem.tag, problem.release, problem.version);
    case "plugin-release-moved":
      return problem.found === null ? words.pluginReleaseGone(problem.release, problem.pinned) : words.pluginReleaseMoved(problem.release, problem.pinned, problem.found);
    case "plugin-release-revoked":
      return words.pluginReleaseRevoked(problem.reason);
    case "plugin-build-failed":
      return words.pluginBuildFailed(problem.command, problem.output);
    case "plugin-invalid-after-build":
      return words.pluginInvalidAfterBuild(causeText(problem, words));
    case "plugin-invalid-after-cloning":
      return words.pluginInvalidAfterCloning(causeText(problem, words));
    case "plugin-folder-taken":
      return words.pluginFolderTaken(problem.name);
    case "plugin-name-taken":
      return words.pluginNameTaken(problem.folder, problem.name);
    case "plugin-not-installed":
      return words.pluginNotInstalled(problem.folder);
    case "plugin-not-from-git":
      return words.pluginNotFromGit(problem.folder);
    case "plugin-has-nothing-to-update-from":
      return words.pluginHasNothingToUpdateFrom(problem.folder);
    case "plugin-name-already-used":
      return words.pluginNameAlreadyUsed(problem.name);
    case "plugin-tool-name-reserved":
      return words.pluginToolNameReserved(problem.tool);
    case "plugin-tool-name-taken":
      return words.pluginToolNameTaken(problem.tool, problem.plugin);
    case "plugin-api-too-new":
      return words.pluginApiTooNew(problem.api, problem.newest);
    case "plugin-canvas-needs-newer-api":
      return words.pluginCanvasNeedsNewerApi(problem.brought, problem.named);
    case "plugin-profile-settings-needs-newer-api":
      return words.pluginProfileSettingsNeedsNewerApi(problem.brought, problem.named);
    case "plugin-file-outside-folder":
      return words.pluginFileOutsideFolder(problem.path);
    case "plugin-file-missing":
      return words.pluginFileMissing(problem.path);
    case "plugin-host-module-missing-exports":
      return words.pluginHostModuleMissingExports(problem.names);
    case "plugin-tasks-unusable":
      return words.pluginTasksUnusable(problem.tasks);
    case "item-plugin-not-installed":
      return words.itemPluginNotInstalled(problem.plugin);
    case "plugin-takes-no-actions":
      return words.pluginTakesNoActions(problem.plugin);
    case "newer-version-git-failed":
      return words.newerVersionGitFailed(problem.command, problem.exitCode);
    case "newer-version-fetch-failed":
      return words.newerVersionFetchFailed(problem.upstream);
    case "newer-version-github-answered":
      return words.newerVersionGithubAnswered(problem.status);
    case "diff-too-many-lines":
      return words.diffTooManyLines(problem.lines);
    case "statusline-timed-out":
      return words.statuslineTimedOut(problem.seconds);
    case "statusline-exited":
      return words.statuslineExited(problem.exitCode, problem.firstError);
    case "image-at-most":
      return words.imageAtMost(problem.megabytes);
    case "image-type-unsupported":
      return words.imageTypeUnsupported(problem.type);
    case "dropped-file-at-most":
      return words.droppedFileAtMost(problem.megabytes);
    case "dropped-file-name-unusable":
      return words.droppedFileNameUnusable(problem.name);
    case "voice-engine-model-being-removed":
      return words.voiceEngineModelBeingRemoved(problem.model);
    case "voice-engine-model-downloading":
      return words.voiceEngineModelDownloading(problem.model);
    case "voice-engine-model-not-on-mac":
      return words.voiceEngineModelNotOnMac(problem.model);
    case "voice-profile-has-no-key":
      return words.voiceProfileHasNoKey(problem.profile);
    case "speech-server-timed-out":
      return words.speechServerTimedOut(problem.minutes);
    case "voice-model-timed-out":
      return words.voiceModelTimedOut(problem.minutes, problem.askNotToThink);
    case "reply-voice-server-timed-out":
      return words.replyVoiceServerTimedOut(problem.minutes);
    case "speech-server-answered":
      return words.speechServerAnswered(problem.status, problem.detail);
    case "voice-model-answered":
      return words.voiceModelAnswered(problem.status, problem.detail);
    case "reply-voice-server-answered":
      return words.replyVoiceServerAnswered(problem.status, problem.detail);
    case "voice-model-ran-out-of-room":
      return words.voiceModelRanOutOfRoom(problem.askNotToThink);
    case "reply-voice-wav-unreadable":
      return words.replyVoiceWavUnreadable(problem.format, problem.bits);
    case "engine-speech-server-stopped-starting":
      return words.engineSpeechServerStoppedStarting(problem.log);
    case "engine-voice-model-server-stopped-starting":
      return words.engineVoiceModelServerStoppedStarting(problem.log);
    case "engine-speaking-server-stopped-starting":
      return words.engineSpeakingServerStoppedStarting(problem.log);
    case "engine-speech-server-start-timed-out":
      return words.engineSpeechServerStartTimedOut(problem.seconds);
    case "engine-voice-model-server-start-timed-out":
      return words.engineVoiceModelServerStartTimedOut(problem.seconds);
    case "engine-speaking-server-start-timed-out":
      return words.engineSpeakingServerStartTimedOut(problem.seconds);
    case "engine-has-no-such-model":
      return words.engineHasNoSuchModel(problem.model);
    case "engine-files-list-failed":
      return words.engineFilesListFailed(problem.host, problem.status, problem.repo);
    case "engine-file-outside-model-folder":
      return words.engineFileOutsideModelFolder(problem.repo, problem.path);
    case "engine-needs-space":
      return words.engineNeedsSpace(problem.needed, problem.free);
    case "engine-download-answered":
      return words.engineDownloadAnswered(problem.host, problem.status, problem.url);
    case "engine-command-failed":
      return words.engineCommandFailed(problem.command, problem.lastError, problem.exitCode);
    case "engine-download-differs":
      return words.engineDownloadDiffers(problem.url);
    case "engine-adding-failed":
      return words.engineAddingFailed(problem.models, causeText(problem, words));
    case "not-a-language-code":
      return words.notALanguageCode(problem.language);
    case "unloading-minutes":
      return words.unloadingMinutes(problem.most);
    case "engine-could-not-reach":
      return words.engineCouldNotReach(problem.host, problem.cause);
    case "engine-download-host-busy":
      return words.engineDownloadHostBusy(problem.host, problem.status);
    case "engine-download-broke-off":
      return words.engineDownloadBrokeOff(problem.url);
    case "engine-download-wrong-size":
      return words.engineDownloadWrongSize(problem.url, problem.bytes);
    case "plugin-window-needs-newer-api":
      return words.pluginWindowNeedsNewerApi(problem.brought, problem.named);
    case "workspace-tab-needs-newer-api":
      return words.workspaceTabNeedsNewerApi(problem.brought, problem.named);
    case "room-tab-needs-newer-api":
      return words.roomTabNeedsNewerApi(problem.brought, problem.named);
    case "plugin-background-needs-newer-api":
      return words.pluginBackgroundNeedsNewerApi(problem.brought, problem.named);
    case "plugin-typed-settings-need-newer-api":
      return words.pluginTypedSettingsNeedNewerApi(problem.brought, problem.named);
    case "plugin-switch-needs-newer-api":
      return words.pluginSwitchNeedsNewerApi(problem.brought, problem.named);
    case "plugin-required-setting-needs-newer-api":
      return words.pluginRequiredSettingNeedsNewerApi(problem.brought, problem.named);
    case "plugin-profile-setting-groups-need-newer-api":
      return words.pluginProfileSettingGroupsNeedNewerApi(problem.brought, problem.named);
    case "plugin-setting-layout-needs-newer-api":
      return words.pluginSettingLayoutNeedsNewerApi(problem.brought, problem.named);
    case "plugin-describe-settings-needs-newer-api":
      return words.pluginDescribeSettingsNeedsNewerApi(problem.brought, problem.named);
    case "plugin-workspace-transfer-needs-newer-api":
      return words.pluginWorkspaceTransferNeedsNewerApi(problem.brought, problem.named);
    case "plugin-guide-needs-newer-api":
      return words.pluginGuideNeedsNewerApi(problem.brought, problem.named);
    case "plugin-scope-needs-newer-api":
      return words.pluginScopeNeedsNewerApi(problem.brought, problem.named);
    case "plugin-statusline-needs-newer-api":
      return words.pluginStatuslineNeedsNewerApi(problem.brought, problem.named);
    case "plugin-context-hint-needs-newer-api":
      return words.pluginContextHintNeedsNewerApi(problem.brought, problem.named);
    case "plugin-conversation-spend-needs-newer-api":
      return words.pluginConversationSpendNeedsNewerApi(problem.brought, problem.named);
    case "canvas-host-module-needs":
      return words.canvasHostModuleNeeds(problem.needs.map((need) => problemText(need, words)));
    case "canvas-need-item-shape":
      return words.canvasNeedItemShape(problem.item, problem.placements);
    case "canvas-need-item-opens-with-room":
      return words.canvasNeedItemOpensWithRoom(problem.item, problem.rooms);
    case "canvas-need-tool-name":
      return words.canvasNeedToolName(problem.tool);
    case "canvas-need-tool-shape":
      return words.canvasNeedToolShape(problem.tool);
    case "canvas-need-command-shape":
      return words.canvasNeedCommandShape(problem.tool);
    case "plugin-command-needs-newer-api":
      return words.pluginCommandNeedsNewerApi(problem.brought, problem.named);
    case "plugin-command-unknown":
      return words.pluginCommandUnknown(problem.command);
    case "plugin-off-for-profile":
      return words.pluginOffForProfile(problem.plugin, problem.profile);
    case "plugin-off-for-workspace":
      return words.pluginOffForWorkspace(problem.plugin, problem.workspace);
    case "plugin-off-for-sandbox":
      return words.pluginOffForSandbox(problem.plugin);
    case "command-arguments-syntax":
      return words.commandArgumentsSyntax(problem.near);
    case "command-argument-unknown":
      return problem.known.length === 0 ? words.commandTakesNothing(problem.argument) : words.commandArgumentUnknown(problem.argument, problem.known);
    case "command-arguments-missing":
      return words.commandArgumentsMissing(problem.missing.map((name) => `${name}=…`));
    case "agent-gone":
      return words.agentGone(problem.agent, goneText(problem.gone, words));
    case "prelaunch-failed":
      return problem.mixedIn
        ? words.prelaunchFailedBesideAnother(problem.agent, prelaunchText(problem.failure, words), problem.mixedIn)
        : words.prelaunchFailed(problem.agent, prelaunchText(problem.failure, words), problem.output);
    case "environment-command-failed":
      return words.environmentCommandFailed(problem.profile, problem.variable, prelaunchText(problem.failure, words), problem.output);
    case "environment-command-printed-nothing":
      return words.environmentCommandPrintedNothing(problem.profile, problem.variable);
    case "profile-test-unanswered":
      return words.profileTestUnanswered(problem.seconds);
    case "sandbox-not-ready":
      return words.sandboxNotReady(sandboxNotReadyText(problem.why, words));
    case "workspace-sandbox-not-ready":
      return workspaceSandboxNotReadyText(problem.why, words);
    case "settings-file-newer":
      return words.settingsFileNewer(problem.version, problem.newest);
    case "settings-entry-invalid":
      return problem.name === null ? words.settingsPartInvalid(problem.field) : words.settingsFieldInvalid(words.settingsEntry[problem.kind](problem.name), problem.field);
    case "settings-entry-twice":
      return words.settingsEntryTwice(words.settingsEntry[problem.kind](problem.name));
    case "settings-profile-other-agent":
      return words.settingsProfileOtherAgent(problem.profile, problem.agent, problem.fileAgent);
    case "settings-value-not-writable":
      return words.settingsValueNotWritable(problem.profile, problem.variable);
    case "settings-profile-missing":
      return words.settingsProfileMissing(problem.neededBy, problem.profile);
    case "settings-folder-missing":
      return words.settingsFolderMissing(problem.path);
    case "settings-plugin-not-portable":
      return words.settingsPluginNotPortable(problem.plugin);
    case "settings-plugin-data-skipped":
      return words.settingsPluginDataSkipped(problem.plugin, problem.workspace);
    case "settings-item-failed":
      return words.settingsItemFailed(problem.name, causeText(problem, words));
    case "export-path-is-folder":
      return words.exportPathIsFolder(problem.name);
    case "room-gif-at-most":
      return words.roomGifAtMost(problem.megabytes);
    case "room-gif-search-failed":
      return words.roomGifSearchFailed(problem.detail);
    case "room-gif-fetch-failed":
      return words.roomGifFetchFailed(problem.detail);
    case "room-emoji-at-most":
      return words.roomEmojiAtMost(problem.kilobytes);
    case "room-emoji-limit":
      return words.roomEmojiLimit(problem.most);
    default:
      return words.fixed[problem.code];
  }
}

/** An error the host sent: in the page's language when the host described it, else as it came, e.g. from the agent. */
/** A newer host's problem this page has no words for is said in the host's English. */
export const errorText = ({ message, problem }: { message: string; problem?: HostProblem }, words: ProblemWords) =>
  (problem && problemText(problem, words)) || message;
