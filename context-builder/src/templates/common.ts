/** Lookups and phrases the templates share. */
import {
  type Binding,
  collectIrRefs,
  type DataSource,
  type Dataset,
  type Field,
  type FieldRef,
  fieldRef,
  type Metric,
  type NativeQuery,
  parseFieldRef,
  type Relationship,
  type SemanticModel,
  SlugAllocator,
  sortBy,
  type VerifiedQuery,
} from "@s2ac/core";
import { pickExamples } from "../examples.ts";
import { domainPath, entityPath, examplePath, link, metricPath } from "../layout.ts";
import { CARDINALITY_TEXT, FENCE_LANG, fence, PLATFORM_NAMES } from "../md.ts";

/**
 * One domain file's content (docs/plans/context-builder.md §4). A model is one domain unless the
 * driver set `domain` on its datasets or metrics; then there is one per domain name.
 */
export interface DomainView {
  /** `<model>` for a whole model, `<model>/<slug>` for a split one (manifest ID). */
  id: string;
  name: string;
  path: string;
  /** Anchor at the top of the domain file. */
  anchor: string;
  datasets: Dataset[];
  metrics: Metric[];
  examples: VerifiedQuery[];
  /** True when the model is split, so the file covers only part of it. */
  partial: boolean;
}

/** One model with indexes, plus what the outputs render from it. */
export class ModelView {
  readonly datasets: Dataset[];
  /** Metrics sorted by ID. */
  readonly metrics: Metric[];
  /** Verified queries rendered as worked examples (`examples/<model>/<id>.md`). */
  readonly examples: VerifiedQuery[];
  /** Sorted by name; one entry when the model isn't split. */
  readonly domains: DomainView[];
  readonly #domainByName = new Map<string, DomainView>();
  readonly #datasets: Map<string, Dataset>;
  readonly #metrics: Map<string, Metric>;
  readonly #datasources: Map<string, DataSource>;
  readonly #referenced: { fields: Set<string>; datasets: Set<string> };

  constructor(readonly model: SemanticModel) {
    this.#datasets = new Map(model.datasets.map((d) => [d.id, d]));
    this.#metrics = new Map(model.metrics.map((m) => [m.id, m]));
    this.#datasources = new Map(model.datasources.map((d) => [d.id, d]));
    this.#referenced = referenced(model);
    this.metrics = sortBy(model.metrics, (m) => m.id);
    // Hidden objects stay out unless something the agent reads points at them.
    this.datasets = sortBy(
      model.datasets.filter((d) => !d.hidden || this.#referenced.datasets.has(d.id)),
      (d) => d.id,
    );
    const split =
      model.datasets.some((d) => d.domain !== undefined) ||
      model.metrics.some((m) => m.domain !== undefined);
    if (!split) {
      const examples = pickExamples(model);
      this.examples = examples;
      this.domains = [
        {
          id: model.id,
          name: model.name,
          path: domainPath(model.id),
          anchor: model.id,
          datasets: this.datasets,
          metrics: this.metrics,
          examples,
          partial: false,
        },
      ];
      for (const d of this.domains) this.#domainByName.set(d.name, d);
      return;
    }
    const names = new Set<string>();
    for (const d of this.datasets) names.add(this.#domainName(d));
    for (const m of this.metrics) names.add(this.#domainName(m));
    const slugs = new SlugAllocator();
    this.domains = [...names].sort().map((name) => {
      const slug = slugs.allocate(name);
      const datasets = this.datasets.filter((d) => this.#domainName(d) === name);
      const metrics = this.metrics.filter((m) => this.#domainName(m) === name);
      const queries = model.verified_queries.filter((q) => this.#domainName(q) === name);
      return {
        id: `${model.id}/${slug}`,
        name,
        path: domainPath(model.id, slug),
        anchor: slug,
        datasets,
        metrics,
        examples: pickExamples({ ...model, verified_queries: queries }),
        partial: true,
      };
    });
    for (const d of this.domains) this.#domainByName.set(d.name, d);
    this.examples = sortBy(
      this.domains.flatMap((d) => d.examples),
      (q) => q.id,
    );
  }

  /** A dataset's domain; a metric's own, else its dataset's; a query's first metric's. */
  #domainName(object: Dataset | Metric | VerifiedQuery): string {
    if ("question" in object) {
      const first = object.metrics[0];
      const metric = first === undefined ? undefined : this.#metrics.get(first);
      return metric === undefined ? this.model.name : this.#domainName(metric);
    }
    if (object.domain !== undefined) return object.domain;
    if ("primary_key" in object) return this.model.name;
    const home = object.dataset === undefined ? undefined : this.#datasets.get(object.dataset);
    return home?.domain ?? this.model.name;
  }

  /** The domain an object is listed in. */
  domainOf(object: Dataset | Metric | VerifiedQuery): DomainView {
    return (this.#domainByName.get(this.#domainName(object)) ?? this.domains[0]) as DomainView;
  }

  get platform(): string {
    return PLATFORM_NAMES[this.model.platform];
  }

  dataset(id: string): Dataset | undefined {
    return this.#datasets.get(id);
  }

  metric(id: string): Metric | undefined {
    return this.#metrics.get(id);
  }

  datasource(id: string | undefined): DataSource | undefined {
    return id === undefined ? undefined : this.#datasources.get(id);
  }

  field(ref: string): { dataset: Dataset; field: Field } | undefined {
    const parsed = parseFieldRef(ref);
    const dataset = parsed && this.#datasets.get(parsed.dataset);
    const field = dataset?.fields.find((f) => f.id === parsed?.field);
    return dataset && field ? { dataset, field } : undefined;
  }

  /** Fields in source order; hidden ones only when something references them. */
  visibleFields(dataset: Dataset): Field[] {
    return dataset.fields.filter(
      (f) => !f.hidden || this.#referenced.fields.has(fieldRef(dataset.id, f.id)),
    );
  }

  /** Relationships touching a dataset, sorted by ID. */
  joins(datasetId?: string): Relationship[] {
    const all = sortBy(this.model.relationships, (r) => r.id);
    return datasetId === undefined
      ? all
      : all.filter((r) => r.from === datasetId || r.to === datasetId);
  }

  /** Where a dataset's or field's data physically lives. */
  bindingText(binding: Binding, definedByQuery = false): string {
    if (binding.status === "bound" || binding.status === "inferred") {
      const source = this.datasource(binding.datasource);
      const parts = [
        binding.database ?? source?.database,
        binding.schema ?? source?.schema,
        binding.table,
        binding.column,
        ...(binding.path ?? []),
      ].filter((p): p is string => p !== undefined && p !== "");
      return `${source?.kind ?? "unknown"} \`${parts.join(".")}\` (${binding.status})`;
    }
    if (definedByQuery) return "from the defining query (see the entity file)";
    return binding.status === "bi_only"
      ? `exists only in ${this.platform}; query ${this.platform} or tell the user it can't be answered here`
      : `unbound: the physical location is unknown; query ${this.platform} or tell the user`;
  }

  fieldBindingText(ref: FieldRef): string {
    const found = this.field(ref);
    if (found === undefined) return "unknown field";
    const { dataset, field } = found;
    return this.bindingText(field.binding, dataset.native_query !== undefined);
  }

  domainLink(from: string, object: Dataset | Metric | VerifiedQuery): string {
    const domain = this.domainOf(object);
    return link(domain.name, from, domain.path);
  }

  entityLink(from: string, dataset: Dataset, text = dataset.name): string {
    return link(text, from, entityPath(this.model.id, dataset.id));
  }

  metricLink(from: string, metric: Metric, text = metric.name): string {
    return link(text, from, metricPath(this.model.id, metric.id));
  }

  exampleLink(from: string, q: VerifiedQuery): string {
    return link(q.question, from, examplePath(this.model.id, q.id));
  }

  /** `[Revenue](…) by [products.category](…)`: the metrics and dimensions an example uses. */
  exampleUses(from: string, q: VerifiedQuery): string {
    const metrics = q.metrics.flatMap((id) => {
      const m = this.metric(id);
      return m ? [this.metricLink(from, m)] : [];
    });
    const dimensions = q.dimensions.map((ref) => {
      const dataset = parseFieldRef(ref)?.dataset;
      return dataset && this.dataset(dataset)
        ? link(ref, from, entityPath(this.model.id, dataset))
        : `\`${ref}\``;
    });
    return [metrics.join(", "), ...(dimensions.length > 0 ? [`by ${dimensions.join(", ")}`] : [])]
      .filter((s) => s !== "")
      .join(" ");
  }

  /** `orders.user_id → people.id (many-to-one)`, with both datasets linked. */
  joinText(from: string, r: Relationship): string {
    const side = (datasetId: string, columns: string[]) => {
      const name = link(datasetId, from, entityPath(this.model.id, datasetId));
      return columns.length === 1 ? `${name}.${columns[0]}` : `${name}.(${columns.join(", ")})`;
    };
    const notes = [
      CARDINALITY_TEXT[r.cardinality],
      ...(r.active ? [] : ["inactive"]),
      ...(r.cross_filter === "both" ? ["filters both ways"] : []),
    ];
    return `${side(r.from, r.from_columns)} → ${side(r.to, r.to_columns)} (${notes.join(", ")})`;
  }
}

/** Field and dataset references from everything an agent reads. */
function referenced(model: SemanticModel): { fields: Set<string>; datasets: Set<string> } {
  const refs = collectIrRefs([
    model.metrics.map((m) => m.ir),
    model.named_filters.map((f) => f.predicate),
    model.datasets.map((d) => d.fields.map((f) => f.ir ?? null)),
    model.calculation_groups.map((g) => g.items.map((i) => i.ir)),
  ]);
  const fields = new Set<string>(refs.fields);
  const datasets = new Set<string>(refs.datasets);
  for (const q of model.verified_queries) for (const d of q.dimensions) fields.add(d);
  for (const r of model.relationships) {
    datasets.add(r.from).add(r.to);
    for (const c of r.from_columns) fields.add(fieldRef(r.from, c));
    for (const c of r.to_columns) fields.add(fieldRef(r.to, c));
  }
  for (const ref of fields) {
    const parsed = parseFieldRef(ref);
    if (parsed) datasets.add(parsed.dataset);
  }
  return { fields, datasets };
}

/** `Source query (compiled by Metabase, h2)` heading plus the fenced query. */
export function nativeQueryBlock(
  view: ModelView,
  q: NativeQuery,
  heading: string,
  level = "##",
): string {
  const who =
    q.origin === "bi_compiled" ? `compiled by ${view.platform}` : `written in ${view.platform}`;
  const details = [who, ...(q.dialect ? [q.dialect] : [])].join(", ");
  const collection = q.collection ? `\nRuns on collection \`${q.collection}\`.\n` : "";
  return `${level} ${heading} (${details})\n${collection}\n${fence(FENCE_LANG[q.language] ?? "", q.text)}`;
}
