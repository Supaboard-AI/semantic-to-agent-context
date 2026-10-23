import { describe, expect, test } from "bun:test";
import type { SourceConfig } from "@s2ac/core";
import { createDriverContext } from "./context.ts";
import {
  CredentialError,
  optionalSecret,
  requireSecret,
  SecretGuard,
  SecretLeakError,
} from "./credentials.ts";

const source: SourceConfig = {
  id: "bi",
  platform: "metabase",
  input: { kind: "api", url: "https://bi.example/" },
  credentials: { api_key: { env: "MB_KEY" }, extra: { env: "MB_EXTRA" } },
};

describe("requireSecret / optionalSecret", () => {
  const ctx = createDriverContext({ env: { MB_KEY: "mb_live_value" } });

  test("returns configured values", () => {
    expect(requireSecret(ctx, source, "api_key")).toBe("mb_live_value");
    expect(optionalSecret(ctx, source, "api_key")).toBe("mb_live_value");
    expect(optionalSecret(ctx, source, "extra")).toBeUndefined();
    expect(optionalSecret(ctx, source, "nope")).toBeUndefined();
  });

  test("errors say what to configure, never a value", () => {
    expect(() => requireSecret(ctx, source, "extra")).toThrow(
      'source "bi": credential "extra" is empty; set the environment variable MB_EXTRA',
    );
    expect(() => requireSecret(ctx, source, "password")).toThrow(CredentialError);
    expect(() => requireSecret(ctx, source, "password")).toThrow(
      "credentials: { password: { env: VARIABLE } }",
    );
  });
});

describe("SecretGuard", () => {
  test("finds values as is or URL-encoded, and names the variable", () => {
    const guard = new SecretGuard();
    guard.register("TOKEN", "a+b/c=d");
    guard.register("OTHER", "another-secret");
    expect(guard.leaks("q=a%2Bb%2Fc%3Dd")).toEqual(["TOKEN"]);
    expect(guard.leaks("a+b/c=d and another-secret")).toEqual(["OTHER", "TOKEN"]);
    expect(guard.leaks("clean")).toEqual([]);
    expect(() => guard.assertClean("x another-secret", "manifest.json")).toThrow(SecretLeakError);
    expect(() => guard.assertClean("x another-secret", "manifest.json")).toThrow(
      "manifest.json: contains the value of OTHER",
    );
  });

  test("ignores values too short to tell apart from ordinary text", () => {
    const guard = new SecretGuard();
    guard.register("PIN", "123");
    expect(guard.leaks("123")).toEqual([]);
  });
});
