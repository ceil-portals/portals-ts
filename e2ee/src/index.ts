// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// End-to-end encryption between two sides whose payloads pass through a relay. The package is the part of an ether that
// needs no medium: it receives the frames to send and the payloads that arrived, and returns the payloads to send and
// the frames for the core. It imports neither the core nor an ether.

export { createKeys, keyOfText, textOfKey, type KeyPair } from "./keys.ts";
export { createSessions, type Output, type Sessions, type SessionsOptions } from "./sessions.ts";
