#!/usr/bin/env bun
import { run } from "./cli.ts";

process.exitCode = await run(Bun.argv.slice(2), {
  cwd: process.cwd(),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  log: (line) => console.error(line),
});
