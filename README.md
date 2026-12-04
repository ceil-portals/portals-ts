# Portals in TypeScript

Portals lets one program call the named actions of another. A program exposes actions under a name. Another program enters the name as a visitor and calls them, and the host can call the visitor back. What joins the two is an ether, which carries frames over a medium: one process, HTTP, or a medium of your own.

This repository holds the TypeScript library, in four packages:

| Package | What it is |
| --- | --- |
| [`@ceil-portals/core`](core/README.md) | The core: it exposes actions under names, enters the names of others and carries the calls. No dependencies |
| [`@ceil-portals/ether`](ether/README.md) | Ethers for the core: one that joins portals in one process, and two for a medium of requests and answers |
| [`@ceil-portals/http`](http/README.md) | The core over HTTP: one side asks with `fetch`, the other answers requests |
| [`@ceil-portals/env`](env/README.md) | An env that holds its properties by name: values that are read and set, functions that are called |

They comply with CEIL Portals, version 1, as [the portals paradigm](https://github.com/ceil-portals/portals-paradigm) states it. The portals libraries in [C](https://github.com/ceil-portals/portals-c), [Rust](https://github.com/ceil-portals/portals-rust) and [Swift](https://github.com/ceil-portals/portals-swift) do too, so a program on one of them can call a program on another when both use the same packager and the same ether.

## Taking it

The packages are not on npm yet. This repository holds their source, and "Working in this repository", below, says how it is installed, checked and built.

Built, each package is JavaScript with its types. The packages are ES modules. TypeScript finds their types when the project's `moduleResolution` is `node16`, `nodenext` or `bundler`. A project that says `module: commonjs` and names no `moduleResolution` does not find them. Add `@ceil-portals/http` for a portal over HTTP, and `@ceil-portals/env` for an env with properties.

## An example

```ts
import { createPortal } from "@ceil-portals/core";
import { createLocalEther } from "@ceil-portals/ether";

// Two ends of one medium. Over a real medium, each program has an ether of its own.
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

// Another enters it, and calls its actions.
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

Each package's README says the rest: [the core](core/README.md) first.

## Working in this repository

The files are TypeScript that Node 22.18 or later runs as they are. `pnpm install` links the four packages to each other by name. Inside the repository a package that names another of the four gets its source, not its built `dist`: `--conditions=source` tells Node so, and `pnpm check` says it by itself. `pnpm check` needs [the paradigm's repository](https://github.com/ceil-portals/portals-paradigm) beside this one, or named with `PARADIGM`, as said below.

```sh
pnpm install
pnpm check
pnpm build
```

`pnpm check` runs the compiler over every file, then every file of checks and every example. A file of checks is a program: it prints its checks and ends with `PASS, n checks` or `FAIL, k of n checks`. `node check.mjs core env` runs the checks of the packages named, and `node --conditions=source tests/rules.ts`, from a package's folder, runs one file.

`pnpm build` writes each package's JavaScript and types into its `dist`, which is what a program outside the repository gets.

One file of checks, `core/tests/paradigm.ts`, holds the core to the paradigm's cases. It reads them from the paradigm's repository, `portals-paradigm`, beside this one, or from the folder that `PARADIGM` names:

```sh
PARADIGM=/path/to/portals-paradigm pnpm check
```

## Licence

MIT, see [LICENSE](LICENSE).

The licence does not give the name CEIL Portals, a trademark of ceil.dev. [The paradigm's `TRADEMARK.md`](https://github.com/ceil-portals/portals-paradigm/blob/main/TRADEMARK.md) says when a program may say it complies with CEIL Portals.
