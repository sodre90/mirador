import { Component, type ErrorInfo, type ReactNode } from "react";
import { connection, type Connection } from "./connection.ts";
import { t } from "./i18n/index.ts";
import { reportPageError } from "./page-errors.ts";

type HostConnection = Pick<Connection, "status" | "onStatus" | "connect">;

/** A page that broke while the host restarted, as after Pull, was built from files half written; the new host serves it whole. */
export function reloadOnceHostReconnects(host: HostConnection, reload: () => void) {
  // A page that broke before it first connected is "connecting", and reloading it on open would loop.
  let lost = host.status === "reconnecting";
  const stop = host.onStatus((status) => {
    if (status === "reconnecting") lost = true;
    else if (lost && status === "open") reload();
  });
  // A render error on mount stops the child tree's useEffect from ever opening the socket.
  host.connect();
  return stop;
}

/** Without it, an error while rendering unmounts the whole page and leaves it blank. */
export class PageErrorBoundary extends Component<{ children: ReactNode }, { broke: boolean }> {
  state = { broke: false };
  private stopWaitingForHost?: () => void;

  static getDerivedStateFromError() {
    return { broke: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    reportPageError(error, info.componentStack ?? "");
    this.stopWaitingForHost ??= reloadOnceHostReconnects(connection, () => location.reload());
  }

  componentWillUnmount() {
    this.stopWaitingForHost?.();
  }

  render() {
    if (!this.state.broke) return this.props.children;
    return (
      <div className="page-broke" role="alert">
        <h1>{t.shell.pageBroke.title}</h1>
        <p>{t.shell.pageBroke.detail}</p>
        <button onClick={() => location.reload()}>{t.shell.pageBroke.reload}</button>
      </div>
    );
  }
}
