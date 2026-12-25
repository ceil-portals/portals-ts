// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What an ether carries for each content type, as `HttpData` states it. The compiler checks this file, and it is never
// run: a line whose two types differ does not compile, and neither does a line under `@ts-expect-error` that has no
// error.

import { cbor, createCore, json, jsonBytes } from "../../core/src/index.ts";
import { createHttpClientEther, createHttpServerEther, type HttpData } from "../src/index.ts";

/** Compiles if the two types are the same. */
const same = <One, Other>(..._same: (<T>() => T extends One ? 1 : 2) extends <T>() => T extends Other ? 1 : 2 ? [] : [never]): void => {};

// ── strings ──

same<HttpData, string>();
same<HttpData<"application/json">, string>();
same<HttpData<"application/json; charset=utf-8">, string>();
same<HttpData<"application/json;">, string>();
same<HttpData<" application/json\t; charset=utf-8">, string>();
same<HttpData<"Application/JSON">, string>();
same<HttpData<"text/plain">, string>();
same<HttpData<"Text/X-Frames; version=1">, string>();
same<HttpData<"application/json" | "text/plain; version=1">, string>();
same<HttpData<`text/${string}`>, string>();
same<HttpData<`application/json; charset=${string}`>, string>();

// ── bytes ──

same<HttpData<"application/cbor">, Uint8Array>();
same<HttpData<"Application/CBOR; of=text/plain">, Uint8Array>();
same<HttpData<"application/json-seq">, Uint8Array>();
same<HttpData<"">, Uint8Array>();

// ── either, because the compiler does not know the content type ──

same<HttpData<string>, string | Uint8Array>();
same<HttpData<`application/${string}`>, string | Uint8Array>();
same<HttpData<"application/json" | "application/cbor">, string | Uint8Array>();

// ── the packager that goes with an ether ──

const utf8 = "application/json; charset=utf-8";
createCore({ ether: createHttpServerEther({ contentType: utf8 }) });
createCore({ ether: createHttpServerEther({ contentType: utf8 }), packager: json });
createCore({ ether: createHttpClientEther({ url: "https://example.com/portal", contentType: utf8 }), packager: json });
createCore({ ether: createHttpServerEther({ contentType: "Application/CBOR" }), packager: cbor });
createCore({ ether: createHttpServerEther({ contentType: "application/x-json" }), packager: jsonBytes });
// @ts-expect-error an ether that carries strings does not go with a packager that returns bytes
createCore({ ether: createHttpServerEther({ contentType: utf8 }), packager: jsonBytes });
// @ts-expect-error an ether that carries bytes does not go with a packager that returns strings
createCore({ ether: createHttpClientEther({ url: "https://example.com/portal", contentType: "Application/CBOR" }), packager: json });
