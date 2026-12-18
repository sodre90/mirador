import { basename } from "node:path";
import { catalogPluginsOf, latestCatalogPluginsOf, revokedReleasesOf, runsOnThisMirador, type CatalogPlugin, type RevokedPlugin, type RevokedRelease } from "../shared/apps.ts";
import type { ServerMessage } from "../shared/protocol.ts";
import { shownProblemOf, withoutCredentials, type InstalledPlugins, type Revocations } from "./apps/installed-plugins.ts";
import { messageOf } from "./apps/plugins.ts";
import { MAX_IMAGE_BYTES } from "./images.ts";
import { imageTypeOf } from "./local-images.ts";
import type { PluginInstaller } from "./canvas/service.ts";
import type { Store } from "./store.ts";

const GIVE_UP_AFTER_MILLISECONDS = 20_000;

export interface PluginScreenshotImage {
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: string;
}

/** The official plugins and the releases revoked, as the catalog lists them; the last one fetched stands while Mirador can't fetch it. */
export class PluginCatalog implements Revocations {
  private plugins: CatalogPlugin[];
  private latestPlugins: CatalogPlugin[];
  private revoked: RevokedRelease[];
  private hasRefreshed = false;
  private readonly revocationListeners: (() => void)[] = [];
  private readonly changeListeners: (() => void)[] = [];
  /** Pictures fetched once and kept while the host runs, so the page loads them from the host however it blocks other sites' images. */
  private readonly screenshots = new Map<string, Promise<PluginScreenshotImage | null>>();

  constructor(
    private readonly store: Store,
    private readonly url: string | null,
    private readonly isInstalled: (name: string) => boolean,
  ) {
    const stored = store.pluginCatalog();
    this.plugins = catalogPluginsOf(stored) ?? [];
    this.latestPlugins = latestCatalogPluginsOf(stored) ?? [];
    this.revoked = revokedReleasesOf(stored);
  }

  revocationOf(commit: string | null): string | null {
    return this.revoked.find((release) => release.commit === commit)?.reason ?? null;
  }

  /** Tells each listener after each fetch that revokes other releases than the catalog did before. */
  tellsRevocationsTo(listener: () => void) {
    this.revocationListeners.push(listener);
  }

  /** Tells each listener after each fetch that changes the releases pinned or revoked by the catalog. */
  tellsChangesTo(listener: () => void) {
    this.changeListeners.push(listener);
  }

  /** Every official plugin, those that need a newer Mirador too, as their pins hold for the ones installed. */
  get all(): CatalogPlugin[] {
    return this.plugins;
  }

  /** Every official plugin at the newest release the catalog lists, before falling back to `older` for this Mirador's API. */
  get latest(): CatalogPlugin[] {
    return this.latestPlugins;
  }

  /** Whether the catalog was fetched since the host started, or has no remote URL to fetch. */
  get refreshed(): boolean {
    return this.url === null || this.hasRefreshed;
  }

  private get thatRun(): CatalogPlugin[] {
    return this.plugins.filter(runsOnThisMirador);
  }

  /** The ones Plugins… shows: installed, or running on this Mirador once they are. */
  shown(): CatalogPlugin[] {
    return this.plugins.filter((plugin) => runsOnThisMirador(plugin) || this.isInstalled(plugin.name));
  }

  /** The ones the user could install: not in the plugins folder yet. */
  notInstalled(): CatalogPlugin[] {
    return this.thatRun.filter(({ name }) => !this.isInstalled(name));
  }

  /** Throws why the plugin can't be installed from the catalog. */
  installable(name: string): CatalogPlugin {
    const plugin = this.plugins.find((listed) => listed.name === name);
    if (!plugin) throw new Error(`${name} is not an official plugin; they are ${this.thatRun.map((listed) => listed.name).join(", ") || "not known yet"}.`);
    if (this.isInstalled(name)) throw new Error(`${plugin.title} is installed already.`);
    if (!runsOnThisMirador(plugin)) throw new Error(`${plugin.title} needs a newer Mirador.`);
    return plugin;
  }

  /** A picture the catalog lists, fetched for the page; null for a URL it doesn't list, or one that isn't an image. */
  screenshot(url: string): Promise<PluginScreenshotImage | null> {
    if (!this.plugins.some(({ screenshots }) => screenshots?.some((listed) => listed.url === url))) return Promise.resolve(null);
    const known = this.screenshots.get(url);
    if (known) return known;
    const fetched = fetchImage(url);
    this.screenshots.set(url, fetched);
    fetched.then((image) => image ?? this.screenshots.delete(url));
    return fetched;
  }

  /** Fetches the catalog; a failure keeps the last one and is only logged. */
  async refresh() {
    if (!this.url) return;
    try {
      const response = await fetch(this.url, { signal: AbortSignal.timeout(GIVE_UP_AFTER_MILLISECONDS) });
      if (!response.ok) throw new Error(`it answered ${response.status}`);
      const catalog: unknown = await response.json();
      const plugins = catalogPluginsOf(catalog);
      const latest = latestCatalogPluginsOf(catalog);
      if (!plugins || !latest) throw new Error("it lists no plugins");
      const revoked = revokedReleasesOf(catalog);
      const revocationsChanged = JSON.stringify(revoked) !== JSON.stringify(this.revoked);
      const pinsChanged =
        JSON.stringify(pinsOf(plugins)) !== JSON.stringify(pinsOf(this.plugins)) ||
        JSON.stringify(pinsOf(latest)) !== JSON.stringify(pinsOf(this.latestPlugins));
      this.plugins = plugins;
      this.latestPlugins = latest;
      this.revoked = revoked;
      this.hasRefreshed = true;
      this.store.savePluginCatalog(catalog);
      if (revocationsChanged) for (const listener of this.revocationListeners) listener();
      if (revocationsChanged || pinsChanged) for (const listener of this.changeListeners) listener();
    } catch (error) {
      console.warn(`the catalog of official plugins at ${this.url} couldn't be fetched: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

const pinsOf = (plugins: CatalogPlugin[]) => plugins.map(({ name, repo, previousRepos, release, commit }) => [name, repo, previousRepos ?? [], release, commit]);

async function fetchImage(url: string): Promise<PluginScreenshotImage | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(GIVE_UP_AFTER_MILLISECONDS) });
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const mimeType = bytes.length <= MAX_IMAGE_BYTES ? imageTypeOf(bytes.slice(0, 12)) : null;
    return mimeType ? { bytes, mimeType } : null;
  } catch (error) {
    console.warn(`the plugin picture at ${url} couldn't be fetched: ${messageOf(error)}`);
    return null;
  }
}

/** The plugins running since the host started at a release the catalog revoked since, each once. */
export function revokedWhileRunning(running: { folder: string; manifest: { title: string } }[], commitsAtStart: Map<string, string>, revocations: Revocations): RevokedPlugin[] {
  const titles = new Map(running.map(({ folder, manifest }) => [folder, manifest.title]));
  return [...titles].flatMap(([folder, title]) => {
    const reason = revocations.revocationOf(commitsAtStart.get(folder) ?? null);
    return reason === null ? [] : [{ folder: basename(folder), title, reason }];
  });
}

export const pluginsListed = async (plugins: InstalledPlugins, catalog: PluginCatalog): Promise<ServerMessage> => ({
  type: "plugins.listed",
  folder: plugins.folder,
  plugins: await plugins.list(),
  official: catalog.shown(),
  restartNeeded: plugins.restartNeeded,
});

/**
 * Answers plugins.list at once, then again once the catalog was fetched anew; when the plugins can't be listed at all,
 * with why, so the page doesn't wait for them.
 */
export async function answerPluginsList(send: (message: ServerMessage) => void, listed: () => Promise<ServerMessage>, refreshCatalog: () => Promise<void>) {
  try {
    send(await listed());
  } catch (error) {
    console.warn(`Listing the plugins failed: ${messageOf(error)}`);
    return send({ type: "plugins.list-failed", ...shownProblemOf(error) });
  }
  await refreshCatalog();
  send(await listed());
}

/** Offers an official plugin for the user to agree to, then installs the offer they said yes to, or discards it. */
export const officialPluginInstaller = (catalog: PluginCatalog, plugins: InstalledPlugins, listed: (message: ServerMessage) => void): PluginInstaller => ({
  offer: async (name) => {
    const plugin = catalog.installable(name);
    return plugins.offer(plugin.repo, `v${plugin.release}`, plugin.commit);
  },
  settle: async (offerId, accepted) => {
    if (!accepted) {
      plugins.discard(offerId);
      return "Nothing was installed.";
    }
    try {
      const { title } = await plugins.install(offerId);
      listed(await pluginsListed(plugins, catalog));
      return `Mirador installed the ${title} plugin and uses it from its next restart. Tell the user to restart Mirador to use it: ⌘⇧R, or Restart host in Plugins.`;
    } catch (error) {
      return `Installing the plugin failed: ${withoutCredentials(messageOf(error))}`;
    }
  },
});
