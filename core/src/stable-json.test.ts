import { describe, expect, test } from "bun:test";
import { stableStringify } from "./stable-json.ts";

describe("stableStringify", () => {
  test("sorts keys recursively, independent of insertion order", () => {
    const a = stableStringify({ b: 1, a: { d: [{ y: 1, x: 2 }], c: true } });
    const b = stableStringify({ a: { c: true, d: [{ x: 2, y: 1 }] }, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe(
      '{\n  "a": {\n    "c": true,\n    "d": [\n      {\n        "x": 2,\n        "y": 1\n      }\n    ]\n  },\n  "b": 1\n}\n',
    );
  });

  test("orders keys by code unit, not locale", () => {
    expect(Object.keys(JSON.parse(stableStringify({ b: 0, B: 0, á: 0, a: 0 })))).toEqual([
      "B",
      "a",
      "b",
      "á",
    ]);
  });

  test("keeps array order", () => {
    expect(stableStringify([3, 1, 2])).toBe("[\n  3,\n  1,\n  2\n]\n");
  });

  test.each([
    ["undefined", { a: undefined }],
    ["NaN", { a: Number.NaN }],
    ["Infinity", [Number.POSITIVE_INFINITY]],
    ["function", { a: () => 1 }],
    ["Date", { a: new Date(0) }],
    ["Map", new Map()],
    ["bigint", 1n],
  ])("rejects %s", (_name, value) => {
    expect(() => stableStringify(value)).toThrow(TypeError);
  });
});
