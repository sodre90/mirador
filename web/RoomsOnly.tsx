import { useState, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { namelessPerson } from "../shared/people.ts";
import { isMuted } from "../shared/room-reading.ts";
import { approvesIn } from "../shared/rooms.ts";
import { roomSandbox, setupOf } from "../shared/sandbox.ts";
import { connection, type ConnectionStatus } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { tabsOfRoom, useRoomTabsSubscribed } from "./workspace-tabs.ts";
import { inView, toggledInView, type PaneLayout } from "./layout.ts";
import { LayoutToggles, LayoutToggleState } from "./LayoutToggles.tsx";
import { shownInAnotherMirador } from "./machine-place.ts";
import { Modal } from "./Palette.tsx";
import { useConversationLayouts, useSidebarWidth } from "./paneLayouts.ts";
import { RoomCanvas, RoomView } from "./Room.tsx";
import { RoomsSection } from "./RoomsSidebar.tsx";
import { readsAShare } from "./share-reader.ts";
import { SharedConversationView, SharedPageView, StartedFromView } from "./SharedConversation.tsx";
import { OwnProfileSettings, ProfilePictureSettings } from "./Settings.tsx";
import type { AppAction, AppState } from "./state.ts";
import type { RoomWait } from "./waiting.ts";
import { WorkspaceArea } from "./Workspace.tsx";

const words = t.rooms;
const NO_ROOMS_WAITING: ReadonlyMap<string, RoomWait> = new Map();

/** The host's snapshot says who the page signed in as; until it comes, the page may be a person's, and shows none of the owner's. */
export const knowsWhoSignedIn = ({ you }: Pick<AppState, "you">) => you !== null;

/** Signed in as a person other than the machine's owner, the page shows the rooms they are in, and nothing else of the machine. */
export const seesOnlyTheirRooms = ({ you, ownerId }: Pick<AppState, "you" | "ownerId">) => you !== null && ownerId !== null && you !== ownerId;

/** Whose machine this is, and the rooms they are in here. */
function Welcome({ state }: { state: AppState }) {
  const owner = state.people.find(({ id }) => id === state.ownerId)?.name;
  return (
    <p className="rooms-only-welcome">
      {owner ? words.machineOf(owner) : words.machineOfNamelessOwner} {state.rooms.length > 0 && words.invitedTo(state.rooms.map(({ name }) => name).join(", "))}
    </p>
  );
}

/**
 * The page of a person other than the machine's owner: the list of their rooms, the room they opened, its canvas, and
 * their own name and colour. Taken out of their last room, they are signed out, and it says so. In their own Mirador,
 * whose sidebar lists the rooms and which mutes them, it shows the room alone.
 */
export function RoomsOnlyApp({
  state,
  dispatch,
  status,
  outOfRooms,
  banner,
  layouts,
  sidebarHidden: sidebarHiddenHere,
  setSidebarHidden,
}: {
  state: AppState;
  dispatch: Dispatch<AppAction>;
  status: ConnectionStatus;
  outOfRooms: boolean;
  banner: ReactNode;
  layouts: ReturnType<typeof useConversationLayouts>;
  sidebarHidden: boolean;
  setSidebarHidden: Dispatch<SetStateAction<boolean>>;
}) {
  const [sidebarWidth] = useSidebarWidth();
  const inTheirMirador = shownInAnotherMirador();
  const readsOneShareInABrowser = readsAShare && state.rooms.length <= 1;
  const sidebarLeftOut = inTheirMirador || readsOneShareInABrowser;
  const sidebarHidden = sidebarLeftOut || sidebarHiddenHere;
  const [ownProfileOpen, setOwnProfileOpen] = useState(false);
  const [itemToShow, setItemToShow] = useState<{ roomId: string; itemId: string } | null>(null);
  const [voteToShow, setVoteToShow] = useState<{ roomId: string; itemId: string } | null>(null);
  const [messageToShow, setMessageToShow] = useState<{ roomId: string; messageId: string } | null>(null);
  const room = state.rooms.find(({ id }) => id === state.selectedRoomId) ?? null;
  const [startedFromShownIn, setStartedFromShownIn] = useState<string | null>(null);
  const startedFromShown = room?.startedFrom !== undefined && startedFromShownIn === room.id;
  const sharedId = room?.shares?.conversationId;
  const shared = sharedId === undefined ? undefined : state.threadConversations.find(({ conversationId }) => conversationId === sharedId);
  const isGuest = room !== null && room.people.some(({ personId, role }) => personId === state.you && role === "guest");
  const enabledRoomTabs = room ? room.plugins.filter((plugin) => plugin in state.roomTabs).length : 0;
  useRoomTabsSubscribed(status, room?.id, enabledRoomTabs, !isGuest);
  const roomTabs = room && !isGuest ? tabsOfRoom(state.roomTabs, room.plugins, state.roomPluginTabs[room.id]) : [];
  const layout = layouts.layoutOf(state.selectedRoomId);
  const changeLayout = (update: (layout: PaneLayout) => PaneLayout) => layouts.change(state.selectedRoomId, update);
  const toggleCanvas = () => changeLayout((current) => toggledInView(current, "canvas"));
  const canvasShown = room !== null && !layout.hidden.canvas;
  const you = state.people.find(({ id }) => id === state.you);
  const openOnCanvas = (roomId: string, itemId: string) => {
    changeLayout((current) => (inView(current, "canvas") ? current : toggledInView(current, "canvas")));
    setItemToShow({ roomId, itemId });
  };
  const showVoteInRoom = (roomId: string, itemId: string) => {
    changeLayout((current) => (current.fullscreen === "canvas" ? { ...current, fullscreen: null } : current));
    setVoteToShow({ roomId, itemId });
  };
  const showMessageInRoom = (roomId: string, messageId: string) => {
    changeLayout((current) => (current.fullscreen === "canvas" ? { ...current, fullscreen: null } : current));
    setMessageToShow({ roomId, messageId });
  };
  const layoutToggles = {
    sidebar: sidebarLeftOut ? null : { visible: !sidebarHidden, toggle: () => setSidebarHidden((wasHidden) => !wasHidden) },
    canvas: { visible: inView(layout, "canvas"), toggle: toggleCanvas, disabled: room === null || room.sharesPage !== undefined },
    terminal: { visible: false, toggle: () => {}, disabled: true },
  };
  const roomCanvas = room && !room.sharesPage ? (
    <RoomCanvas
      key={room.id}
      room={room}
      profiles={state.profiles}
      people={state.people}
      items={room.shares ? (shared?.canvas ?? []) : startedFromShown ? (state.startedFrom?.roomId === room.id ? state.startedFrom.opened.canvas : []) : (state.roomTimeline?.canvas ?? [])}
      shown={canvasShown}
      assetsOrigin={state.canvasAssetsOrigin}
      homeDir=""
      canvasViews={state.canvasViews}
      openApps={state.openApps}
      installedApps={state.installedApps}
      appDocuments={state.appDocuments}
      roomTabs={roomTabs}
      itemToShow={itemToShow?.roomId === room.id ? itemToShow : null}
      readOnly
      canActOnPlugins={!isGuest}
      canRunAppTasks={approvesIn(room, state.you)}
      canActOnRoomTabs={approvesIn(room, state.you)}
      onOpenRoomMessage={(messageId) => showMessageInRoom(room.id, messageId)}
      onShowInRoom={room.shares || startedFromShown ? undefined : (itemId) => showVoteInRoom(room.id, itemId)}
      onHide={toggleCanvas}
    />
  ) : null;
  const roomPane = (
    <main className="chat-column">
      <LayoutToggleState.Provider value={layoutToggles}>
        {banner}
        {room?.sharesPage ? (
          <SharedPageView key={room.id} room={room} sharedPage={state.sharedPage} status={status} assetsOrigin={state.canvasAssetsOrigin} />
        ) : room && sharedId !== undefined ? (
          <SharedConversationView
            key={room.id}
            room={room}
            conversationId={sharedId}
            conversation={state.roomConversations.find(({ id }) => id === sharedId)}
            opened={shared}
            people={state.people}
            ownerId={state.ownerId}
            you={state.you}
            dispatch={dispatch}
          />
        ) : room && startedFromShown ? (
          <StartedFromView
            key={room.id}
            room={room}
            startedFrom={state.startedFrom}
            status={status}
            people={state.people}
            ownerId={state.ownerId}
            you={state.you}
            onBack={() => setStartedFromShownIn(null)}
          />
        ) : room ? (
          <RoomView
            key={room.id}
            room={room}
            timeline={state.roomTimeline?.roomId === room.id ? state.roomTimeline : null}
            profiles={state.profiles}
            roomConversations={state.roomConversations}
            threadConversations={state.threadConversations}
            people={state.people}
            ownerId={state.ownerId}
            ownerPicture={null}
            approvals={state.roomApprovals.filter(({ roomId }) => roomId === room.id)}
            tasks={state.roomTasksWaiting.filter(({ roomId }) => roomId === room.id)}
            workspaceWaiting={state.roomWorkspaceWaiting.filter(({ roomId }) => roomId === room.id)}
            heldChanges={[]}
            holdsTooMany={false}
            sandboxSetup={setupOf(state.sandboxSetups, roomSandbox(room.id))}
            imageFile={null}
            networkQuestions={[]}
            homeDir=""
            presence={state.roomPresence?.roomId === room.id ? state.roomPresence : null}
            joiners={[]}
            muted={isMuted(state.roomReadings, room.id)}
            gifSearch={state.gifSearch}
            you={state.you}
            offersMute={!readsAShare && (!inTheirMirador || isMuted(state.roomReadings, room.id))}
            onOwnProfile={inTheirMirador ? () => setOwnProfileOpen(true) : undefined}
            startedFrom={state.startedFrom}
            status={status}
            onOpenStartedFrom={() => setStartedFromShownIn(room.id)}
            dispatch={dispatch}
            onOpenOnCanvas={(itemId) => openOnCanvas(room.id, itemId)}
            voteToShow={voteToShow?.roomId === room.id ? voteToShow : null}
            messageToShow={messageToShow?.roomId === room.id ? messageToShow : null}
            readsOnly={readsAShare}
          />
        ) : (
          <>
            <div className="empty-state-bar" data-pane-bar>
              <LayoutToggles />
            </div>
            <div className="empty-state">
              <h2>{outOfRooms ? words.outOfRooms : state.rooms.length > 0 ? words.noRoomOpen : state.waitingToJoin.length > 0 ? words.waitingHere : words.inNoRoom}</h2>
              {!outOfRooms && <Welcome state={state} />}
            </div>
          </>
        )}
      </LayoutToggleState.Provider>
    </main>
  );
  return (
    <div className="app rooms-only">
      <div className={`layout ${sidebarHidden ? "sidebar-hidden" : ""}`} style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
        {!sidebarHidden && (
          <nav className="sidebar">
            <div className="sidebar-scroll">
              <RoomsSection rooms={state.rooms} profiles={state.profiles} selectedRoomId={state.selectedRoomId} roomsWaiting={NO_ROOMS_WAITING} readings={state.roomReadings} people={state.people} manages={false} dispatch={dispatch} />
            </div>
            <footer>
              <button type="button" className="link" onClick={() => setOwnProfileOpen(true)}>
                {t.settings.ownProfile.title}
              </button>
            </footer>
          </nav>
        )}
        <WorkspaceArea layout={layout} onChange={changeLayout} keptOutOfSight={{ canvas: roomCanvas }} content={{ conversation: roomPane, canvas: canvasShown ? roomCanvas : null, terminals: null }} />
      </div>
      <div className="notices">
        {state.notices.map((notice) => (
          <div key={notice.id} className="notice" onClick={() => dispatch({ type: "dismiss-notice", id: notice.id })}>
            {notice.text}
          </div>
        ))}
      </div>
      {ownProfileOpen && you && (
        <Modal label={t.settings.ownProfile.title} className="own-profile-dialog" onClose={() => setOwnProfileOpen(false)} closesOnEscape>
          <OwnProfileSettings person={you} nameless={namelessPerson(t.rooms.nameless, you)} />
          {!inTheirMirador && <ProfilePictureSettings picture={you.avatar ?? null} onSave={(image) => connection.send({ type: "person.set-own-avatar", image })} />}
        </Modal>
      )}
    </div>
  );
}
