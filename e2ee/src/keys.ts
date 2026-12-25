// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Key pairs, and public keys as text. A public key is an X25519 key of 32 bytes. Its text is base64url without padding,
// 43 characters.

/** An X25519 key pair. The private key needs the usage `deriveBits`. It is never exported, so it may be
 * non-extractable. */
export type KeyPair = { privateKey: CryptoKey; publicKey: Uint8Array };

/** Creates a key pair with a non-extractable private key. */
export const createKeys = async (): Promise<KeyPair> => {
  const { privateKey, publicKey } = (await crypto.subtle.generateKey("X25519", false, ["deriveBits"])) as CryptoKeyPair;
  return { privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)) };
};

/** Whether two arrays hold the same bytes. For public values only: its running time depends on the bytes. */
export const equal = (one: Uint8Array, other: Uint8Array): boolean => one.length === other.length && one.every((byte, at) => byte === other[at]);

/** Whether a public key is canonical: 32 bytes that, read as a little-endian number, are below 2^255 - 19. X25519
 * accepts any other 32 bytes as a second form of a canonical key, so without this check one key could appear as two.
 * With a last byte of 7f, only the 19 values from ed ff ... ff 7f to ff ff ... ff 7f are not below 2^255 - 19. */
export const isCanonical = (key: Uint8Array): boolean =>
  key.length === 32 && key[31] <= 0x7f && !(key[31] === 0x7f && key[0] >= 0xed && key.subarray(1, 31).every((byte) => byte === 0xff));

/** Returns the text of a public key. Throws a `TypeError` if the key is not canonical: such a key has no text. */
export const textOfKey = (key: Uint8Array): string => {
  if (!isCanonical(key)) throw new TypeError("a key must be the 32 bytes of a canonical X25519 public key");
  return btoa(String.fromCharCode(...key)).replaceAll("+", "-").replaceAll("/", "_").replace("=", "");
};

/** Returns the public key that a text represents, or `undefined` if the text is not a key. Each key has exactly one
 * text, so the text must be the one that `textOfKey` returns for the key. */
export const keyOfText = (text: string): Uint8Array | undefined => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return undefined;
  const key = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
  return isCanonical(key) && textOfKey(key) === text ? key : undefined;
};
