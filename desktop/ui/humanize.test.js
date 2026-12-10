import { expect, test } from "bun:test";
import { humanize } from "./humanize.js";

const ctx = () => ({
  summary: { sources: [], gaps: 0 },
  label: (_id, key) => ({ pat_secret: "Token secret", url: "Site address" })[key] ?? key,
  source: (i) => (i === 0 ? { id: "tableau", name: "Tableau (tableau)" } : undefined),
});
const run = (lines) => {
  const c = ctx();
  return { out: lines.map((l) => humanize(l, c)), summary: c.summary };
};

test("a successful run, as the engine prints it", () => {
  const { out, summary } = run([
    "config s2ac.config.json: 1 source(s), profile default",
    'source "sales" (tableau, files): extracting',
    "  sales: reading 2 files",
    'source "sales": 4 dataset(s), 11 metric(s), 0 verified quer(ies) in 0.0 s',
    'coverage "sales": 1 blocker, 1 partial, 3 unmapped, 3 note, 2 skipped (details in manifest.json)',
    "rendered 19 file(s), 46.8 KB (profile default)",
    "wrote out (1 source(s), 11 metric(s))",
  ]);
  expect(out.map((l) => l?.kind)).toEqual(["info", "step", "detail", "ok", "warn", "info", "ok"]);
  expect(out[3]?.text).toBe("sales: found 4 tables and 11 metrics (0 s)");
  expect(summary).toEqual({ sources: [{ id: "sales", tables: 4, metrics: 11 }], gaps: 5 });
});

test("failures become plain sentences", () => {
  const { out } = run([
    'error: source "tableau": credential "pat_secret" is not configured; add `credentials: { pat_secret: { env: VARIABLE } }`',
    "error: POST https://x.online.tableau.com/api/3.21/auth/signin → 401 Unauthorized",
    "/tmp/s2ac.config.json: invalid config",
    "  sources[0].url: must start with https:// or http://",
    "error: Unable to connect. Is the computer able to access the url?",
    'error: source "tableau": this Tableau Server is too old (REST API 3.4); personal access tokens need Tableau Server 2019.4 or later',
  ]);
  expect(out[0]).toEqual({ kind: "error", text: 'tableau: the "Token secret" field is empty.' });
  expect(out[1]?.text).toContain("refused the credentials (error 401)");
  expect(out[2]).toBeNull();
  expect(out[3]?.text).toBe(
    'Tableau (tableau): "Site address" must start with https:// or http://.',
  );
  expect(out[4]?.text).toContain("Couldn't reach the server");
  expect(out[5]?.text).toContain("needs version 2019.4 or later");
  expect(
    humanize("error: POST http://10.0.0.1/api/3.21/auth/signin → 404 Not Found", {}).text,
  ).toContain("“Tableau version” matches your server");
});

test("a run that reads nothing warns instead of saying it is ready", () => {
  const { out } = run([
    'source "tableau": 0 dataset(s), 0 metric(s), 0 verified quer(ies) in 52.9 s',
    'coverage "tableau": 68 permission (details in manifest.json)',
    "wrote out (1 source(s), 0 metric(s))",
  ]);
  expect(out.map((l) => l?.kind)).toEqual(["warn", "warn", "warn"]);
  expect(out[0]?.text).toContain("found no tables");
  expect(out[2]?.text).toContain("context is empty");
});
