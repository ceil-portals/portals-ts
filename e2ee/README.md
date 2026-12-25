# End-to-end encryption for an ether over a relay

`@ceil-portals/e2ee` encrypts the frames that two sides send each other through a relay. The relay, and anyone who controls it, cannot read a frame, change one or forge one. The package is a part of an ether for [the portals core](../core/README.md), and not a complete ether: you pass it each frame to send and each payload that arrived, and it returns the payloads to send and the frames for the core.

This implementation has not had an independent security audit.

Each side has a key pair, and its public key identifies it. The first frame to another side starts a handshake of two messages, `Noise_IK_25519_AESGCM_SHA256` of the [Noise Protocol Framework](https://noiseprotocol.org/noise.html). Both sides then have a session, which is two keys, one for each direction. Each frame is encrypted with AES-256-GCM.

The package ships compiled JavaScript with type declarations, as an ES module. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. In the repository, the source files are TypeScript, which Node 22.18 or later runs directly. The package has no dependencies. Its crypto is WebCrypto with X25519, which is available in Node 22, Chrome 133, Edge 133, Firefox 130 and Safari 17, and in later versions. A browser provides WebCrypto only to pages that it loads over HTTPS or from `localhost`.

Install it from npm:

```sh
npm install @ceil-portals/e2ee@beta
```

## An example

```ts
import { createKeys, createSessions, type Output } from "@ceil-portals/e2ee";

// Each side has a key pair. Alice knows the address and the public key of bob, for example from a link.
const keys = { alice: await createKeys(), bob: await createKeys() };
const sides = { alice: createSessions({ keys: keys.alice }), bob: createSessions({ keys: keys.bob }) };
type Name = keyof typeof sides;

// Handles the outputs of one side. In this example there is no relay: each payload goes directly to the other side.
const handle = async (name: Name, outputs: Output[]): Promise<void> => {
  for (const output of outputs) {
    const other = output.address as Name;
    if (output.kind === "payload") await handle(other, await sides[other].arrive(name, output.payload));
    if (output.kind === "frame") console.log(`${name} received "${new TextDecoder().decode(output.frame)}" from ${other}`);
    if (output.kind === "state") console.log(`${name} has a session with ${other}`);
  }
};

const frame = new TextEncoder().encode("hello");
// There is no session yet, so this frame is dropped and a handshake starts.
await handle("alice", await sides.alice.send("bob", keys.bob.publicKey, frame));
// The frame is sent again, as the core does with a frame that is not acknowledged.
await handle("alice", await sides.alice.send("bob", keys.bob.publicKey, frame));
```

It prints:

```
bob has a session with alice
alice has a session with bob
bob received "hello" from alice
```

An address is any string that your relay uses to deliver a payload. Here the addresses are `alice` and `bob`.

## Keys

| Function | Description |
| --- | --- |
| `createKeys()` | Returns a promise that resolves to a new key pair, `{ privateKey, publicKey }`: a non-extractable `CryptoKey`, and the 32 bytes of an X25519 public key |
| `textOfKey(key)` | Returns the text of a public key: 43 characters, base64url without padding. Throws a `TypeError` if the bytes are not a canonical key |
| `keyOfText(text)` | Returns the public key that a text represents, as 32 bytes, or `undefined` if the text is not a key |

A key is canonical if its 32 bytes, read as a little-endian number, are below 2^255 - 19. X25519 also accepts larger numbers, as second forms of the same keys. This package accepts no second form, so each public key has exactly one form in bytes and one text.

## Sessions

`createSessions(options)` returns the sessions of one side, an object with two functions, `send` and `arrive`. It throws a `TypeError` if `keys.publicKey` is not a canonical key, or if `maxDataMessages` is not an integer from 1 to 2^32.

| Option | Description |
| --- | --- |
| `keys` | This side's key pair, `{ privateKey, publicKey }`. The private key is a `CryptoKey` with the usage `deriveBits`. It is never exported, so it may be non-extractable |
| `ephemeral` | Returns a promise that resolves to a key pair in the same form. It is called for each new handshake message, and must return a new key pair each time. Default: `createKeys` |
| `now` | Returns the wall-clock time in milliseconds. Default: `Date.now` |
| `maxDataMessages` | The maximum number of data messages that this side sends in one session: an integer from 1 to 2^32. A data message is a payload that carries a frame. After the last one, frames are dropped until a new session starts. The side that starts a session first sends a data message with an empty frame, which counts too. Default: 2^32 |

| Function | Description |
| --- | --- |
| `send(address, key, frame)` | Sends a frame to the side with this address and this public key. Without a session, the frame is dropped and a handshake starts. A frame is also dropped if it has more than 65,510 bytes, if the key is not canonical, if it is this side's own key, or if the X25519 result with this key is zero, as it is for a few keys that belong to no private key. If WebCrypto rejects the import of such a key with a `DataError`, the frame is dropped in the same way, and so is a payload that arrives with such a key |
| `arrive(address, payload)` | Handles a payload that arrived from this address. A payload that cannot be decrypted is dropped |

Both return a promise that resolves to an array of outputs, in order:

| `kind` | Other keys | Description |
| --- | --- | --- |
| `payload` | `address`, `payload` | A payload to send to this address. It has at most 65,535 bytes. The payload of a frame has 25 bytes more than the frame |
| `frame` | `address`, `key`, `frame` | A frame for the core, with the address and the public key of the side that sent it |
| `state` | `address`, `key` | A session with the side that has this address and this public key has just started. The core should send the state of its connections with that side |

- All bytes are `Uint8Array`s. The arrays that you pass are copied, and the arrays that you receive are not used again, so you can overwrite both.
- Calls are handled one at a time, in the order in which you make them. You do not have to await a call before you make the next one. Nothing limits the number of calls that wait: to limit it, await each `arrive` before you read the next payload from your medium.
- A promise rejects only if WebCrypto or your `ephemeral` fails, for example because the private key does not have the usage `deriveBits`. The calls after it are still handled. If a new handshake cannot start but the current session can send the frame, `send` does not reject: it resolves to the payload of the frame, and the next `send` to that side tries the handshake again.
- Sessions are held in memory only. To end all sessions, drop your references to the object.
- Nothing runs on a timer. A session that is past its [maximum age](#the-limits) is removed at the next call of `send` or `arrive`, so its keys stay in memory until then. To have it removed on time, call `arrive("", new Uint8Array(0))` from a timer: an empty payload is dropped, but the call still removes everything that is past its time.

## Using it in an ether

The package sends nothing itself. Your ether must do the following:

- **Send each payload** to its address. While your medium is busy, let frames wait and not payloads: call `send` when the frame can be sent. The payloads of a handshake then never wait behind frames, and a newer frame of a connection can still replace the one that waits.
- **Resend frames.** A frame without a session is dropped, and a relay can lose any payload. Call `core["remote.send"]()` from a timer, at least once a second: each connection with unacknowledged entries then sends its frame again. The package notices that the other side is silent only while you send frames less than 5 seconds apart.
- **Send the state of the connections.** After the output `state`, call `core["remote.send"](connection)` for each connection with that side.
- **Identify a side by its key.** Use the address and `textOfKey(key)` together as the `link` of a connection, so that two keys at one address stay separate. Report `textOfKey(key)` as `who`, and not the array, because the core compares two values of `who` with `===`. The address alone identifies nobody: it is what the relay reports.

## The limits

Each side applies these limits. A remote side is a side that you exchange frames with, identified by its address and its public key together. It is used when you send it a frame, and when a frame from it arrives.

| Limit | Value | Description |
| --- | --- | --- |
| Remote sides | 256 | A new one replaces the least recently used one. A remote side that is replaced needs a new handshake |
| Remote sides at one address | 4 | A new one replaces the least recently used one at that address |
| Unconfirmed sessions | 64, and one per address | A session is unconfirmed when this side has responded to a handshake and nothing has arrived in the session yet. A new one replaces the one at the same address, or else the oldest |
| Age of an unconfirmed session | 30 seconds | It is removed after that |
| Wait for the response to a handshake | 30 seconds | Until then, the next frames repeat the first message of the handshake. After that, the next frame starts another handshake |
| First messages of a handshake | One per second to each remote side | Other frames within that second neither start nor repeat a handshake |
| "No session" payloads | One per second to each address, and to at most 64 addresses per second | This is a payload of one byte, the response to a frame that cannot be decrypted in any session |
| Silence of a remote side | 5 seconds | How long this side sends frames to a remote side from which nothing arrives, before it starts a new handshake |
| Age at which a session is renewed | 1 hour | The next frame after that starts a new handshake. The session is used until the new one starts |
| Maximum age of a session | 2 hours | It is removed after that |
| Data messages in one session | 2^32 | The maximum number that this side sends. The option `maxDataMessages` can lower it |

## Security

- **You know who receives your frames.** Only the holder of the private key that belongs to `key` can read what you pass to `send`. This is only as reliable as the way in which you received the public key: whoever can replace it before it reaches you can read your frames.
- **You know that a frame comes from the holder of `key`**, and nothing more about them, because anyone can create a key pair. Decide by `who`, in the `allow` of what you expose, what a visitor may do.
- **The relay still sees** which address sends to which address, when, and how many bytes. It can delay a payload or drop it.
- **A stolen private key** lets its holder act as that side. It does not decrypt the frames of past sessions, because their keys also depend on ephemeral keys that are dropped after the handshake. Together with a recording of the payloads, it also shows the public key of each side that started a handshake with that side.
- **The keys of a session, and the private keys of `createKeys`, are non-extractable.** In a browser, the scripts of a page cannot read them, but can use them while the page is open. So on a web page your users also depend on whoever serves its scripts. In Node, code in the same process can export them, with `KeyObject.from` of `node:crypto`.

## Not included

- An ether. The package does not connect to a relay and sends nothing.
- Storage. Your application stores the key pair, and decides when to replace it.
- A link format. `textOfKey` returns the text of a public key, and how the other side receives it is up to you.
- Access control. Any key can start a session, and the core's `allow` decides what it may do.

## Files

| File | Description |
| --- | --- |
| `src/index.ts` | The entry point |
| `src/keys.ts` | `createKeys`, `textOfKey` and `keyOfText` |
| `src/messages.ts` | The payloads: the two messages of the handshake, the data messages, and the memory of their counters |
| `src/sessions.ts` | `createSessions` |
| `tests/messages.ts` | The tests of `src/keys.ts` and `src/messages.ts`, with the test cases in `vectors.json` |
| `tests/sessions.ts` | The tests of `src/sessions.ts`: the scenarios in `sessions.json`, calls that are not awaited, and calls that fail |
| `tests/noise.ts` | The handshake and the data messages, with the published test vector of the Noise handshake |
| `tests/support/cases.ts` | What the tests share |

## Testing

Run the tests in the repository. From this folder:

```sh
for check in messages sessions noise; do
  node tests/$check.ts
done
```

Each file prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`. `tests/messages.ts` and `tests/sessions.ts` read the test cases that every library with this encryption is tested against, `vectors.json` and `sessions.json`. These files are in the repository [`e2ee-vectors`](https://github.com/ceil-portals/e2ee-vectors). The tests read them from the folder `e2ee-vectors` next to this repository, or from the folder that `E2EE_VECTORS` points to.

`tests/noise.ts` reads `cacophony.txt`, the test vectors that the Haskell library `cacophony` publishes for the Noise handshakes. `NOISE_VECTORS` is the path of this file. Without the variable, the test checks nothing, and prints `SKIPPED` instead of `PASS`.

Set both variables to absolute paths, because the repository's `check.mjs` runs each test in the folder of its package:

```sh
E2EE_VECTORS=/path/to/e2ee-vectors NOISE_VECTORS=/path/to/cacophony.txt node check.mjs e2ee
```
