// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// Runs the tests of the packages and prints one line per file: each test file in a package's `tests`, then its example.
//
//   node check.mjs            the tests of every package
//   node check.mjs core env   the tests of the named packages
//
// Each test file is a program: it prints a line for each check and ends with `PASS, n checks` or `FAIL, k of n checks`.
// A file named `types.ts` is not run, because the compiler checks it (`pnpm typecheck`). The output of a file that
// failed is printed under its line. Exits with code 1 if anything failed.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const packages = readdirSync(root).filter((name) => existsSync(join(root, name, "package.json"))).sort();
const named = process.argv.slice(2);
let failed = 0;

// A file runs in its package's folder, so a relative `PARADIGM` is resolved here against the working directory.
if (process.env.PARADIGM) process.env.PARADIGM = resolve(process.env.PARADIGM);

// Each file is started with `--conditions=source`, so a package that imports another of the four gets its source, the
// `source` entry of `exports` in its package.json. A program outside the repository gets the built `dist`.
const run = (folder, file) => {
  const ran = spawnSync(process.execPath, ["--conditions=source", file], { cwd: join(root, folder), encoding: "utf8" });
  const ok = ran.status === 0;
  const last = ran.stdout.trimEnd().split("\n").at(-1) ?? "";
  if (!ok) failed += 1;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${`${folder}/${file}`.padEnd(26)} ${file === "example.ts" ? (ok ? "ran" : "") : last}`);
  if (!ok) console.log(`${ran.stdout}${ran.stderr}`.trimEnd().replace(/^/gm, "        "));
};

for (const folder of named.length ? named : packages) {
  const tests = join(root, folder, "tests");
  const files = existsSync(tests) ? readdirSync(tests).filter((name) => name.endsWith(".ts") && name !== "types.ts").sort() : [];
  for (const file of files) run(folder, `tests/${file}`);
  if (existsSync(join(root, folder, "example.ts"))) run(folder, "example.ts");
}

console.log(failed === 0 ? "every check passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
