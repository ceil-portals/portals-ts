// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// A sensor and its visitor in one process, over a local ether.
//
//   node example.ts

import { createCore } from "./src/index.ts";
import { createLocalEther } from "../ether/src/index.ts";

// Two ends of one medium. Over a real medium, each program has its own ether.
const ether = createLocalEther();

// One program exposes actions under a name.
const home = createCore({ ether });
home.expose({
  id: "sensor",
  actions: {
    read: () => ({ celsius: 21 }),
    rename: (name: string, caller) => `${name}, as ${caller.who} asked`,
  },
  allow: () => true,
});

// Another program enters the name and calls its actions.
const core = createCore({ ether: ether.peer({ who: "alice" }) });
const sensor = await core.open("sensor");
const { celsius } = await sensor.call("read");
console.log(`the sensor reads ${celsius} degrees`);
console.log(await sensor.call("rename", "attic"));
sensor.close();
