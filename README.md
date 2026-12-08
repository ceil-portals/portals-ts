# Portals in TypeScript

Portals lets one compute environment reach another: a browser page, a server, a phone app, a microcontroller. One side exposes actions under a name, and the other enters that name and calls them. The side that enters is the visitor, and the side that exposes is the host, which can call the visitor back. An ether connects the two: it carries frames over a medium, which can be one process, HTTP, or your own medium.

This repository holds the TypeScript library, in four packages:

| Package | Description |
| --- | --- |
| [`@ceil-portals/core`](core/README.md) | The core. It exposes actions under names, enters names that others expose, and carries the calls. It has no dependencies |
| [`@ceil-portals/ether`](ether/README.md) | Ethers for the core: a local ether that connects portals in one process, and a client ether and a server ether for a request-response medium |
| [`@ceil-portals/http`](http/README.md) | The core over HTTP. The client side sends requests with `fetch`, and the server side responds to them |
| [`@ceil-portals/env`](env/README.md) | An env, which holds properties by name: values that you read and set, and functions that you call |

They comply with CEIL Portals, version 1, as defined by [the portals paradigm](https://github.com/ceil-portals/portals-paradigm). The portals libraries in [C](https://github.com/ceil-portals/portals-c), [Rust](https://github.com/ceil-portals/portals-rust) and [Swift](https://github.com/ceil-portals/portals-swift) comply too, so a program that uses one of them can call a program that uses another, as long as both use the same packager (the code that packs and unpacks frames) and the same ether.

## Installation

The packages are published on npm. The example below needs two of them:

```sh
npm install @ceil-portals/core @ceil-portals/ether
```

Each package ships compiled JavaScript with type declarations, as ES modules. TypeScript resolves the types when your project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that sets `module: commonjs` without setting `moduleResolution` does not find them. Add `@ceil-portals/http` for a portal over HTTP, and `@ceil-portals/env` for an env with properties.

## An example

```ts
import { createPortal } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// Two ends of one medium. Over a real medium, each program has its own ether.
const ether = createLocalEther();

// One program exposes actions under a name.
const home = createPortal({ ether });
home.expose({
  id: "sensor",
  actions: {
    read: () => ({ celsius: 21 }),
    rename: (name: string, caller) => `${name}, as ${caller.who} asked`,
  },
  allow: () => true,
});

// Another program enters the name and calls its actions.
const portal = createPortal({ ether: ether.peer({ who: "alice" }) });
const sensor = await portal.open("sensor");
const { celsius } = await sensor.call("read");
console.log(`the sensor reads ${celsius} degrees`);
console.log(await sensor.call("rename", "attic"));
sensor.close();
```

It prints:

```
the sensor reads 21 degrees
attic, as alice asked
```

Each package's README covers the rest. Start with [the core](core/README.md).

## Working in this repository

The files are TypeScript that Node 22.18 or later runs without a build step. `pnpm install` links the four packages to each other by name. Inside the repository, a package that imports another of the four gets its source, not its built `dist`. The `--conditions=source` flag tells Node to do this, and `pnpm check` sets it automatically. `pnpm check` needs [the paradigm's repository](https://github.com/ceil-portals/portals-paradigm) next to this one, or in the folder that `PARADIGM` points to, as described below.

```sh
pnpm install
pnpm check
pnpm build
```

`pnpm check` runs the TypeScript compiler over every file, then runs every test file and every example. Each test file is a program: it prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`. `node check.mjs core env` runs the tests of the named packages, and `node --conditions=source tests/rules.ts`, run from a package's folder, runs one file.

`pnpm build` writes each package's JavaScript and type declarations into its `dist` folder, which is what programs outside the repository get.

One test file, `core/tests/paradigm.ts`, tests the core against the paradigm's test cases. It reads them from the paradigm's repository, `portals-paradigm`, next to this one, or from the folder that `PARADIGM` points to:

```sh
PARADIGM=/path/to/portals-paradigm pnpm check
```

## Licence

MIT, see [LICENSE](LICENSE).

The licence does not grant the right to use the name CEIL Portals, a trademark of ceil.dev. [The paradigm's `TRADEMARK.md`](https://github.com/ceil-portals/portals-paradigm/blob/main/TRADEMARK.md) explains when a program may state that it complies with CEIL Portals.
