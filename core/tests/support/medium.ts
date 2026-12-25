// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// A medium between two cores, for the tests that count frames. Its time is counted in steps, and passes only when the
// test calls `step`. The test decides how long a frame is in transit, which frames are lost, and how often an end can
// send one: a frame that waits for that is replaced by the next one. The medium never requests a frame from a core.

import type { Core, Ether } from "../../src/index.ts";

declare const setImmediate: (run: () => void) => unknown;

/** The two ends. The core at `home` exposes, and the one at `away` enters. */
export type End = "home" | "away";

/** A frame as the medium has it, read back from its text. */
export type Read = { sync?: number; queue?: { index: number; call?: string; reply?: number; payload?: unknown }[]; error?: { code: string } };

export type MediumOptions = {
  /** How many steps a frame is in transit. Default: 1. */
  latency?: number;
  /** How many steps pass before an end can send its next frame. Default: 0, each frame is sent immediately. */
  every?: number;
  /** Returns whether a frame is lost. Default: none is. */
  loses?: (frame: Read, from: End) => boolean;
};

/** Waits until every microtask has run, and lets the event loop continue. */
const turn = (): Promise<void> => new Promise((done) => void setImmediate(done));

export const createMedium = ({ latency = 1, every = 0, loses = () => false }: MediumOptions = {}) => {
  let now = 0;
  const receivers: { [end in End]?: Core["local.receive"] } = {};
  const arrivals = new Map<number, (() => void)[]>(); // what happens at each later step
  const waiting: { [end in End]?: string } = {}; // the frame that waits until its end can send
  const free = { home: 0, away: 0 }; // the step from which each end can send
  /** Every frame that a core has sent, in order. */
  const sent: { from: End; data: string }[] = [];
  const count = { replaced: 0, transit: 0 };

  const at = (step: number, run: () => void): void => void (arrivals.get(step) ?? arrivals.set(step, []).get(step))?.push(run);
  const leave = (from: End, to: End, data: string): void => {
    free[from] = now + every;
    if (loses(JSON.parse(data), from)) return;
    count.transit++;
    at(now + latency, () => {
      count.transit--;
      receivers[to]?.({ data });
    });
  };
  const end = (from: End, to: End): Ether<string> => ({
    attach: (_, core) => void (receivers[from] = core["local.receive"]),
    send: ({ data }) => {
      sent.push({ from, data });
      if (now >= free[from] && waiting[from] === undefined) return leave(from, to, data);
      if (waiting[from] !== undefined) count.replaced++;
      waiting[from] = data;
    },
  });

  return {
    home: end("home", "away"),
    away: end("away", "home"),
    sent,
    count,
    /** Whether a frame is in transit or waits. */
    busy: (): boolean => count.transit > 0 || waiting.home !== undefined || waiting.away !== undefined,
    /** Resolves after so many steps. */
    wait: (steps: number): Promise<void> => new Promise((done) => at(now + steps, done)),
    /** One step: each frame that has arrived is received in its own turn of the event loop. */
    step: async (): Promise<void> => {
      now++;
      for (const [from, to] of [["home", "away"], ["away", "home"]] as const) {
        const data = waiting[from];
        if (data === undefined || now < free[from]) continue;
        waiting[from] = undefined;
        leave(from, to, data);
      }
      for (const run of arrivals.get(now) ?? []) {
        run();
        await turn();
      }
      arrivals.delete(now);
      await turn();
    },
  };
};
