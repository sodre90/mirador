import { describe, expect, test } from "bun:test";
import type { CatalogPlugin, PluginInfo } from "../shared/apps.ts";
import { galleryOf, isOfficialPlugin } from "../web/Plugins.tsx";

describe("plugin gallery officialness", () => {
  const catalogCounter: CatalogPlugin = {
    name: "counter",
    title: "Counter",
    description: "Official counter.",
    recommendWhen: "counting",
    repo: "https://github.com/getmirador/mirador-counter.git",
    release: "1.0.0",
    commit: "0123456789abcdef0123456789abcdef01234567",
  };
  const installedPlugin = (overrides: Partial<PluginInfo>): PluginInfo => ({
    folder: "counter",
    name: "counter",
    title: "Counter",
    version: "1.0.0",
    source: { kind: "git", remote: "https://example.com/other/mirador-counter.git", branch: null, release: "1.0.0", commit: "abcdef0", subject: "Init" },
    problem: null,
    waitsForRestart: false,
    updatesByItself: false,
    description: null,
    tagline: null,
    screenshots: [],
    ...overrides,
  });

  const listed = (plugins: PluginInfo[], official: CatalogPlugin[]) =>
    galleryOf({ type: "plugins.listed", folder: "/plugins", plugins, official, restartNeeded: false });

  test("a plugin sharing an official plugin's name from another repo isn't paired or badged official", () => {
    const { installed, discover } = listed([installedPlugin({ official: false })], [catalogCounter]);
    expect(installed).toHaveLength(1);
    expect(installed[0]!.official).toBeNull();
    expect(isOfficialPlugin(installed[0]!)).toBe(false);
    expect(discover).toEqual([]);
  });

  test("an installed plugin the host marks official pairs with its catalog entry and stays official even without a fetched catalog", () => {
    const withCatalog = listed([installedPlugin({ official: true })], [catalogCounter]);
    expect(withCatalog.installed[0]!.official).toEqual(catalogCounter);
    expect(isOfficialPlugin(withCatalog.installed[0]!)).toBe(true);

    const withoutCatalog = listed([installedPlugin({ official: true })], []);
    expect(withoutCatalog.installed[0]!.official).toBeNull();
    expect(isOfficialPlugin(withoutCatalog.installed[0]!)).toBe(true);
  });

  test("older hosts without the official field keep pairing by catalog name, and discover entries stay official", () => {
    const olderHost = listed([installedPlugin({})], [catalogCounter]);
    expect(olderHost.installed[0]!.official).toEqual(catalogCounter);
    expect(isOfficialPlugin(olderHost.installed[0]!)).toBe(true);

    const discoverOnly = listed([], [catalogCounter]);
    expect(discoverOnly.discover).toHaveLength(1);
    expect(isOfficialPlugin(discoverOnly.discover[0]!)).toBe(true);
  });
});
