import { useEffect, useState } from "react";
import type { Profile, Workspace } from "../shared/model.ts";
import type { Room } from "../shared/rooms.ts";
import { keyOfKept, sameKept, type KeptUse, type SandboxDisk, type SandboxKept } from "../shared/sandbox-disk.ts";
import { toolNameOf, type SandboxOwner } from "../shared/sandbox.ts";
import { connection } from "./connection.ts";
import { formatList, formatNumber, t } from "./i18n/index.ts";
import { SettingsSection } from "./SettingsSection.tsx";
import { randomId } from "../shared/random-id.ts";

const words = t.settings.sandboxDisk;

/** The host's answer: what it keeps, null where sandboxes don't run on its computer, and what went wrong where something did. */
interface Kept {
  disk: SandboxDisk | null;
  problem: string | null;
}

/** The name of a room's or workspace's sandbox, as the page knows them; null for one that is gone. */
type NameOfSandbox = (owner: SandboxOwner) => string | null;

export const nameOfSandboxIn =
  (workspaces: Pick<Workspace, "id" | "name">[], rooms: Pick<Room, "id" | "name">[]): NameOfSandbox =>
  (owner) =>
    (owner.kind === "room" ? rooms : workspaces).find(({ id }) => id === owner.id)?.name ?? null;

/** A size in megabytes, or in gigabytes from a thousand megabytes on, as disks are sold. */
export function sizeText(bytes: number) {
  const inGigabytes = bytes >= 1e9;
  return formatNumber(bytes / (inGigabytes ? 1e9 : 1e6), { style: "unit", unit: inGigabytes ? "gigabyte" : "megabyte", maximumFractionDigits: 1 });
}

/** An image by the name its owner would write: Docker Hub's official ones without their registry and `library/`, one built here without `localhost/`. */
const shortImageName = (name: string) => name.replace(/^docker\.io\/library\//, "").replace(/^localhost\//, "");

export function keptName(kept: SandboxKept, nameOf: NameOfSandbox) {
  if (kept.kind === "base-image") return kept.current ? words.baseImage : words.olderBaseImage;
  if (kept.kind === "setup-image") return words.setupImage((kept.owner && nameOf(kept.owner)) ?? words.goneSandbox);
  if (kept.kind === "pulled-image") return shortImageName(kept.name);
  return kept.tool ? toolNameOf(kept.tool) : kept.folder;
}

export function usedByText({ sandboxes, profileIds, everySandbox, toolInstalls }: KeptUse, nameOf: NameOfSandbox, profiles: Pick<Profile, "id" | "name">[]) {
  const users = [
    ...(everySandbox ? [words.everySandbox] : []),
    ...sandboxes.flatMap((owner) => nameOf(owner) ?? []),
    ...profileIds.flatMap((profileId) => profiles.find(({ id }) => id === profileId)?.name ?? []),
    ...(toolInstalls ? [words.toolInstalls] : []),
  ];
  return users.length === 0 ? words.nothingUses : words.usedBy(formatList(users));
}

/** Asks the host what it keeps for sandboxes, once it removed this where it is given, and hands on its answer. */
function askForKept(removed: SandboxKept | null, answered: (kept: Kept) => void) {
  const requestId = randomId();
  const stopListening = connection.onMessage((message) => {
    if (message.type !== "sandbox.kept" || message.requestId !== requestId) return;
    stopListening();
    answered({ disk: message.disk, problem: message.problem });
  });
  connection.send(removed ? { type: "sandbox.remove-kept", requestId, kept: removed } : { type: "sandbox.list-kept", requestId });
  return stopListening;
}

/** What Mirador keeps on the host's computer for sandboxes, the biggest first, each with the room it takes and what uses it, to remove. */
export function SandboxDiskSettings({ workspaces, rooms, profiles }: { workspaces: Workspace[]; rooms: Room[]; profiles: Profile[] }) {
  const [kept, setKept] = useState<Kept | null>(null);
  const [removing, setRemoving] = useState<SandboxKept | null>(null);
  const answered = (answer: Kept) => {
    setKept(answer);
    setRemoving(null);
  };
  useEffect(() => askForKept(null, answered), []);
  if (kept && kept.disk === null && kept.problem === null) return null;
  const nameOf = nameOfSandboxIn(workspaces, rooms);
  const onDisk = (kept?.disk?.onDisk ?? []).toSorted((one, other) => other.bytes - one.bytes);
  const busy = kept?.disk?.busy ?? null;
  const remove = (each: SandboxKept) => {
    setRemoving(each);
    askForKept(each, answered);
  };
  return (
    <SettingsSection title={words.title} scope="host" hint={words.hint} className="sandbox-disk-settings">
      {kept === null && <p className="hint sandbox-disk-looking">{words.looking}</p>}
      {kept?.problem && (
        <p className="hint sandbox-disk-problem" role="alert">
          {kept.disk ? words.notRemoved(kept.problem) : words.notListed(kept.problem)}
        </p>
      )}
      {busy && <p className="hint sandbox-disk-busy">{busy === "running" ? words.busyRunning : words.busySettingUp}</p>}
      {kept?.disk && onDisk.length === 0 && <p className="hint sandbox-disk-none">{words.nothingKept}</p>}
      {onDisk.length > 0 && (
        <ul className="settings-rows sandbox-disk-rows" aria-label={words.title}>
          {onDisk.map(({ kept: each, bytes, downloadSize, usedBy }) => {
            const name = keptName(each, nameOf);
            const removingThis = removing !== null && sameKept(removing, each);
            return (
              <li key={keyOfKept(each)} className="sandbox-kept">
                <span className="sandbox-kept-what">
                  <span className="sandbox-kept-name">{name}</span>
                  {(each.kind === "base-image" || each.kind === "setup-image") && <code className="sandbox-kept-image">{each.name}</code>}
                  <span className="sandbox-kept-used">{usedByText(usedBy, nameOf, profiles)}</span>
                </span>
                <span className="sandbox-kept-size">{downloadSize ? words.downloadSize(sizeText(bytes)) : sizeText(bytes)}</span>
                <button type="button" className="sandbox-kept-remove" aria-label={words.removeLabel(name)} disabled={busy !== null || removing !== null} onClick={() => remove(each)}>
                  {removingThis ? words.removing : words.remove}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {kept?.disk && (
        <div className="sandbox-disk-footer">
          {onDisk.length > 0 && <span className="hint sandbox-disk-total">{words.total(sizeText(onDisk.reduce((sum, { bytes }) => sum + bytes, 0)))}</span>}
          <button type="button" className="sandbox-disk-again" disabled={removing !== null} onClick={() => askForKept(null, answered)}>
            {words.lookAgain}
          </button>
        </div>
      )}
    </SettingsSection>
  );
}
