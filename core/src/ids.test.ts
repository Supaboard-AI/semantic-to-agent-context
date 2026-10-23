import { describe, expect, test } from "bun:test";
import { fieldRef, isSlug, parseFieldRef, SlugAllocator, slugify } from "./ids.ts";

describe("slugify", () => {
  test.each([
    ["Sales Amount", "sales_amount"],
    ["Sales Amount  (% Δ LY)", "sales_amount_pct_delta_ly"],
    ["# Customers (with Sales)", "count_customers_with_sales"],
    ["Margin %", "margin_pct"],
    ["R&D Spend", "r_and_d_spend"],
    ["Crème brûlée", "creme_brulee"],
    ["Value (ytd)", "value_ytd"],
    ["  __x__  ", "x"],
    ["日本語", "x"],
    ["", "x"],
  ])("%p → %p", (name, slug) => {
    expect(slugify(name)).toBe(slug);
    expect(isSlug(slugify(name))).toBe(true);
  });
});

describe("SlugAllocator", () => {
  test("suffixes collisions in call order", () => {
    const ids = new SlugAllocator();
    expect(
      ["Sales Amount (LY)", "Sales Amount  (Δ LY)", "Sales Amount LY", "sales amount ly 2"].map(
        (n) => ids.allocate(n),
      ),
    ).toEqual([
      "sales_amount_ly",
      "sales_amount_delta_ly",
      "sales_amount_ly_2",
      "sales_amount_ly_2_2",
    ]);
  });

  test("reserve rejects taken and malformed slugs", () => {
    const ids = new SlugAllocator();
    ids.reserve("sales");
    expect(() => ids.reserve("sales")).toThrow("already taken");
    expect(() => ids.reserve("Sales")).toThrow("not a slug");
    expect(ids.allocate("Sales")).toBe("sales_2");
  });
});

describe("field references", () => {
  test("round-trip", () => {
    expect(fieldRef("sales", "net_price")).toBe("sales.net_price");
    expect(parseFieldRef("sales.net_price")).toEqual({ dataset: "sales", field: "net_price" });
  });

  test.each(["sales", "sales.net.price", "Sales.price", "sales.", ".price"])(
    "rejects %p",
    (ref) => {
      expect(parseFieldRef(ref)).toBeUndefined();
    },
  );
});
