import { EXIT, type Io } from "../runtime.ts";

export interface LoadOptions {
  config: string | undefined;
  dryRun: boolean;
}

/** Placeholder for supaboard-load (docs/task-manager.md item 8). */
export async function load(_options: LoadOptions, io: Io): Promise<number> {
  io.err("load is not implemented yet");
  return EXIT.failure;
}
