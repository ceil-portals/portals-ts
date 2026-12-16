// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// A thermostat, an env, and another program that enters it: in one process, over a local
// ether. It prints the result of each call, and then exits on its own.
//
//   node example.ts

import { createPortal, type PortalError } from "../core/src/index.ts";
import { createLocalEther } from "../ether/src/index.ts";
import { createEnv, createNumber, createString, createObject, createFunction, envFromActions } from "./src/index.ts";

// ── the env: its properties and their values, in one place ──

const properties = {
  celsius: createNumber({ value: 18, unit: "°C", description: "the temperature now" }),

  target: createNumber({
    value: 21, unit: "°C", writable: true, description: "the temperature it heads for",
    // optional: runs when someone sets it, before the env stores the value. Throwing rejects the value.
    set: (degrees) => {
      const { low, high } = thermostat.store.limits;
      if (degrees < low || degrees > high) throw new Error("outside the limits");
    },
  }),

  name: createString({ value: "hall", writable: true, description: "what this thermostat is called" }),

  limits: createObject({
    low: createNumber({ value: 5, unit: "°C", writable: true }),
    high: createNumber({ value: 30, unit: "°C", writable: true }),
  }),

  uptime: createNumber({
    unit: "s", description: "seconds since it started",
    get: () => Math.floor(performance.now() / 1000),   // optional: called each time it is read
  }),

  nudge: createFunction({
    description: "moves the target up, and gives the new target",
    input: createNumber({ unit: "°C", description: "the degrees to move up by" }),
    output: createNumber({ unit: "°C", description: "the new target" }),
    call: (degrees): number => (thermostat.store.target += degrees),
  }),
};

const thermostat = createEnv({ id: "thermostat", description: "a thermostat", properties });

// ── with the portals core: exposed like any other actions ──

const ether = createLocalEther();
const home = createPortal({ ether });
home.expose({ ...thermostat, allow: () => true });

// This program's own code reads and changes what the env stores.
const timer = setInterval(() => {
  const { celsius, target } = thermostat.store;
  if (celsius !== target) thermostat.store.celsius += celsius < target ? 1 : -1;
}, 2000);

// ── another program enters it ──

// `typeof properties` gives it the env's names and types. A separate program imports them with a type-only import.
const visitor = createPortal({ ether: ether.peer() });
const remote = envFromActions<typeof properties>(await visitor.open("thermostat"));

console.log(JSON.stringify(await remote.schema()));  // what the env holds: every property, its type, unit, description
console.log(JSON.stringify(await remote.get()));     // {"celsius":18,"target":21,"name":"hall","limits":{"low":5,"high":30},"uptime":0}
console.log(await remote.get(["limits", "high"]));   // 30
console.log(await remote.proxy.target.set(25));      // undefined: stored, after `set` accepted it
console.log(await remote.proxy.target.set(99).catch((error: PortalError) => `rejects: ${error.code}, "${error.message}"`)); // rejects: failed, "outside the limits"
console.log(await remote.proxy.nudge.call(2));       // 27

// Both programs end: the interval stops, and each portal closes.
clearInterval(timer);
visitor.close();
home.close();
