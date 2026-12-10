// The whole UI: a source list, connector cards (guide left, form right), and a run view with
// plain-English progress. State lives in memory only; nothing is saved between launches.
import { CONNECTORS } from "./connectors.js";
import { humanize } from "./humanize.js";

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const state = {
  sources: [], // { uid, connector, mode, id, values }
  selected: null,
  run: null, // { status: running|ok|failed|cancelled, lines: [], raw: [], summary }
  error: null,
  update: null, // { version, ready, error? }: a newer release found at launch
};
let nextUid = 1;

const connectorById = (id) => CONNECTORS.find((c) => c.id === id);
const modeOf = (s) => connectorById(s.connector).modes[s.mode];
const selected = () => state.sources.find((s) => s.uid === state.selected);

function esc(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

// ---------- sources ----------

function addSource(connectorId) {
  const connector = connectorById(connectorId);
  let id = connector.id;
  for (let n = 2; state.sources.some((s) => s.id === id); n++) id = `${connector.id}_${n}`;
  const mode = connector.modes.files ? "files" : "api";
  const source = { uid: nextUid++, connector: connector.id, mode, id, values: {} };
  state.sources.push(source);
  state.selected = source.uid;
  state.error = null;
  render();
}

function removeSource(uid) {
  state.sources = state.sources.filter((s) => s.uid !== uid);
  state.selected = state.sources.at(-1)?.uid ?? null;
  render();
}

/** The output ID rule from core (`isSlug`): lowercase letters and digits, single underscores. */
function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** The first problem with a source, or null. */
function problem(source) {
  const mode = modeOf(source);
  const name = sourceName(source);
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(source.id)) return `${name}: the output name is empty.`;
  if (state.sources.filter((s) => s.id === source.id).length > 1)
    return `${name}: two sources have the output name "${source.id}".`;
  for (const f of mode.fields) {
    if (!f.optional && !source.values[f.key]?.trim()) return `${name}: fill in "${f.label}".`;
  }
  const custom = mode.validate?.(source.values);
  return custom ? `${name}: ${custom}` : null;
}

function sourceName(source) {
  return `${connectorById(source.connector).name} (${source.id || "unnamed"})`;
}

/** The job `run_build` takes: config fields plus credential values (sent as env vars). */
function job() {
  return {
    sources: state.sources.map((s) => {
      const connector = connectorById(s.connector);
      const out = { id: s.id, platform: connector.platform ?? connector.id, credentials: {} };
      for (const f of modeOf(s).fields) {
        const raw = s.values[f.key]?.trim() ?? "";
        const value = f.normalize ? f.normalize(raw) : raw;
        if (f.credential) out.credentials[f.key] = value;
        else if (value) out[f.key] = value;
      }
      return out;
    }),
  };
}

// ---------- run ----------

async function execute() {
  const first = state.sources.map(problem).find(Boolean);
  if (state.sources.length === 0) state.error = "Add at least one source first.";
  else if (first) state.error = first;
  else state.error = null;
  if (state.error) return render();

  state.run = { status: "running", lines: [], raw: [], summary: { sources: [], gaps: 0 } };
  render();
  try {
    const code = await invoke("run_build", { job: job() });
    if (state.run.status === "running") state.run.status = code === 0 ? "ok" : "failed";
  } catch (error) {
    state.run.status = "failed";
    addLine({ kind: "error", text: `The engine couldn't start: ${error}` }, String(error));
  }
  render();
}

function addLine(line, raw) {
  state.run.raw.push(raw);
  if (line) state.run.lines.push(line);
}

async function saveZip() {
  const date = new Date().toISOString().slice(0, 10);
  const dest = await invoke("plugin:dialog|save", {
    options: {
      defaultPath: `context-${date}.zip`,
      filters: [{ name: "Zip archive", extensions: ["zip"] }],
    },
  });
  if (!dest) return;
  try {
    await invoke("save_zip", { dest });
    state.run.saved = dest;
  } catch (error) {
    state.run.saved = null;
    alert(`Couldn't save the file: ${error}`);
  }
  render();
}

// ---------- plain-English logs ----------

/** What humanize() needs from the form: field labels and source names. */
const logContext = () => ({
  summary: state.run.summary,
  label(sourceId, key) {
    const source = state.sources.find((s) => s.id === sourceId);
    return (source && modeOf(source).fields.find((f) => f.key === key)?.label) ?? key;
  },
  source(index) {
    const s = state.sources[index];
    return s && { id: s.id, name: sourceName(s) };
  },
});

// ---------- rendering ----------

/** The tool's logo (`logos/<connector id>.svg`, from gilbarbara/logos, CC0). */
const logo = (id, big = false) =>
  `<img class="logo${big ? " big" : ""}" src="logos/${id}.svg" alt="" />`;

function render() {
  renderRail();
  const main = document.getElementById("main");
  if (state.run) main.innerHTML = runView();
  else if (selected()) main.innerHTML = cardView(selected());
  else main.innerHTML = pickerView();
  bindMain();
}

function renderRail() {
  const busy = state.run?.status === "running";
  const rail = document.getElementById("rail");
  rail.innerHTML = `
    <div class="brand">Semantic&nbsp;→&nbsp;Agent&nbsp;Context</div>
    <div class="rail-section">Sources</div>
    <ul class="sources">
      ${state.sources
        .map(
          (
            s,
          ) => `<li><button class="source ${s.uid === state.selected && !state.run ? "active" : ""}" data-uid="${s.uid}" ${busy ? "disabled" : ""}>
            ${logo(s.connector)}
            <span><b>${esc(connectorById(s.connector).name)}</b><small>${esc(s.id)} · ${esc(modeOf(s).label.toLowerCase())}</small></span>
            ${problem(s) ? '<span class="dot" title="Needs more information"></span>' : ""}
          </button></li>`,
        )
        .join("")}
    </ul>
    <button class="add" data-action="picker" ${busy ? "disabled" : ""}>+ Add a source</button>
    <div class="spacer"></div>
    ${updateNote(busy)}
    ${state.error ? `<p class="rail-error">${esc(state.error)}</p>` : ""}
    <button class="primary" data-action="execute" ${busy ? "disabled" : ""}>${busy ? "Running…" : "Execute"}</button>
    <p class="privacy">Credentials stay in memory on this computer and are sent only to your own BI server.</p>`;
  rail.querySelectorAll("[data-uid]").forEach((b) => {
    b.onclick = () => {
      state.selected = +b.dataset.uid;
      state.run = state.run?.status === "running" ? state.run : null;
      render();
    };
  });
  rail.querySelector('[data-action="picker"]').onclick = () => {
    state.selected = null;
    state.run = null;
    render();
  };
  rail.querySelector('[data-action="execute"]').onclick = execute;
  const restart = rail.querySelector('[data-action="restart"]');
  if (restart)
    restart.onclick = () =>
      invoke("restart").catch((e) => {
        state.update = { ...state.update, error: String(e) };
        renderRail();
      });
}

function updateNote(busy) {
  const u = state.update;
  if (!u) return "";
  if (u.error)
    return `<p class="update">Version ${esc(u.version)} couldn't be installed: ${esc(u.error)}. The app will try again next time it opens.</p>`;
  if (!u.ready) return `<p class="update">Downloading version ${esc(u.version)}…</p>`;
  return `<p class="update">Version ${esc(u.version)} is ready.
    <button data-action="restart" ${busy ? "disabled" : ""}>Restart to use it</button></p>`;
}

function pickerView() {
  return `
    <div class="picker">
      <h1>${state.sources.length ? "Add another source" : "Where does your BI live?"}</h1>
      <p class="lead">Pick a tool. You can add several and read them all in one run.</p>
      <div class="tiles">
        ${CONNECTORS.map(
          (c) => `<button class="tile" data-add="${c.id}">
            ${logo(c.id, true)}
            <b>${esc(c.name)}</b><small>${esc(c.blurb)}</small></button>`,
        ).join("")}
      </div>
    </div>`;
}

function cardView(source) {
  const connector = connectorById(source.connector);
  const mode = modeOf(source);
  const modes = Object.entries(connector.modes);
  return `
    <div class="card">
      <section class="docs">
        <div class="docs-head">${logo(connector.id, true)}
          <div><h1>${esc(connector.name)}</h1><p>Setup guide</p></div></div>
        ${mode.docs}
      </section>
      <section class="form">
        <h2>Connection details</h2>
        ${
          modes.length > 1
            ? `<div class="segmented">${modes
                .map(
                  ([key, m]) =>
                    `<button data-mode="${key}" class="${key === source.mode ? "on" : ""}">${esc(m.label)}</button>`,
                )
                .join("")}</div>`
            : ""
        }
        <label class="field"><span>Output name</span>
          <input data-id value="${esc(source.id)}" spellcheck="false"/>
          <small>Names this source in the output. Lowercase letters, digits and underscores.</small></label>
        ${mode.fields.map((f) => fieldHtml(f, source)).join("")}
        <div class="form-foot">
          <button class="link danger" data-remove>Remove this source</button>
        </div>
      </section>
    </div>`;
}

function fieldHtml(f, source) {
  const value = esc(source.values[f.key] ?? "");
  const optional = f.optional && !f.group ? " <em>optional</em>" : "";
  const groupStart =
    f.group === "sp" && f.key === "tenant_id"
      ? '<p class="group-title">Service principal (recommended)</p>'
      : "";
  const hint = f.hint ? `<small>${f.hint}</small>` : "";
  if (f.kind === "dir" || f.kind === "file_or_dir") {
    return `${groupStart}<div class="field"><span>${esc(f.label)}${optional}</span>
      <div class="pick"><input data-field="${f.key}" value="${value}" placeholder="No folder selected" spellcheck="false"/>
        <button data-browse="${f.key}" data-dir="1">Choose folder…</button>
        ${f.kind === "file_or_dir" ? `<button data-browse="${f.key}">Choose file…</button>` : ""}</div>${hint}</div>`;
  }
  if (f.kind === "choice") {
    const options = f.options
      .map(
        ([v, label]) =>
          `<option value="${esc(v)}"${v === (source.values[f.key] ?? "") ? " selected" : ""}>${esc(label)}</option>`,
      )
      .join("");
    return `<label class="field"><span>${esc(f.label)}</span>
      <select data-field="${f.key}">${options}</select>${hint}</label>`;
  }
  const type = f.kind === "secret" ? "password" : f.kind === "url" ? "url" : "text";
  return `${groupStart}<label class="field"><span>${esc(f.label)}${optional}</span>
    <input type="${type}" data-field="${f.key}" value="${value}" placeholder="${esc(f.placeholder ?? "")}" spellcheck="false" autocomplete="off"/>${hint}</label>`;
}

const ICON = { ok: "✓", warn: "!", error: "✕", step: "›", info: "·", detail: "" };
const logItems = (run) =>
  run.lines
    .map((l) => `<li class="${l.kind}"><i>${ICON[l.kind]}</i><span>${esc(l.text)}</span></li>`)
    .join("");

function runView() {
  const run = state.run;
  const s = run.summary;
  const tables = s.sources.reduce((n, x) => n + x.tables, 0);
  const metrics = s.sources.reduce((n, x) => n + x.metrics, 0);
  const head = {
    running: ["Working…", "This usually takes under a minute; big sites can take longer."],
    ok:
      tables > 0
        ? ["Your context is ready", "Save the context folder as a .zip."]
        : [
            "Nothing was found",
            "The run finished, but no tables were read. The warnings below say why.",
          ],
    failed: [
      "That didn't work",
      "Fix what's described below and run again. Everything you typed is kept.",
    ],
    cancelled: ["Stopped", "The run was cancelled."],
  }[run.status];
  return `
    <div class="run">
      <div class="run-head ${run.status === "ok" && tables === 0 ? "empty" : run.status}">
        ${run.status === "running" ? '<span class="spinner"></span>' : ""}
        <div><h1>${head[0]}</h1><p>${head[1]}</p></div>
      </div>
      ${
        run.status === "ok"
          ? `<div class="summary">
              <div><b>${s.sources.length}</b><small>${s.sources.length === 1 ? "source" : "sources"}</small></div>
              <div><b>${tables}</b><small>tables</small></div>
              <div><b>${metrics}</b><small>metrics</small></div>
              <div><b>${s.gaps}</b><small>not fully translated</small></div>
            </div>
            <div class="actions"><button class="primary" data-save>Save .zip…</button>
              ${run.saved ? `<span class="saved">Saved to ${esc(run.saved)}</span>` : ""}</div>`
          : ""
      }
      <ol class="log">${logItems(run)}</ol>
      <details><summary>Technical details</summary><pre>${esc(run.raw.join("\n"))}</pre></details>
      <div class="actions">
        ${run.status === "running" ? "<button data-cancel>Cancel</button>" : "<button data-back>Back to settings</button>"}
      </div>
    </div>`;
}

function bindMain() {
  const main = document.getElementById("main");
  main.querySelectorAll("[data-add]").forEach((b) => {
    b.onclick = () => addSource(b.dataset.add);
  });
  const source = selected();
  main.querySelectorAll("[data-mode]").forEach((b) => {
    b.onclick = () => {
      source.mode = b.dataset.mode;
      render();
    };
  });
  const id = main.querySelector("[data-id]");
  if (id)
    id.oninput = () => {
      source.id = slug(id.value);
      renderRail();
    };
  if (id) id.onblur = () => (id.value = source.id);
  main.querySelectorAll("[data-field]").forEach((input) => {
    input.oninput = () => {
      source.values[input.dataset.field] = input.value;
      renderRail();
    };
  });
  main.querySelectorAll("[data-browse]").forEach((b) => {
    b.onclick = async () => {
      const path = await invoke("plugin:dialog|open", {
        options: {
          directory: Boolean(b.dataset.dir),
          multiple: false,
          ...(b.dataset.dir
            ? {}
            : { filters: [{ name: "Tableau", extensions: ["tdsx", "twbx", "tds", "twb"] }] }),
        },
      });
      if (!path) return;
      source.values[b.dataset.browse] = path;
      render();
    };
  });
  const remove = main.querySelector("[data-remove]");
  if (remove) remove.onclick = () => removeSource(source.uid);
  const save = main.querySelector("[data-save]");
  if (save) save.onclick = saveZip;
  const cancel = main.querySelector("[data-cancel]");
  if (cancel)
    cancel.onclick = async () => {
      state.run.status = "cancelled";
      await invoke("cancel_build");
      render();
    };
  const back = main.querySelector("[data-back]");
  if (back)
    back.onclick = () => {
      state.run = null;
      render();
    };
}

await listen("build-log", (event) => {
  if (!state.run) return;
  const raw = event.payload;
  addLine(humanize(raw, logContext()), raw);
  if (state.run.status !== "running") return;
  // Only the log changes: re-rendering the view would swap the Cancel button under the pointer
  // and close an opened "Technical details".
  const main = document.getElementById("main");
  main.querySelector(".log").innerHTML = logItems(state.run);
  main.querySelector("details pre").textContent = state.run.raw.join("\n");
});

await listen("update", (event) => {
  state.update = event.payload;
  renderRail();
});
state.update = await invoke("update_status");

render();
