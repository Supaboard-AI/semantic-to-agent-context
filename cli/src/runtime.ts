import pkg from "../package.json" with { type: "json" };

export const TOOL_NAME = "s2ac";
export const TOOL_VERSION: string = pkg.version;

export const EXIT = { ok: 0, failure: 1, usage: 2 } as const;

export interface Io {
  cwd: string;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Progress lines (stderr in the real CLI); silent when unset, as in tests. */
  log?: (line: string) => void;
}
