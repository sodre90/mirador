import type { NetworkWatch } from "../host/sandbox/network-proxy.ts";

/** A sandbox's network watch told of its connections in a test that keeps none. */
export const UNWATCHED: NetworkWatch = { refused: () => {}, letThrough: () => () => {}, held: async () => "not-asked" };
