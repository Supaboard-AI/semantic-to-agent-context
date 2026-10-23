/** Credential lookup and the secret-leak guard (docs/plans/platforms.md §5). */
import type { DriverContext, SourceConfig } from "@s2ac/core";

/** Names the source, key and variable; never a value. */
export class CredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredentialError";
  }
}

/** The value of credential `name`, or throws `CredentialError` saying how to set it. */
export function requireSecret(ctx: DriverContext, source: SourceConfig, name: string): string {
  const ref = source.credentials[name];
  if (ref === undefined) {
    throw new CredentialError(
      `source "${source.id}": credential "${name}" is not configured; add \`credentials: { ${name}: { env: VARIABLE } }\``,
    );
  }
  const value = ctx.secret(ref);
  if (value === undefined) {
    throw new CredentialError(
      `source "${source.id}": credential "${name}" is empty; set the environment variable ${ref.env}`,
    );
  }
  return value;
}

/** The value of credential `name`, or `undefined` if it isn't configured or its variable is unset. */
export function optionalSecret(
  ctx: DriverContext,
  source: SourceConfig,
  name: string,
): string | undefined {
  const ref = source.credentials[name];
  return ref === undefined ? undefined : ctx.secret(ref);
}

export class SecretLeakError extends Error {
  constructor(
    readonly where: string,
    readonly variables: string[],
  ) {
    super(
      `${where}: contains the value of ${variables.join(", ")}; refusing to write it (report this as a driver bug)`,
    );
    this.name = "SecretLeakError";
  }
}

/** Shorter values are too likely to occur by chance. */
export const MIN_GUARDED_LENGTH = 4;

/**
 * Remembers every secret value handed to drivers, and fails if one shows up in output text,
 * as is or URL-encoded.
 */
export class SecretGuard {
  private readonly values = new Map<string, Set<string>>();

  register(variable: string, value: string): void {
    if (value.length < MIN_GUARDED_LENGTH) return;
    const forms = new Set([value, encodeURIComponent(value)]);
    for (const form of forms) {
      const names = this.values.get(form) ?? new Set<string>();
      names.add(variable);
      this.values.set(form, names);
    }
  }

  /** The variables whose values appear in `text`, sorted. */
  leaks(text: string): string[] {
    const found = new Set<string>();
    for (const [form, names] of this.values) {
      if (text.includes(form)) for (const name of names) found.add(name);
    }
    return [...found].sort();
  }

  /** Throws `SecretLeakError` if `text` contains a registered value. */
  assertClean(text: string, where: string): void {
    const variables = this.leaks(text);
    if (variables.length > 0) throw new SecretLeakError(where, variables);
  }
}
