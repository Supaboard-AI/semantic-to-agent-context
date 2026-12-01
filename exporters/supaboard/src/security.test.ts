import { expect, test } from "bun:test";
import { join } from "node:path";
import type { SemanticModel } from "@s2ac/core";
import { column, dataset, model, salesModel } from "@s2ac/core/testing";
import { securityReport } from "./security.ts";

const INTRO =
  "Who may see what in the source BI tool. Supaboard doesn't enforce these rules on its own: they are set up by hand when the agents are created. Until then, don't show a role's hidden tables, columns or rows to people in that role.";

test("Power BI synthetic: OLS becomes denied lists, the USERPRINCIPALNAME() filter a checklist item", async () => {
  const fixture = join(
    import.meta.dir,
    "../../../fixtures/power-bi/synthetic/normalized.golden.json",
  );
  const synthetic = (await Bun.file(fixture).json()).model as SemanticModel;
  const query = "read by the dataset's source query; deny the tables it reads";
  expect(securityReport([synthetic])).toBe(
    [
      INTRO,
      "# Retail (`sales`)",
      "Roles (members are not exported):\n- Regional Managers (`regional_managers`, model permission: read)",
      `Suggested \`denied_tables\`:\n- \`dates\` Dates (${query}): hidden from Regional Managers`,
      `Suggested \`denied_columns\`:\n- \`customers.credit_limit\` Customers / Credit Limit (${query}): hidden from Regional Managers`,
      `Manual checklist (row filters that depend on the user):\n- [ ] Regional Managers: the rows of \`customers\` Customers (${query}) depend on who is asking: \`Customers[Manager Email] = USERPRINCIPALNAME()\` (dax). Supaboard can't filter by user yet; give each user (or group of users with the same rows) a separate agent scoped to their rows, or deny the table.`,
    ].join("\n\n"),
  );
});

test("salesModel: a fixed row filter becomes a scope note", () => {
  expect(securityReport([salesModel()])).toBe(
    [
      INTRO,
      "# Sales (`sales`)",
      "Roles (members are not exported):\n- Stores Cluster 1 (`stores_cluster_1`, model permission: read)",
      'Role scope notes (fixed row filters):\n- Stores Cluster 1 sees only the rows of `store` Store (warehouse table not known) where `\'Store\'[Store Code] IN {"1","2","4"}` (dax). Give its members an agent of their own (`access_users`) whose tables are limited to those rows, for example through a filtered view.',
    ].join("\n\n"),
  );
});

test("names warehouse locations, masks e-mail addresses, skips sources without roles", () => {
  const m = model("crm", "power-bi", {
    name: "CRM",
    datasets: [
      dataset(
        "people",
        "People",
        [
          column("salary", "Salary", "decimal", {
            binding: { status: "inferred", schema: "hr", table: "people", column: "salary" },
          }),
        ],
        { binding: { status: "bound", schema: "hr", table: "people" } },
      ),
    ],
    security: {
      roles: [
        {
          id: "bob",
          name: "Bob only",
          model_permission: "read",
          row_filters: [
            {
              dataset: "people",
              predicate: { op: "is_null", field: "people.salary" },
              expressions: [{ dialect: "dax", expression: `People[Owner] = "bob@example.com"` }],
              dynamic: false,
            },
          ],
          object_permissions: [
            { dataset: "people", field: "salary", access: "none" },
            { dataset: "people", access: "read" },
          ],
        },
      ],
    },
  });
  const text = securityReport([m, model("empty", "metabase")]) ?? "";
  expect(text).not.toContain("bob@example.com");
  expect(text).toContain('`People[Owner] = "<email>"` (dax)');
  expect(text).toContain(
    "`people.salary` People / Salary (warehouse: `hr.people.salary`, inferred)",
  );
  expect(text).toContain("rows of `people` People (warehouse: `hr.people`)");
  expect(text).not.toContain("denied_tables");
  expect(text).not.toContain("empty");
  expect(securityReport([model("empty", "metabase")])).toBeUndefined();
});
