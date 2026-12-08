import { useEffect, useId, useState } from "react";
import type { ClientMessage } from "../shared/protocol.ts";
import type { SandboxOwner, SandboxSetting } from "../shared/sandbox.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { RoomSection } from "./RoomSection.tsx";
import { sizeText } from "./SandboxDiskSettings.tsx";
import { useSentChoice } from "./sent-choice.ts";

const words = t.rooms.sandbox.caches;

const keptBytes = (ask: (requestId: string) => ClientMessage) =>
  connection.sendAndAwait(ask, (message, requestId) => (message.type === "sandbox.caches" && message.requestId === requestId ? message.bytes : undefined));

/**
 * Whether what the package managers download in the sandbox is kept between its starts, which starts no agent afresh,
 * with the room what is kept takes and the way to delete it.
 */
export function KeptCachesField({ owner, setting, active = setting.on }: { owner: SandboxOwner; setting: SandboxSetting; active?: boolean }) {
  const titleId = useId();
  const { kind, id } = owner;
  const [keeps, choose] = useSentChoice(setting.keepsCaches, (keepsCaches) => connection.send({ type: "sandbox.set-keeps-caches", owner: { kind, id }, keepsCaches }));
  const [bytes, setBytes] = useState<number | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    if (!keeps) return;
    let shown = true;
    setBytes(null);
    keptBytes((requestId) => ({ type: "sandbox.measure-caches", requestId, owner: { kind, id } })).then(
      (measured) => shown && setBytes(measured),
      () => {},
    );
    return () => {
      shown = false;
    };
  }, [kind, id, keeps]);

  const clear = () => {
    setClearing(true);
    void keptBytes((requestId) => ({ type: "sandbox.clear-caches", requestId, owner: { kind, id } }))
      .then(setBytes, () => {})
      .finally(() => setClearing(false));
  };

  return (
    <RoomSection className="sandbox-caches" title={words.legend} titleId={titleId} meaning={words.lead}>
      <div className="sandbox-caches-row">
        <label className="room-agent-choice">
          <input type="checkbox" role="switch" checked={keeps} disabled={!active} onChange={(event) => choose(event.target.checked)} />
          {words.keep}
        </label>
        {keeps && (
          <>
            <span className="hint sandbox-caches-size">{bytes === null ? words.measuring : words.size(sizeText(bytes))}</span>
            <button type="button" className="sandbox-caches-clear" disabled={clearing || bytes === null} onClick={clear}>
              {clearing ? words.clearing : words.clear}
            </button>
          </>
        )}
      </div>
    </RoomSection>
  );
}
