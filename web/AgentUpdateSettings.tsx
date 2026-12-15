import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentProgram } from "../shared/agent-updates.ts";
import { harnessLabels } from "../shared/model.ts";
import { setAgentUpdateNotices, useAgentsWithoutUpdateNotices } from "./agent-update-notices.ts";
import { connection } from "./connection.ts";
import { hostErrorText } from "./host-error.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { SettingsSection } from "./SettingsSection.tsx";
import { TerminalView, type TerminalEvents } from "./Terminals.tsx";

const text = t.settings.agents;

const UPDATE_COLUMNS = 80;
const UPDATE_ROWS = 14;

const programKey = ({ harness, program }: AgentProgram) => `${harness} ${program}`;

const lookUpPrograms = () =>
  connection.sendAndAwait(
    (requestId) => ({ type: "agents.look-up-programs", requestId }),
    (message, requestId) => (message.type === "agents.programs" && message.requestId === requestId ? message.programs : undefined),
  );

/** Each agent program the profiles run, at its version, with the newer release out and a button that runs its updater. */
export function AgentUpdateSettings() {
  const [programs, setPrograms] = useState<AgentProgram[] | null>(null);
  const [updating, setUpdating] = useState<AgentProgram | null>(null);
  const lookUp = useCallback(() => lookUpPrograms().then(setPrograms, () => setPrograms([])), []);
  useEffect(() => void lookUp(), [lookUp]);
  const updated = () => {
    setUpdating(null);
    void lookUp();
  };
  return (
    <SettingsSection title={text.updatesTitle} scope="host" hint={text.updatesHint} className="agent-updates">
      {programs === null ? (
        <p className="hint">{text.lookingUp}</p>
      ) : programs.length === 0 ? (
        <p className="hint">{text.noneToUpdate}</p>
      ) : (
        <ul className="agent-programs">
          {programs.map((agent) => (
            <AgentProgramRow key={programKey(agent)} agent={agent} updateBusy={updating !== null} onUpdate={() => setUpdating(agent)} />
          ))}
        </ul>
      )}
      {updating && <AgentUpdatePanel agent={updating} onClose={updated} />}
    </SettingsSection>
  );
}

function AgentProgramRow({ agent, updateBusy, onUpdate }: { agent: AgentProgram; updateBusy: boolean; onUpdate: () => void }) {
  const label = harnessLabels[agent.harness];
  const notices = !useAgentsWithoutUpdateNotices().includes(agent.harness);
  return (
    <li className="agent-program" data-agent={agent.harness}>
      <div className="agent-program-about">
        <span className="agent-program-version">{agent.version ? text.versionOf(label, agent.version) : text.versionUnknown(label)}</span>
        {agent.newer && <span className="agent-program-newer">{text.newerOut(agent.newer)}</span>}
        <span className="hint agent-program-path">{agent.program}</span>
        <label className="agent-program-notices">
          <input type="checkbox" checked={notices} onChange={(event) => setAgentUpdateNotices(agent.harness, event.target.checked)} />
          {text.tellOfNewer}
        </label>
      </div>
      <button type="button" className={agent.newer ? "primary" : undefined} disabled={updateBusy} data-hint={hints.updateAgentProgram(agent.program)} onClick={onUpdate}>
        {text.update}
      </button>
    </li>
  );
}

type UpdateRun = { stage: "starting" } | { stage: "failed"; error: string } | { stage: "running"; terminalId: string } | { stage: "ended"; terminalId: string; exitCode: number };

/**
 * The agent's updater in a terminal, which stays to read once it ends. Leaving it while it runs lets it finish, since an
 * install cut short can leave the agent without a working program; only one that has not started yet is closed.
 */
function AgentUpdatePanel({ agent, onClose }: { agent: AgentProgram; onClose: () => void }) {
  const label = harnessLabels[agent.harness];
  const [run, setRun] = useState<UpdateRun>({ stage: "starting" });
  const [focus, setFocus] = useState<{ terminalId: string } | undefined>(undefined);
  const running = useRef<string | null>(null);
  const events = useRef<TerminalEvents>({ command: () => {}, focused: () => {} });

  useEffect(() => {
    let left = false;
    connection
      .sendAndAwait(
        (requestId) => ({ type: "terminal.open-agent-update", requestId, profileId: agent.profileId, columns: UPDATE_COLUMNS, rows: UPDATE_ROWS }),
        (message, requestId) => {
          if (message.type === "agent-update.started" && message.requestId === requestId) return { ok: true as const, terminalId: message.terminalId };
          if (message.type === "agent-update.failed" && message.requestId === requestId) return { ok: false as const, error: hostErrorText(message) };
          return undefined;
        },
      )
      .then(
        (opened) => {
          if (left) return opened.ok && connection.send({ type: "terminal.close", terminalId: opened.terminalId });
          if (!opened.ok) return setRun({ stage: "failed", error: opened.error });
          running.current = opened.terminalId;
          setRun({ stage: "running", terminalId: opened.terminalId });
          setFocus({ terminalId: opened.terminalId });
        },
        (caught) => !left && setRun({ stage: "failed", error: caught instanceof Error ? caught.message : String(caught) }),
      );
    const stopListening = connection.onMessage((message) => {
      if (message.type !== "terminal.exited" || message.terminalId !== running.current) return;
      running.current = null;
      setRun({ stage: "ended", terminalId: message.terminalId, exitCode: message.exitCode });
    });
    return () => {
      left = true;
      stopListening();
    };
  }, [agent.profileId]);

  return (
    <div className="agent-update-panel">
      {run.stage === "failed" ? (
        <p className="error" role="alert">
          {run.error}
        </p>
      ) : run.stage === "starting" ? (
        <p className="hint">{text.startingUpdate}</p>
      ) : (
        <div className="agent-update-terminal" role="region" aria-label={text.updateTerminal(label)}>
          <TerminalView terminalId={run.terminalId} focus={focus} events={events} />
        </div>
      )}
      <div className="agent-update-actions">
        <span className="agent-update-status" role="status">
          {run.stage === "running" && text.updating(label)}
          {run.stage === "ended" && (run.exitCode === 0 ? text.updated : text.updateEnded(run.exitCode))}
        </span>
        <button type="button" disabled={run.stage === "starting" || run.stage === "running"} onClick={onClose}>
          {t.settings.close}
        </button>
      </div>
    </div>
  );
}
