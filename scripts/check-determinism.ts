/**
 * Determinism check (ADR-6): builds the same config twice into separate directories and fails
 * unless both trees contain the same files with identical bytes.
 *
 * Usage: bun scripts/check-determinism.ts [config]   (default: fixtures/ci/s2ac.config.yaml)
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const config = resolve(root, Bun.argv[2] ?? "fixtures/ci/s2ac.config.yaml");
const work = await mkdtemp(join(tmpdir(), "s2ac-determinism-"));

try {
  const [a, b] = [join(work, "a"), join(work, "b")];
  // The second build runs from a different working directory to catch cwd-dependent output.
  build(a, root);
  build(b, work);

  const [filesA, filesB] = [await listFiles(a), await listFiles(b)];
  const problems: string[] = [];
  if (filesA.length === 0) problems.push("the build wrote no files");
  for (const file of new Set([...filesA, ...filesB])) {
    if (!filesA.includes(file) || !filesB.includes(file)) {
      problems.push(`${file}: only in one build`);
    } else {
      const [x, y] = [await Bun.file(join(a, file)).bytes(), await Bun.file(join(b, file)).bytes()];
      if (!Buffer.from(x).equals(Buffer.from(y))) problems.push(`${file}: contents differ`);
    }
  }

  if (problems.length > 0) {
    console.error(`determinism check failed for ${relative(root, config)}:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exitCode = 1;
  } else {
    console.log(`determinism check passed: ${filesA.length} file(s) byte-identical`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}

function build(out: string, cwd: string) {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      join(root, "cli/src/main.ts"),
      "build",
      "--config",
      config,
      "--out",
      out,
    ],
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    console.error(result.stderr.toString());
    throw new Error(`build into ${out} failed with exit code ${result.exitCode}`);
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .sort();
}
