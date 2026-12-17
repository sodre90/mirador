import { useEffect, useState } from "react";
import type { SettingsDescribed } from "../shared/protocol.ts";
import { randomId } from "../shared/random-id.ts";
import { connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { MarkdownText } from "./Markdown.tsx";

/**
 * What the plugin says its settings will do, asked while connected and again whenever `settingsKey` changes or the
 * page reconnects; the plugin's last answer stays meanwhile, so the box doesn't blink while it waits. Null while the
 * plugin hasn't answered, or says nothing.
 */
export function useSettingsDescription(plugin: string, describes: boolean, settingsKey: string, of: () => SettingsDescribed) {
  const [answer, setAnswer] = useState<{ plugin: string; text: string | null } | null>(null);
  const [connected, setConnected] = useState(() => connection.status === "open");
  useEffect(() => connection.onStatus((status) => setConnected(status === "open")), []);
  useEffect(() => {
    if (!describes || !connected) return;
    const requestId = randomId();
    const stopListening = connection.onMessage((message) => {
      if (message.type !== "plugin.settings-described" || message.requestId !== requestId) return;
      stopListening();
      setAnswer({ plugin, text: message.text });
    });
    connection.send({ type: "plugin.describe-settings", requestId, plugin, of: of() });
    return stopListening;
  }, [plugin, describes, settingsKey, connected]);
  return describes && answer?.plugin === plugin ? answer.text : null;
}

export function WhatHappens({ text }: { text: string }) {
  return (
    <section className="what-happens" aria-label={t.plugins.whatHappens} aria-live="polite">
      <div className="what-happens-head" aria-hidden="true">
        {t.plugins.whatHappens}
      </div>
      <MarkdownText text={text} />
    </section>
  );
}
