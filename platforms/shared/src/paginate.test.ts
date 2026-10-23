import { describe, expect, test } from "bun:test";
import {
  collectPages,
  continuationPage,
  offsetPage,
  PaginationError,
  relayPage,
} from "./paginate.ts";

const numbers = Array.from({ length: 25 }, (_, i) => i);

describe("collectPages", () => {
  test("walks offset pages to the end", async () => {
    const offsets: Array<number | undefined> = [];
    const result = await collectPages(async (offset: number | undefined) => {
      offsets.push(offset);
      const start = offset ?? 0;
      return offsetPage(start, 10, numbers.slice(start, start + 10), numbers.length);
    });
    expect(result).toEqual({ items: numbers, pages: 3, complete: true });
    expect(offsets).toEqual([undefined, 10, 20]);
  });

  test("stops early at maxPages or maxItems and says so", async () => {
    const fetchPage = async (offset: number | undefined) =>
      offsetPage(offset ?? 0, 10, numbers.slice(offset ?? 0, (offset ?? 0) + 10));
    expect(await collectPages(fetchPage, { maxPages: 2 })).toEqual({
      items: numbers.slice(0, 20),
      pages: 2,
      complete: false,
    });
    expect(await collectPages(fetchPage, { maxItems: 15 })).toEqual({
      items: numbers.slice(0, 15),
      pages: 2,
      complete: false,
    });
  });

  test("a repeated cursor throws instead of looping", async () => {
    await expect(collectPages(async () => ({ items: [1], next: "same" }))).rejects.toBeInstanceOf(
      PaginationError,
    );
  });

  test("an empty page ends the walk even with a next cursor", async () => {
    expect(await collectPages(async () => ({ items: [], next: "more" }))).toEqual({
      items: [],
      pages: 1,
      complete: true,
    });
  });
});

describe("adapters", () => {
  test("offsetPage ends on a short page or at total", () => {
    expect(offsetPage(0, 2, ["a", "b"])).toEqual({ items: ["a", "b"], next: 2 });
    expect(offsetPage(2, 2, ["c"])).toEqual({ items: ["c"] });
    expect(offsetPage(0, 2, ["a", "b"], 2)).toEqual({ items: ["a", "b"] });
  });

  test("relayPage follows endCursor while hasNextPage", () => {
    expect(relayPage({ nodes: [1], pageInfo: { hasNextPage: true, endCursor: "c1" } })).toEqual({
      items: [1],
      next: "c1",
    });
    expect(relayPage({ nodes: [2], pageInfo: { hasNextPage: false, endCursor: "c2" } })).toEqual({
      items: [2],
    });
    expect(relayPage({ nodes: [3], pageInfo: { hasNextPage: true, endCursor: null } })).toEqual({
      items: [3],
    });
  });

  test("continuationPage prefers the URI, then the token", () => {
    expect(
      continuationPage({ value: [1], continuationToken: "t", continuationUri: "https://x/next" }),
    ).toEqual({ items: [1], next: "https://x/next" });
    expect(continuationPage({ value: [1], continuationToken: "t" })).toEqual({
      items: [1],
      next: "t",
    });
    expect(continuationPage({ value: [1], continuationToken: null })).toEqual({ items: [1] });
  });
});
