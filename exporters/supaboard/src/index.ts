// Supaboard exporter (docs/plans/supaboard.md): the whole context as one markdown file,
// `supaboard-context.md`, handed to Supaboard as is (a folder of files when one is too big), and
// one dashboard prompt per BI report (docs/plans/dashboard-prompt-spec.md).
export {
  buildFor,
  DASHBOARD_PROMPT_SPEC,
  dashboardPromptPath,
  GRID_COLUMNS,
  renderDashboardPrompts,
  toGrid,
} from "./dashboards.ts";
export { knownGaps } from "./gaps.ts";
export { fits, ingestChunks, type Limits, SUPABOARD_LIMITS } from "./limits.ts";
export {
  MARKDOWN_DIR,
  MARKDOWN_FILE,
  type MarkdownOptions,
  renderMarkdown,
  unlink,
} from "./markdown.ts";
export { securityReport } from "./security.ts";
