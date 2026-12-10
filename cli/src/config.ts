import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { PROFILE_IDS, type ProfileId } from "@s2ac/context-builder";
import {
  type CredentialRef,
  isPlatformId,
  isSlug,
  PLATFORM_IDS,
  type PlatformId,
  type SourceConfig,
  type SourceInput,
} from "@s2ac/core";

export const CONFIG_FILENAMES = [
  "s2ac.config.yaml",
  "s2ac.config.yml",
  "s2ac.config.json",
] as const;
export const DEFAULT_OUTPUT_DIR = "context";

/** A configured source; the shape drivers receive (`SourceConfig` in core). */
export type SourceEntry = SourceConfig;

export interface Config {
  version: 1;
  /** Absolute directory of the config file; relative paths resolve against it. */
  configDir: string;
  output: { dir: string; profile: ProfileId };
  sources: SourceEntry[];
}

export interface ConfigIssue {
  path: string;
  message: string;
}

export class ConfigError extends Error {
  constructor(
    readonly file: string,
    readonly issues: ConfigIssue[],
  ) {
    super(`${file}: invalid config\n${issues.map((i) => `  ${i.path}: ${i.message}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Finds the config file: the explicit path if given, else the first default name in `cwd`. */
export function findConfigFile(cwd: string, explicit?: string): string | undefined {
  if (explicit !== undefined) return resolve(cwd, explicit);
  return CONFIG_FILENAMES.map((name) => join(cwd, name)).find((path) => existsSync(path));
}

export async function loadConfig(file: string): Promise<Config> {
  const handle = Bun.file(file);
  if (!(await handle.exists())) throw new ConfigError(file, [{ path: "$", message: "not found" }]);
  const text = await handle.text();
  let raw: unknown;
  try {
    raw = file.endsWith(".json") ? JSON.parse(text) : Bun.YAML.parse(text);
  } catch (error) {
    throw new ConfigError(file, [{ path: "$", message: `parse error: ${errorMessage(error)}` }]);
  }
  return parseConfig(raw, dirname(resolve(file)), file);
}

const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

/** Validates raw config data. Unknown keys are errors, so typos and inline secrets never pass. */
export function parseConfig(raw: unknown, configDir: string, file = "config"): Config {
  const issues: ConfigIssue[] = [];
  const issue = (path: string, message: string) => issues.push({ path, message });

  if (!isRecord(raw)) throw new ConfigError(file, [{ path: "$", message: "expected a mapping" }]);
  rejectUnknownKeys(raw, ["version", "output", "sources"], "$", issue);

  if (raw["version"] !== 1) issue("version", "must be 1");

  const output: Config["output"] = {
    dir: resolve(configDir, DEFAULT_OUTPUT_DIR),
    profile: "default",
  };
  const rawOutput = raw["output"];
  if (rawOutput !== undefined) {
    if (!isRecord(rawOutput)) issue("output", "expected a mapping");
    else {
      rejectUnknownKeys(rawOutput, ["dir", "profile"], "output", issue);
      const { dir, profile } = rawOutput;
      if (dir !== undefined) {
        if (typeof dir !== "string" || dir === "") issue("output.dir", "expected a non-empty path");
        else output.dir = resolve(configDir, dir);
      }
      if (profile !== undefined) {
        if (!(PROFILE_IDS as readonly unknown[]).includes(profile)) {
          issue("output.profile", `expected one of: ${PROFILE_IDS.join(", ")}`);
        } else output.profile = profile as ProfileId;
      }
    }
  }

  const sources: SourceEntry[] = [];
  const rawSources = raw["sources"];
  if (!Array.isArray(rawSources)) issue("sources", "expected a list (it may be empty)");
  else {
    const seen = new Set<string>();
    rawSources.forEach((entry, i) => {
      const source = parseSource(entry, `sources[${i}]`, configDir, issue);
      if (!source) return;
      if (seen.has(source.id)) issue(`sources[${i}].id`, `duplicate id "${source.id}"`);
      seen.add(source.id);
      sources.push(source);
    });
  }

  if (issues.length > 0) throw new ConfigError(file, issues);
  return { version: 1, configDir, output, sources };
}

function parseSource(
  raw: unknown,
  path: string,
  configDir: string,
  issue: (path: string, message: string) => void,
): SourceEntry | undefined {
  if (!isRecord(raw)) {
    issue(path, "expected a mapping");
    return undefined;
  }
  rejectUnknownKeys(
    raw,
    ["id", "platform", "path", "url", "api_version", "credentials"],
    path,
    issue,
  );
  let ok = true;
  const fail = (at: string, message: string) => {
    ok = false;
    issue(`${path}.${at}`, message);
  };

  const { id, platform } = raw;
  // The source ID becomes the model ID, so it follows the same slug rule.
  if (!isSlug(id))
    fail("id", "expected lowercase letters and digits, separated by single underscores");
  if (!isPlatformId(platform)) fail("platform", `expected one of: ${PLATFORM_IDS.join(", ")}`);

  let input: SourceInput | undefined;
  const hasPath = raw["path"] !== undefined;
  const hasUrl = raw["url"] !== undefined;
  if (hasPath === hasUrl)
    fail("path", "set exactly one of `path` (file input) or `url` (API input)");
  else if (hasPath) {
    const value = raw["path"];
    if (typeof value !== "string" || value === "") fail("path", "expected a non-empty path");
    else input = { kind: "files", path: isAbsolute(value) ? value : resolve(configDir, value) };
  } else {
    const url = parseUrl(raw["url"]);
    if (typeof url === "string") fail("url", url);
    else input = { kind: "api", url: url.href };
  }

  // A string, because YAML reads a bare 3.10 as the number 3.1.
  const apiVersion = raw["api_version"];
  if (apiVersion !== undefined) {
    if (platform !== "tableau" || !hasUrl)
      fail("api_version", "only applies to a tableau source with a `url`");
    else if (typeof apiVersion !== "string" || !/^\d+\.\d+$/.test(apiVersion))
      fail("api_version", 'expected a quoted REST API version such as "3.19"');
    else if (input?.kind === "api") input.apiVersion = apiVersion;
  }

  const credentials = parseCredentials(raw["credentials"], `${path}.credentials`, issue);
  if (credentials === undefined) ok = false;

  if (!ok || input === undefined || credentials === undefined) return undefined;
  return { id: id as string, platform: platform as PlatformId, input, credentials };
}

/** `{name: {env: VAR}}`; inline values are rejected. Undefined (with issues) when invalid. */
function parseCredentials(
  raw: unknown,
  path: string,
  issue: (path: string, message: string) => void,
): Record<string, CredentialRef> | undefined {
  const credentials: Record<string, CredentialRef> = {};
  if (raw === undefined) return credentials;
  if (!isRecord(raw)) {
    issue(path, "expected a mapping of name: { env: VAR }");
    return undefined;
  }
  let ok = true;
  for (const [name, ref] of Object.entries(raw)) {
    const at = `${path}.${name}`;
    if (!isRecord(ref) || Object.keys(ref).join() !== "env") {
      issue(
        at,
        "inline credentials are not allowed; reference an environment variable: { env: VAR }",
      );
      ok = false;
    } else if (typeof ref["env"] !== "string" || !ENV_NAME_PATTERN.test(ref["env"])) {
      issue(`${at}.env`, "expected an environment variable name such as METABASE_API_KEY");
      ok = false;
    } else credentials[name] = { env: ref["env"] };
  }
  return ok ? credentials : undefined;
}

/** Returns the parsed URL, or an error message. */
function parseUrl(value: unknown): URL | string {
  if (typeof value !== "string") return "expected a URL";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "expected an absolute URL";
  }
  if (url.username || url.password) return "must not contain credentials; use `credentials`";
  // Plain http is allowed: self-hosted servers on internal networks often have no TLS.
  if (url.protocol === "https:" || url.protocol === "http:") return url;
  return "must start with https:// or http://";
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  issue: (path: string, message: string) => void,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      issue(path === "$" ? key : `${path}.${key}`, `unknown key (allowed: ${allowed.join(", ")})`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
