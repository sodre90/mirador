import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Conversation, Profile } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import {
  ENV_MOST,
  ENV_VALUE_MOST,
  envText,
  envTextIn,
  hasOwnSandboxImage,
  HELD_CHANGES_MOST,
  isImageName,
  narrowsSandbox,
  roomSandbox,
  SANDBOX_FILE,
  SANDBOX_NETWORKS,
  sameImageSetup,
  sandboxFileText,
  SETUP_MOST,
  setupIn,
  sharesKernel,
  type EnvLineProblem,
  type HeldChange,
  type HeldChangeAnswer,
  type HeldChangeText,
  type SandboxBlocker,
  type SandboxCheck,
  type SandboxFolders,
  type SandboxKind,
  type SandboxOwner,
  type SandboxSetting,
  type SandboxSetup,
} from "../shared/sandbox.ts";
import { ALSO_REACHES_MOST, alsoReachesText, alsoReachesTextIn, type PlaceProblem } from "../shared/sandbox-places.ts";
import { DiffView } from "./Chat.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { MeaningMark, RoomSection } from "./RoomSection.tsx";
import { SetupSteps } from "./SandboxSetupSteps.tsx";
import { connection } from "./connection.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { choseToOpen, OPEN_TAKES_PRESSES_AFTER_MS } from "./outside-links.ts";
import {
  sandboxBlockerText,
  sandboxUnavailableText,
} from "./problem-text.ts";
import { KeptCachesField } from "./SandboxCaches.tsx";
import { SandboxFolderList } from "./SandboxFolders.tsx";
import { sandboxPageBadges, sandboxPendingBanners } from "./sandbox-badges.ts";
import { roomAskerOf } from "./sandbox-connection-text.ts";
import { SandboxNetworkActivityPage } from "./SandboxNetworkActivity.tsx";
import { SandboxSignInPanel } from "./SandboxSignInPanel.tsx";
import { ImageFileField, type ImageFileOfSandbox } from "./SandboxImageFile.tsx";
import { settingsPanel, SettingsPageList } from "./SettingsPages.tsx";
import type { SandboxPage } from "./i18n/en/shell.ts";
import { withHomeAsTilde } from "./workspace-folder.ts";
import { useSentChoice } from "./sent-choice.ts";
import { useTypingAidAttributes } from "./typing-aids.ts";
import { profileToSignIn } from "./workspace-sandbox-check.ts";
import {
  nameOf,
  roomStartsAfreshText,
  StartsAfreshWarning,
  useChangeStartingAfresh,
  workingThere,
} from "./RoomAgentSetup.tsx";

const words = t.rooms.sandbox;
const heldWords = t.rooms.held;

/** What the host's check of the room hangs on: its workspace, and its agents with what each is given. */
function checkedAgainst(room: Room, profiles: Profile[]) {
  const agents = room.agents.map(
    ({ profileId, brought, variables, wholeHostEnvironment }) => {
      const profile = profiles.find(({ id }) => id === profileId);
      return [
        profileId,
        Boolean(brought),
        variables,
        wholeHostEnvironment,
        profile?.harness,
        profile?.environment,
        profile?.sandboxSignedIn === true,
      ];
    },
  );
  return JSON.stringify([room.workspaceId, agents]);
}

/** Whether this computer and the room can have a sandbox, asked again whenever the room's workspace or agents change. */
function useRoomSandboxCheck(room: Room, profiles: Profile[]) {
  const [check, setCheck] = useState<SandboxCheck | null>(null);
  const against = checkedAgainst(room, profiles);
  useEffect(() => {
    let wanted = true;
    connection
      .sendAndAwait(
        (requestId) => ({
          type: "room.check-sandbox",
          requestId,
          roomId: room.id,
        }),
        (message, requestId) =>
          message.type === "room.sandbox-checked" &&
          message.requestId === requestId
            ? { availability: message.availability, blockers: message.blockers }
            : undefined,
      )
      .then(
        (got) => wanted && setCheck(got),
        () => {},
      );
    return () => {
      wanted = false;
    };
  }, [room.id, against]);
  return check;
}

/** What stands in the sandbox's way, in plain words: this computer's reason alone, or else the room's or workspace's. */
export const reasonsOf = ({ availability, blockers }: SandboxCheck) =>
  availability.available
    ? blockers.map((blocker) => sandboxBlockerText(blocker, t.problems))
    : [sandboxUnavailableText(availability.why, t.problems)];

/** The kind of sandbox this computer gives, where it gives any. */
export const kindOf = (check: SandboxCheck | null): SandboxKind | null =>
  check?.availability.available ? check.availability.kind : null;

/** Whether this computer's sandbox runs outside the SELinux confinement Linux enforces here. */
export const outsideSelinux = (check: SandboxCheck | null) => check?.availability.available === true && check.availability.kind !== "apple-container" && check.availability.selinuxEnforcing;

/**
 * The image a sandbox's VM runs on: the owner's own, by its name, or, where none is named, the one the placeholder says.
 * A name typed is used once the owner says so, and only where it is an image's name.
 */
export function BaseImageField({
  id,
  label = words.baseImage.label,
  baseImage,
  placeholder,
  kind,
  disabled,
  onUse,
  confirmation = null,
}: {
  id: string;
  label?: string;
  baseImage: string | null;
  placeholder: string;
  kind: SandboxKind | null;
  disabled: boolean;
  onUse: (baseImage: string | null) => void;
  confirmation?: ReactNode;
}) {
  const [typed, setTyped] = useState(baseImage ?? "");
  const typingAidAttributes = useTypingAidAttributes();
  useEffect(() => {
    setTyped(baseImage ?? "");
  }, [baseImage]);
  const name = typed.trim();
  const isName = name === "" || isImageName(name);
  const changed = name !== (baseImage ?? "");
  const inputId = `${id}-sandbox-base-image`;
  const needsId = `${inputId}-needs`;
  const use = () => {
    if (isName && changed) onUse(name === "" ? null : name);
  };
  return (
    <div className="room-sandbox-base-image">
      <label htmlFor={inputId}>{label}</label>
      <div className="room-sandbox-base-image-row">
        <input
          {...typingAidAttributes}
          id={inputId}
          value={typed}
          placeholder={placeholder}
          spellCheck={false}
          aria-invalid={!isName}
          aria-describedby={kind === null ? undefined : needsId}
          disabled={disabled}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            use();
          }}
        />
        <button
          type="button"
          disabled={disabled || !isName || !changed}
          onClick={use}
        >
          {words.baseImage.use}
        </button>
      </div>
      {!isName && (
        <p className="room-sandbox-base-image-invalid" role="alert">
          {words.baseImage.notAName}
        </p>
      )}
      {kind !== null && (
        <p className="hint" id={needsId}>
          {words.baseImage.needs[kind]}
        </p>
      )}
      {confirmation}
    </div>
  );
}

/** What a sandbox sharing this computer's kernel keeps the agents from, and what not, said before it is turned on. */
/**
 * What makes the image the sandbox runs on out of its base image: shell commands and variables, used once the owner says
 * so and only where each line of the variables gives one a setup may; and the same as the file a repository describes it in.
 */
function envLineProblemText({ line, name, problem }: EnvLineProblem) {
  switch (problem) {
    case "not-a-name":
      return words.imageSetup.notAVariable(line);
    case "set-by-sandbox":
      return words.imageSetup.setBySandbox(name);
    case "value-too-long":
      return words.imageSetup.valueTooLong(name, ENV_VALUE_MOST);
    case "past-the-most":
      return words.imageSetup.pastTheMost(line, ENV_MOST);
  }
}

/**
 * The image a sandbox runs on — its base image, shell commands and variables — saved together as one change so
 * switching base image and setup commands together starts conversations afresh and builds the image once.
 */
export function SandboxImageField({
  id,
  setting,
  savedSetting = setting,
  placeholder,
  kind,
  disabled,
  onUse,
  confirmation = null,
}: {
  id: string;
  setting: SandboxSetting;
  /** The setting already sent to the host, so the copy button never shows for an unconfirmed change. */
  savedSetting?: SandboxSetting;
  placeholder: string;
  kind: SandboxKind | null;
  disabled: boolean;
  onUse: (image: Pick<SandboxSetting, "baseImage" | "setup" | "env">) => void;
  confirmation?: ReactNode;
}) {
  const savedBaseImage = setting.baseImage ?? "";
  const savedCommands = setting.setup.join("\n");
  const savedVariables = envText(setting.env);
  const [typedBase, setTypedBase] = useState(savedBaseImage);
  const [commands, setCommands] = useState(savedCommands);
  const [variables, setVariables] = useState(savedVariables);
  const typingAidAttributes = useTypingAidAttributes();
  useEffect(() => {
    setTypedBase(savedBaseImage);
    setCommands(savedCommands);
    setVariables(savedVariables);
  }, [savedBaseImage, savedCommands, savedVariables]);
  const baseName = typedBase.trim();
  const isName = baseName === "" || isImageName(baseName);
  const baseImage = baseName === "" ? null : baseName;
  const setup = setupIn(commands.split("\n"));
  const { env, problems } = envTextIn(variables);
  const tooLong = commands.length > SETUP_MOST;
  const usable = isName && problems.length === 0 && !tooLong;
  const changed = baseImage !== setting.baseImage || !sameImageSetup({ setup, env }, setting);
  const [baseId, commandsId, variablesId] = [`${id}-sandbox-base-image`, `${id}-sandbox-setup-commands`, `${id}-sandbox-setup-variables`];
  const save = () => {
    if (usable && changed) onUse({ baseImage, setup, env });
  };
  return (
    <div className="room-sandbox-image-setup">
      <div className="sandbox-field-heading">
        <label htmlFor={baseId}>{words.baseImage.label}</label>
        {kind !== null && <MeaningMark of={words.baseImage.label} text={words.baseImage.needs[kind]} />}
      </div>
      <input
        {...typingAidAttributes}
        id={baseId}
        value={typedBase}
        placeholder={placeholder}
        spellCheck={false}
        aria-invalid={!isName}
        disabled={disabled}
        onChange={(event) => setTypedBase(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          save();
        }}
      />
      {!isName && (
        <p className="room-sandbox-base-image-invalid" role="alert">
          {words.baseImage.notAName}
        </p>
      )}
      <div className="sandbox-field-heading">
        <label htmlFor={commandsId}>{words.imageSetup.label}</label>
        <MeaningMark of={words.imageSetup.label} text={words.imageSetup.hint} />
      </div>
      <textarea
        {...typingAidAttributes}
        id={commandsId}
        rows={4}
        value={commands}
        placeholder={words.imageSetup.placeholder}
        spellCheck={false}
        aria-invalid={tooLong}
        disabled={disabled}
        onChange={(event) => setCommands(event.target.value)}
      />
      <div className="sandbox-field-heading">
        <label htmlFor={variablesId}>{words.imageSetup.variablesLabel}</label>
        <MeaningMark of={words.imageSetup.variablesLabel} text={words.imageSetup.variablesHint} />
      </div>
      <textarea
        {...typingAidAttributes}
        id={variablesId}
        rows={2}
        value={variables}
        placeholder={words.imageSetup.variablesPlaceholder}
        spellCheck={false}
        aria-invalid={problems.length > 0}
        disabled={disabled}
        onChange={(event) => setVariables(event.target.value)}
      />
      {(tooLong || problems.length > 0) && (
        <ul className="room-sandbox-image-setup-invalid" role="alert">
          {tooLong && <li>{words.imageSetup.tooLong(SETUP_MOST)}</li>}
          {problems.map(({ line, name, problem }) => (
            <li key={line}>{envLineProblemText({ line, name, problem })}</li>
          ))}
        </ul>
      )}
      <div className="room-sandbox-image-setup-actions">
        <button type="button" disabled={disabled || !usable || !changed} onClick={save}>
          {words.imageSetup.save}
        </button>
        {hasOwnSandboxImage(savedSetting) && <CopyButton text={sandboxFileText(savedSetting)} label={words.imageSetup.copyFile(SANDBOX_FILE)} />}
      </div>
      {confirmation}
    </div>
  );
}

function SharedKernelWarning({
  kind,
  withoutSelinux,
  confirmation,
  onConfirm,
  onKeepOff,
}: {
  kind: SandboxKind;
  withoutSelinux: boolean;
  confirmation: string;
  onConfirm: () => void;
  onKeepOff?: () => void;
}) {
  return (
    <div className="room-sandbox-shared-kernel" role="alert">
      <p>{words.sharedKernel.warning(words.engines[kind])}</p>
      {withoutSelinux && (
        <p className="room-sandbox-without-selinux">
          {words.sharedKernel.withoutSelinux}
        </p>
      )}
      {!onKeepOff && <p>{words.sharedKernel.turnsFailUntilAllowed}</p>}
      <button type="button" className="primary" onClick={onConfirm}>
        {confirmation}
      </button>
      {onKeepOff && (
        <button type="button" className="link" onClick={onKeepOff}>
          {words.sharedKernel.keepOff}
        </button>
      )}
    </div>
  );
}

/** What a room's or workspace's sandbox switch says of its own. */
export interface SandboxSwitchWords {
  turnOn: string;
  checking: string;
  /** The option under which the agents still ask: the room's preset, or their profile's mode. */
  stillAsks: string;
  /** What working freely vs asking as the profile or room preset says means. */
  workFreelyMeaning: string;
  /** Who else's agents reach what the sandbox does, where anyone's. */
  othersReachToo?: string;
}

/** What the sandbox reaches, which changes at once, in turns under way too, so no change of it waits for the owner to confirm it. */
export function NetworkChoice({
  id,
  owner,
  setting,
  active = setting.on,
  othersReachToo,
}: {
  id: string;
  owner: SandboxOwner;
  setting: SandboxSetting;
  active?: boolean;
  othersReachToo?: string;
}) {
  const labelId = `${id}-sandbox-network`;
  const [network, choose] = useSentChoice(setting.network, (chosen) =>
    connection.send({ type: "sandbox.set-network", owner, network: chosen }),
  );
  const meaning = (network === "closed"
    ? [words.network.meaning.internet, words.network.meaning.everything, othersReachToo]
    : [words.network.meaning[network], othersReachToo]
  ).filter((part): part is string => Boolean(part));
  return (
    <>
      <RoomSection className="room-sandbox-network" title={words.network.label} titleId={labelId} meaning={meaning}>
        <div className="room-sandbox-work" role="radiogroup" aria-labelledby={labelId}>
          {SANDBOX_NETWORKS.map((each) => (
            <label key={each} className="room-agent-choice">
              <input
                type="radio"
                name={labelId}
                checked={network === each}
                disabled={!active}
                onChange={() => choose(each)}
              />
              {words.network.choices[each]}
            </label>
          ))}
        </div>
      </RoomSection>
      <AlsoReachesField id={id} owner={owner} setting={setting} active={active} />
    </>
  );
}

function placeProblemText({ line, written, problem }: PlaceProblem) {
  switch (problem) {
    case "not-a-place":
      return words.network.alsoReaches.notAPlace(line);
    case "never-reached":
      return words.network.alsoReaches.neverReached(written);
    case "past-the-most":
      return words.network.alsoReaches.pastTheMost(line, ALSO_REACHES_MOST);
  }
}

const ALSO_REACHES_ROWS_LEAST = 4;
const ALSO_REACHES_ROWS_MOST = 15;

/**
 * The places the sandbox also reaches, one a line: saved once the owner says so and only where each line names one it
 * may, and then at once, in turns under way too.
 */
function AlsoReachesField({ id, owner, setting, active }: { id: string; owner: SandboxOwner; setting: SandboxSetting; active: boolean }) {
  const saved = alsoReachesText(setting.alsoReaches);
  const [text, setText] = useState(saved);
  const typingAidAttributes = useTypingAidAttributes();
  useEffect(() => {
    setText(saved);
  }, [saved]);
  const { alsoReaches, problems } = alsoReachesTextIn(text);
  const changed = alsoReachesText(alsoReaches) !== saved;
  const rows = Math.min(ALSO_REACHES_ROWS_MOST, Math.max(ALSO_REACHES_ROWS_LEAST, text.split("\n").length));
  const fieldId = `${id}-sandbox-also-reaches`;
  const apply = () => connection.send({ type: "sandbox.set-also-reaches", owner, alsoReaches });
  return (
    <div className="room-sandbox-also-reaches">
      <div className="sandbox-field-heading">
        <label htmlFor={fieldId}>{words.network.alsoReaches.label}</label>
        <MeaningMark of={words.network.alsoReaches.label} text={words.network.alsoReaches.hint} />
      </div>
      <textarea
        {...typingAidAttributes}
        id={fieldId}
        rows={rows}
        value={text}
        placeholder={words.network.alsoReaches.placeholder}
        spellCheck={false}
        aria-invalid={problems.length > 0}
        disabled={!active}
        onChange={(event) => setText(event.target.value)}
      />
      {problems.length > 0 && (
        <ul className="room-sandbox-also-reaches-invalid" role="alert">
          {problems.map((problem) => (
            <li key={problem.line}>{placeProblemText(problem)}</li>
          ))}
        </ul>
      )}
      <div className="room-sandbox-also-reaches-actions">
        <button type="button" disabled={!active || problems.length > 0 || !changed} onClick={apply}>
          {words.network.alsoReaches.apply}
        </button>
      </div>
    </div>
  );
}

/** Which control of a sandbox's settings proposed the change waiting for confirmation, so the warning sits right under it. */
export type SandboxChangeOrigin = "header" | "work" | "image";

/**
 * The state of a sandbox switch: what it is set to, the change waiting on the owner where one starts conversations
 * afresh, and the kind of sandbox this computer gives and what it keeps the agents from. Shared by the room's
 * `SandboxSwitch` and the workspace's sidebar pages, which arrange the same pieces differently.
 */
export function useSandboxSwitch({
  id,
  setting,
  check,
  send,
  startsAfresh,
  keepSharedKernelOnOff = false,
}: {
  id: string;
  setting: SandboxSetting;
  check: SandboxCheck | null;
  send: (sandbox: SandboxSetting) => void;
  /** What starts afresh on a change: the agents or conversations at work. */
  startsAfresh: string[] | ((next: SandboxSetting) => string[]);
  /** True while turning the workspace switch off still leaves sandboxed conversations running in it. */
  keepSharedKernelOnOff?: boolean;
}) {
  const { shown, saved, change, pending, confirm: confirmChange, keep: keepChange } = useChangeStartingAfresh(setting, send);
  const [askingToShareKernel, setAskingToShareKernel] = useState(false);
  const [pendingOrigin, setPendingOrigin] = useState<SandboxChangeOrigin | null>(null);
  const affectedBy = (next: SandboxSetting) => (typeof startsAfresh === "function" ? startsAfresh(next) : startsAfresh);
  const choose = (sandbox: SandboxSetting, origin: SandboxChangeOrigin = "header") => {
    const affected = affectedBy(sandbox);
    setPendingOrigin(affected.length > 0 ? origin : null);
    change(sandbox, affected, narrowsSandbox(setting, sandbox));
  };
  const confirm = () => {
    setPendingOrigin(null);
    confirmChange();
  };
  const keep = () => {
    setPendingOrigin(null);
    keepChange();
  };
  const reasons = check ? reasonsOf(check) : [];
  const turnsOn = check !== null && reasons.length === 0;
  const reasonsId = `${id}-sandbox-reasons`;
  const kind = kindOf(check);
  const kernelShared = kind !== null && sharesKernel(kind);
  const withoutSelinux = outsideSelinux(check);
  const turn = (on: boolean) => {
    const needsApproval = on && kernelShared && !shown.allowsSharedKernel;
    setAskingToShareKernel(needsApproval);
    if (!needsApproval) {
      choose({ ...shown, on, allowsSharedKernel: on ? shown.allowsSharedKernel : keepSharedKernelOnOff ? shown.allowsSharedKernel : false }, "header");
    }
  };
  const turnOnSharingKernel = () => {
    setAskingToShareKernel(false);
    choose({ ...shown, on: true, allowsSharedKernel: true }, "header");
  };
  return {
    shown, saved, pending, pendingOrigin: pending ? pendingOrigin : null, confirm, keep, choose, turn,
    reasons, turnsOn, reasonsId, kind, kernelShared, withoutSelinux,
    askingToShareKernel, setAskingToShareKernel, turnOnSharingKernel,
    startsAfresh: pending ? affectedBy(pending.value) : affectedBy(shown), check,
  };
}

export type SandboxSwitchControl = ReturnType<typeof useSandboxSwitch>;

/**
 * The pinned top of a sandbox switch: the on/off switch with what keeps it off, the kind of sandbox this computer
 * gives, how far setting it up stands, and the warnings that must be answered before it runs. Shown above the pages.
 */
export function SandboxSwitchHeader({
  id,
  control,
  switchWords,
  setup,
  active = control.shown.on,
  whileOff = null,
  whileOn = null,
  reasonAction,
}: {
  id: string;
  control: SandboxSwitchControl;
  switchWords: SandboxSwitchWords;
  setup: SandboxSetup;
  /** Whether the sandbox is active (switched on, or holding conversations even while switched off for new ones). */
  active?: boolean;
  /** What to choose before turning it on, shown under the switch while it is saved off and not confirming a change. */
  whileOff?: ReactNode;
  /** What to choose before turning it off, shown under the switch while it is saved on and not confirming a change. */
  whileOn?: ReactNode;
  /** What the owner can do about a reason, shown with it. */
  reasonAction?: (blocker: SandboxBlocker) => ReactNode;
}) {
  const reasonBlockers = control.check?.availability.available ? control.check.blockers : [];
  const { shown, saved, pending, choose, turn, reasons, turnsOn, reasonsId, kind, kernelShared, withoutSelinux, askingToShareKernel, setAskingToShareKernel, turnOnSharingKernel } = control;
  const turnsFailUntilId = `${reasonsId}-until`;
  const reasonTextId = (index: number) => `${reasonsId}-${index}`;
  const describedByReasonsAlone = [...(active ? [turnsFailUntilId] : []), ...reasons.map((_, index) => reasonTextId(index))].join(" ");
  return (
    <>
      <label className="room-agent-choice">
        <input
          type="checkbox"
          role="switch"
          checked={shown.on}
          disabled={pending !== null || askingToShareKernel || (!shown.on && !turnsOn)}
          aria-describedby={reasons.length > 0 ? describedByReasonsAlone : undefined}
          onChange={(event) => turn(event.target.checked)}
        />
        {switchWords.turnOn}
      </label>
      {!saved.on && !shown.on && whileOff}
      {saved.on && shown.on && whileOn}
      {control.check === null && <p className="hint">{switchWords.checking}</p>}
      {kind !== null && (
        <p className={`hint room-sandbox-kind${kernelShared ? " shares-kernel" : ""}`}>
          {words.kinds[kind]}
        </p>
      )}
      {active && kind !== null && <SetupSteps setup={setup} kind={kind} />}
      {askingToShareKernel && kind !== null && (
        <SharedKernelWarning
          kind={kind}
          withoutSelinux={withoutSelinux}
          confirmation={words.sharedKernel.turnOn}
          onConfirm={turnOnSharingKernel}
          onKeepOff={() => setAskingToShareKernel(false)}
        />
      )}
      {active && kernelShared && kind !== null && !shown.allowsSharedKernel && pending === null && (
        <SharedKernelWarning
          kind={kind}
          withoutSelinux={withoutSelinux}
          confirmation={words.sharedKernel.allow}
          onConfirm={() => choose({ ...shown, allowsSharedKernel: true })}
        />
      )}
      {reasons.length > 0 && (
        <div className="room-sandbox-reasons">
          {active && <p id={turnsFailUntilId}>{words.turnsFailUntil}</p>}
          <ul>
            {reasons.map((reason, index) => (
              <li key={`${index}:${reason}`}>
                <span id={reasonTextId(index)}>{reason}</span>
                {reasonBlockers[index] && reasonAction?.(reasonBlockers[index])}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** How the agents work inside the sandbox: freely, or asking as their profile or the room's preset says. */
export function WorkFreelyField({
  id,
  shown,
  pending,
  choose,
  stillAsks,
  meaning,
  confirmation = null,
}: {
  id: string;
  shown: SandboxSetting;
  pending: SandboxSwitchControl["pending"];
  choose: SandboxSwitchControl["choose"];
  stillAsks: string;
  meaning: string;
  confirmation?: ReactNode;
}) {
  const labelId = `${id}-sandbox-work`;
  return (
    <RoomSection title={words.agentPermissions} titleId={labelId} meaning={meaning}>
      <div className="room-sandbox-work" role="radiogroup" aria-labelledby={labelId}>
        <label className="room-agent-choice">
          <input
            type="radio"
            name={labelId}
            checked={shown.workFreely}
            disabled={pending !== null}
            onChange={() => choose({ ...shown, workFreely: true }, "work")}
          />
          {words.workFreely}
        </label>
        <label className="room-agent-choice">
          <input
            type="radio"
            name={labelId}
            checked={!shown.workFreely}
            disabled={pending !== null}
            onChange={() => choose({ ...shown, workFreely: false }, "work")}
          />
          {stillAsks}
        </label>
        {confirmation}
      </div>
    </RoomSection>
  );
}

const ROOM_SANDBOX_PAGES: SandboxPage[] = ["general", "network", "activity", "image", "folders"];

const roomSwitchWords: SandboxSwitchWords = {
  turnOn: words.turnOn,
  checking: words.checking,
  stillAsks: words.presetApplies,
  workFreelyMeaning: words.workFreelyMeaning,
  othersReachToo: words.network.broughtReachToo,
};

/**
 * The room's sandbox settings: pinned switch and setup status above a horizontal sub-bar of pages (General, Network,
 * Activity, Image, Folders). Changing a setting that starts agents at work afresh waits for confirmation right under it.
 */
export function SandboxField({
  room,
  profiles,
  roomConversations,
  setup,
  folders,
  homeDir,
  defaultBaseImage,
  imageFile,
}: {
  room: Room;
  profiles: Profile[];
  roomConversations: Conversation[];
  setup: SandboxSetup;
  folders: SandboxFolders;
  homeDir: string;
  defaultBaseImage: string | null;
  imageFile: ImageFileOfSandbox | null;
}) {
  const [page, setPage] = useState<SandboxPage>("general");
  const [signingInProfileId, setSigningInProfileId] = useState<string | null>(null);
  const [signInUnfinished, setSignInUnfinished] = useState(false);
  const check = useRoomSandboxCheck(room, profiles);
  const id = `room-${room.id}`;
  const owner = roomSandbox(room.id);
  const startsAfresh = room.agents
    .filter((agent) => !agent.brought && workingThere(agent, roomConversations))
    .map(({ profileId }) => nameOf(profiles, profileId));
  const control = useSandboxSwitch({
    id,
    setting: room.sandbox,
    check,
    send: (sandbox) => connection.send({ type: "room.set-sandbox", roomId: room.id, sandbox }),
    startsAfresh,
  });
  const { shown, saved, pending, pendingOrigin, choose } = control;

  useEffect(() => {
    if (pending === null) return;
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      control.keep();
    };
    window.addEventListener("keydown", cancelOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", cancelOnEscape, { capture: true });
  }, [pending, control.keep]);

  const warning = pending ? (
    <StartsAfreshWarning
      text={roomStartsAfreshText(control.startsAfresh, pending.narrows)}
      onConfirm={control.confirm}
      onKeep={control.keep}
    />
  ) : null;
  const warningInPage = (page === "general" && pendingOrigin === "work") || (page === "image" && pendingOrigin === "image");
  const badges = sandboxPageBadges(
    {
      setup,
      hasBlockers: control.reasons.length > 0,
      needsSharedKernelApproval: shown.on && control.kernelShared && !shown.allowsSharedKernel,
      imageFile,
      sandboxFolders: folders,
    },
    words.badges,
  );
  const pendingBanners = shown.on ? sandboxPendingBanners(badges, page) : [];
  const tabLabels = t.shell.workspaceSandbox.tabs;
  const pages: Record<SandboxPage, () => ReactNode> = {
    general: () => (
      <WorkFreelyField
        id={id}
        shown={shown}
        pending={pending}
        choose={choose}
        stillAsks={roomSwitchWords.stillAsks}
        meaning={roomSwitchWords.workFreelyMeaning}
        confirmation={pendingOrigin === "work" ? warning : null}
      />
    ),
    network: () => <NetworkChoice id={id} owner={owner} setting={room.sandbox} othersReachToo={roomSwitchWords.othersReachToo} />,
    activity: () => <SandboxNetworkActivityPage owner={owner} setting={room.sandbox} askerOf={roomAskerOf(room, (profileId) => nameOf(profiles, profileId))} />,
    image: () =>
      imageFile ? (
        <ImageFileField of={imageFile} homeDir={homeDir} defaultBaseImage={defaultBaseImage} />
      ) : (
        <SandboxImageField
          id={id}
          setting={shown}
          savedSetting={saved}
          placeholder={defaultBaseImage === null ? words.baseImage.placeholder : words.baseImage.fromSettings(defaultBaseImage)}
          kind={control.kind}
          disabled={pending !== null}
          onUse={(image) => choose({ ...shown, ...image }, "image")}
          confirmation={pendingOrigin === "image" ? warning : null}
        />
      ),
    folders: () => (
      <>
        <SandboxFolderList folders={folders} homeDir={homeDir} />
        <KeptCachesField owner={owner} setting={room.sandbox} />
      </>
    ),
  };

  const signInButton = (blocker: SandboxBlocker) => {
    const profileId = signingInProfileId === null ? profileToSignIn(blocker) : null;
    return (
      profileId && (
        <div className="room-sandbox-sign-in">
          <button
            type="button"
            className="primary"
            data-hint={hints.signInForSandboxDialog}
            onClick={() => {
              setSignInUnfinished(false);
              setSigningInProfileId(profileId);
            }}
          >
            {t.chat.entry.signInForSandbox}
          </button>
        </div>
      )
    );
  };

  return (
    <div className="room-sandbox-tab">
      <div className="room-sandbox-switch">
        <SandboxSwitchHeader id={id} control={control} switchWords={roomSwitchWords} setup={setup} reasonAction={signInButton} />
        {signInUnfinished && (
          <p className="sandbox-sign-in-unfinished" role="status">
            {t.chat.notice.sandboxSignInUnfinished}
          </p>
        )}
        {signingInProfileId && (
          <SandboxSignInPanel
            profileId={signingInProfileId}
            workspaceId={room.workspaceId}
            primaryDoneLabel={t.shell.workspaceSandbox.done}
            onComplete={() => setSigningInProfileId(null)}
            onUnfinished={() => {
              setSignInUnfinished(true);
              setSigningInProfileId(null);
            }}
            onCancel={() => setSigningInProfileId(null)}
          />
        )}
        {!warningInPage && warning}
        {pendingBanners.map((banner) => (
          <div key={banner.page} className={`sandbox-pending-banner ${banner.tone}`} role="status">
            <span>{banner.text}</span>
            <button type="button" className="link" onClick={() => setPage(banner.page)}>
              {words.badges.openPage(tabLabels[banner.page])}
            </button>
          </div>
        ))}
      </div>
      {shown.on && (
        <>
          <SettingsPageList
            orientation="horizontal"
            idPrefix="room-sandbox"
            className="room-sandbox-subpages"
            pages={ROOM_SANDBOX_PAGES}
            labels={tabLabels}
            label={words.legend}
            page={page}
            badges={badges}
            onChoose={setPage}
          />
          <div className="room-sandbox-page" {...settingsPanel(page, "room-sandbox")}>
            {pages[page]()}
          </div>
        </>
      )}
    </div>
  );
}

const heldTitles = {
  add: heldWords.wantsToAdd,
  change: heldWords.wantsToChange,
  delete: heldWords.wantsToDelete,
} satisfies Record<HeldChange["kind"], unknown>;

const answerHeld = ({ owner, id }: HeldChange, answer: HeldChangeAnswer) =>
  connection.send({
    type: "sandbox.answer-held-change",
    owner,
    changeId: id,
    answer,
  });

const UNSHOWN: HeldChangeText = { unshown: true };

/** A held change's text, asked for as the change is shown: null until it comes. */
function useHeldText({ owner, id, at, unshown }: HeldChange) {
  const [text, setText] = useState<HeldChangeText | null>(null);
  const { kind, id: ownerId } = owner;
  useEffect(() => {
    let wanted = true;
    setText(unshown ? UNSHOWN : null);
    if (!unshown)
      connection
        .sendAndAwait(
          (requestId) => ({
            type: "sandbox.held-change-text",
            requestId,
            owner: { kind, id: ownerId },
            changeId: id,
          }),
          (message, requestId): HeldChangeText | undefined =>
            message.type === "sandbox.held-change-text" &&
            message.requestId === requestId
              ? (message.text ?? UNSHOWN)
              : undefined,
        )
        .then(
          (got) => wanted && setText(got),
          () => {},
        );
    return () => {
      wanted = false;
    };
  }, [kind, ownerId, id, at, unshown]);
  return text;
}

function HeldText({
  text,
  shownPath,
}: {
  text: HeldChangeText | null;
  shownPath: string;
}) {
  if (text === null) return <p className="hint">{heldWords.loading}</p>;
  if ("unshown" in text)
    return <p className="room-held-unshown">{heldWords.unshown}</p>;
  return (
    <DiffView
      path={shownPath}
      oldText={text.before}
      newText={text.after ?? ""}
    />
  );
}

/** A held file as the owner reads where it is: its path in the workspace, or in which folder added read and write. */
const heldPlace = ({ folder, path }: HeldChange, homeDir: string) =>
  folder === null
    ? { title: path, diff: path }
    : {
        title: heldWords.inFolder(path, withHomeAsTilde(folder, homeDir)),
        diff: withHomeAsTilde(`${folder}/${path}`, homeDir),
      };

function HeldChangePanel({
  change,
  total,
  holdsTooMany,
  agentName,
  countOf,
  homeDir,
  unknownAgent,
}: {
  change: HeldChange;
  total: number;
  holdsTooMany: boolean;
  agentName: (profileId: string) => string;
  countOf: (count: number) => string;
  homeDir: string;
  unknownAgent?: string;
}) {
  const [answered, setAnswered] = useState(false);
  const [takesPresses, setTakesPresses] = useState(false);
  const answeredRef = useRef(false);
  const shownAt = useRef(0);
  const pressBeganAt = useRef<number | null>(null);
  const text = useHeldText(change);

  useEffect(() => {
    shownAt.current = performance.now();
    pressBeganAt.current = null;
    answeredRef.current = false;
    setAnswered(false);
    setTakesPresses(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enableOnceWaited = () => {
      const remaining = shownAt.current + OPEN_TAKES_PRESSES_AFTER_MS - performance.now();
      if (remaining > 0) timer = setTimeout(enableOnceWaited, Math.ceil(remaining));
      else setTakesPresses(true);
    };
    timer = setTimeout(enableOnceWaited, OPEN_TAKES_PRESSES_AFTER_MS);
    return () => clearTimeout(timer);
  }, [change.id, change.at]);

  const agents =
    change.agents.length === 0 && unknownAgent
      ? [unknownAgent]
      : change.agents.map(agentName);
  const place = heldPlace(change, homeDir);
  const canAnswer = takesPresses && text !== null && !answered;

  const choose = (answer: HeldChangeAnswer, byKeyboard: boolean) => {
    const beganAt = pressBeganAt.current;
    pressBeganAt.current = null;
    if (answeredRef.current || text === null) return;
    if (!choseToOpen({ shownAt: shownAt.current, pressBeganAt: beganAt, clickedAt: performance.now(), byKeyboard })) return;
    answeredRef.current = true;
    setAnswered(true);
    answerHeld(change, answer);
  };

  return (
    <section
      className="room-held"
      aria-label={heldWords.label}
      data-held-id={change.id}
      data-held-path={change.path}
      data-held-folder={change.folder ?? undefined}
    >
      <div className="room-held-head">
        <span className="room-held-title">
          {heldTitles[change.kind](agents, place.title)}
        </span>
        {total > 1 && (
          <span className="room-approval-count">{countOf(total)}</span>
        )}
      </div>
      {holdsTooMany && (
        <p className="room-held-too-many" role="status">
          {heldWords.tooMany(HELD_CHANGES_MOST)}
        </p>
      )}
      <HeldText text={text} shownPath={place.diff} />
      <p className="room-held-kept">{heldWords.keptAsItWas}</p>
      <div className="permission-options">
        <button
          type="button"
          className="option-allow_once"
          disabled={!canAnswer}
          onPointerDown={() => (pressBeganAt.current = performance.now())}
          onClick={(event) => choose("allow", event.detail === 0)}
        >
          {heldWords.allow}
        </button>
        <button
          type="button"
          disabled={!canAnswer}
          onPointerDown={() => (pressBeganAt.current = performance.now())}
          onClick={(event) => choose("discard", event.detail === 0)}
        >
          {heldWords.discard}
        </button>
      </div>
    </section>
  );
}

/**
 * The oldest agent config file change of a sandbox, put back as it was and held for the owner: which agents may have
 * made it, in the workspace or which added folder, what it would write, and Allow or Discard; and, where the sandbox
 * holds as many as it may, that its VM stopped until some are answered. Where none of its agents was at work,
 * `unknownAgent` says who may have made it.
 */
export function HeldChangeCard({
  changes,
  holdsTooMany,
  agentName,
  countOf,
  homeDir,
  unknownAgent,
}: {
  changes: HeldChange[];
  holdsTooMany: boolean;
  agentName: (profileId: string) => string;
  countOf: (count: number) => string;
  homeDir: string;
  unknownAgent?: string;
}) {
  const first = changes[0];
  if (!first) return null;
  return (
    <HeldChangePanel
      key={first.id}
      change={first}
      total={changes.length}
      holdsTooMany={holdsTooMany}
      agentName={agentName}
      countOf={countOf}
      homeDir={homeDir}
      unknownAgent={unknownAgent}
    />
  );
}
