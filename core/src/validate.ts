/**
 * Model validation: required fields, ID format, uniqueness, references and IR well-formedness.
 * It checks runtime values, not just types, because drivers build models from untrusted input.
 */
import { type FieldRef, isSlug, parseFieldRef } from "./ids.ts";
import {
  AGGREGATIONS,
  COMPARATORS,
  type ContextModifier,
  collectIrRefs,
  IR_METRIC_OPS,
  IR_PREDICATE_OPS,
  IR_ROW_OPS,
  IR_TIME_TRANSFORMS,
  type IrExpr,
  type MetricExpr,
  NULL_SEMANTICS,
  type Predicate,
  type RowExpr,
  SCALAR_FUNCTIONS,
  TEXT_MATCHES,
  TIME_PERIODS,
  type TimeTransform,
  type ValueNode,
} from "./ir.ts";
import {
  type Binding,
  CARDINALITIES,
  CERTIFICATION_STATUSES,
  DATASET_ROLES,
  DATASOURCE_KINDS,
  DATASOURCE_MODES,
  DATATYPES,
  type Dataset,
  MODEL_PERMISSIONS,
  QUERY_LANGUAGES,
  SCHEMA_VERSION,
  type SemanticModel,
  VISUAL_TYPES,
} from "./model.ts";
import { isPlatformId } from "./platforms.ts";

export interface ValidationIssue {
  severity: "error" | "warning";
  code: string;
  /** JSON-path-like location, e.g. `$.metrics[3].ir.numerator`. */
  path: string;
  message: string;
}

export class ModelValidationError extends Error {
  constructor(
    readonly model: string,
    readonly issues: ValidationIssue[],
  ) {
    super(
      `model "${model}" is invalid:\n${issues.map((i) => `  ${i.path}: ${i.message}`).join("\n")}`,
    );
    this.name = "ModelValidationError";
  }
}

export function validateModel(model: SemanticModel): ValidationIssue[] {
  return new Validator(model).run();
}

/** Throws `ModelValidationError` if there are errors; returns the warnings otherwise. */
export function assertValidModel(model: SemanticModel): ValidationIssue[] {
  const issues = validateModel(model);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length > 0) throw new ModelValidationError(String(model.id), errors);
  return issues;
}

type Level = "metric" | "row";

const has = (list: readonly string[], value: unknown) =>
  typeof value === "string" && list.includes(value);

class Validator {
  readonly issues: ValidationIssue[] = [];
  readonly datasets = new Map<string, Dataset>();
  readonly fieldsByDataset = new Map<string, Set<string>>();
  readonly metrics = new Set<string>();
  readonly datasources = new Set<string>();
  readonly parameters = new Set<string>();

  constructor(readonly model: SemanticModel) {}

  /** Indexes IDs for reference checks. Runs only after `shape()` passed. */
  index() {
    const model = this.model;
    for (const d of model.datasets ?? []) {
      this.datasets.set(d.id, d);
      this.fieldsByDataset.set(d.id, new Set((d.fields ?? []).map((f) => f.id)));
    }
    for (const m of model.metrics ?? []) this.metrics.add(m.id);
    for (const s of model.datasources ?? []) this.datasources.add(s.id);
    for (const p of model.parameters ?? []) this.parameters.add(p.id);
  }

  error(path: string, code: string, message: string) {
    this.issues.push({ severity: "error", code, path, message });
  }

  warn(path: string, code: string, message: string) {
    this.issues.push({ severity: "warning", code, path, message });
  }

  run(): ValidationIssue[] {
    try {
      // Structural problems would crash the semantic checks, so report them alone.
      this.shape();
      if (this.issues.length > 0) return this.issues;
      this.index();
      this.semantic();
    } catch (error) {
      this.error("$", "validator_crash", `malformed model: ${String(error)}`);
    }
    return this.issues;
  }

  // ── Shape: records, lists and required strings, before anything reads them ────────────────

  shape() {
    const m: unknown = this.model;
    if (!isRecord(m)) {
      this.error("$", "required", "a model must be an object");
      return;
    }
    const rec = (value: unknown, at: string): value is Record<string, unknown> => {
      if (isRecord(value)) return true;
      this.error(at, "required", "must be an object");
      return false;
    };
    const list = (value: unknown, at: string): unknown[] => {
      if (Array.isArray(value)) return value;
      this.error(at, "required", "must be a list (it may be empty)");
      return [];
    };
    /** A list of objects; `each` checks each one. */
    const records = (
      value: unknown,
      at: string,
      each: (r: Record<string, unknown>, at: string) => void = () => {},
    ) => {
      list(value, at).forEach((item, i) => {
        if (rec(item, `${at}[${i}]`)) each(item, `${at}[${i}]`);
      });
    };
    const lists = (r: Record<string, unknown>, at: string, keys: string[]) => {
      for (const key of keys) list(r[key], `${at}.${key}`);
    };
    const optRec = (r: Record<string, unknown>, at: string, key: string) => {
      if (r[key] !== undefined) rec(r[key], `${at}.${key}`);
    };

    records(m["datasources"], "$.datasources");
    const domain = (r: Record<string, unknown>, at: string) => {
      if (r["domain"] !== undefined && (typeof r["domain"] !== "string" || r["domain"] === "")) {
        this.error(`${at}.domain`, "required", "must be a non-empty string");
      }
    };
    records(m["datasets"], "$.datasets", (d, at) => {
      domain(d, at);
      lists(d, at, ["primary_key", "expressions", "tags"]);
      list(d["unique_keys"], `${at}.unique_keys`).forEach((k, i) => {
        list(k, `${at}.unique_keys[${i}]`);
      });
      rec(d["binding"], `${at}.binding`);
      records(d["fields"], `${at}.fields`, (f, fat) => {
        lists(f, fat, ["expressions"]);
        if (f["sample_values"] !== undefined) {
          list(f["sample_values"], `${fat}.sample_values`).forEach((v, i) => {
            if (typeof v !== "string")
              this.error(`${fat}.sample_values[${i}]`, "required", "must be a string");
          });
        }
        rec(f["binding"], `${fat}.binding`);
        optRec(f, fat, "ir");
      });
      records(d["hierarchies"], `${at}.hierarchies`, (h, hat) => {
        records(h["levels"], `${hat}.levels`);
      });
    });
    records(m["relationships"], "$.relationships", (r, at) => {
      lists(r, at, ["from_columns", "to_columns"]);
    });
    records(m["metrics"], "$.metrics", (x, at) => {
      domain(x, at);
      lists(x, at, ["expressions", "tags"]);
      records(x["variants"], `${at}.variants`);
      rec(x["ir"], `${at}.ir`);
      if (x["native_query"] !== undefined && rec(x["native_query"], `${at}.native_query`)) {
        if (typeof x["native_query"]["text"] !== "string") {
          this.error(`${at}.native_query.text`, "required", "must be a string");
        }
      }
    });
    records(m["named_filters"], "$.named_filters", (f, at) => {
      lists(f, at, ["expressions"]);
      rec(f["predicate"], `${at}.predicate`);
    });
    records(m["parameters"], "$.parameters", (p, at) => {
      lists(p, at, ["allowed_values"]);
      records(p["choices"], `${at}.choices`);
    });
    records(m["calculation_groups"], "$.calculation_groups", (g, at) => {
      records(g["items"], `${at}.items`, (item, iat) => {
        lists(item, iat, ["expressions"]);
        rec(item["ir"], `${iat}.ir`);
      });
    });
    records(m["verified_queries"], "$.verified_queries", (q, at) => {
      lists(q, at, ["metrics", "dimensions"]);
    });
    records(m["custom_extensions"], "$.custom_extensions");
    if (m["glossary"] !== undefined) {
      records(m["glossary"], "$.glossary", (g, at) => lists(g, at, ["synonyms"]));
    }
    if (rec(m["security"], "$.security")) {
      records(m["security"]["roles"], "$.security.roles", (role, at) => {
        records(role["row_filters"], `${at}.row_filters`, (f, fat) => {
          lists(f, fat, ["expressions"]);
          rec(f["predicate"], `${fat}.predicate`);
        });
        records(role["object_permissions"], `${at}.object_permissions`);
      });
    }
    if (m["presentation"] !== undefined && rec(m["presentation"], "$.presentation")) {
      records(m["presentation"]["reports"], "$.presentation.reports", (r, at) => {
        list(r["filters"], `${at}.filters`);
        records(r["pages"], `${at}.pages`, (page, pat) => {
          list(page["filters"], `${pat}.filters`);
          records(page["slicers"], `${pat}.slicers`);
          records(page["visuals"], `${pat}.visuals`, (v, vat) => {
            lists(v, vat, ["dimensions", "filters"]);
            records(v["measures"], `${vat}.measures`);
            records(v["sort"], `${vat}.sort`, (x, sat) => {
              rec(x["by"], `${sat}.by`);
            });
            optRec(v, vat, "top_n");
            if (v["text"] !== undefined && typeof v["text"] !== "string") {
              this.error(`${vat}.text`, "required", "must be a string");
            }
          });
        });
      });
    }
  }

  // ── Semantic checks ───────────────────────────────────────────────────────────────────────

  semantic() {
    const m = this.model;
    if (m.schema_version !== SCHEMA_VERSION) {
      this.error("$.schema_version", "schema_version", `must be ${SCHEMA_VERSION}`);
    }
    if (!isSlug(m.id)) this.error("$.id", "id_format", "must be a slug");
    if (!isPlatformId(m.platform)) this.error("$.platform", "platform", "unknown platform");
    this.name("$", m.name);

    this.entities("$.datasources", m.datasources, "datasource");
    this.entities("$.datasets", m.datasets, "dataset");
    this.entities("$.relationships", m.relationships, "relationship", false);
    this.entities("$.metrics", m.metrics, "metric");
    this.entities("$.named_filters", m.named_filters, "named filter");
    this.entities("$.parameters", m.parameters, "parameter");
    this.entities("$.calculation_groups", m.calculation_groups, "calculation group");
    this.entities("$.verified_queries", m.verified_queries, "verified query", false);
    this.entities("$.security.roles", m.security?.roles, "role");

    (m.datasets ?? []).forEach((d, i) => {
      this.dataset(d, `$.datasets[${i}]`);
    });
    (m.relationships ?? []).forEach((r, i) => {
      const at = `$.relationships[${i}]`;
      this.columns(r.from, r.from_columns, `${at}.from`);
      this.columns(r.to, r.to_columns, `${at}.to`);
      if (r.from_columns?.length !== r.to_columns?.length) {
        this.error(at, "relationship_arity", "from_columns and to_columns differ in length");
      }
    });
    (m.metrics ?? []).forEach((metric, i) => {
      const at = `$.metrics[${i}]`;
      if (metric.dataset !== undefined) this.datasetRef(metric.dataset, `${at}.dataset`);
      this.metricExpr(metric.ir, `${at}.ir`, false);
      if (metric.native_query !== undefined && metric.native_query.text.trim() === "") {
        this.error(`${at}.native_query.text`, "required", "must not be empty");
      }
      if (metric.variant_of !== undefined) {
        if (metric.variant_of === metric.id) {
          this.error(`${at}.variant_of`, "self_reference", "a metric can't be its own variant");
        } else this.metricRef(metric.variant_of, `${at}.variant_of`);
      }
      (metric.variants ?? []).forEach((v, j) => {
        this.metricRef(v.metric, `${at}.variants[${j}].metric`);
      });
    });
    this.metricCycles();
    (m.named_filters ?? []).forEach((f, i) => {
      const at = `$.named_filters[${i}]`;
      if (f.dataset !== undefined) this.datasetRef(f.dataset, `${at}.dataset`);
      this.predicate(f.predicate, `${at}.predicate`, "row");
    });
    (m.parameters ?? []).forEach((p, i) => {
      (p.choices ?? []).forEach((c, j) => {
        const at = `$.parameters[${i}].choices[${j}]`;
        if ("field" in c) this.fieldRef(c.field, `${at}.field`);
        else this.metricRef(c.metric, `${at}.metric`);
      });
    });
    (m.calculation_groups ?? []).forEach((g, i) => {
      const at = `$.calculation_groups[${i}]`;
      this.datasetRef(g.dataset, `${at}.dataset`);
      this.entities(`${at}.items`, g.items, "calculation item");
      (g.items ?? []).forEach((item, j) => {
        this.metricExpr(item.ir, `${at}.items[${j}].ir`, true);
      });
    });
    (m.verified_queries ?? []).forEach((q, i) => {
      const at = `$.verified_queries[${i}]`;
      if (typeof q.question !== "string" || q.question.trim() === "") {
        this.error(`${at}.question`, "required", "must not be empty");
      }
      (q.metrics ?? []).forEach((id, j) => {
        this.metricRef(id, `${at}.metrics[${j}]`);
      });
      (q.dimensions ?? []).forEach((ref, j) => {
        this.fieldRef(ref, `${at}.dimensions[${j}]`);
      });
    });
    (m.security?.roles ?? []).forEach((role, i) => {
      const at = `$.security.roles[${i}]`;
      (role.row_filters ?? []).forEach((f, j) => {
        this.datasetRef(f.dataset, `${at}.row_filters[${j}].dataset`);
        this.predicate(f.predicate, `${at}.row_filters[${j}].predicate`, "row");
      });
      (role.object_permissions ?? []).forEach((p, j) => {
        const pat = `${at}.object_permissions[${j}]`;
        if (p.field === undefined) this.datasetRef(p.dataset, `${pat}.dataset`);
        else this.columns(p.dataset, [p.field], pat);
      });
    });
    this.presentation();
    this.enums();
    this.privacy();
  }

  /** Values that must come from a fixed list. */
  enums() {
    const m = this.model;
    const check = (list: readonly string[], value: unknown, at: string, optional = false) => {
      if (optional && value === undefined) return;
      if (!has(list, value)) this.error(at, "enum", `expected one of: ${list.join(", ")}`);
    };
    const cert = (c: { status?: unknown } | undefined, at: string) => {
      if (c !== undefined) check(CERTIFICATION_STATUSES, c.status, `${at}.certification.status`);
    };
    m.datasources.forEach((d, i) => {
      check(DATASOURCE_KINDS, d.kind, `$.datasources[${i}].kind`);
      check(DATASOURCE_MODES, d.mode, `$.datasources[${i}].mode`);
    });
    m.datasets.forEach((d, i) => {
      const at = `$.datasets[${i}]`;
      check(DATASET_ROLES, d.role, `${at}.role`);
      cert(d.certification, at);
      d.fields.forEach((f, j) => {
        check(DATATYPES, f.datatype, `${at}.fields[${j}].datatype`);
        check(["column", "calculated"], f.kind, `${at}.fields[${j}].kind`);
      });
    });
    m.relationships.forEach((r, i) => {
      check(CARDINALITIES, r.cardinality, `$.relationships[${i}].cardinality`);
    });
    m.metrics.forEach((x, i) => {
      const at = `$.metrics[${i}]`;
      check(NULL_SEMANTICS, x.null_semantics, `${at}.null_semantics`);
      check(DATATYPES, x.datatype, `${at}.datatype`, true);
      cert(x.certification, at);
      if (x.native_query !== undefined) {
        check(QUERY_LANGUAGES, x.native_query.language, `${at}.native_query.language`);
        check(["source", "bi_compiled"], x.native_query.origin, `${at}.native_query.origin`);
      }
    });
    m.security.roles.forEach((r, i) => {
      check(MODEL_PERMISSIONS, r.model_permission, `$.security.roles[${i}].model_permission`);
    });
    (m.presentation?.reports ?? []).forEach((r, i) => {
      r.pages.forEach((page, j) => {
        page.visuals.forEach((v, k) => {
          check(
            VISUAL_TYPES,
            v.type,
            `$.presentation.reports[${i}].pages[${j}].visuals[${k}].type`,
          );
        });
      });
    });
  }

  /**
   * Keeps personal data and secrets out (ADR-10, ADR-13): owners, roles and data sources only
   * carry the keys the schema defines, and a host never embeds credentials or a query string.
   */
  privacy() {
    const m = this.model;
    const strict = (value: object, allowed: readonly string[], at: string) => {
      for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) {
          this.error(
            `${at}.${key}`,
            "unknown_key",
            `not allowed here (allowed: ${allowed.join(", ")})`,
          );
        }
      }
    };
    const owner = (o: object | undefined, at: string) => {
      if (o !== undefined) strict(o, ["team"], `${at}.owner`);
    };
    m.datasources.forEach((d, i) => {
      const at = `$.datasources[${i}]`;
      strict(d, DATASOURCE_KEYS, at);
      if (d.host !== undefined && /[@?#]|\s/.test(d.host)) {
        this.error(
          `${at}.host`,
          "secret_in_host",
          "a host must not contain credentials or a query",
        );
      }
    });
    m.datasets.forEach((d, i) => {
      owner(d.owner, `$.datasets[${i}]`);
    });
    m.metrics.forEach((x, i) => {
      owner(x.owner, `$.metrics[${i}]`);
    });
    m.security.roles.forEach((r, i) => {
      strict(r, ROLE_KEYS, `$.security.roles[${i}]`);
    });
  }

  // ── Entities ──────────────────────────────────────────────────────────────────────────────

  name(path: string, name: unknown) {
    if (typeof name !== "string" || name.trim() === "") {
      this.error(`${path}.name`, "required", "must be a non-empty string");
    }
  }

  /** Checks a list of entities for slug IDs, unique IDs and (optionally) names. */
  entities(
    path: string,
    list: ReadonlyArray<{ id: string; name?: string }> | undefined,
    what: string,
    named = true,
  ) {
    if (!Array.isArray(list)) {
      this.error(path, "required", "must be a list");
      return;
    }
    const seen = new Set<string>();
    list.forEach((item, i) => {
      const at = `${path}[${i}]`;
      if (!isSlug(item.id)) this.error(`${at}.id`, "id_format", `${what} ID must be a slug`);
      else if (seen.has(item.id)) {
        this.error(`${at}.id`, "duplicate_id", `duplicate ${what} ID "${item.id}"`);
      }
      seen.add(item.id);
      if (named) this.name(at, item.name);
    });
  }

  dataset(d: Dataset, at: string) {
    this.entities(`${at}.fields`, d.fields, "field");
    this.entities(`${at}.hierarchies`, d.hierarchies, "hierarchy");
    this.binding(d.binding, `${at}.binding`, false);
    for (const key of d.primary_key ?? []) this.columns(d.id, [key], `${at}.primary_key`);
    (d.unique_keys ?? []).forEach((keys, i) => {
      this.columns(d.id, keys, `${at}.unique_keys[${i}]`);
    });
    (d.fields ?? []).forEach((f, i) => {
      const fat = `${at}.fields[${i}]`;
      this.binding(f.binding, `${fat}.binding`, true);
      if (f.sort_by !== undefined) this.columns(d.id, [f.sort_by], `${fat}.sort_by`);
      if (f.ir !== undefined) this.rowExpr(f.ir, `${fat}.ir`);
      if (f.kind === "calculated" && (f.expressions ?? []).length === 0 && f.ir === undefined) {
        this.warn(fat, "missing_expression", "calculated field has no expression");
      }
    });
    (d.hierarchies ?? []).forEach((h, i) => {
      const hat = `${at}.hierarchies[${i}]`;
      if ((h.levels ?? []).length === 0) this.error(`${hat}.levels`, "required", "no levels");
      (h.levels ?? []).forEach((level, j) => {
        this.columns(d.id, [level.field], `${hat}.levels[${j}]`);
      });
    });
  }

  binding(b: Binding | undefined, at: string, isField: boolean) {
    if (b === undefined) {
      this.error(at, "required", "binding is required (use status: unbound)");
      return;
    }
    if (!has(["bound", "inferred", "unbound", "bi_only"], b.status)) {
      this.error(`${at}.status`, "binding_status", "unknown binding status");
    }
    if (b.datasource !== undefined && !this.datasources.has(b.datasource)) {
      this.error(`${at}.datasource`, "broken_ref", `unknown datasource "${b.datasource}"`);
    }
    const located =
      (isField ? b.column !== undefined : b.table !== undefined) || (b.path ?? []).length > 0;
    if (b.status === "bound" && !located) {
      this.error(
        at,
        "binding_location",
        `a bound ${isField ? "field" : "dataset"} needs a location`,
      );
    }
    if ((b.status === "unbound" || b.status === "bi_only") && b.column !== undefined) {
      this.warn(at, "binding_location", `status ${b.status} but a column is set`);
    }
  }

  datasetRef(id: string, at: string): boolean {
    if (this.datasets.has(id)) return true;
    this.error(at, "broken_ref", `unknown dataset "${id}"`);
    return false;
  }

  columns(dataset: string, fields: readonly string[] | undefined, at: string) {
    if (!this.datasetRef(dataset, at)) return;
    if (!Array.isArray(fields) || fields.length === 0) {
      this.error(at, "required", "needs at least one column");
      return;
    }
    const known = this.fieldsByDataset.get(dataset);
    for (const f of fields) {
      if (!known?.has(f)) this.error(at, "broken_ref", `unknown field "${dataset}.${f}"`);
    }
  }

  fieldRef(ref: unknown, at: string) {
    const parsed = typeof ref === "string" ? parseFieldRef(ref) : undefined;
    if (parsed === undefined) {
      this.error(at, "field_ref_format", `"${String(ref)}" is not <dataset>.<field>`);
      return;
    }
    if (!this.datasets.has(parsed.dataset)) {
      this.error(at, "broken_ref", `unknown dataset "${parsed.dataset}" in "${String(ref)}"`);
    } else if (!this.fieldsByDataset.get(parsed.dataset)?.has(parsed.field)) {
      this.error(at, "broken_ref", `unknown field "${String(ref)}"`);
    }
  }

  metricRef(id: unknown, at: string) {
    if (typeof id !== "string" || !this.metrics.has(id)) {
      this.error(at, "broken_ref", `unknown metric "${String(id)}"`);
    }
  }

  // ── IR ────────────────────────────────────────────────────────────────────────────────────

  metricExpr(node: MetricExpr, at: string, allowSelected: boolean) {
    if (!isNode(node) || !has(IR_METRIC_OPS, node.op)) {
      this.error(at, "ir_op", `not a metric-level IR node (op: ${opOf(node)})`);
      return;
    }
    const sub = (child: MetricExpr, path: string) => this.metricExpr(child, path, allowSelected);
    switch (node.op) {
      case "aggregate": {
        if (!has(AGGREGATIONS, node.agg)) this.error(`${at}.agg`, "ir_agg", "unknown aggregation");
        this.datasetRef(node.dataset, `${at}.dataset`);
        if (node.agg === "count_rows") {
          if (node.expr !== undefined)
            this.error(`${at}.expr`, "ir_shape", "count_rows takes no expr");
        } else if (node.expr === undefined) {
          this.error(at, "ir_shape", `${node.agg} needs an expr`);
        } else this.rowExpr(node.expr, `${at}.expr`);
        if (node.agg === "percentile") {
          if (typeof node.p !== "number" || !(node.p >= 0 && node.p <= 1)) {
            this.error(`${at}.p`, "ir_shape", "percentile needs p in [0, 1]");
          }
        } else if (node.p !== undefined)
          this.error(`${at}.p`, "ir_shape", "p is only for percentile");
        if (node.filter !== undefined) this.predicate(node.filter, `${at}.filter`, "row");
        return;
      }
      case "metric":
        this.metricRef(node.metric, `${at}.metric`);
        return;
      case "selected_metric":
        if (!allowSelected) {
          this.error(
            at,
            "ir_selected_metric",
            "selected_metric is only valid in calculation items",
          );
        }
        return;
      case "in_context":
        if (!Array.isArray(node.modifiers) || node.modifiers.length === 0) {
          this.warn(`${at}.modifiers`, "ir_shape", "in_context without modifiers");
        }
        (node.modifiers ?? []).forEach((mod, i) => {
          this.modifier(mod, `${at}.modifiers[${i}]`);
        });
        sub(node.of, `${at}.of`);
        return;
      case "time":
        this.fieldRef(node.time_field, `${at}.time_field`);
        this.timeTransform(node.transform, `${at}.transform`);
        sub(node.of, `${at}.of`);
        return;
      case "iterate":
        if (!has(AGGREGATIONS, node.agg) || (node.agg as string) === "count_rows") {
          this.error(`${at}.agg`, "ir_agg", "unknown or invalid aggregation for iterate");
        }
        this.fieldRefs(node.over, `${at}.over`, false);
        sub(node.of, `${at}.of`);
        return;
      case "at_grain":
        if (!has(["fixed", "include", "exclude"], node.mode)) {
          this.error(`${at}.mode`, "ir_shape", "mode must be fixed, include or exclude");
        }
        this.fieldRefs(node.fields, `${at}.fields`, node.mode === "fixed");
        sub(node.of, `${at}.of`);
        return;
      default:
        this.shared<MetricExpr>(node, at, "metric", sub);
    }
  }

  rowExpr(node: RowExpr, at: string) {
    if (!isNode(node) || !has(IR_ROW_OPS, node.op)) {
      this.error(at, "ir_level", `not a row-level IR node (op: ${opOf(node)})`);
      return;
    }
    switch (node.op) {
      case "field":
        this.fieldRef(node.field, `${at}.field`);
        return;
      case "current_user":
        if (!has(["username", "email", "custom"], node.attribute)) {
          this.error(`${at}.attribute`, "ir_shape", "unknown user attribute");
        }
        return;
      default:
        this.shared<RowExpr>(node, at, "row", (child, path) => this.rowExpr(child, path));
    }
  }

  /** Nodes valid at both levels; `sub` checks children at the caller's level. */
  shared<N>(
    node: Exclude<IrExpr, { op: "field" | "current_user" }> & object,
    at: string,
    level: Level,
    sub: (child: N, path: string) => void,
  ) {
    switch (node.op) {
      case "literal":
        this.literal(node, at);
        return;
      case "parameter":
        if (!this.parameters.has(node.parameter)) {
          this.error(`${at}.parameter`, "broken_ref", `unknown parameter "${node.parameter}"`);
        }
        return;
      case "add":
      case "subtract":
      case "multiply":
        if (!Array.isArray(node.args) || node.args.length < 2) {
          this.error(`${at}.args`, "ir_shape", `${node.op} needs at least two args`);
        }
        (node.args ?? []).forEach((a, i) => {
          sub(a as N, `${at}.args[${i}]`);
        });
        return;
      case "divide":
        if (!has(["null", "error"], node.on_zero)) {
          this.error(`${at}.on_zero`, "ir_shape", "on_zero must be null or error");
        }
        sub(node.numerator as N, `${at}.numerator`);
        sub(node.denominator as N, `${at}.denominator`);
        return;
      case "negate":
        sub(node.arg as N, `${at}.arg`);
        return;
      case "function":
        if (!has(SCALAR_FUNCTIONS, node.name)) {
          this.error(`${at}.name`, "ir_function", `unknown function "${node.name}"`);
        }
        if (!Array.isArray(node.args) || node.args.length === 0) {
          this.error(`${at}.args`, "ir_shape", "a function needs at least one arg");
        }
        (node.args ?? []).forEach((a, i) => {
          sub(a as N, `${at}.args[${i}]`);
        });
        return;
      case "if":
        this.predicate(node.condition, `${at}.condition`, level);
        sub(node.when_true as N, `${at}.when_true`);
        if (node.when_false !== undefined) sub(node.when_false as N, `${at}.when_false`);
        return;
      case "opaque":
        this.opaque(node, at);
        return;
      default:
        this.error(at, "ir_level", `op ${opOf(node)} is not valid at ${level} level`);
    }
  }

  literal(node: Extract<ValueNode, { op: "literal" }>, at: string) {
    const v = node.value;
    if (typeof v === "number" && !Number.isFinite(v)) {
      this.error(`${at}.value`, "ir_literal", "numbers must be finite");
    } else if (v !== null && !["string", "number", "boolean"].includes(typeof v)) {
      this.error(`${at}.value`, "ir_literal", "must be a string, number, boolean or null");
    }
    if (node.datatype === "date" && !(typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))) {
      this.error(`${at}.value`, "ir_literal", "a date literal must be YYYY-MM-DD");
    }
    if (node.datatype === "datetime" && !(typeof v === "string" && !Number.isNaN(Date.parse(v)))) {
      this.error(`${at}.value`, "ir_literal", "a datetime literal must be ISO 8601");
    }
  }

  value(node: ValueNode, at: string) {
    if (!isNode(node) || !has(["literal", "parameter", "current_user"], node.op)) {
      this.error(at, "ir_op", `not a value node (op: ${opOf(node)})`);
      return;
    }
    if (node.op === "literal") this.literal(node, at);
    else this.rowExpr(node, at);
  }

  opaque(node: { reason?: unknown }, at: string) {
    if (typeof node.reason !== "string" || node.reason.trim() === "") {
      this.error(`${at}.reason`, "required", "an opaque node must say why");
    }
  }

  predicate(p: Predicate, at: string, level: Level) {
    if (!isNode(p) || !has(IR_PREDICATE_OPS, p.op)) {
      this.error(at, "ir_op", `not a predicate (op: ${opOf(p)})`);
      return;
    }
    const cmp = (c: unknown, path: string) => {
      if (!has(COMPARATORS, c)) this.error(path, "ir_shape", "unknown comparator");
    };
    switch (p.op) {
      case "compare":
        this.fieldRef(p.field, `${at}.field`);
        cmp(p.cmp, `${at}.cmp`);
        this.value(p.value, `${at}.value`);
        return;
      case "in":
        this.fieldRef(p.field, `${at}.field`);
        if (!Array.isArray(p.values) || p.values.length === 0) {
          this.error(`${at}.values`, "ir_shape", "in needs at least one value");
        }
        (p.values ?? []).forEach((v, i) => {
          this.value(v, `${at}.values[${i}]`);
        });
        return;
      case "between":
        this.fieldRef(p.field, `${at}.field`);
        this.value(p.low, `${at}.low`);
        this.value(p.high, `${at}.high`);
        return;
      case "is_null":
        this.fieldRef(p.field, `${at}.field`);
        return;
      case "text":
        this.fieldRef(p.field, `${at}.field`);
        if (!has(TEXT_MATCHES, p.match)) this.error(`${at}.match`, "ir_shape", "unknown match");
        if (typeof p.value !== "string") this.error(`${at}.value`, "ir_shape", "must be a string");
        return;
      case "relative_period":
        this.fieldRef(p.field, `${at}.field`);
        if (!has(TIME_PERIODS, p.period)) this.error(`${at}.period`, "ir_shape", "unknown period");
        if (
          (p.start === undefined && p.end === undefined) ||
          (p.start !== undefined && !Number.isInteger(p.start)) ||
          (p.end !== undefined && !Number.isInteger(p.end)) ||
          (p.start !== undefined && p.end !== undefined && p.start > p.end)
        ) {
          this.error(
            `${at}.start`,
            "ir_shape",
            "start and end must be integers with start ≤ end, and at least one is set",
          );
        }
        return;
      case "and":
      case "or":
        if (!Array.isArray(p.args) || p.args.length < 2) {
          this.error(`${at}.args`, "ir_shape", `${p.op} needs at least two args`);
        }
        (p.args ?? []).forEach((a, i) => {
          this.predicate(a, `${at}.args[${i}]`, level);
        });
        return;
      case "not":
        this.predicate(p.arg, `${at}.arg`, level);
        return;
      case "compare_values":
        cmp(p.cmp, `${at}.cmp`);
        this.operand(p.left, `${at}.left`, level);
        this.operand(p.right, `${at}.right`, level);
        return;
      case "is_blank":
        this.operand(p.arg, `${at}.arg`, level);
        return;
      case "opaque":
        this.opaque(p, at);
        return;
    }
  }

  operand(node: IrExpr, at: string, level: Level) {
    if (level === "row") this.rowExpr(node as RowExpr, at);
    else this.metricExpr(node as MetricExpr, at, false);
  }

  modifier(mod: ContextModifier, at: string) {
    if (!isNode(mod)) {
      this.error(at, "ir_op", "not a context modifier");
      return;
    }
    switch (mod.op) {
      case "remove_filters":
        switch (mod.scope) {
          case "all":
            return;
          case "dataset":
            this.datasetRef(mod.dataset, `${at}.dataset`);
            return;
          case "fields":
            this.fieldRefs(mod.fields, `${at}.fields`, false);
            return;
          case "dataset_except":
            this.datasetRef(mod.dataset, `${at}.dataset`);
            this.fieldRefs(mod.except, `${at}.except`, false);
            return;
          default:
            this.error(`${at}.scope`, "ir_shape", "unknown remove_filters scope");
            return;
        }
      case "set_filter":
        if (!has(["replace", "intersect"], mod.mode)) {
          this.error(`${at}.mode`, "ir_shape", "mode must be replace or intersect");
        }
        this.predicate(mod.predicate, `${at}.predicate`, "row");
        return;
      case "use_relationship":
        this.fieldRef(mod.from, `${at}.from`);
        this.fieldRef(mod.to, `${at}.to`);
        return;
      default:
        this.error(at, "ir_op", `unknown context modifier (op: ${opOf(mod)})`);
    }
  }

  timeTransform(t: TimeTransform, at: string) {
    if (typeof t !== "object" || t === null || !has(IR_TIME_TRANSFORMS, t.kind)) {
      this.error(at, "ir_shape", "unknown time transform");
      return;
    }
    if (!has(TIME_PERIODS, t.period)) this.error(`${at}.period`, "ir_shape", "unknown period");
    switch (t.kind) {
      case "to_date":
        if (
          t.year_end !== undefined &&
          !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(t.year_end)
        ) {
          this.error(`${at}.year_end`, "ir_shape", "year_end must be MM-DD");
        }
        return;
      case "shift":
      case "parallel_period":
        if (!Number.isInteger(t.offset) || t.offset === 0) {
          this.error(`${at}.offset`, "ir_shape", "offset must be a non-zero integer");
        }
        return;
      case "rolling":
        if (!Number.isInteger(t.count) || t.count < 1) {
          this.error(`${at}.count`, "ir_shape", "count must be a positive integer");
        }
        return;
    }
  }

  fieldRefs(refs: FieldRef[] | undefined, at: string, allowEmpty: boolean) {
    if (!Array.isArray(refs)) {
      this.error(at, "required", "must be a list of field references");
      return;
    }
    if (refs.length === 0 && !allowEmpty) this.error(at, "required", "needs at least one field");
    refs.forEach((ref, i) => {
      this.fieldRef(ref, `${at}[${i}]`);
    });
  }

  /** Reports each metric reference cycle once, at the first metric (by ID) on the cycle. */
  metricCycles() {
    const graph = new Map<string, string[]>();
    for (const m of this.model.metrics ?? []) {
      const deps = collectIrRefs(m.ir).metrics;
      graph.set(m.id, [...deps].filter((d) => this.metrics.has(d)).sort());
    }
    const state = new Map<string, "visiting" | "done">();
    const reported = new Set<string>();
    const stack: string[] = [];
    const visit = (id: string) => {
      state.set(id, "visiting");
      stack.push(id);
      for (const dep of graph.get(id) ?? []) {
        if (state.get(dep) === "visiting") {
          const cycle = stack.slice(stack.indexOf(dep));
          const key = [...cycle].sort().join(",");
          if (!reported.has(key)) {
            reported.add(key);
            const index = (this.model.metrics ?? []).findIndex(
              (m) => m.id === [...cycle].sort()[0],
            );
            this.error(
              `$.metrics[${index}].ir`,
              "metric_cycle",
              `metric reference cycle: ${[...cycle, dep].join(" → ")}`,
            );
          }
        } else if (state.get(dep) === undefined) visit(dep);
      }
      stack.pop();
      state.set(id, "done");
    };
    for (const id of [...graph.keys()].sort()) if (state.get(id) === undefined) visit(id);
  }

  presentation() {
    const reports = this.model.presentation?.reports;
    if (reports === undefined) return;
    this.entities("$.presentation.reports", reports, "report");
    reports.forEach((r, i) => {
      const at = `$.presentation.reports[${i}]`;
      (r.filters ?? []).forEach((f, j) => {
        this.predicate(f, `${at}.filters[${j}]`, "row");
      });
      this.entities(`${at}.pages`, r.pages, "page");
      (r.pages ?? []).forEach((page, j) => {
        const pat = `${at}.pages[${j}]`;
        this.entities(`${pat}.visuals`, page.visuals, "visual", false);
        this.entities(`${pat}.slicers`, page.slicers, "slicer", false);
        (page.filters ?? []).forEach((f, k) => {
          this.predicate(f, `${pat}.filters[${k}]`, "row");
        });
        (page.slicers ?? []).forEach((s, k) => {
          this.fieldRef(s.field, `${pat}.slicers[${k}].field`);
          if (s.default !== undefined) {
            this.predicate(s.default, `${pat}.slicers[${k}].default`, "row");
          }
        });
        (page.visuals ?? []).forEach((v, k) => {
          const vat = `${pat}.visuals[${k}]`;
          (v.measures ?? []).forEach((measure, n) => {
            if ("metric" in measure) this.metricRef(measure.metric, `${vat}.measures[${n}].metric`);
            else this.metricExpr(measure.ir, `${vat}.measures[${n}].ir`, false);
          });
          (v.dimensions ?? []).forEach((ref, n) => {
            this.fieldRef(ref, `${vat}.dimensions[${n}]`);
          });
          (v.filters ?? []).forEach((f, n) => {
            this.predicate(f, `${vat}.filters[${n}]`, "row");
          });
          (v.sort ?? []).forEach((s, n) => {
            if ("metric" in s.by) this.metricRef(s.by.metric, `${vat}.sort[${n}].by.metric`);
            else this.fieldRef(s.by.field, `${vat}.sort[${n}].by.field`);
          });
          if (v.top_n !== undefined) {
            if (!Number.isInteger(v.top_n.n) || v.top_n.n < 1) {
              this.error(`${vat}.top_n.n`, "ir_shape", "top_n.n must be a positive integer");
            }
            if (v.top_n.by !== undefined) this.metricRef(v.top_n.by.metric, `${vat}.top_n.by`);
          }
        });
      });
    });
  }
}

const DATASOURCE_KEYS = ["id", "name", "kind", "host", "database", "schema", "mode", "origin"];
const ROLE_KEYS = [
  "id",
  "name",
  "description",
  "model_permission",
  "row_filters",
  "object_permissions",
  "origin",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNode(value: unknown): value is { op: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)["op"] === "string"
  );
}

function opOf(value: unknown): string {
  return isNode(value) ? value.op : typeof value;
}
