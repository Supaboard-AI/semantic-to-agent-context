import { expect, test } from "bun:test";
import { isPlatformId } from "./platforms.ts";

test("isPlatformId", () => {
  expect(isPlatformId("power-bi")).toBe(true);
  expect(isPlatformId("Power-BI")).toBe(false);
  expect(isPlatformId(42)).toBe(false);
});
