// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// The handshake and the data messages, tested against the published test vector for `Noise_IK_25519_AESGCM_SHA256`, in
// the file `cacophony.txt` of the Haskell library `cacophony`. Its two handshake messages carry payloads, and its
// messages after the handshake are data messages without the type byte and the counter.
//
// The file is not in this repository. `NOISE_VECTORS` is its path, and without it nothing is checked.
//
//   NOISE_VECTORS=/path/to/cacophony.txt node tests/noise.ts

import { check, finish, group } from "../../core/tests/support/harness.ts";
import { createReader, readInitiation, readResponse, writeData, writeInitiation, writeResponse } from "../src/messages.ts";
import { bytesOf, hexOf, keysOf, readCases } from "./support/cases.ts";

declare const process: { env: { [name: string]: string | undefined } };

/** A published vector. The messages are the initiation, the response, and then one of each side in turn. */
type Vector = {
  protocol_name: string;
  init_prologue: string;
  init_static: string;
  init_ephemeral: string;
  init_remote_static: string;
  resp_static: string;
  resp_ephemeral: string;
  handshake_hash: string;
  messages: { payload: string; ciphertext: string }[];
};

const path = process.env.NOISE_VECTORS;
if (!path) console.log("SKIPPED, nothing was checked: NOISE_VECTORS is not set");
else {
  const { vectors } = readCases<{ vectors: Vector[] }>(path, "set NOISE_VECTORS to the path of cacophony.txt");
  const published = vectors.filter((one) => one.protocol_name === "Noise_IK_25519_AESGCM_SHA256");
  check("the file has the vector, with messages after the handshake", published.length > 0 && published.every(({ messages }) => messages.length > 2));

  for (const vector of published)
    await group("the published vector", async () => {
      const prologue = bytesOf(vector.init_prologue);
      const [first, second, ...rest] = vector.messages;
      const [initiator, responder] = [await keysOf(vector.init_static), await keysOf(vector.resp_static)];

      const started = (await writeInitiation(initiator, await keysOf(vector.init_ephemeral), bytesOf(vector.init_remote_static), prologue, bytesOf(first.payload)))!;
      check("message 1, the initiation", hexOf(started.message.subarray(1)) === first.ciphertext);
      const read = (await readInitiation(responder, started.message, prologue))!;
      check("the responder reads its payload", hexOf(read.payload) === first.payload);
      const written = await writeResponse(read, await keysOf(vector.resp_ephemeral), bytesOf(second.payload));
      check("message 2, the response", hexOf(written.message.subarray(1)) === second.ciphertext);
      const finished = (await readResponse(initiator, started, written.message))!;
      check("the initiator reads its payload", hexOf(finished.payload) === second.payload);
      check("the handshake hash on both sides", hexOf(written.hash) === vector.handshake_hash && hexOf(finished.hash) === vector.handshake_hash);

      const directions = [
        { from: "the initiator", key: finished.sendKey, reader: createReader(written.receiveKey) },
        { from: "the responder", key: written.sendKey, reader: createReader(finished.receiveKey) },
      ];
      for (const [at, { payload, ciphertext }] of rest.entries()) {
        const { from, key, reader } = directions[at % 2];
        const message = await writeData(key, at >> 1, bytesOf(payload));
        const frame = await reader(message);
        check(`message ${at + 3}, from ${from}, and the other side reads it`, hexOf(message.subarray(9)) === ciphertext && frame instanceof Uint8Array && hexOf(frame) === payload);
      }
    });
  finish();
}
