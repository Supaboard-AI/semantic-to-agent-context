import { type RawBundle, stableStringify } from "@s2ac/core";

/** Saves a bundle as stable JSON, so it can be replayed through `normalize` offline. */
export async function saveBundle(file: string, raw: RawBundle): Promise<void> {
  await Bun.write(file, stableStringify(raw));
}

export async function loadBundle<Raw = unknown>(file: string): Promise<RawBundle<Raw>> {
  return JSON.parse(await Bun.file(file).text()) as RawBundle<Raw>;
}

export const UPDATE_GOLDEN_ENV = "S2AC_UPDATE_GOLDEN";

/**
 * The committed golden text for `expect(actual).toBe(await golden(file, actual))`. With
 * `S2AC_UPDATE_GOLDEN=1` it writes `actual` to `file` instead.
 */
export async function golden(
  file: string,
  actual: string,
  env: Record<string, string | undefined> = Bun.env,
): Promise<string> {
  if (env[UPDATE_GOLDEN_ENV] === "1") {
    await Bun.write(file, actual);
    return actual;
  }
  const handle = Bun.file(file);
  if (!(await handle.exists())) {
    throw new Error(`golden file ${file} is missing; run the test with ${UPDATE_GOLDEN_ENV}=1`);
  }
  return handle.text();
}
