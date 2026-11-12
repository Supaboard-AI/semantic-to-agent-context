/**
 * Microsoft Entra tokens for the Fabric and Power BI APIs (docs/plans/platforms.md §10).
 * Credentials: `token` (a bearer token you got yourself), or `tenant_id`, `client_id` and
 * `client_secret` for a service principal (client-credentials flow).
 */
import type { DriverContext, SourceConfig } from "@s2ac/core";
import { CredentialError, fetchJson, optionalSecret, requireSecret } from "@s2ac/platforms-shared";

export const FABRIC_SCOPE = "https://api.fabric.microsoft.com/.default";
export const POWER_BI_SCOPE = "https://analysis.windows.net/powerbi/api/.default";

export type TokenSource = (scope: string) => Promise<string>;

/** One token per scope, fetched on first use. */
export function tokenSource(ctx: DriverContext, source: SourceConfig): TokenSource {
  const token = optionalSecret(ctx, source, "token");
  if (token !== undefined) return async () => token;
  if (source.credentials["tenant_id"] === undefined) {
    throw new CredentialError(
      `source "${source.id}": set credential "token", or "tenant_id", "client_id" and "client_secret" for a service principal`,
    );
  }
  const tenant = requireSecret(ctx, source, "tenant_id");
  const clientId = requireSecret(ctx, source, "client_id");
  const secret = requireSecret(ctx, source, "client_secret");
  if (!/^[A-Za-z0-9.-]+$/.test(tenant)) {
    throw new CredentialError(`source "${source.id}": tenant_id is not a tenant ID or domain`);
  }
  const cache = new Map<string, Promise<string>>();
  return (scope) => {
    let pending = cache.get(scope);
    if (pending === undefined) {
      pending = fetchJson<{ access_token?: string }>(
        ctx.fetch,
        `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: secret,
            scope,
          }).toString(),
        },
      ).then((r) => {
        if (typeof r.access_token !== "string")
          throw new Error("the token response had no access_token");
        return r.access_token;
      });
      cache.set(scope, pending);
    }
    return pending;
  };
}
