import { generateKeyPairSync } from "node:crypto";

/**
 * An Ed25519 key of a share's own: its public half, raw and base64url, names the share in its browser link; the private
 * half, PKCS #8 and base64, signs for the share peer to peer. Each share has its own, so two shares' links can't be told
 * to be one owner's.
 */
export function newShareKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { x } = publicKey.export({ format: "jwk" });
  return { publicKey: x!, privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
}
