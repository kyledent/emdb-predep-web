// State <-> spec conversion. The spec format is shared with the emdb-predep CLI.

export const SPEC_FORMAT = "emdb-predep-spec";
const LIST_FILES = ["files.half_maps", "files.masks", "files.additional_maps"];
const NUMERIC = new Set(["float", "int", "positive_int", "float-range", "int-range"]);

export function caseFields(data, caseId) {
  const c = data.sections.cases[caseId];
  const out = [];
  for (const sec of data.sections.sections) {
    if (!c.sections.includes(sec.id)) continue;
    for (const f of sec.fields) {
      if (f.cases && !f.cases.includes(caseId)) continue;
      out.push({ ...f, section: sec.id });
    }
  }
  return out;
}

const matches = (cond, values) => Object.entries(cond).every(([item, allowed]) =>
  allowed.map((a) => a.toUpperCase()).includes(String(values[item] ?? "").toUpperCase()));

/** required: true | [case ids]; required_if: {item: [values]} (e.g. expression organism when RECOMBINANT). */
export function isRequired(field, caseId, values = {}) {
  if (field.required_if) return matches(field.required_if, values);
  return field.required === true || (Array.isArray(field.required) && field.required.includes(caseId));
}

/** Tabs (sub-panels of a section) can depend on another value; e.g. the expression system tab
 * only applies to recombinant samples. Fields in an inactive tab are neither checked nor exported. */
export function tabFor(field, data) {
  if (!field.tab) return null;
  for (const sec of data.sections.sections) for (const t of sec.tabs || []) if (t.id === field.tab) return t;
  return null;
}

export function tabActive(tab, values) {
  return !tab?.show_if || matches(tab.show_if, values);
}

export function fieldActive(field, state, data) {
  return tabActive(tabFor(field, data), state.values);
}

export function newState(data, caseId) {
  const s = { case: caseId, name: "", values: {}, software: [], provenance: {}, headers: {}, updated: Date.now() };
  applyDefaults(s, data);
  return s;
}

/**
 * Two kinds of default:
 *  - "case": values that follow from the chosen case (method, aggregation state,
 *    symmetry type). They are exported, and they follow the case when it changes.
 *  - "default": assumed setup values (FIELD EMISSION GUN, ...). They are shown but
 *    left out of every export until the depositor confirms them.
 * Neither replaces a value from any other source.
 */
export function applyDefaults(state, data) {
  const c = data.sections.cases[state.case];
  const caseDefaults = c.defaults || {};
  for (const [item, p] of Object.entries(state.provenance)) {
    if (p.source !== "case" && !(p.source === "default" && allCaseDefaultItems(data).has(item))) continue;
    if (item in caseDefaults) { state.values[item] = caseDefaults[item]; state.provenance[item] = { source: "case" }; }
    else { delete state.values[item]; delete state.provenance[item]; }   // e.g. symmetry type in tomography
  }
  for (const [item, v] of Object.entries(caseDefaults)) {
    if (isEmpty(state.values[item])) { state.values[item] = v; state.provenance[item] = { source: "case" }; }
  }
  for (const f of caseFields(data, state.case)) {
    if ("default" in f && isEmpty(state.values[f.item])) { state.values[f.item] = f.default; state.provenance[f.item] = { source: "default" }; }
  }
}

function allCaseDefaultItems(data) {
  return new Set(Object.values(data.sections.cases).flatMap((c) => Object.keys(c.defaults || {})));
}

/** An assumed default or a prediction the depositor has not confirmed: shown, never exported. */
export function isUnconfirmedDefault(state, item) {
  const s = state.provenance[item]?.source;
  return (s === "default" || s === "predicted") && !isEmpty(state.values[item]);
}

export function isEmpty(v) {
  return v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
}

export function coerce(item, value, data) {
  const d = data.items[item];
  if (!d || isEmpty(value) || !NUMERIC.has(d.type)) return value;
  const n = Number(String(value).trim());
  return Number.isFinite(n) ? n : value;
}

export function toSpec(state, data) {
  const c = data.sections.cases[state.case];
  const visible = new Set(caseFields(data, state.case).filter((f) => fieldActive(f, state, data)).map((f) => f.item));
  for (const item of Object.keys(c.defaults || {})) visible.add(item);
  const v = state.values;
  const spec = {
    format: SPEC_FORMAT, version: 1, case: state.case, name: state.name || undefined,
    depositor: { email: v["depositor.email"] || null, orcids: v["depositor.orcids"] || [], country: v["depositor.country"] || null },
    experiment: { subtype: c.subtype },
    files: {
      primary_map: v["files.primary_map"] || null,
      half_maps: v["files.half_maps"] || [], masks: v["files.masks"] || [], additional_maps: v["files.additional_maps"] || [],
      model: c.coordinates ? v["files.model"] || null : null,
      image: v["files.image"] || null, fsc_xml: v["files.fsc_xml"] || null,
    },
    map: { contour: isEmpty(v["map.contour"]) ? null : Number(v["map.contour"]) },
    em: {},
    provenance: {},
  };
  for (const [item, value] of Object.entries(v)) {
    if (!item.startsWith("em_") || !visible.has(item) || isEmpty(value) || isUnconfirmedDefault(state, item)) continue;
    const [cat, key] = item.split(".");
    (spec.em[cat] ??= {})[key] = coerce(item, value, data);
  }
  const sw = state.software.filter((r) => r.name);
  if (sw.length) spec.em.em_software = sw.map(({ name, version, category }) => clean({ name, version, category }));
  for (const [item, p] of Object.entries(state.provenance)) {
    if (visible.has(item) && !isEmpty(v[item]) && !["default", "case", "predicted"].includes(p.source)) spec.provenance[item] = p;
  }
  return spec;
}

export function fromSpec(spec, data) {
  const caseId = spec.case && data.sections.cases[spec.case] ? spec.case : guessCase(spec, data);
  const s = newState(data, caseId);
  s.name = spec.name || "";
  const d = spec.depositor || {};
  const f = spec.files || {};
  const put = (item, val) => { if (!isEmpty(val)) s.values[item] = val; };
  put("depositor.email", d.email); put("depositor.orcids", d.orcids); put("depositor.country", d.country);
  for (const k of ["primary_map", "model", "image", "fsc_xml"]) put(`files.${k}`, fileName(f[k]));
  for (const k of LIST_FILES) put(k, (f[k.split(".")[1]] || []).map(fileName));
  const contour = (spec.map || {}).contour ?? (typeof f.primary_map === "object" && f.primary_map ? f.primary_map.contour : null);
  put("map.contour", contour);
  for (const [cat, row] of Object.entries(spec.em || {})) {
    if (cat === "em_software") { s.software = (row || []).map((r) => ({ ...r })); continue; }
    for (const [key, val] of Object.entries(row || {})) put(`${cat}.${key}`, val);
  }
  for (const [item, p] of Object.entries(spec.provenance || {})) s.provenance[item] = { source: p.source || p.scope || "import", ...p };
  return s;
}

function guessCase(spec, data) {
  const sub = (spec.experiment || {}).subtype || "single";
  const hasModel = !!(spec.files || {}).model;
  if (sub === "single") return hasModel ? "spa_model" : "spa_map";
  const found = Object.entries(data.sections.cases).find(([, c]) => c.subtype === sub);
  return found ? found[0] : "spa_model";
}

function fileName(entry) {
  if (!entry) return null;
  const p = typeof entry === "object" ? entry.path : entry;
  return p ? String(p).split(/[\\/]/).pop() : null;
}

function clean(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => !isEmpty(v)));
}

// ---- draft files ---------------------------------------------------------------------------------
// A draft file is the whole form as it stands: every value, including predictions and assumed defaults
// not yet confirmed, where each value came from, rejected predictions, software rows and map header
// facts. It is for carrying on later or elsewhere; deposition.json (toSpec) is for the CLI and OneDep.
export const DRAFT_FORMAT = "emdb-predep-draft/1";

export function toDraftFile(state) {
  return { format: DRAFT_FORMAT, saved: new Date().toISOString(),
    note: "Work in progress from EMDB deposition prep. Open it with Import or by dropping it on the form.",
    state: structuredClone(state) };
}

/** The state saved in a draft file, checked against this version of the form; throws if it can't be used. */
export function fromDraftFile(doc, data) {
  if (doc?.format !== DRAFT_FORMAT) throw new Error(`not a draft file (format ${doc?.format ?? "missing"})`);
  const s = doc.state;
  if (!s || typeof s.values !== "object" || !data.sections.cases[s.case]) throw new Error(`draft has an unknown case "${s?.case}"`);
  const base = newState(data, s.case);
  return { ...base, ...structuredClone(s), values: { ...s.values }, provenance: { ...(s.provenance || {}) },
    software: [...(s.software || [])], headers: { ...(s.headers || {}) } };
}
