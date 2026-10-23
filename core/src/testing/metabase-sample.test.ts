import { expect, test } from "bun:test";
import { coverageReport } from "../driver.ts";
import { buildContext } from "../pipeline.ts";
import { validateModel } from "../validate.ts";
import { metabaseSampleModel } from "./metabase-sample.ts";

test("the Metabase sample model is valid and survives the pipeline", () => {
  const model = metabaseSampleModel();
  expect(validateModel(model)).toEqual([]);
  const { context, warnings } = buildContext([{ model, report: coverageReport(model, []) }]);
  expect(warnings).toEqual([]);
  expect(context.models[0]?.metrics.map((m) => m.definition_source)).toEqual([
    "template",
    "template",
    "author",
    "author",
    "template",
  ]);
});
