// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Ethers for the portals core, @ceil-portals/core: each carries the frames of a portal over one medium, and is what
// `createPortal` takes as its `ether`.

export type { LocalEther, LocalOptions } from "./local.ts";
export { createLocalEther } from "./local.ts";
export type { ClientOptions } from "./client.ts";
export { createClientEther } from "./client.ts";
export type { ServerEther, ServerOptions } from "./server.ts";
export { createServerEther } from "./server.ts";
