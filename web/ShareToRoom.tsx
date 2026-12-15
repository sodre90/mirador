import { useId, useState, type Dispatch } from "react";
import type { Conversation, Person, Profile } from "../shared/model.ts";
import { personGoesBy } from "../shared/people.ts";
import { DEFAULT_PERMISSION_PRESET, PERMISSION_PRESETS, type PermissionPreset } from "../shared/room-permissions.ts";
import { PROFILES_MODEL, ROOM_ROLES, type Room, type RoomAgentModel, type RoomRole } from "../shared/rooms.ts";
import { connection } from "./connection.ts";
import { formatList, t } from "./i18n/index.ts";
import { AgentChip, type ChosenAgent } from "./NewRoom.tsx";
import { Modal } from "./Palette.tsx";
import { AgentSearch } from "./RoomAgents.tsx";
import { PresetChoice } from "./RoomPresetChoice.tsx";
import type { AppAction } from "./state.ts";

const words = t.shares;
const roomWords = t.rooms;

/**
 * Turns the share into a room its readers write in, each as the role picked for them, with the agents picked, at first
 * the one that worked in the conversation, and, unless the owner says otherwise, the conversation above its messages.
 */
export function ShareToRoomDialog({
  room,
  conversation,
  profiles,
  people,
  dispatch,
  onClose,
}: {
  room: Room;
  conversation: Conversation | undefined;
  profiles: Profile[];
  people: Person[];
  dispatch: Dispatch<AppAction>;
  onClose: () => void;
}) {
  const [agents, setAgents] = useState<ChosenAgent[]>(() =>
    profiles.some(({ id }) => id === conversation?.profileId) ? [{ profileId: conversation!.profileId!, ...PROFILES_MODEL }] : [],
  );
  const comingAlong = room.people.filter(({ inBrowser }) => !inBrowser);
  const nameOf = (personId: string) => personGoesBy(people.find(({ id }) => id === personId), roomWords.nameless);
  const readingOnInBrowsers = room.people.filter(({ inBrowser }) => inBrowser).map(({ personId }) => nameOf(personId));
  const [roles, setRoles] = useState<Record<string, RoomRole>>(() => Object.fromEntries(comingAlong.map(({ personId }) => [personId, "member"])));
  const [permissions, setPermissions] = useState<PermissionPreset>(DEFAULT_PERMISSION_PRESET);
  const [showsConversation, setShowsConversation] = useState(true);
  const showsConversationNote = useId();
  const changeAgent = (profileId: string, model: RoomAgentModel) => setAgents((before) => before.map((agent) => (agent.profileId === profileId ? { profileId, ...model } : agent)));
  const convert = () => {
    const models = Object.fromEntries(agents.map(({ profileId, model, effort }) => [profileId, { model, effort }]));
    const rolesOfReadersNow = Object.fromEntries(comingAlong.map(({ personId }) => [personId, roles[personId] ?? "member"]));
    if (connection.send({ type: "room.convert-share", roomId: room.id, profileIds: agents.map(({ profileId }) => profileId), models, permissions, roles: rolesOfReadersNow, showsConversation })) dispatch({ type: "select-room", roomId: room.id });
    onClose();
  };
  return (
    <Modal label={words.toRoomTitle} className="room-dialog new-room-dialog share-to-room-dialog" onClose={onClose} closesOnEscape>
      <h2>{words.toRoomTitle}</h2>
      <p className="hint">{words.toRoomIntro}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          convert();
        }}
      >
        <div className="room-field room-agents-field" role="group" aria-label={roomWords.agents}>
          <span>{roomWords.agents}</span>
          {agents.length > 0 && (
            <ul className="room-agent-chips" aria-label={roomWords.agents}>
              {agents.flatMap((agent) => {
                const profile = profiles.find(({ id }) => id === agent.profileId);
                return profile
                  ? [
                      <AgentChip
                        key={agent.profileId}
                        profile={profile}
                        agent={agent}
                        onChange={(model) => changeAgent(agent.profileId, model)}
                        onRemove={() => setAgents((before) => before.filter(({ profileId }) => profileId !== agent.profileId))}
                      />,
                    ]
                  : [];
              })}
            </ul>
          )}
          <AgentSearch
            profiles={profiles}
            chosenIds={agents.map(({ profileId }) => profileId)}
            label={roomWords.findAgent}
            onAdd={(profileId) => setAgents((before) => [...before, { profileId, ...PROFILES_MODEL }])}
          />
          <span className="hint">{words.toRoomAgentsHint}</span>
        </div>
        <label className="room-field room-switch share-to-room-shows-conversation">
          <input type="checkbox" role="switch" aria-describedby={showsConversationNote} checked={showsConversation} onChange={({ target }) => setShowsConversation(target.checked)} />
          <span className="room-row-words">
            <span className="room-row-title">{words.showInRoom}</span>
            <span className="hint" id={showsConversationNote}>
              {showsConversation ? words.shownInRoomHint : words.notShownInRoomHint}
            </span>
          </span>
        </label>
        {comingAlong.length > 0 && (
          <fieldset className="room-field share-to-room-roles">
            <legend>{words.readersRoles}</legend>
            {comingAlong.map(({ personId }) => {
              const name = nameOf(personId);
              return (
                <label key={personId} className="share-to-room-reader">
                  <span>{name}</span>
                  <select aria-label={roomWords.roleOf(name)} value={roles[personId] ?? "member"} onChange={({ target }) => setRoles((before) => ({ ...before, [personId]: target.value as RoomRole }))}>
                    {ROOM_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {roomWords.roles[role]}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </fieldset>
        )}
        {readingOnInBrowsers.length > 0 && <p className="hint share-to-room-in-browsers">{words.toRoomBrowsersReadOn(formatList(readingOnInBrowsers))}</p>}
        <details className="room-more-options">
          <summary>{roomWords.moreOptions}</summary>
          <fieldset className="room-field room-permissions-field">
            <legend>{roomWords.permissions}</legend>
            {PERMISSION_PRESETS.map((preset) => (
              <PresetChoice key={preset} className="room-agent-choice" preset={preset} sandboxed={false} checked={permissions === preset} onChoose={() => setPermissions(preset)} />
            ))}
          </fieldset>
        </details>
        <div className="form-actions">
          <button type="button" className="link" onClick={onClose}>
            {roomWords.cancel}
          </button>
          <button type="submit" className="primary">
            {words.convert}
          </button>
        </div>
      </form>
    </Modal>
  );
}
