import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { remoteOpensIn } from "../shared/editors.ts";
import { markInitials } from "../shared/marks.ts";
import { spacedNumber } from "../shared/join-requests.ts";
import { machineAddress, OWN_MACHINE_SANDBOX, SOMEONE_ELSES_MACHINE_SANDBOX, type MachineToJoin } from "../shared/machines.ts";
import type { Machine, MachineSeen, MachineStatus, Pastel, WaitingFor } from "../shared/model.ts";
import type { ClientMessage } from "../shared/protocol.ts";
import { connection } from "./connection.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { ContextMenu } from "./ContextMenu.tsx";
import { inDesktopApp } from "./desktop-bridge.ts";
import { hints } from "./hints.ts";
import { replyProblemText } from "./host-error.ts";
import { t } from "./i18n/index.ts";
import { isMac } from "./shortcuts.ts";
import { useMachineColorStyle } from "./machine-colors.ts";
import {
  giveEditorToMachine,
  openBroughtWorkIn,
  openInEditorIn,
  placeIn,
  replyOpenedInEditor,
  shownInAnotherMirador,
  tellTheMachineItIsShown,
  tellTheMachineToJumpToRoomMessage,
  type JumpToRoomMessageRequest,
  type OpenBroughtWorkRequest,
} from "./machine-place.ts";
import { MachineEditorDialog } from "./MachineEditorDialog.tsx";
import { machineRemovalAsked, removeMachine } from "./machine-removal.ts";
import { giveComposerHeightToMachine, useComposerHeight } from "./composer-height.ts";
import { giveMessageBoxToMachine, useFormatBar, useMessageBox } from "./message-box.ts";
import { NameToJoinWith, useNameToJoinWith, type JoiningPerson } from "./name-to-join.tsx";
import { pastelVariables } from "./pastels.ts";
import { RenameMachineDialog } from "./RenameMachineDialog.tsx";
import { giveThemeToMachine } from "./theme.ts";
import { NAME_FIELD_ATTRIBUTES } from "./typing-aids.ts";
import { mostUrgentTone } from "./waiting.ts";
import { randomId } from "../shared/random-id.ts";

const machineFromHash = () => location.hash.match(/^#\/m\/([\w-]+)$/)?.[1] ?? null;

/**
 * This host shows other machines at ports of this computer, which a page opened from elsewhere cannot reach. Neither can
 * a page shown in another Mirador's rail: its ports are this host's, but the computer it runs on is the other one's.
 */
export const showsMachinesHere = () => ["127.0.0.1", "localhost"].includes(location.hostname) && !shownInAnotherMirador();

const words = t.shell.machines;

/** Someone else's machine is shown under its relay's key, which its frame alone knows. */
const relayAddress = (machine: Machine) => `${location.protocol}//${location.hostname}:${machine.relayPort}/${machine.asPerson ? `${machine.relayKey ?? ""}/` : ""}`;

/**
 * Someone else's machine runs in an opaque origin, with no allow-same-origin: no cookie of 127.0.0.1, no storage or
 * service worker shared with anything, no microphone or clipboard, and no way to navigate this window or open one of
 * its own outside the sandbox. A machine of this computer's owner keeps its own relay origin, microphone and clipboard,
 * but still cannot navigate the outer window away from this computer's Mirador.
 */
const frameTrust = (machine: Machine) =>
  machine.asPerson
    ? { sandbox: SOMEONE_ELSES_MACHINE_SANDBOX, "data-someone-elses": "" }
    : { sandbox: OWN_MACHINE_SANDBOX, allow: "clipboard-read; clipboard-write; microphone" };

/** For the stylesheet: the machine's pastel, which its rail button, mark and strip draw with. */
export const colorAttributes = (color: Pastel | null) => (color ? { "data-color": color, style: pastelVariables(color) } : {});

/** A place to open in a machine's frame, e.g. a conversation from that machine's notification, or a room; each request is a new object. */
export interface PlaceToOpen {
  machineId: string;
  /** The hash route on that machine, `#/c/<id>` or `#/r/<id>`. */
  place: string;
}

/** A machine's page keeps streaming what its conversations do while hidden, so a machine left for this long lets go of it. */
export const HIDDEN_MACHINE_STAYS_LOADED_MS = 10 * 60_000;
/** After this long without the machine's frame finishing its initial load, explain why and offer a retry. */
const SLOW_MACHINE_LOAD_MS = 10_000;
/** How long the window keeps one size before its resize counts as ended. */
const RESIZE_ENDS_AFTER_MS = 500;

/**
 * The macOS desktop app's WebKit stops drawing a frame's scrolling once the window changes size: the page in it still
 * scrolls, but its content and scrollbar thumbs stay where they were on screen until the frame loads again (vcs-szme4).
 */
const framesStopDrawingTheirScrollingOnResize = () => inDesktopApp() && isMac;

/** Calls back once the window has stopped changing size, while `listening`. */
function useWindowResizeEnd(onEnd: () => void, listening: boolean) {
  const latestOnEnd = useRef(onEnd);
  latestOnEnd.current = onEnd;
  useEffect(() => {
    if (!listening) return;
    let ending: ReturnType<typeof setTimeout> | undefined;
    const resized = () => {
      clearTimeout(ending);
      ending = setTimeout(() => latestOnEnd.current(), RESIZE_ENDS_AFTER_MS);
    };
    window.addEventListener("resize", resized);
    return () => {
      window.removeEventListener("resize", resized);
      clearTimeout(ending);
    };
  }, [listening]);
}

/** Every machine shown so far, which stay loaded until hidden for `staysLoadedMs`. */
export function useKeptLoaded(shownId: string | null, staysLoadedMs: number, onLetGo: (machineId: string) => void = () => {}) {
  const [visited, setVisited] = useState(() => new Set(shownId ? [shownId] : []));
  const lettingGo = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const keep = (machineId: string) => setVisited((before) => new Set(before).add(machineId));
  const letGo = (machineId: string) => {
    setVisited((before) => new Set([...before].filter((id) => id !== machineId)));
    onLetGo(machineId);
  };
  useEffect(() => {
    if (!shownId) return;
    keep(shownId);
    clearTimeout(lettingGo.current.get(shownId));
    return () => {
      lettingGo.current.set(shownId, setTimeout(() => letGo(shownId), staysLoadedMs));
    };
  }, [shownId]);
  return { visited, keep };
}

/** Which machine of its owner's the window shows (null for this computer); one loaded again opens at the place its page showed last. */
export function useShownMachine(machines: Machine[], machinesLoaded: boolean) {
  const [shownId, setShownId] = useState(machineFromHash);
  const [opening, setOpening] = useState<PlaceToOpen | null>(null);
  const places = useRef(new Map<string, string>());
  const shown = machines.find(({ id }) => id === shownId) ?? null;
  const { visited, keep } = useKeptLoaded(shownId, HIDDEN_MACHINE_STAYS_LOADED_MS, (machineId) => setOpening((current) => (current?.machineId === machineId ? null : current)));
  useEffect(() => {
    if (machinesLoaded && shownId && !shown) setShownId(null);
  }, [machinesLoaded, shownId, shown]);
  const rememberPlace = useCallback((machineId: string, place: string) => places.current.set(machineId, place), []);
  const placeOf = useCallback((machineId: string) => places.current.get(machineId) ?? "", []);
  const show = useCallback((machineId: string | null) => {
    setShownId(machineId);
    if (machineId) keep(machineId);
  }, []);
  const openIn = useCallback((machineId: string, place: string) => {
    setOpening({ machineId, place });
    show(machineId);
  }, []);
  const addAndShow = useAddedMachineShown(machines, show);
  return { shownId, shown, visited, opening, show, openIn, addAndShow, rememberPlace, placeOf };
}

/** Adds a machine and shows it once the host lists it, where it offers to join; clicks before then add it only once. */
function useAddedMachineShown(machines: Machine[], show: (machineId: string) => void) {
  const addingOrigin = useRef<string | null>(null);
  const added = addingOrigin.current === null ? undefined : machines.find(({ origin }) => origin === addingOrigin.current);
  useEffect(() => {
    if (!added) return;
    addingOrigin.current = null;
    show(added.id);
  }, [added?.id]);
  return useCallback(({ name, origin }: MachineSeen) => {
    if (addingOrigin.current !== origin && connection.send({ type: "machine.add", requestId: randomId(), name, address: origin })) addingOrigin.current = origin;
  }, []);
}

function WaitingBadge({ waiting }: { waiting: WaitingFor[] }) {
  if (waiting.length === 0) return null;
  return <span className={`rail-waiting tone-${mostUrgentTone(waiting)}`}>{waiting.length}</span>;
}

/** Where the machine is reached, as a person reads it: its address, which a machine reached peer to peer has none of. */
export const reachedAt = (machine: Machine) => (machine.peerToPeer ? words.peerToPeer : machine.origin);

const machineHint = (machine: Machine, status: MachineStatus | undefined) =>
  [
    machine.name,
    reachedAt(machine),
    !machine.joined && words.notJoinedYet,
    status?.reachable === false && words.notAnswering,
    status?.waiting.length && words.waitingForYou(status.waiting.length),
  ]
    .filter(Boolean)
    .join(" · ");

const toJoinHint = (machine: MachineToJoin, machines: Machine[]) =>
  [machine.name, machine.origin, words.joinedBy(machines.find(({ id }) => id === machine.throughMachineId)!.name), words.notJoinedYet].join(" · ");

/** What the host keeps of a machine shown elsewhere, without where this computer saw it. */
export const seenPart = ({ name, origin, hostId }: MachineSeen): MachineSeen => ({ name, origin, hostId });

function useMenuAtPointer() {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const openMenu = (event: MouseEvent) => {
    event.preventDefault();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };
  return { menuAt, openMenu, closeMenu: () => setMenuAt(null) };
}

function MachineButton({ machine, status, shown, onShow }: { machine: Machine; status: MachineStatus | undefined; shown: boolean; onShow: () => void }) {
  const { menuAt, openMenu, closeMenu } = useMenuAtPointer();
  const [renaming, setRenaming] = useState(false);
  const [editingEditor, setEditingEditor] = useState(false);
  const away = !machine.joined || status?.reachable === false;
  return (
    <>
      <button
        type="button"
        className={`rail-machine ${shown ? "shown" : ""} ${away ? "away" : ""}`}
        {...colorAttributes(machine.color)}
        aria-label={machine.name}
        aria-current={shown}
        data-hint={machineHint(machine, status)}
        onClick={onShow}
        onContextMenu={openMenu}
      >
        {markInitials(machine.name)}
        <WaitingBadge waiting={status?.waiting ?? []} />
      </button>
      {menuAt && (
        <ContextMenu
          name={machine.name}
          at={menuAt}
          entries={[
            { label: words.open, icon: "open", onChoose: onShow },
            { label: words.rename, icon: "pencil", onChoose: () => setRenaming(true) },
            ...(!machine.asPerson ? [{ label: words.editor, icon: "sliders" as const, onChoose: () => setEditingEditor(true) }] : []),
            { label: words.remove, icon: "trash", asked: machineRemovalAsked(machine), onChoose: () => removeMachine(machine.id) },
          ]}
          onClose={closeMenu}
        />
      )}
      {renaming && <RenameMachineDialog machine={machine} onClose={() => setRenaming(false)} />}
      {editingEditor && <MachineEditorDialog machine={machine} onClose={() => setEditingEditor(false)} />}
    </>
  );
}

function MachineToJoinButton({ machine, hint, onAdd }: { machine: MachineToJoin; hint: string; onAdd: (machine: MachineToJoin) => void }) {
  const { menuAt, openMenu, closeMenu } = useMenuAtPointer();
  const hide = () => connection.send({ type: "machine.hide", machine: seenPart(machine) });
  return (
    <>
      <button type="button" className="rail-machine away" aria-label={machine.name} data-hint={hint} onClick={() => onAdd(machine)} onContextMenu={openMenu}>
        {markInitials(machine.name)}
      </button>
      {menuAt && <ContextMenu name={machine.name} at={menuAt} entries={[{ label: words.hideFromRail, icon: "eyeOff", onChoose: hide }]} onClose={closeMenu} />}
    </>
  );
}

export function MachineRail({
  machines,
  statuses,
  toJoin,
  waitingHere,
  shownId,
  onShow,
  onAdd,
  onManage,
}: {
  machines: Machine[];
  statuses: MachineStatus[];
  /** Machines this computer's machines have joined, which it can add and join with a click. */
  toJoin: MachineToJoin[];
  waitingHere: WaitingFor[];
  shownId: string | null;
  onShow: (machineId: string | null) => void;
  onAdd: (machine: MachineToJoin) => void;
  onManage: () => void;
}) {
  const thisComputerHint = [hints.thisComputer, waitingHere.length > 0 && words.waitingForYou(waitingHere.length)].filter(Boolean).join(" · ");
  return (
    <nav className="machine-rail" aria-label={words.title}>
      <button
        type="button"
        className={`rail-machine this-computer ${shownId === null ? "shown" : ""}`}
        aria-label={words.thisComputer}
        aria-current={shownId === null}
        data-hint={thisComputerHint}
        onClick={() => onShow(null)}
      >
        ⌂
        <WaitingBadge waiting={waitingHere} />
      </button>
      {machines.map((machine) => (
        <MachineButton
          key={machine.id}
          machine={machine}
          status={statuses.find(({ machineId }) => machineId === machine.id)}
          shown={machine.id === shownId}
          onShow={() => onShow(machine.id)}
        />
      ))}
      {toJoin.map((machine) => (
        <MachineToJoinButton key={machine.origin} machine={machine} hint={toJoinHint(machine, machines)} onAdd={onAdd} />
      ))}
      <button type="button" className="rail-manage" aria-label={words.manage} data-hint={hints.manageMachines} onClick={onManage}>
        +
      </button>
    </nav>
  );
}


/** A request to jump an invited room frame to a specific message or thread; `at` distinguishes repeated clicks. */
export interface RoomJumpToOpen extends JumpToRoomMessageRequest {
  machineId: string;
  at: number;
}

function MachineFrame({
  machine,
  shown,
  opening,
  roomJump,
  striped,
  place,
  editorOpensIn,
  onPlace,
  onOpenBroughtWork,
}: {
  machine: Machine;
  shown: boolean;
  opening: PlaceToOpen | null;
  roomJump: RoomJumpToOpen | null;
  striped: boolean;
  place: string;
  editorOpensIn: string | null;
  onPlace: (machineId: string, place: string) => void;
  onOpenBroughtWork?: (machineId: string, request: OpenBroughtWorkRequest) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const openedWith = useRef(opening);
  const pendingOpening = useRef<string | null>(null);
  const placeShownLast = useRef<string | null>(null);
  const onOpenBroughtWorkRef = useRef(onOpenBroughtWork);
  onOpenBroughtWorkRef.current = onOpenBroughtWork;
  const [address, setAddress] = useState(() => `${relayAddress(machine)}${opening?.place ?? place}`);
  const addressRef = useRef(address);
  addressRef.current = address;
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [reloadAttempt, setReloadAttempt] = useState(0);
  useEffect(() => {
    if (!opening || opening === openedWith.current) return;
    openedWith.current = opening;
    placeShownLast.current = null;
    const next = `${relayAddress(machine)}${opening.place}`;
    if (loaded) {
      pendingOpening.current = null;
      frame.current!.contentWindow!.location.href = next;
    } else pendingOpening.current = next;
  }, [opening]);
  useEffect(() => {
    if (!shown || loaded) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MACHINE_LOAD_MS);
    return () => clearTimeout(timer);
  }, [shown, loaded, reloadAttempt]);
  useEffect(() => tellTheMachineItIsShown(frame.current, shown), [shown]);
  useEffect(() => {
    if (!roomJump || !loaded) return;
    tellTheMachineToJumpToRoomMessage(frame.current, { roomId: roomJump.roomId, messageSeq: roomJump.messageSeq, threadSeq: roomJump.threadSeq });
  }, [roomJump, loaded]);
  useEffect(() => {
    const chosen = new MutationObserver(() => giveThemeToMachine(frame.current));
    chosen.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => chosen.disconnect();
  }, []);
  const messageBox = useMessageBox();
  const formatBar = useFormatBar();
  const composerHeight = useComposerHeight();
  const giveMessageBox = () => {
    if (machine.asPerson) giveMessageBoxToMachine(frame.current);
  };
  const giveComposerHeight = () => {
    if (machine.asPerson) giveComposerHeightToMachine(frame.current);
  };
  const remoteEditorLabel = machine.asPerson ? null : remoteOpensIn(editorOpensIn, machine.editor);
  const giveEditor = () => {
    if (!machine.asPerson) giveEditorToMachine(frame.current, remoteEditorLabel);
  };
  useEffect(giveMessageBox, [messageBox, formatBar]);
  useEffect(giveComposerHeight, [composerHeight]);
  useEffect(giveEditor, [remoteEditorLabel]);
  useEffect(() => {
    if (machine.asPerson) {
      const hearBroughtWork = (event: MessageEvent) => {
        if (event.source !== frame.current?.contentWindow) return;
        const request = openBroughtWorkIn(event.data);
        if (request) onOpenBroughtWorkRef.current?.(machine.id, request);
      };
      window.addEventListener("message", hearBroughtWork);
      return () => window.removeEventListener("message", hearBroughtWork);
    }
    const hearOwnMachine = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== new URL(addressRef.current).origin) return;
      const sent = placeIn(event.data);
      if (sent !== null) {
        placeShownLast.current = sent;
        onPlace(machine.id, sent);
      }
      const editorRequest = openInEditorIn(event.data);
      if (!editorRequest) return;
      const replyTarget = frame.current;
      const targetOrigin = event.origin;
      void connection
        .sendAndAwait(
          (requestId) => ({
            type: "machine.open-in-editor",
            requestId,
            machineId: machine.id,
            project: editorRequest.project,
            file: editorRequest.file,
            line: editorRequest.line,
          }),
          (message, requestId) => (message.type === "machine.opened-in-editor" && message.requestId === requestId ? message : undefined),
        )
        .then(
          ({ opened, problem, problemAbout }) =>
            replyOpenedInEditor(replyTarget, targetOrigin, {
              requestId: editorRequest.requestId,
              opened,
              ...(problem !== null && { problem }),
              ...(problemAbout && { problemAbout }),
            }),
          () => replyOpenedInEditor(replyTarget, targetOrigin, { requestId: editorRequest.requestId, opened: false }),
        );
    };
    window.addEventListener("message", hearOwnMachine);
    return () => window.removeEventListener("message", hearOwnMachine);
  }, []);
  const loadAgain = () => {
    const next = pendingOpening.current ?? `${relayAddress(machine)}${placeShownLast.current ?? opening?.place ?? place}`;
    pendingOpening.current = null;
    setLoaded(false);
    setSlow(false);
    setAddress(next);
    setReloadAttempt((attempt) => attempt + 1);
  };
  const keepsDraftsAcrossLoads = !machine.asPerson;
  useWindowResizeEnd(loadAgain, keepsDraftsAcrossLoads && framesStopDrawingTheirScrollingOnResize());
  return (
    <>
      <iframe
        key={reloadAttempt}
        ref={frame}
        className={`machine-frame ${shown ? "shown" : ""}`}
        {...colorAttributes(striped ? machine.color : null)}
        title={machine.name}
        src={address}
        {...frameTrust(machine)}
        onLoad={() => {
          setLoaded(true);
          setSlow(false);
          if (pendingOpening.current) {
            const next = pendingOpening.current;
            pendingOpening.current = null;
            frame.current!.contentWindow!.location.href = next;
          }
          tellTheMachineItIsShown(frame.current, shown);
          giveThemeToMachine(frame.current);
          giveMessageBox();
          giveComposerHeight();
          giveEditor();
        }}
      />
      {shown && !loaded && (
        <div className="machine-loading" role="status" aria-live="polite" {...colorAttributes(striped ? machine.color : null)}>
          <div className="machine-loading-content">
            <span className="machine-loading-spinner" aria-hidden="true" />
            <p className="machine-loading-title">{words.loading(machine.name)}</p>
            {slow && (
              <>
                <p className="machine-loading-slow hint">{words.loadingSlow}</p>
                <button type="button" onClick={loadAgain}>
                  {words.tryAgain}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * In a machine's place until this computer has joined it, as the machine shows nothing to a computer without an invite.
 * Asking to join, which its owner approves, makes this computer one of the owner's own devices, so it is offered only
 * for a machine this computer has no record of joining as a person: one added from a room invite's link, joined with
 * a room invite before, or whose owner signed this computer out of their rooms there takes an invite alone. A machine
 * reached peer to peer takes the invite's whole link, as only the link carries the way through its tunnel.
 */
function JoinMachinePanel({ machine, person, onJoinedRoom }: { machine: Machine; person: JoiningPerson; onJoinedRoom: (machineId: string, roomId: string, waiting: boolean) => void }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [askedNumber, setAskedNumber] = useState<string | null>(null);
  const nameToJoin = useNameToJoinWith(person, machine.asPerson || machineAddress(text)?.forRoom === true);
  const stopListeningRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopListeningRef.current?.(), []);

  /** Follows the host's answers until the last, as asking to join waits there until someone approves it. */
  const tryToJoin = (send: (requestId: string) => ClientMessage) => {
    stopListeningRef.current?.();
    const requestId = randomId();
    const stopListening = connection.onMessage((message) => {
      if (message.type === "machine.join-asked" && message.requestId === requestId) return setAskedNumber(message.number);
      if (message.type !== "machine.join-answered" || message.requestId !== requestId) return;
      stopListening();
      stopListeningRef.current = null;
      setProblem(replyProblemText(message));
      setJoining(false);
      setAskedNumber(null);
      if (message.roomId) onJoinedRoom(machine.id, message.roomId, message.waiting);
    });
    stopListeningRef.current = stopListening;
    if (!connection.send(send(requestId))) {
      stopListening();
      stopListeningRef.current = null;
      return setJoining(false);
    }
    setProblem(null);
    setJoining(true);
  };
  const join = async (event: FormEvent) => {
    event.preventDefault();
    if (joining || nameToJoin.missing) return;
    setJoining(true);
    setProblem(null);
    const refusal = await nameToJoin.keep();
    if (refusal) {
      setProblem(refusal);
      return setJoining(false);
    }
    tryToJoin((requestId) => ({ type: "machine.join", requestId, machineId: machine.id, invite: text }));
  };
  const askToJoin = () => tryToJoin((requestId) => ({ type: "machine.ask-to-join", requestId, machineId: machine.id }));

  return (
    <section className="machine-join gate join-machine" aria-label={words.join(machine.name)}>
      <h1>{words.join(machine.name)}</h1>
      {askedNumber ? (
        <div className="join-asked" role="status" aria-label={words.waitingForApproval}>
          <p>
            {words.waitingOn} <strong>{machine.name}</strong>
            {words.typeNumberThere}
          </p>
          <p className="join-number">{spacedNumber(askedNumber)}</p>
          <p className="hint">
            {words.requestShowsBefore} <code>mirador approve</code>
            {words.requestShowsAfter}
          </p>
        </div>
      ) : (
        <>
          {machine.outOfRooms ? (
            <p className="join-out-of-rooms">{words.outOfRooms}</p>
          ) : machine.asPerson ? (
            <p className="join-room-invite">{words.roomInviteFirst}</p>
          ) : (
            <>
              <p>
                {words.notJoinedBefore} <strong>{machine.name}</strong>
                {words.notJoinedAfter(new URL(machine.origin).host)}
              </p>
              <button type="button" className="primary" disabled={joining} onClick={askToJoin}>
                {words.askToJoin}
              </button>
              <p>
                {words.inviteBefore} <code>mirador invite</code>
                {words.inviteAfter}
              </p>
            </>
          )}
          <form onSubmit={(event) => void join(event)}>
            <label>
              {machine.asPerson ? t.rooms.pasteInvite : machine.peerToPeer ? words.inviteLink : words.inviteCode}
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={machine.asPerson || machine.peerToPeer ? undefined : "ABCD-EFGH-JKLM"}
                autoFocus
                {...NAME_FIELD_ATTRIBUTES}
              />
            </label>
            {nameToJoin.asked && (
              <NameToJoinWith
                typed={nameToJoin.typed}
                onChange={(typed) => {
                  nameToJoin.setTyped(typed);
                  setProblem(null);
                }}
              />
            )}
            <button type="submit" className="primary" disabled={joining || !text.trim() || nameToJoin.missing}>
              {joining ? words.joining : words.joinButton}
            </button>
          </form>
        </>
      )}
      {problem && <p className="join-problem">{problem}</p>}
      {machine.outOfRooms && (
        <ConfirmButton className="danger" {...machineRemovalAsked(machine)} onConfirm={() => removeMachine(machine.id)}>
          {words.removeLabel(machine.name)}
        </ConfirmButton>
      )}
    </section>
  );
}

/** Every frame shares one cell, and moving an iframe in the page reloads what it showed, so they keep one order whatever they are named. */
const framesInOneOrder = (machines: Machine[]) => machines.toSorted((one, other) => one.id.localeCompare(other.id));

/** Each machine's own Mirador, as its host serves it; shown again while `visited` keeps it, it is still loaded and back at once. */
export function MachineFrames({
  machines,
  person,
  shownId,
  visited,
  opening,
  roomJump = null,
  editorOpensIn = null,
  placeOf,
  onPlace,
  onJoinedRoom,
  onOpenBroughtWork,
}: {
  machines: Machine[];
  person: JoiningPerson;
  shownId: string | null;
  visited: Set<string>;
  opening: PlaceToOpen | null;
  roomJump?: RoomJumpToOpen | null;
  editorOpensIn?: string | null;
  placeOf: (machineId: string) => string;
  onPlace: (machineId: string, place: string) => void;
  /** An invite pasted in a machine's place took this computer's owner into this room of it, or to its door. */
  onJoinedRoom: (machineId: string, roomId: string, waiting: boolean) => void;
  onOpenBroughtWork?: (machineId: string, request: OpenBroughtWorkRequest) => void;
}) {
  const striped = useMachineColorStyle() === "strip";
  return framesInOneOrder(machines)
    .filter((machine) => visited.has(machine.id) && machine.relayPort !== null)
    .map((machine) =>
      machine.joined ? (
        <MachineFrame
          key={`${machine.id} ${machine.relayKey ?? "own"}`}
          machine={machine}
          shown={machine.id === shownId}
          opening={opening?.machineId === machine.id ? opening : null}
          roomJump={roomJump?.machineId === machine.id ? roomJump : null}
          striped={striped && !machine.asPerson}
          place={placeOf(machine.id)}
          editorOpensIn={editorOpensIn}
          onPlace={onPlace}
          onOpenBroughtWork={onOpenBroughtWork}
        />
      ) : (
        machine.id === shownId && <JoinMachinePanel key={machine.id} machine={machine} person={person} onJoinedRoom={onJoinedRoom} />
      ),
    );
}
