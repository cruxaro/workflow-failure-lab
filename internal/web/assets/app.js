"use strict";

const root = document.querySelector("#workspace");
const notice = document.querySelector("#announcement");
const stash = document.querySelector("#import-file");
const traceIcon = "/trace.svg";
const limits = { scenario: 65536, steps: 24, profiles: 12, faults: 40 };
const state = { token: "", route: "", generation: 0, draft: null, busy: false };
const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const icons = {
  scenarios: "M2.5 4h11M2.5 8h11M2.5 12h7",
  runs: "M2 8h3l2-4 3 8 2-4h2",
  compare: "M5 2v12M11 2v12M2 6h6m0 4h6",
  add: "M3 8h10M8 3v10",
  import: "M8 2v8m-3-3 3 3 3-3M3 11v3h10v-3",
  play: "m5 3 7 5-7 5z",
  back: "M13 8H3m4-4L3 8l4 4",
};

function node(tag, attrs, ...children) {
  const value = document.createElement(tag);
  for (const [key, item] of Object.entries(attrs ?? {})) {
    if (item === null || item === undefined || item === false) continue;
    if (key.startsWith("on")) value.addEventListener(key.slice(2), item);
    else value.setAttribute(key, item === true ? "" : item);
  }
  const append = (item) => {
    if (Array.isArray(item)) item.forEach(append);
    else if (item instanceof Node) value.append(item);
    else if (item !== null && item !== undefined && item !== false) value.append(String(item));
  };
  children.forEach(append);
  return value;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", icons[name]);
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.45");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("fill", "none");
  svg.append(path);
  return svg;
}

const text = (value, cls = "") => node("span", { class: cls }, value);
const actions = (...children) => node("div", { class: "actions" }, children);
const stack = (...children) => node("div", { class: "stack" }, children);
const code = (value) => node("code", {}, value);
const pretty = (value) => JSON.stringify(value, null, 2);
const decode = (value) => JSON.parse(value, (_key, entry, origin) => {
  // Engine payloads can contain exact integers and decimals beyond binary64.
  if (typeof entry === "number" && origin?.source && JSON.rawJSON && String(entry) !== origin.source) {
    return JSON.rawJSON(origin.source);
  }
  return entry;
});
const prettyBlock = (value) => node("pre", {}, pretty(value) ?? "—");
const date = (value) => value ? node("time", { datetime: value }, dateFormat.format(new Date(value))) : "—";
const timeMS = (value) => `${integer.format(value)} ms`;
const short = (id) => id.slice(0, 8);
const routeRun = (id) => `#runs/${id}`;
const runLink = (id, label) => node("a", { href: routeRun(id), title: id }, label ?? code(short(id)));
const button = (label, onclick, style = "", symbol = "", attrs = {}) =>
  node("button", { class: `button ${style}`, type: "button", onclick, ...attrs }, symbol && icon(symbol), label);
const linkButton = (label, href, style = "", symbol = "", attrs = {}) =>
  node("a", { class: `button ${style}`, href, ...attrs }, symbol && icon(symbol), label);
const issue = (message, success = false) => node("p", { class: `alert ${success ? "success" : "error"}`, role: success ? "status" : "alert" }, message);
const muted = (value) => node("p", { class: "muted" }, value);
const sources = { engine: "Engine event", simulator: "Simulator observation", target: "Committed target evidence" };
const outcomes = { succeeded: "Succeeded", failed: "Failed", running: "Running", incomplete: "Incomplete" };
const verdicts = { passed: "Passed", violated: "Violated", inconclusive: "Inconclusive" };
const properties = {
  "at-most-one-commit": "At most one commit", "ack-has-receipt": "Acknowledgment has a receipt",
  "must-complete": "Run must complete",
};
const markers = { passed: "✓", violated: "×", inconclusive: "?", succeeded: "✓", failed: "×", running: "◷", incomplete: "!", engine: "○", simulator: "◇", target: "■" };
const badge = (kind, label = outcomes[kind] ?? sources[kind]) =>
  node("span", { class: `pill ${kind}` }, node("span", { "aria-hidden": "true" }, markers[kind]), label);
const tableCell = (value, cls = "") => node("td", { class: cls }, value);
const tableRow = (...cells) => node("tr", {}, cells);
const eventNames = {
  run_started: "Run started", attempt_started: "Attempt started", retry_scheduled: "Retry scheduled",
  acknowledged: "Acknowledged", run_succeeded: "Run succeeded", run_failed: "Run failed",
  run_incomplete: "Run incomplete", retry_exhausted: "Retries exhausted", lease_timeout: "Lease timeout",
  work_aborted: "Work canceled", attempt_aborted: "Attempt aborted", stale_completion: "Stale completion",
  action_returned: "Action returned", action_rejected: "Action rejected", receipt_reused: "Receipt reused",
  completion_delayed: "Completion delayed", worker_crash: "Worker crash", response_lost: "Response lost",
  duplicate_delivered: "Duplicate delivered", failure_before_action: "Failure before action",
  worker_queued: "Waiting for worker", target_commit: "Receipt committed",
};
const actionNames = { append: "Append JSON record", increment: "Increment counter", assert: "Assert target value" };
const policyNames = { "non-idempotent": "Non-idempotent", idempotent: "Idempotent" };
const faults = {
  before_action: ["Fail before action", "before_action"],
  crash_after_commit: ["Crash after target commit", "after_commit"],
  lost_response: ["Lose response after commit", "before_ack"],
  duplicate_delivery: ["Duplicate delivery", "dispatch"],
  late_completion: ["Complete after timeout", "before_action"],
};
const boundaries = {
  before_action: "Before action", after_commit: "After target commit",
  before_ack: "Before acknowledgment", dispatch: "At dispatch",
};

function pairs(values) { return Object.entries(values).map(([value, label]) => [value, label]); }

function select(value, options, onChange) {
  const el = node("select", { onchange: (e) => onChange(e.target.value) },
    options.map(([key, label]) => node("option", { value: key }, label)));
  el.value = value;
  return el;
}

function announce(message) {
  notice.textContent = message;
}

function heading(title, description, controls) {
  return node("div", { class: "page-head" },
    node("div", { class: "page-title" }, node("h1", { tabindex: "-1" }, title), description && muted(description)),
    controls);
}

function panel(title, content, aside) {
  return node("section", { class: "panel" },
    node("div", { class: "panel-title" }, node("h2", {}, title), aside),
    content);
}

function table(headers, body, cls = "", label = "") {
  return node("div", { class: `scroll-table ${cls}`, tabindex: "0", role: "region", "aria-label": label || headers.join(", ") },
    node("table", { "aria-label": label || null }, node("thead", {}, tableRow(headers.map((value) => node("th", { scope: "col" }, value)))), body));
}

function describe(rows) {
  return node("dl", { class: "data-list" }, rows.map(([label, value]) =>
    node("div", {}, node("dt", {}, label), node("dd", {}, value))));
}

function empty(title, description, controls, emblem = false) {
  return node("section", { class: "panel empty" }, node("div", { class: "empty-inner" },
    emblem && node("img", { src: traceIcon, width: "54", height: "54", alt: "" }),
    node("h2", {}, title), muted(description), controls));
}

function replace(container, ...children) {
  container.replaceChildren(...children.filter((child) => child != null && child !== false));
}

function paint(...children) {
  replace(root, ...children);
}

function focusHeading() {
  root.querySelector("h1")?.focus({ preventScroll: true });
}

function setNav(section, crumb) {
  document.querySelector("#crumb").textContent = crumb;
  document.querySelector("#navigation").replaceChildren(
    ...[["scenarios", "Scenarios"], ["runs", "Runs"], ["compare", "Compare"]].map(([key, name]) =>
      node("a", {
        class: "nav-link", href: `#${key}`, "aria-current": section === key ? "page" : null,
        onclick: (e) => { e.preventDefault(); go(key); },
      }, icon(key), name)));
}

async function api(path, data) {
  const options = { cache: "no-store" };
  if (data !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json", "X-WFLab-Token": state.token };
    options.body = JSON.stringify(data);
  }
  const response = await fetch(`/api${path}`, options);
  const raw = await response.text();
  let value;
  try { value = decode(raw); }
  catch { throw new Error(`Workspace request returned HTTP ${response.status}.`); }
  if (!response.ok) {
    const error = new Error(value.error ?? "Workspace request failed.");
    error.fields = value.fields ?? [];
    throw error;
  }
  return value;
}

function go(route) {
  if (location.hash === `#${route}`) void render(true);
  else location.hash = route;
}

function download(name, value) {
  const url = URL.createObjectURL(new Blob([pretty(value) + "\n"], { type: "application/json" }));
  const anchor = node("a", { href: url, download: name });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function scenarioFile(scenario) {
  const slug = scenario.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scenario";
  download(`${slug}.json`, scenario);
}

async function render(focus = false) {
  const hash = location.hash.slice(1);
  // In-page skip navigation can focus the workspace without replacing its view.
  if (hash === "workspace") {
    history.replaceState(null, "", state.route ? `#${state.route}` : location.pathname);
    root.focus();
    return;
  }
  const route = hash || "scenarios";
  const generation = ++state.generation;
  state.route = route;
  state.draft = null;
  state.busy = false;
  const [section, id] = route.split("/");
  if (section === "runs") setNav("runs", id ? "Run detail" : "Runs");
  else if (section === "compare" || section.startsWith("compare?")) setNav("compare", "Compare");
  else setNav("scenarios", "Scenarios");
  root.setAttribute("aria-busy", "true");
  const current = () => generation === state.generation;
  try {
    if (section === "runs" && id) {
      const run = await api(`/runs/${encodeURIComponent(id)}`);
      if (current()) renderRun(run);
    } else if (route === "runs") {
      const runs = await api("/runs");
      if (current()) renderRuns(runs);
    } else if (section === "compare" || section.startsWith("compare?")) {
      const runs = await api("/runs");
      const choices = new URLSearchParams(route.split("?")[1]);
      if (current()) renderCompare(runs, choices.get("left"), choices.get("right"), current);
    } else if (section === "scenarios" && id) {
      const saved = await api(`/scenarios/${encodeURIComponent(id)}`);
      if (current()) edit(saved.scenario, saved);
    } else {
      const scenarios = await api("/scenarios");
      if (current()) renderScenarios(scenarios);
    }
    if (current() && focus) focusHeading();
  } catch (e) {
    if (current()) paint(heading("Workspace unavailable"), issue(e.message), button("Try again", () => render(true)));
  } finally {
    if (current()) root.setAttribute("aria-busy", "false");
  }
}

function renderScenarios(items) {
  const newScenario = () => edit({ version: 1, name: "", workers: 2, input: {}, steps: [], profiles: [], activeProfile: "" });
  const controls = () => actions(button("New scenario", newScenario, "primary", "add"),
    button("Import JSON", () => stash.click(), "", "import"));
  const start = button("Open reservation example", async () => {
    try { edit(await api("/example")); }
    catch (e) { root.prepend(issue(e.message)); }
  }, "quiet");
  const columns = ["Scenario", "Steps", "Updated", "Actions"];
  const rows = items.map((item) => tableRow(
    tableCell(node("a", { href: `#scenarios/${item.id}` }, item.scenario.name), "wrap"),
    tableCell(code(item.scenario.steps.length)),
    tableCell(date(item.updated), "nowrap"),
    tableCell(actions(
      button("Run", () => runSaved(item), "small", "play", { "aria-label": `Run ${item.scenario.name}` }),
      button("Duplicate", () => edit({ ...item.scenario, name: `${item.scenario.name.slice(0, 85)} copy` }), "small",
        "", { "aria-label": `Duplicate ${item.scenario.name}` }),
      button("Export JSON", () => scenarioFile(item.scenario), "small quiet", "", { "aria-label": `Export ${item.scenario.name} JSON` })))));
  paint(
    heading("Scenarios", "Build and save workflows with their inputs, retry rules, and faults.", items.length ? controls() : null),
    items.length ? panel("Saved scenarios", table(columns, node("tbody", {}, rows), "", "Saved scenarios"), text(`${items.length} saved`, "muted"))
      : empty("No scenarios yet", "Start with a blank workflow or import a scenario file.", controls(), true),
    node("div", { class: "example" },
      node("div", {}, node("h3", {}, "Example"), muted("Retry a stock reservation after a worker crash.")), start));
}

stash.addEventListener("change", async () => {
  const file = stash.files?.[0];
  stash.value = "";
  if (!file) return;
  try {
    if (file.size > limits.scenario) throw new Error("Scenario JSON must fit in 64 KiB.");
    const scenario = decode(await file.text());
    if (!scenario || Array.isArray(scenario) || typeof scenario !== "object") throw new Error("Scenario JSON must be an object.");
    edit(scenario);
  } catch (e) {
    root.prepend(issue(`Could not import JSON. ${e.message}`));
  }
});

function defaultStep(id) {
  return { id, action: "append", target: "", value: {}, operationKey: "", policy: "idempotent",
    durationMs: 25, timeoutMs: 100, retryLimit: 1, backoffMs: 20 };
}

function edit(scenario, saved = null, fromRun = null) {
  setNav("scenarios", fromRun ? "Edit pinned scenario" : saved ? "Edit scenario" : "New scenario");
  const draft = {
    scenario: decode(JSON.stringify(scenario)), saved, fromRun,
    errors: new Map(), alert: "", savedMessage: "",
  };
  const s = draft.scenario;
  if (!Array.isArray(s.steps) || s.steps.some((step) => !step || Array.isArray(step) || typeof step !== "object")) {
    draft.errors.set("steps", "Supply an array of step objects.");
    s.steps = [];
  }
  if (s.profiles == null) s.profiles = [];
  if (!Array.isArray(s.profiles) || s.profiles.some((profile) => !profile || Array.isArray(profile) || typeof profile !== "object")) {
    draft.errors.set("profiles", "Supply an array of fault profile objects.");
    s.profiles = [];
  }
  for (const [i, profile] of s.profiles.entries()) {
    if (!Array.isArray(profile.faults) || profile.faults.some((fault) => !fault || Array.isArray(fault) || typeof fault !== "object")) {
      draft.errors.set(`profiles.${i}.faults`, "Supply an array of fault objects.");
      profile.faults = [];
    }
  }
  draft.inputText = pretty(s.input) ?? "";
  draft.values = s.steps.map((step) => pretty(step.value) ?? "");
  state.draft = draft;
  drawEditor(draft);
  focusHeading();
}

function field(draft, path, label, input, hint = "", extra = "") {
  const id = `field-${path.replaceAll(".", "-")}`;
  const error = draft.errors.get(path);
  input.id = id;
  if (hint || error) input.setAttribute("aria-describedby", `${hint ? id+"-hint" : ""} ${error ? id+"-error" : ""}`.trim());
  if (error) input.setAttribute("aria-invalid", "true");
  return node("div", { class: `field ${extra}` },
    node("label", { for: id }, label), input,
    hint && node("p", { class: "hint", id: id+"-hint" }, hint),
    fieldMessage(draft, path, id+"-error"));
}

function fieldMessage(draft, path, id) {
  const value = draft.errors.get(path);
  return value && node("p", { class: "field-error", id }, value);
}

function input(value, update, attrs = {}) {
  return node("input", { type: "text", value: value ?? "", oninput: (e) => update(e.target.value), ...attrs });
}

function numberInput(value, update, min, max) {
  return input(value, (entry) => update(entry === "" ? null : Number(entry)), { type: "number", min, max, step: "1", class: "code" });
}

function textarea(value, update, rows) {
  return node("textarea", { class: "code", spellcheck: "false", rows, oninput: (e) => update(e.target.value) }, value);
}

function editorStatus(draft) {
  return node("div", { id: "editor-status" },
    draft.alert ? issue(draft.alert) : draft.savedMessage ? issue(draft.savedMessage, true) : null,
    fieldMessage(draft, "scenario"), fieldMessage(draft, "version"));
}

function drawEditor(draft) {
  const s = draft.scenario;
  const addStep = () => {
    let n = 1;
    while (s.steps.some(({ id }) => id === `step-${n}`)) n++;
    s.steps.push(defaultStep(`step-${n}`));
    draft.values.push("{}");
    drawEditor(draft);
    document.getElementById(`field-steps-${s.steps.length-1}-id`)?.focus();
  };
  const addProfile = () => {
    let n = 1;
    while (s.profiles.some(({ name }) => name === `Fault profile ${n}`)) n++;
    const name = `Fault profile ${n}`;
    s.profiles.push({ name, faults: [] });
    if (!s.activeProfile) s.activeProfile = name;
    drawEditor(draft);
    document.getElementById(`field-profiles-${s.profiles.length-1}-name`)?.focus();
  };
  const name = field(draft, "name", "Scenario name", input(s.name, (v) => { s.name = v; }, { maxlength: 100, placeholder: "e.g. Inventory adjustment" }));
  const worker = field(draft, "workers", "Worker slots", numberInput(s.workers, (v) => { s.workers = v; }, 1, 8),
    "A late attempt can hold a slot after timeout.");
  const workflow = stack(
    node("section", { class: "panel pad stack" }, node("h2", {}, "Scenario settings"),
      node("div", { class: "form-grid" }, name, worker),
      field(draft, "input", "Input JSON", textarea(draft.inputText, (v) => { draft.inputText = v; }, 4),
        "Use an object. Reference a value with " + '{"$ref":"/input/key"}' + ".")),
    node("div", { class: "editor-section" }, node("h2", {}, "Ordered steps"),
      button("Add step", addStep, "small", "add", { disabled: s.steps.length >= limits.steps })),
    fieldMessage(draft, "steps"),
    s.steps.length ? s.steps.map((step, i) => stepForm(draft, step, i))
      : node("div", { class: "panel pad" }, muted("Add a step to define what the workflow does.")));
  const profiles = s.profiles.map((profile, i) => profileForm(draft, profile, i));
  const controls = () => actions(
    button("Save scenario", () => saveDraft(draft, false), "primary", "", { disabled: state.busy }),
    button(draft.fromRun ? "Save copy & run" : "Save & run", () => saveDraft(draft, true), "", "play", { disabled: state.busy }),
    draft.saved && button("Export saved JSON", () => scenarioFile(draft.saved.scenario), "quiet", "", { disabled: state.busy }));
  const back = draft.fromRun ? `runs/${draft.fromRun.id}` : "scenarios";
  paint(heading(draft.fromRun ? "Edit pinned scenario" : draft.saved ? "Edit scenario" : "New scenario",
    draft.fromRun ? `Based on run ${short(draft.fromRun.id)}. Save a copy to run the revised policy.` : "Set the input, step order, and active fault profile.",
    actions(button(draft.fromRun ? "Back to run" : "All scenarios", () => go(back), "quiet", "back"), controls())),
  editorStatus(draft),
  node("div", { class: "editor" }, workflow,
    node("aside", { class: "panel pad stack", "aria-label": "Fault profiles" },
      node("div", { class: "editor-section" }, node("h2", {}, "Fault profiles"),
        button("Add profile", addProfile, "small", "add", { disabled: s.profiles.length >= limits.profiles })),
      field(draft, "activeProfile", "Active profile",
        select(s.activeProfile ?? "", [["", "No faults"], ...s.profiles.map((profile, i) =>
          [profile.name ?? "", profile.name || `Unnamed profile ${i+1}`])],
        (v) => { s.activeProfile = v; })),
      fieldMessage(draft, "profiles"), profiles,
      profiles.length ? null : muted("Add a profile to inject failures on specific attempts."))),
  node("div", { class: "editor-footer" }, controls()));
}

function numberField(draft, path, label, model, key, min, max) {
  return field(draft, `${path}.${key}`, label, numberInput(model[key], (v) => { model[key] = v; }, min, max));
}

function stepForm(draft, step, i) {
  const s = draft.scenario;
  const p = `steps.${i}`;
  const move = (offset) => {
    const index = i + offset;
    [s.steps[i], s.steps[index]] = [s.steps[index], s.steps[i]];
    [draft.values[i], draft.values[index]] = [draft.values[index], draft.values[i]];
    draft.errors.clear();
    drawEditor(draft);
    const moved = document.querySelector(`[data-reorder="${index}-${offset}"]`);
    (moved?.disabled ? document.getElementById(`field-steps-${index}-id`) : moved)?.focus();
    announce(`Moved ${step.id} to position ${index+1}.`);
  };
  const label = node("h3", {}, text(String(i+1).padStart(2, "0"), "step-no"), text(step.id || "Unnamed step"));
  const erase = () => {
    s.steps.splice(i, 1);
    draft.values.splice(i, 1);
    draft.errors.clear();
    draft.alert = "";
    drawEditor(draft);
    announce(`Removed ${step.id}.`);
  };
  const head = node("div", { class: "panel-title step-head" }, label, actions(
    button("↑", () => move(-1), "small quiet", "", { "aria-label": `Move step ${i+1} up`, "data-reorder": `${i}--1`, disabled: i === 0 }),
    button("↓", () => move(1), "small quiet", "", { "aria-label": `Move step ${i+1} down`, "data-reorder": `${i}-1`, disabled: i === s.steps.length-1 }),
    button("Remove", erase, "small quiet", "", { "aria-label": `Remove step ${i+1}` })));
  return node("section", { class: "panel" }, head, node("div", { class: "step-fields stack" },
    node("div", { class: "form-grid" },
      field(draft, `${p}.id`, "Step ID", input(step.id, (v) => {
        const previous = step.id;
        step.id = v;
        label.lastChild.textContent = v || "Unnamed step";
        for (const profile of s.profiles) {
          for (const fault of profile.faults) {
            if (fault.step === previous) fault.step = v;
          }
        }
        for (const option of root.querySelectorAll("[data-step-index]")) {
          if (Number(option.dataset.stepIndex) === i) {
            option.value = v;
            option.textContent = v || "Unnamed step";
          }
        }
      }, { class: "code", maxlength: 40 })),
      field(draft, `${p}.action`, "Action", select(step.action, pairs(actionNames), (v) => {
        step.action = v;
        drawEditor(draft);
        document.getElementById(`field-steps-${i}-action`)?.focus();
      })),
      field(draft, `${p}.target`, "Target name", input(step.target, (v) => { step.target = v; },
        { class: "code", maxlength: 40, placeholder: "e.g. stock" })),
      field(draft, `${p}.policy`, "Target policy", select(step.policy, pairs(policyNames), (v) => { step.policy = v; }),
        step.action === "assert" ? "Assertions read target state." : ""),
      field(draft, `${p}.operationKey`, "Operation key", input(step.operationKey, (v) => { step.operationKey = v; },
        { class: "code", maxlength: 40, placeholder: "Defaults to step ID" })),
      field(draft, `${p}.value`, "Value JSON", textarea(draft.values[i], (v) => { draft.values[i] = v; }, 2),
        step.action === "increment" ? "Integer delta or reference." : step.action === "assert"
          ? 'Expected counter integer or record count, e.g. {"count":1}.' : "JSON record. References can point to input or an earlier result.", "span-all")),
    node("div", { class: "form-grid four" },
      numberField(draft, p, "Action time (ms)", step, "durationMs", 0, 60000),
      numberField(draft, p, "Timeout (ms)", step, "timeoutMs", 1, 60000),
      numberField(draft, p, "Retry limit", step, "retryLimit", 0, 4),
      numberField(draft, p, "Backoff (ms)", step, "backoffMs", 0, 60000))));
}

function profileForm(draft, profile, i) {
  const s = draft.scenario;
  const p = `profiles.${i}`;
  const add = () => {
    profile.faults.push({ step: s.steps[0]?.id ?? "", attempt: 1, kind: "crash_after_commit", boundary: "after_commit" });
    drawEditor(draft);
    document.getElementById(`field-profiles-${i}-faults-${profile.faults.length-1}-kind`)?.focus();
  };
  return node("section", { class: "profile stack tight" },
    node("div", { class: "editor-section" }, node("h3", {}, `Profile ${i+1}`),
      button("Remove", () => {
        if (s.activeProfile === profile.name) s.activeProfile = "";
        s.profiles.splice(i, 1);
        draft.errors.clear();
        drawEditor(draft);
      }, "small quiet", "", { "aria-label": `Remove profile ${i+1}` })),
    field(draft, `${p}.name`, "Profile name", input(profile.name, (v) => {
      if (s.activeProfile === profile.name) s.activeProfile = v;
      profile.name = v;
      const option = document.getElementById("field-activeProfile").options[i+1];
      option.value = v;
      option.textContent = v || `Unnamed profile ${i+1}`;
    }, { maxlength: 100 })),
    fieldMessage(draft, `${p}.faults`),
    profile.faults.map((fault, j) => faultForm(draft, profile, fault, i, j)),
    actions(button("Add fault", add, "small", "add", { disabled: profile.faults.length >= limits.faults })));
}

function faultForm(draft, profile, fault, i, j) {
  const p = `profiles.${i}.faults.${j}`;
  const step = select(fault.step, [["", "Choose a step"], ...draft.scenario.steps.map(({ id }) => [id, id || "Unnamed step"])],
    (v) => { fault.step = v; });
  [...step.options].slice(1).forEach((option, index) => { option.dataset.stepIndex = index; });
  return node("div", { class: "form-grid rule" },
    field(draft, `${p}.kind`, "Fault type", select(fault.kind, Object.entries(faults).map(([k, [v]]) => [k, v]), (v) => {
      fault.kind = v;
      fault.boundary = faults[v][1];
      if (v === "late_completion") {
        const selected = draft.scenario.steps.find((step) => step.id === fault.step);
        fault.delayMs = (selected?.timeoutMs ?? 100) + (selected?.backoffMs ?? 20) + 50;
      } else delete fault.delayMs;
      drawEditor(draft);
      document.getElementById(`field-${p.replaceAll(".", "-")}-kind`)?.focus();
    }), "", "span-all"),
    field(draft, `${p}.step`, "Fault step", step),
    numberField(draft, p, "Attempt", fault, "attempt", 1, 5),
    field(draft, `${p}.boundary`, "Execution boundary", select(fault.boundary, pairs(boundaries), (v) => { fault.boundary = v; })),
    fault.kind === "late_completion" && numberField(draft, p, "Late delay (ms)", fault, "delayMs", 1, 240000),
    actions(button("Remove fault", () => {
      profile.faults.splice(j, 1);
      draft.errors.clear();
      drawEditor(draft);
    }, "small quiet", "", { "aria-label": `Remove fault ${j+1} from profile ${i+1}` })));
}

async function saveDraft(draft, run) {
  if (state.busy) return;
  draft.errors = new Map();
  draft.savedMessage = "";
  draft.alert = "";
  const s = draft.scenario;
  const parse = (path, value, apply) => {
    try { apply(decode(value)); }
    catch { draft.errors.set(path, "Enter valid JSON."); }
  };
  parse("input", draft.inputText, (value) => { s.input = value; });
  draft.values.forEach((value, i) => parse(`steps.${i}.value`, value, (parsed) => { s.steps[i].value = parsed; }));
  const requireNumber = (path, value) => {
    if (!Number.isSafeInteger(value)) draft.errors.set(path, "Enter a whole number.");
  };
  requireNumber("workers", s.workers);
  for (const [i, step] of s.steps.entries()) {
    for (const key of ["durationMs", "timeoutMs", "retryLimit", "backoffMs"]) {
      requireNumber(`steps.${i}.${key}`, step[key]);
    }
  }
  for (const [i, profile] of s.profiles.entries()) {
    for (const [j, fault] of profile.faults.entries()) {
      const path = `profiles.${i}.faults.${j}`;
      requireNumber(`${path}.attempt`, fault.attempt);
      if (fault.kind === "late_completion") requireNumber(`${path}.delayMs`, fault.delayMs);
    }
  }
  if (draft.errors.size) {
    draft.alert = "Fix the highlighted fields to save.";
    drawEditor(draft);
    root.querySelector('[aria-invalid="true"]')?.focus();
    return;
  }
  if (new TextEncoder().encode(JSON.stringify(s)).length > limits.scenario) {
    draft.errors.set("scenario", "Scenario must fit in 64 KiB of JSON.");
    drawEditor(draft);
    focusHeading();
    return;
  }
  const active = () => state.draft === draft;
  state.busy = true;
  root.querySelectorAll("button").forEach((control) => { control.disabled = true; });
  let succeeded = false;
  try {
    const saved = await api("/scenarios", { id: draft.saved?.id ?? "", revision: draft.saved?.revision ?? 0, scenario: s });
    if (!active()) return;
    draft.saved = saved;
    if (run) {
      const detail = await api("/runs", { id: saved.id, revision: saved.revision });
      if (active()) go(`runs/${detail.id}`);
      return;
    }
    if (!draft.fromRun) {
      state.route = `scenarios/${saved.id}`;
      history.replaceState(null, "", `#${state.route}`);
      setNav("scenarios", "Edit scenario");
    }
    draft.savedMessage = `Saved ${saved.scenario.name}.`;
    succeeded = true;
  } catch (error) {
    draft.alert = error.message;
    for (const field of error.fields ?? []) draft.errors.set(field.path, field.message);
  } finally {
    if (active()) {
      state.busy = false;
      drawEditor(draft);
      if (succeeded) announce(draft.savedMessage);
      else (root.querySelector('[aria-invalid="true"]') ?? root.querySelector("h1"))?.focus();
    }
  }
}

async function runSaved(saved) {
  if (state.busy) return;
  const generation = state.generation;
  state.busy = true;
  announce(`Running ${saved.scenario.name}.`);
  try {
    const run = await api("/runs", { id: saved.id, revision: saved.revision });
    if (generation === state.generation) go(`runs/${run.id}`);
  } catch (error) {
    if (generation === state.generation) root.prepend(issue(error.message));
  } finally {
    if (generation === state.generation) state.busy = false;
  }
}

function keyedFilter(label, onInput, placeholder) {
  const field = node("input", { type: "search", "aria-label": label, placeholder, oninput: (e) => onInput(e.target.value) });
  return node("div", { class: "filter" }, field);
}

function renderRuns(runs) {
  const body = node("tbody", {});
  function show(query) {
    const visible = runs.filter((run) => `${run.name} ${run.id} ${run.outcome.status} ${run.started}`.toLowerCase().includes(query.toLowerCase().trim()));
    body.replaceChildren(...visible.map((run) => tableRow(
      tableCell(runLink(run.id, run.name), "wrap"), tableCell(runLink(run.id), "nowrap"),
      tableCell(badge(run.outcome.status), "nowrap"), tableCell(code(run.attempts)),
      tableCell(date(run.started), "nowrap"), tableCell(date(run.finished), "nowrap"))));
    if (!visible.length) body.append(tableRow(node("td", { colspan: "6", class: "section-note" }, "No runs match this search.")));
  }
  show("");
  paint(heading("Runs", "Inspect the saved input, attempts, and outcome of each run."),
    runs.length
      ? stack(keyedFilter("Search runs", show, "Search name, ID, or status"),
        panel("Run history", table(["Scenario", "Run ID", "Scheduler outcome", "Attempts", "Started", "Finished"], body, "", "Run history"), text(`${runs.length} recorded`, "muted")))
      : empty("No runs yet", "Run a saved scenario to record its attempts and target effects.",
        linkButton("Open scenarios", "#scenarios", "primary")));
}

function timelineEntries(recording) {
  const output = [];
  const receipts = recording.receipts;
  let i = 0;
  const commit = (receipt) => output.push({
    ...receipt, source: "target", kind: "target_commit", seq: `R${receipt.seq}`, receipt: receipt.seq,
  });
  for (const event of recording.events) {
    while (i < receipts.length) {
      const receipt = receipts[i];
      if (receipt.seq !== event.receipt && receipt.timeMs >= event.timeMs && event.kind !== "run_incomplete") break;
      commit(receipts[i++]);
    }
    output.push(event);
  }
  while (i < receipts.length) commit(receipts[i++]);
  return output;
}

function receiptCard(receipt) {
  return node("article", { class: "receipt" },
    actions(node("h3", {}, `Receipt #${receipt.seq}`), badge("target", "Committed")),
    describe([
      ["Virtual time", code(timeMS(receipt.timeMs))], ["Step / attempt", code(`${receipt.step} / ${receipt.attempt}`)],
      ["Lease token", code(receipt.token)], ["Operation", code(receipt.key)], ["Target", code(receipt.target)],
      ["Action", actionNames[receipt.action]], ["Policy", policyNames[receipt.policy]],
    ]),
    node("div", { class: "stack tight" }, text("Payload", "label"), prettyBlock(receipt.payload),
      text("Committed result", "label"), prettyBlock(receipt.result)));
}

function invariantPanel(review, inspect) {
  const title = "Invariant checks";
  if (!review || review.error) return panel(title, muted(review?.error || "Policy evaluation unavailable."));
  const findings = review.findings;
  const firstViolation = findings.find((finding) => finding.status === "violated");

  function witnesses(label, seqs) {
    return seqs.length && node("div", { class: "witnesses" },
      text(label === "Event" ? "Events" : "Receipts", "label"),
      actions(seqs.map((seq) => button(`${label} #${seq}`, (e) => inspect(label, seq, e.currentTarget),
        "small witness", "", { "aria-controls": "event-detail" }))));
  }
  const rows = findings.map((finding) => node("details", { class: "finding", open: finding === firstViolation },
    node("summary", {},
      node("span", { class: "finding-summary" },
        node("span", {}, text(properties[finding.kind] || finding.kind, "property-name"),
          finding.key && node("code", { class: "subline" }, finding.key)),
        badge(finding.status, verdicts[finding.status]))),
    node("div", { class: "finding-evidence" },
      finding.kind === "at-most-one-commit" && node("p", {}, finding.receiptSeqs.length === 1
        ? "One commit recorded for this operation." : `${finding.receiptSeqs.length} commits recorded for this operation.`),
      node("p", { class: "muted" }, "Check ID ", code(finding.id)),
      finding.receiptSeqs.length ? witnesses("Receipt", finding.receiptSeqs) : null,
      finding.eventSeqs.length ? witnesses("Event", finding.eventSeqs) : null,
      !finding.receiptSeqs.length && !finding.eventSeqs.length && muted("This recording has no witnesses for this check."))));
  return panel(title, rows, text(`Default policy v${review.policyVersion} · ${findings.length} checks`, "muted"));
}

function statGrid(run) {
  return node("dl", { class: "panel stats" },
    [["Scheduler outcome", badge(run.outcome.status)],
      ["Invariant verdict", run.review && !run.review.error ? badge(run.review.verdict, verdicts[run.review.verdict]) : "Unavailable"],
      ["Attempts", code(run.attempts)],
      ["Committed mutations", code(run.recording.receipts.length)], ["Virtual duration", code(timeMS(run.outcome.timeMs))],
      ["Active fault profile", run.recording.scenario.activeProfile || "No faults"]]
      .map(([label, value]) => node("div", { class: "stat" }, node("dt", {}, label), node("dd", {}, value))));
}

async function verifyRun(id, el, control) {
  control.disabled = true;
  el.replaceChildren(muted("Recomputing events and target receipts…"));
  try {
    const verdict = await api("/replay", { id });
    el.replaceChildren(verdict.verified ? issue("Replay verified. Events and receipts match.", true)
      : stack(issue(`Replay mismatch at ${verdict.mismatch.path}.`), prettyBlock(verdict.mismatch)));
  } catch (error) {
    el.replaceChildren(issue(error.message));
  } finally {
    control.disabled = false;
  }
}

function runActions(run, status) {
  const ready = run.outcome.status === "succeeded" || run.outcome.status === "failed";
  const replay = button("Verify replay", () => verifyRun(run.id, status, replay), "quiet", "", { disabled: !ready });
  const record = ready && linkButton("Export recording", `/api/runs/${run.id}/recording`, "", "import");
  return actions(linkButton("Compare", `#compare?left=${run.id}`, "quiet"), replay, record);
}

function renderRun(run) {
  const recorded = run.recording;
  const entries = timelineEntries(recorded);
  const detail = node("div", { class: "details-body", id: "event-detail" });
  const body = node("tbody", {});
  let selected = entries.find((event) => ["worker_crash", "response_lost", "stale_completion", "failure_before_action", "lease_timeout"].includes(event.kind)) ?? entries[0];
  let source = "", step = "", query = "";
  const rowButtons = new Map();
  function pick(event, spoken = true, witness = null) {
    selected = event;
    for (const [entry, { row, control }] of rowButtons) {
      row.dataset.selected = String(entry === event);
      control.setAttribute("aria-pressed", String(entry === event));
    }
    if (!event) {
      detail.replaceChildren(muted("Select an event to see its fields and any related receipt."));
      return;
    }
    const isReceipt = event.kind === "target_commit";
    const identifier = isReceipt ? `Receipt #${event.receipt}` : `Event #${event.seq}`;
    const related = recorded.receipts.filter((receipt) => receipt.seq === event.receipt || !isReceipt && event.token && receipt.token === event.token);
    const detailHeading = node("h3", { tabindex: "-1" }, `${identifier} · ${eventNames[event.kind] ?? event.kind}`);
    replace(detail,
      witness && button("Back to invariant check", () => witness.focus(), "small quiet", "back"),
      node("div", { class: "stack tight" }, badge(event.source), detailHeading),
      describe([
        ["Virtual time", code(timeMS(event.timeMs))], ["Step", code(event.step ?? "—")],
        ["Attempt", code(event.attempt ?? "—")], ["Lease token", code(event.token ?? "—")],
        ["Worker slot", code(event.worker ?? "—")],
      ]),
      event.message && node("p", { class: "section-note" }, event.message),
      !isReceipt && node("h3", {}, "Related target receipts"),
      related.length ? stack(related.map(receiptCard)) : muted("No committed receipt for this event."));
    if (witness) detailHeading.focus();
    else if (spoken) announce(`${identifier}. ${eventNames[event.kind] ?? event.kind}. ${related.length} related receipts.`);
  }
  function show() {
    const needle = query.trim().toLowerCase();
    const filtered = entries.filter((event) => (!source || event.source === source) && (!step || event.step === step)
      && (!needle || `${eventNames[event.kind]} ${event.step ?? ""} ${event.token ?? ""} ${event.message ?? ""}`.toLowerCase().includes(needle)));
    rowButtons.clear();
    body.replaceChildren(...filtered.map((event) => {
      const control = node("button", {
        class: "event-button", type: "button", "aria-controls": "event-detail",
        onclick: () => pick(event),
      }, eventNames[event.kind] ?? event.kind);
      const seqLabel = event.kind === "target_commit" ? `R${event.receipt}` : `E${event.seq}`;
      const row = tableRow(tableCell(code(timeMS(event.timeMs)), "nowrap"), tableCell(node("div", {}, control, text(seqLabel, "subline"))),
        tableCell(badge(event.source), "nowrap"), tableCell(code(event.step ?? "—"), "wrap"), tableCell(code(event.attempt ?? "—")));
      rowButtons.set(event, { row, control });
      return row;
    }));
    if (!filtered.length) body.append(tableRow(node("td", { colspan: "5", class: "section-note" }, "No matching events.")));
    pick(filtered.includes(selected) ? selected : filtered[0], false);
  }
  const search = keyedFilter("Search timeline", (value) => { query = value; show(); }, "Filter events or lease token");
  const sourceSelect = select("", [["", "All sources"], ...pairs(sources)], (value) => { source = value; show(); });
  const stepSelect = select("", [["", "All steps"], ...recorded.scenario.steps.map(({ id }) => [id, id])], (value) => { step = value; show(); });
  sourceSelect.setAttribute("aria-label", "Filter by source");
  stepSelect.setAttribute("aria-label", "Filter by step");
  function inspect(label, seq, witness) {
    const entry = label === "Receipt"
      ? entries.find((e) => e.kind === "target_commit" && e.receipt === seq)
      : entries.find((e) => e.seq === seq);
    if (!entry) {
      announce(`${label} #${seq} is unavailable in this recording.`);
      return;
    }
    if (!rowButtons.has(entry)) {
      query = source = step = "";
      search.querySelector("input").value = sourceSelect.value = stepSelect.value = "";
      show();
    }
    pick(entry, false, witness);
  }
  const status = node("div", {});
  const title = heading(run.name, null, runActions(run, status));
  title.querySelector(".page-title").append(node("p", { class: "muted" },
    code(run.id), " · Started ", date(run.started)));
  show();
  paint(
    node("div", { class: "actions" }, linkButton("Run history", "#runs", "small quiet", "back")),
    node("div", { class: "run-heading" }, title),
    status,
    run.outcome.message ? issue(run.outcome.message) : null, statGrid(run),
    node("div", { class: "invariant-panel" }, invariantPanel(run.review, inspect)),
    node("div", { class: "detail-grid" },
      panel("Timeline", node("div", {}, node("div", { class: "timeline-controls" },
        search, node("div", { class: "field" }, sourceSelect), node("div", { class: "field" }, stepSelect)),
      table(["Virtual time", "Event", "Source", "Step", "Try"], body, "timeline", "Run timeline")),
      text(`${entries.length} entries`, "muted")),
      panel("Event details", detail)),
    node("div", { class: "link-row" },
      button("Rerun with edits", () => edit(recorded.scenario, null, run), "quiet"),
      node("details", {}, node("summary", {}, "Pinned scenario JSON"), prettyBlock(recorded.scenario))));
}

function outcomeRow(label, run) {
  return tableRow(node("th", { scope: "row" }, text(label, label === "A" ? "side-a" : "side-b")),
    tableCell(badge(run.outcome.status)), tableCell(code(run.attempts)), tableCell(code(timeMS(run.outcome.timeMs))),
    tableCell(runLink(run.id), "nowrap"));
}

function renderCompare(runs, left, right, current) {
  if (runs.length < 2) {
    paint(heading("Compare", "Review the effect of a policy or fault change across two runs."),
      empty("Two runs are needed", "Choose a scenario and save at least two runs.",
        linkButton("Open runs", "#runs", "primary")));
    return;
  }
  const data = node("div", {});
  const options = [["", "Choose a run"], ...runs.map((run) => [run.id,
    `${run.name} · ${short(run.id)} · ${outcomes[run.outcome.status]} · ${dateFormat.format(new Date(run.started))}`])];
  if (!options.some(([id]) => id === left)) left = "";
  if (!options.some(([id]) => id === right)) right = "";
  const first = select(left, options, () => update());
  const second = select(right, options, () => update());
  first.id = "compare-a";
  second.id = "compare-b";
  const choose = (letter, select) => node("div", { class: "field" },
    node("label", { class: "compare-select-label", for: select.id }, text(letter, letter === "A" ? "side-a" : "side-b"), `Run ${letter}`),
    select);
  let request = 0;
  async function update() {
    const seq = ++request;
    const a = first.value;
    const b = second.value;
    const params = new URLSearchParams();
    if (a) params.set("left", a);
    if (b) params.set("right", b);
    state.route = params.size ? `compare?${params}` : "compare";
    history.replaceState(null, "", `#${state.route}`);
    if (!a || !b) {
      data.replaceChildren(empty("Select two runs", "Pick a baseline and a run to compare against it."));
      return;
    }
    if (a === b) {
      data.replaceChildren(issue("Choose two different runs."));
      return;
    }
    try {
      data.replaceChildren(muted("Comparing persisted evidence…"));
      const result = await api(`/compare?${params}`);
      if (current() && seq === request) drawComparison(data, result);
    } catch (e) {
      if (current() && seq === request) data.replaceChildren(issue(e.message));
    }
  }
  paint(heading("Compare", "Review the effect of a policy or fault change across two runs."),
    node("section", { class: "panel pad compare-picker" }, node("div", { class: "form-grid" }, choose("A", first), choose("B", second))),
    data);
  void update();
}

function drawComparison(container, comparison) {
  const { left, right, settings, attempts, leftReceipts, rightReceipts, firstTraceDifference: diff } = comparison;
  const replayStatus = node("div", { id: "compare-feedback" });
  const controls = (label, run) => {
    const ready = ["failed", "succeeded"].includes(run.outcome.status);
    const verify = button(`Verify replay ${label}`, () => verifyRun(run.id, replayStatus, verify), "small quiet", "", { disabled: !ready });
    const rerun = button(`Rerun ${label} with edits`, async () => {
      const generation = state.generation;
      try {
        const detail = await api(`/runs/${run.id}`);
        if (generation === state.generation) edit(detail.recording.scenario, null, detail);
      } catch (error) {
        if (generation === state.generation) replayStatus.replaceChildren(issue(error.message));
      }
    }, "small quiet");
    return actions(verify, rerun, ready && linkButton(`Export ${label}`, `/api/runs/${run.id}/recording`, "small quiet"));
  };
  const attemptRows = attempts.map(({ step, left, right }) => tableRow(tableCell(code(step), "wrap"), tableCell(code(left)), tableCell(code(right))));
  const settingRows = settings.map(({ path, left, right }) => tableRow(tableCell(code(path.replace(/^scenario\./, "")), "wrap"),
    tableCell(code(JSON.stringify(left)), "wrap"), tableCell(code(JSON.stringify(right)), "wrap")));
  const describeDiff = (value) => !value ? "No entry" : eventNames[value.kind] ?? (value.action ? "Receipt committed" : "Trace entry");
  const difference = diff ? node("div", { class: "panel pad stack tight" },
    code(diff.path), node("div", { class: "form-grid" },
      node("div", { class: "stack tight" }, actions(text("A", "side-a"), text(describeDiff(diff.left))), prettyBlock(diff.left)),
      node("div", { class: "stack tight" }, actions(text("B", "side-b"), text(describeDiff(diff.right))), prettyBlock(diff.right))))
    : node("p", { class: "section-note" }, "Events and committed receipts match.");
  const receiptRows = (list) => list.length ? table(["Receipt", "Step / Try", "Target", "Result"], node("tbody", {},
    list.map((r) => tableRow(tableCell(code(`#${r.seq}`)), tableCell(code(`${r.step} / ${r.attempt}`), "wrap"),
      tableCell(code(r.target), "wrap"), tableCell(code(JSON.stringify(r.result)), "wrap")))))
    : node("p", { class: "section-note" }, "No committed mutations.");
  container.replaceChildren(
    stack(node("div", { class: "actions compare-actions" }, controls("A", left), controls("B", right)),
    replayStatus, node("div", { class: "compare-grid" },
      panel("Terminal results",
        node("div", {}, table(["Run", "Outcome", "Attempts", "Virtual time", "Run ID"],
          node("tbody", {}, outcomeRow("A", left), outcomeRow("B", right))),
          (left.outcome.message || right.outcome.message) && node("div", { class: "section-note" },
            left.outcome.message && node("p", {}, text("A", "side-a"), " ", left.outcome.message),
            right.outcome.message && node("p", {}, text("B", "side-b"), " ", right.outcome.message)))),
      panel("Attempts by step", table(["Step", "A", "B"], node("tbody", {}, attemptRows))),
      node("div", { class: "span-all" }, panel("Changed settings", settings.length
        ? table(["Setting", "Run A", "Run B"], node("tbody", {}, settingRows))
        : node("p", { class: "section-note" }, "The pinned settings match."), text(`${settings.length} changed`, "muted"))),
      panel("Committed effects · Run A", receiptRows(leftReceipts), text(`${leftReceipts.length} mutations`, "muted")),
      panel("Committed effects · Run B", receiptRows(rightReceipts), text(`${rightReceipts.length} mutations`, "muted")),
      node("div", { class: "span-all" }, panel("First trace difference", difference)))));
}

document.querySelector(".skip").addEventListener("click", (event) => {
  event.preventDefault();
  root.focus();
});
window.addEventListener("hashchange", () => void render(true));

async function start() {
  try {
    state.token = (await api("/session")).token;
    await render();
  } catch (e) {
    root.setAttribute("aria-busy", "false");
    paint(heading("Workspace unavailable"), issue(e.message));
  }
}
void start();
