import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isPlatformId } from "@s2ac/core";

const FIXTURES = join(import.meta.dir, "..", "fixtures");
const SAMPLE_NAME = /^[a-z0-9][a-z0-9-]*$/;

async function dirs(path: string): Promise<string[]> {
  return (await readdir(path, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

test("fixtures follow fixtures/<platform>/<sample>/ with a SOURCE.md", async () => {
  const problems: string[] = [];
  for (const platform of await dirs(FIXTURES)) {
    if (platform === "ci") continue;
    if (!isPlatformId(platform)) {
      problems.push(`${platform}: not a platform id`);
      continue;
    }
    for (const sample of await dirs(join(FIXTURES, platform))) {
      const at = `${platform}/${sample}`;
      if (!SAMPLE_NAME.test(sample))
        problems.push(`${at}: use lowercase letters, digits and dashes`);
      const source = Bun.file(join(FIXTURES, platform, sample, "SOURCE.md"));
      if (!(await source.exists())) problems.push(`${at}: missing SOURCE.md`);
      else if (!/\*\*License:\*\*/.test(await source.text()))
        problems.push(`${at}: SOURCE.md has no license`);
    }
  }
  expect(problems).toEqual([]);
});
