// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Ethers for the portals core, @ceil-portals/core: each carries a portal's frames over one medium, and is passed to
// `createPortal` as its `ether`.

export type { LocalEther, LocalOptions } from "./local.ts";
export { createLocalEther } from "./local.ts";
export type { ClientOptions } from "./client.ts";
export { createClientEther } from "./client.ts";
export type { ServerEther, ServerOptions } from "./server.ts";
export { createServerEther } from "./server.ts";
