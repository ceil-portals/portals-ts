// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What the test files share: the files with test cases, bytes as hexadecimal text, and key pairs with fixed private
// keys.

import { check, finish } from "../../../core/tests/support/harness.ts";
import type { Bytes, OwnKeys } from "../../src/messages.ts";

declare const process: {
  env: { [name: string]: string | undefined };
  getBuiltinModule(name: "node:fs"): { readFileSync(path: string, encoding: "utf8"): string };
};

export const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
export const bytesOf = (hex: string): Bytes => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/** Reads a file with test cases. If it cannot be read, that is a failed check, and the process exits. */
export const readCases = <Cases>(path: string, help: string): Cases => {
  try {
    return JSON.parse(process.getBuiltinModule("node:fs").readFileSync(path, "utf8"));
  } catch {
    check(`the test cases are in ${path}: ${help}`, false);
    return finish();
  }
};

/** Reads `vectors.json` or `sessions.json`: from the folder that `E2EE_VECTORS` points to, or else from the folder
 * `e2ee-vectors` next to this repository. */
export const readVectors = <Cases>(file: string): Cases =>
  readCases(`${process.env.E2EE_VECTORS ?? decodeURIComponent(new URL("../../../../e2ee-vectors", import.meta.url).pathname)}/${file}`, "set E2EE_VECTORS to the folder that holds this file");

const PKCS8 = "302e020100300506032b656e04220420"; // what comes before the 32 bytes of an X25519 private key in PKCS #8

/** A key pair with this private key, which is non-extractable. WebCrypto computes the public key when it exports the
 * private key, so the private key is imported a second time for that. */
export const keysOf = async (privateKey: string): Promise<OwnKeys> => {
  const importKey = (extractable: boolean) => crypto.subtle.importKey("pkcs8", bytesOf(PKCS8 + privateKey), "X25519", extractable, ["deriveBits"]);
  const { x } = await crypto.subtle.exportKey("jwk", await importKey(true));
  const text = atob(x!.replaceAll("-", "+").replaceAll("_", "/"));
  return { privateKey: await importKey(false), publicKey: Uint8Array.from(text, (char) => char.charCodeAt(0)) };
};
