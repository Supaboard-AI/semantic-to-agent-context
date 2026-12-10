// Connector cards: the form fields and the setup guide shown beside them, per platform and input
// mode. Plain data; app.js renders it. Facts come from docs/plans/platforms.md §9–11.
//
// Field: { key, label, kind: "url" | "secret" | "text" | "dir" | "file_or_dir" | "choice",
//   credential?, optional?, placeholder?, hint?, normalize?(value), options? }. A "choice" lists
// `options` as [value, label]; the empty value is left out of the config. `credential` fields go to the engine as
// environment variables and are never written to disk.

/** `https://app.powerbi.com/groups/<ws>/datasets/<id>/…` → the Fabric item URL the driver reads. */
function fabricUrl(value) {
  const m =
    /app\.powerbi\.com\/groups\/([0-9a-f-]{36})\/(?:datasets|semanticmodels)\/([0-9a-f-]{36})/i.exec(
      value,
    );
  if (m === null) return value;
  return `https://api.fabric.microsoft.com/v1/workspaces/${m[1]}/semanticModels/${m[2]}`;
}

/**
 * Tableau Server releases and their REST API versions, newest first, from Tableau's "REST API and
 * Resource Versions" table. 2022.2, 2022.4 and 2023.2 were Cloud only. The driver needs 3.6
 * (personal access tokens) and uses nothing newer than 3.21, so the list stops at both ends.
 */
const TABLEAU_VERSIONS = [
  ["", "Detect automatically (recommended)"],
  ["3.21", "Tableau Cloud, or Tableau Server 2023.3 and later (REST API 3.21)"],
  ...[
    ["2023.1", "3.19"],
    ["2022.3", "3.17"],
    ["2022.1", "3.15"],
    ["2021.4", "3.14"],
    ["2021.3", "3.13"],
    ["2021.2", "3.12"],
    ["2021.1", "3.11"],
    ["2020.4", "3.10"],
    ["2020.3", "3.9"],
    ["2020.2", "3.8"],
    ["2020.1", "3.7"],
    ["2019.4", "3.6"],
  ].map(([server, api]) => [api, `Tableau Server ${server} (REST API ${api})`]),
];

export const CONNECTORS = [
  {
    id: "metabase",
    name: "Metabase",
    blurb: "Tables, models, metrics, segments and dashboards from a Metabase instance.",
    modes: {
      api: {
        label: "From the server",
        fields: [
          {
            key: "url",
            label: "Metabase address",
            kind: "url",
            placeholder: "https://yourcompany.metabaseapp.com",
            hint: "The address you open Metabase at, without any page after it.",
          },
          {
            key: "api_key",
            label: "API key",
            kind: "secret",
            credential: true,
            placeholder: "mb_…",
          },
        ],
        docs: `
<h3>What you need</h3>
<ul>
  <li>The web address of your Metabase.</li>
  <li>An <b>API key</b> created by a Metabase admin.</li>
</ul>
<h3>Create the API key</h3>
<ol>
  <li>In Metabase, click the gear icon → <b>Admin settings</b>.</li>
  <li>Open <b>Settings → Authentication → API keys</b> and click <b>Create API key</b>.</li>
  <li>Give it a name such as <i>Supaboard migration</i> and put it in the <b>Administrators</b> group, so it can see every database, question and dashboard. A key in a smaller group works too, but anything that group can't see is left out.</li>
  <li>Copy the key. Metabase shows it only once.</li>
</ol>
<h3>What is read</h3>
<p>Database and table descriptions, models, metrics, segments, measures and glossary (Metabase 0.59+), questions that use a metric, dashboards, and up to 20 sample values for list-type fields. Each saved question is translated into the SQL (or MongoDB query) Metabase would run.</p>
<h3>What is not read</h3>
<p>No query results, users, permissions or alerts. Nothing is changed in Metabase.</p>`,
      },
    },
  },
  {
    id: "power_bi",
    platform: "power-bi",
    name: "Power BI",
    blurb: "Semantic models (tables, measures, relationships, roles) and reports from Power BI.",
    modes: {
      files: {
        label: "From files",
        fields: [
          {
            key: "path",
            label: "Power BI project folder",
            kind: "dir",
            hint: "The folder that holds the <code>.pbip</code> file and a <code>….SemanticModel</code> folder.",
          },
        ],
        docs: `
<h3>What you need</h3>
<p>The report saved as a <b>Power BI project</b> (<code>.pbip</code>) on this computer. A <code>.pbix</code> file can't be read directly.</p>
<h3>Save as a Power BI project</h3>
<ol>
  <li>Open the <code>.pbix</code> in <b>Power BI Desktop</b>.</li>
  <li>If your version lists it, turn on <b>File → Options and settings → Options → Preview features → Store semantic model using TMDL format</b>, then restart Power BI Desktop.</li>
  <li>Choose <b>File → Save as</b> and pick the type <b>Power BI project files (*.pbip)</b>.</li>
  <li>Select the folder you saved into. It holds <code>Name.pbip</code>, <code>Name.SemanticModel</code> and <code>Name.Report</code>.</li>
</ol>
<h3>What is read</h3>
<p>Tables, columns, measures (DAX, translated where possible), relationships, hierarchies, calculation groups, field parameters, roles with their row filters and hidden objects, descriptions, synonyms, Copilot instructions, and the report pages and visuals.</p>
<h3>What is not read</h3>
<p>No data. Role <b>members</b> are never read.</p>`,
      },
      api: {
        label: "From the server",
        fields: [
          {
            key: "url",
            label: "Semantic model address",
            kind: "url",
            placeholder: "https://app.powerbi.com/groups/…/datasets/…",
            hint: "Open the semantic model in the Power BI service and paste the address from the browser.",
            normalize: fabricUrl,
          },
          {
            key: "tenant_id",
            label: "Directory (tenant) ID",
            kind: "text",
            credential: true,
            optional: true,
            group: "sp",
          },
          {
            key: "client_id",
            label: "Application (client) ID",
            kind: "text",
            credential: true,
            optional: true,
            group: "sp",
          },
          {
            key: "client_secret",
            label: "Client secret",
            kind: "secret",
            credential: true,
            optional: true,
            group: "sp",
          },
          {
            key: "token",
            label: "Access token (advanced)",
            kind: "secret",
            credential: true,
            optional: true,
            hint: "Instead of the three fields above. Leave empty if you filled them in.",
          },
        ],
        validate(values) {
          const sp = ["tenant_id", "client_id", "client_secret"].filter((k) => values[k]?.trim());
          if (values.token?.trim()) return null;
          if (sp.length === 3) return null;
          return "Fill in the tenant ID, client ID and client secret (or an access token).";
        },
        docs: `
<h3>What you need</h3>
<ul>
  <li>The address of the semantic model in the Power BI service.</li>
  <li>An <b>app registration</b> (service principal) that is a <b>Contributor</b> on the model's workspace. Power BI only hands out the model's definition to accounts that can edit it.</li>
</ul>
<h3>1. Create the app registration (Azure portal)</h3>
<ol>
  <li>Go to <b>Microsoft Entra ID → App registrations → New registration</b>. Any name, default options.</li>
  <li>On its overview page copy the <b>Directory (tenant) ID</b> and the <b>Application (client) ID</b>.</li>
  <li>Open <b>Certificates &amp; secrets → New client secret</b> and copy its <b>Value</b> (shown once).</li>
</ol>
<h3>2. Let it into Power BI</h3>
<ol>
  <li>A Fabric admin turns on <b>Admin portal → Tenant settings → Service principals can use Fabric APIs</b> (for your app's security group, or the whole organization).</li>
  <li>In the workspace, click <b>Manage access → Add people or groups</b>, add the app, and give it the <b>Contributor</b> role. Use a dedicated app with access to only the workspaces you are migrating.</li>
</ol>
<h3>If it can't get the definition</h3>
<p>It falls back to the admin Scanner API, which gives less detail. That needs the tenant settings <i>Service principals can use read-only admin APIs</i>, <i>Enhance admin APIs responses with detailed metadata</i> and <i>…with DAX and mashup expressions</i>.</p>
<h3>Not read from the server</h3>
<p>Report pages and visuals: to include those, use <b>From files</b> with the Power BI project instead.</p>
<p class="note">This path has not yet been tried against a real Power BI tenant. If it fails, the files route works.</p>`,
      },
    },
  },
  {
    id: "tableau",
    name: "Tableau",
    blurb: "Published data sources, calculations and workbooks from Tableau Cloud or Server.",
    modes: {
      files: {
        label: "From files",
        fields: [
          {
            key: "path",
            label: "Tableau files",
            kind: "file_or_dir",
            hint: "One <code>.tdsx</code>, <code>.twbx</code>, <code>.tds</code> or <code>.twb</code> file, or a folder of them.",
          },
        ],
        docs: `
<h3>What you need</h3>
<p>Your Tableau data sources and workbooks downloaded to this computer.</p>
<h3>Download them</h3>
<ol>
  <li><b>Data sources:</b> in Tableau Cloud or Server, open <b>Explore</b>, find the published data source, click <b>…</b> → <b>Download</b>. You get a <code>.tdsx</code>.</li>
  <li><b>Workbooks:</b> open the workbook → <b>Download → Tableau Workbook</b>. You get a <code>.twbx</code>.</li>
  <li>Put them all in one folder and select that folder here.</li>
</ol>
<h3>What is read</h3>
<p>Tables and joins, fields and descriptions, calculated fields (translated where possible; table calculations are kept as written), parameters, hierarchies, data source filters (including user filters), and dashboards and worksheets.</p>
<h3>What is not read</h3>
<p>The extract data inside the files (<code>.hyper</code>) is never opened. Groups, sets and bins are left out.</p>`,
      },
      api: {
        label: "From the server",
        fields: [
          {
            key: "url",
            label: "Site address",
            kind: "url",
            placeholder: "https://prod-useast-a.online.tableau.com/#/site/yoursite",
            hint: "Open your Tableau site's home page and paste the address from the browser.",
          },
          { key: "pat_name", label: "Token name", kind: "text", credential: true },
          { key: "pat_secret", label: "Token secret", kind: "secret", credential: true },
          {
            key: "api_version",
            label: "Tableau version",
            kind: "choice",
            optional: true,
            options: TABLEAU_VERSIONS,
            hint: "Only needed when the automatic check fails. On Tableau Server, the version is under <b>Help → About Tableau Server</b>.",
          },
        ],
        docs: `
<h3>What you need</h3>
<ul>
  <li>Your Tableau site's address.</li>
  <li>A <b>personal access token</b> from a <b>Site Administrator</b> account. Lower roles get only part of the picture.</li>
</ul>
<h3>Create the token</h3>
<ol>
  <li>In Tableau, click your profile picture → <b>My Account Settings</b>.</li>
  <li>Under <b>Personal Access Tokens</b>, type a name (for example <i>supaboard</i>) and click <b>Create Token</b>.</li>
  <li>Copy the <b>token secret</b>. Tableau shows it only once. If tokens are missing from the page, a site admin has to allow them.</li>
</ol>
<h3>Tableau Server only</h3>
<p>Certifications, descriptions and usage come from the Metadata API, which a server admin must turn on (<code>tsm maintenance metadata-services enable</code>). Without it you still get everything in the files, just not those extras.</p>
<h3>What is read</h3>
<p>Every published data source and workbook on the site, downloaded without extract data, plus certification, descriptions and how many sheets use each calculation.</p>
<p class="note">Signing in with the token ends any other session using it. This path has not yet been tried against a real Tableau site. If it fails, the files route works.</p>`,
      },
    },
  },
];
