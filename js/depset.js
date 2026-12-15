// Deposition sets: several linked EMDB entries from shared properties.
// Two halves:
//  - the set FILE (same format as `emdb-predep set`): resolveSetFile and setFindings mirror
//    emdb_predep.metadata.depset (resolve, set_findings), tested against the CLI's output;
//  - the set as the FORM edits it: a shared layer plus, per entry, only its own values. displayState
//    layers shared -> extends chain -> entry into an ordinary form state; absorb takes an edited form
//    state back into the entry, keeping only what differs from what it inherits.
import { applyDefaults, fromSpec, isEmpty, newState, toSpec } from "./model.js?v=0bb0695fab";

export const SET_FORMAT = "emdb-predep-set-web/1";
const SET_KEYS = new Set(["key", "title", "extends", "related", "case"]);
export const SUBTYPE_METHOD = { single: "SINGLE PARTICLE", helical: "HELICAL", subtomogram: "SUBTOMOGRAM AVERAGING", tomography: "TOMOGRAPHY" };
export const ACQUISITION = {
  em_imaging: ["microscope_model", "accelerating_voltage", "nominal_cs", "electron_source", "illumination_mode", "mode"],
  em_image_recording: ["film_or_detector_model", "avg_electron_dose_per_image"],
  em_vitrification: ["cryogen_name", "instrument"],
  em_tomography: ["axis1_min_angle", "axis1_max_angle", "axis1_angle_increment"],
};
export const PER_ENTRY = { em_3d_reconstruction: ["resolution", "num_particles"] };
const PER_ENTRY_ITEMS = new Set(Object.entries(PER_ENTRY).flatMap(([c, ks]) => ks.map((k) => `${c}.${k}`)));
const EXTERNAL_ID = /^(EMD-\d{4,}|EMPIAR-\d{5,})$/i;
const empty = (v) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)
  || (v && typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length);
const clone = (x) => (x === undefined ? undefined : structuredClone(x));
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

// ---- the set file (CLI format) ------------------------------------------------------------

function leaves(d, source, prov, prefix) {
  for (const [k, v] of Object.entries(d)) {
    if (isObj(v)) leaves(v, source, prov, `${prefix}${k}.`);
    else if (!empty(v)) prov[`${prefix}${k}`] = source;
  }
}

function overlay(base, update, source, prov, prefix = "") {
  for (const [key, val0] of Object.entries(update)) {
    const append = key.endsWith("+"), name = append ? key.slice(0, -1) : key, path = `${prefix}${name}`;
    let val = val0;
    if (append) {
      if (!Array.isArray(val)) val = [val];
      base[name] = [...(Array.isArray(base[name]) ? base[name] : []), ...clone(val)];
      prov[path] = path in prov ? `${prov[path]} + ${source}` : source;
    } else if (isObj(val) && isObj(base[name])) overlay(base[name], val, source, prov, `${path}.`);
    else if (empty(val)) { if (!(name in base)) base[name] = clone(val); }
    else {
      base[name] = clone(val);
      for (const p of Object.keys(prov)) if (p.startsWith(`${path}.`)) delete prov[p];
      if (isObj(val)) leaves(val, source, prov, `${path}.`); else prov[path] = source;
    }
  }
}

const fileEntries = (doc) => (doc.entries || []).filter(isObj);

function chainOf(byKey, key) {
  const chain = [], seen = new Set();
  while (key !== undefined && key !== null) {
    if (seen.has(key)) throw new Error(`'extends' makes a cycle: ${[...chain, key].reverse().join(" -> ")}`);
    if (!(key in byKey)) throw new Error(`'extends' names an unknown entry '${key}'`);
    seen.add(key); chain.push(key); key = byKey[key].extends;
  }
  return chain.reverse();
}

/** {key: {spec, prov}}, as emdb_predep.metadata.depset.resolve. Throws on unknown or cyclic extends. */
export function resolveSetFile(doc) {
  const byKey = Object.fromEntries(fileEntries(doc).filter((e) => e.key).map((e) => [e.key, e]));
  const shared = Object.fromEntries(Object.entries(doc.shared || {}).filter(([k]) => k !== "files"));
  const out = {};
  for (const [key, entry] of Object.entries(byKey)) {
    const spec = {}, prov = {};
    overlay(spec, clone(shared), "shared", prov);
    const chain = chainOf(byKey, key);
    for (const k of chain) {
      const part = clone(Object.fromEntries(Object.entries(byKey[k]).filter(([n]) => !SET_KEYS.has(n) && n !== "files")));
      if (k !== key) {
        delete part.map;
        for (const [cat, items] of Object.entries(PER_ENTRY)) if (isObj(part.em?.[cat])) for (const i of items) delete part.em[cat][i];
      }
      overlay(spec, part, k === key ? "entry" : `extends ${k}`, prov);
    }
    spec.files = clone(entry.files || {});
    leaves(spec.files, "entry", prov, "files.");
    spec.experiment ??= {};
    if (entry.title) spec.title = entry.title;
    if (entry.case) spec.case = entry.case;   // the web form an entry uses: never inherited
    spec.related_entries = clone(entry.related || []);
    spec.set = { name: doc.set ?? null, entry: key, extends: chain.slice(0, -1) };
    out[key] = { spec, prov };
  }
  return out;
}

/** Cross-set checks, as emdb_predep.metadata.depset.set_findings (same check names and levels). */
export function setFindings(doc) {
  const out = [];
  const err = (check, message) => out.push({ level: "error", check, message });
  const warn = (check, message) => out.push({ level: "warning", check, message });
  const entries = fileEntries(doc);
  if (!entries.length) { err("set/entries", "The set has no entries"); return out; }
  const keys = entries.map((e) => e.key);
  keys.forEach((k, i) => {
    if (!k || typeof k !== "string") err("set/key", `Entry ${i + 1} has no key`);
    else if (keys.filter((x) => x === k).length > 1 && keys.indexOf(k) === i) err("set/key", `Key '${k}' is used by ${keys.filter((x) => x === k).length} entries`);
  });
  const byKey = Object.fromEntries(entries.filter((e) => e.key).map((e) => [e.key, e]));
  const shared = doc.shared || {};
  if (!empty(shared.files)) err("set/shared_files", "Files cannot be shared: name each entry's maps in the entry itself");
  for (const [cat, items] of Object.entries(PER_ENTRY)) {
    const here = items.filter((i) => !empty(shared.em?.[cat]?.[i]));
    if (here.length) warn(`set/shared/${cat}`, `${here.join(", ")} describe one reconstruction: set them per entry, not in 'shared'`);
  }
  if (!empty(shared.map?.contour)) warn("set/shared/contour", "The contour level belongs to one map: set it per entry, not in 'shared'");
  const titles = {};
  for (const [k, e] of Object.entries(byKey)) {
    const t = String(e.title || "").trim();
    if (!t) warn(`set/${k}/title`, `Entry '${k}' has no title`); else (titles[t.toLowerCase()] ??= []).push(k);
  }
  for (const ks of Object.values(titles)) if (ks.length > 1) err("set/titles", `Entries ${ks.join(", ")} have the same title: EMDB asks for related but distinct titles`);
  let resolved;
  try { resolved = resolveSetFile(doc); } catch (e) { err("set/extends", e.message); return out; }
  const subtypes = Object.fromEntries(Object.entries(resolved).map(([k, r]) => [k, r.spec.experiment?.subtype]));
  for (const [k, { spec, prov }] of Object.entries(resolved)) {
    const e = byKey[k], st = subtypes[k];
    const method = spec.em?.em_experiment?.reconstruction_method;
    if (SUBTYPE_METHOD[st] && method && String(method).toUpperCase() !== SUBTYPE_METHOD[st])
      err(`set/${k}/method`, `Entry '${k}' is ${st} but em_experiment.reconstruction_method is '${method}' (expected '${SUBTYPE_METHOD[st]}')`);
    for (const [cat, items] of Object.entries(ACQUISITION)) for (const i of items) {
      const src = prov[`em.${cat}.${i}`] || "";
      if (!src.startsWith("entry") && !src.startsWith("extends")) continue;
      const base = shared.em?.[cat]?.[i];
      if (!empty(base) && String(base) !== String(spec.em[cat][i]))
        warn(`set/${k}/acquisition`, `Entry '${k}' sets ${cat}.${i} to '${spec.em[cat][i]}', the shared value is '${base}': entries from the same data should agree on how it was collected`);
    }
    const links = e.related || [];
    for (const ln of links) {
      if (!isObj(ln)) { err(`set/${k}/related`, `Entry '${k}': each related link is a mapping ({entry: key, type: ...})`); continue; }
      const target = ln.entry ?? null, ext = ln.id;
      if (target !== null && !(target in byKey)) err(`set/${k}/related`, `Entry '${k}' links to '${target}', which is not in the set`);
      else if (target === k) err(`set/${k}/related`, `Entry '${k}' links to itself`);
      else if (target === null && !(ext && EXTERNAL_ID.test(String(ext)))) err(`set/${k}/related`, `Entry '${k}': a link needs 'entry' (a key in the set) or 'id' (EMD-NNNN or EMPIAR-NNNNN)`);
      if (!ln.type) warn(`set/${k}/related`, `Entry '${k}': the link to '${target ?? ext}' has no type (OneDep's Related entries content type)`);
    }
    if (st === "subtomogram") {
      const ok = links.some((ln) => isObj(ln) && (subtypes[ln.entry] === "tomography" || EXTERNAL_ID.test(String(ln.id || ""))));
      if (!ok) warn(`set/${k}/tomogram`, `Subtomogram average '${k}' links to no tomogram entry and no EMD/EMPIAR id: link the tomograms it came from`);
    }
  }
  return out;
}

// ---- the set in the form --------------------------------------------------------------------

/** Values that are never stored as anyone's own: they are recomputed for each view. */
const UNSTORED = new Set(["default", "case", "predicted"]);
const NOT_SHARED = (item) => item.startsWith("files.") || item.startsWith("map.");
const swKey = (r) => JSON.stringify([r.name || "", r.version || "", (r.category || "").toUpperCase()]);
const sameSw = (a, b) => a.length === b.length && a.every((r, i) => swKey(r) === swKey(b[i]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const entryOf = (set, key) => set.entries.find((e) => e.key === key);

function sharedReal(set) {
  const values = {}, provenance = {};
  for (const [item, v] of Object.entries(set.shared.values)) {
    const src = set.shared.provenance[item]?.source;
    if (isEmpty(v) || UNSTORED.has(src) || NOT_SHARED(item)) continue;
    values[item] = clone(v); provenance[item] = { source: "set: shared" };
  }
  return { values, provenance, software: clone(set.shared.software.filter((r) => r.name)) };
}

function chainKeys(set, key) {
  const byKey = Object.fromEntries(set.entries.map((e) => [e.key, e]));
  try { return chainOf(byKey, key); } catch { return [key]; }   // broken extends: setFindings reports it
}

/** What entry ``key`` inherits: shared, then its extends chain (oldest first), without the entry itself. */
export function inherited(set, key) {
  const out = sharedReal(set);
  for (const k of chainKeys(set, key).slice(0, -1)) {
    const e = entryOf(set, k);
    for (const [item, v] of Object.entries(e.values)) {
      if (isEmpty(v) || NOT_SHARED(item) || PER_ENTRY_ITEMS.has(item)) continue;
      out.values[item] = clone(v); out.provenance[item] = { source: `set: extends ${k}` };
    }
    const sw = (e.software || []).filter((r) => r.name);
    out.software = e.softwareMode === "replace" ? clone(sw) : [...out.software, ...clone(sw)];
  }
  return out;
}

/** The ordinary form state for a view: "shared" or an entry key. */
export function displayState(set, view, data) {
  const common = { taxa: clone(set.taxa || {}), predict: clone(set.predict), updated: Date.now() };
  if (view === "shared") {
    const s = { case: set.shared.case, name: set.name || "", values: clone(set.shared.values), provenance: clone(set.shared.provenance),
      software: clone(set.shared.software), headers: {}, ...common };
    applyDefaults(s, data);
    return s;
  }
  const e = entryOf(set, view), inh = inherited(set, view);
  const s = { case: e.case, name: e.title || "", values: { ...inh.values }, provenance: { ...inh.provenance },
    software: e.softwareMode === "replace" ? clone(e.software) : [...inh.software, ...clone(e.software || [])],
    headers: clone(e.headers || {}), ...common };
  for (const [item, v] of Object.entries(e.values)) { s.values[item] = clone(v); s.provenance[item] = clone(e.provenance[item] || { source: "manual" }); }
  for (const [item, p] of Object.entries(e.provenance)) if (p?.source === "rejected" && !(item in e.values)) s.provenance[item] = { source: "rejected" };
  applyDefaults(s, data);
  return s;
}

/** Take an edited form state back into the set (in place). */
export function absorb(set, view, state) {
  set.taxa = clone(state.taxa || {});
  set.predict = clone(state.predict);
  if (view === "shared") {
    set.name = state.name || "";
    set.shared = { case: state.case, values: clone(state.values), provenance: clone(state.provenance), software: clone(state.software) };
    return set;
  }
  const e = entryOf(set, view), inh = inherited(set, view);
  const values = {}, provenance = {};
  for (const [item, v] of Object.entries(state.values)) {
    const src = state.provenance[item]?.source;
    if (isEmpty(v) || UNSTORED.has(src)) continue;
    if (!NOT_SHARED(item) && item in inh.values && same(v, inh.values[item])) continue;   // inherited, not its own
    values[item] = clone(v); provenance[item] = clone(state.provenance[item] || { source: "manual" });
  }
  for (const [item, p] of Object.entries(state.provenance)) if (p?.source === "rejected") provenance[item] = { source: "rejected" };
  const cur = state.software.filter((r) => r.name);
  if (sameSw(cur.slice(0, inh.software.length), inh.software)) { e.softwareMode = "append"; e.software = clone(cur.slice(inh.software.length)); }
  else { e.softwareMode = "replace"; e.software = clone(cur); }
  Object.assign(e, { case: state.case, title: state.name || "", values, provenance, headers: clone(state.headers || {}) });
  return set;
}

/** Items the entry sets itself although it would inherit a value: shown with "use the inherited value". */
export function overrides(set, key) {
  const e = entryOf(set, key), inh = inherited(set, key);
  return Object.fromEntries(Object.keys(e.values).filter((i) => i in inh.values).map((i) => [i, inh.values[i]]));
}

export function resetToInherited(set, key, item) {
  const e = entryOf(set, key);
  delete e.values[item]; delete e.provenance[item];
}

// ---- conversion to and from the set file ------------------------------------------------------

function strip(spec) {
  const out = {};
  for (const [k, v] of Object.entries(spec)) {
    if (["format", "version", "name", "provenance", "case"].includes(k)) continue;
    if (isObj(v)) { const s = strip(v); if (Object.keys(s).length) out[k] = s; }
    else if (!empty(v)) out[k] = v;
  }
  return out;
}

/** The set as the CLI reads it (`emdb-predep set validate|expand`). */
export function toSetFile(set, data) {
  const sh = { case: set.shared.case, name: "", values: {}, provenance: {}, software: [] };
  const real = sharedReal(set);
  Object.assign(sh, { values: real.values, provenance: {}, software: real.software });
  const shared = strip(toSpec(sh, data));
  delete shared.files; delete shared.map; delete shared.experiment;
  const entries = set.entries.map((e) => {
    const inh = inherited(set, e.key);
    const s = newState(data, e.case);   // case values (method, aggregation state) where nothing is inherited
    for (const item of Object.keys(s.values)) if (s.provenance[item]?.source !== "case" || item in inh.values) { delete s.values[item]; delete s.provenance[item]; }
    for (const [item, v] of Object.entries(e.values)) { s.values[item] = v; s.provenance[item] = e.provenance[item] || { source: "manual" }; }
    s.software = e.software || [];
    const spec = toSpec(s, data);
    const part = strip(spec);   // empty depositor/files/map parts drop out
    if (part.em?.em_software && e.softwareMode !== "replace") { part.em["em_software+"] = part.em.em_software; delete part.em.em_software; }
    part.experiment = { subtype: data.sections.cases[e.case].subtype };
    return { key: e.key, title: e.title || null, case: e.case, ...(e.extends ? { extends: e.extends } : {}), ...part,
      ...(e.related?.length ? { related: clone(e.related) } : {}) };
  });
  return { set: set.name || null, shared, entries };
}

/** A set file (from the CLI or a template) as the form's set. */
export function fromSetFile(doc, data) {
  let resolved = {};
  try { resolved = resolveSetFile(doc); } catch { /* broken extends: each entry stands alone */ }
  // an entry that only extends another has its subtype (and method) from the chain
  const caseOf = (e) => (e.case && data.sections.cases[e.case] ? e.case
    : fromSpec({ experiment: resolved[e.key]?.spec.experiment || e.experiment, files: e.files }, data).case);
  // items the file itself gives: those are the depositor's, whatever default they happen to equal
  const given = (part) => new Set([
    ...Object.entries(part.em || {}).flatMap(([c, row]) => (isObj(row) ? Object.keys(row).map((k) => `${c}.${k}`) : [])),
    ...["depositor", "files", "map"].flatMap((sec) => Object.keys(part[sec] || {}).map((k) => `${sec}.${k}`))]);
  const real = (s, part) => {
    const values = {}, provenance = {}, mine = given(part);
    for (const [item, v] of Object.entries(s.values)) {
      if (mine.has(item)) { values[item] = v; provenance[item] = { source: "set file" }; continue; }
      if (UNSTORED.has(s.provenance[item]?.source)) continue;
      values[item] = v; provenance[item] = s.provenance[item] || { source: "set file" };
    }
    return { values, provenance };
  };
  const entries = fileEntries(doc).map((e) => {
    const em = { ...(e.em || {}) };
    let software = [], softwareMode = "append";
    if (em["em_software+"]) { software = clone(em["em_software+"]); delete em["em_software+"]; }
    else if (em.em_software) { software = clone(em.em_software); softwareMode = "replace"; delete em.em_software; }
    const s = fromSpec({ ...e, em, case: caseOf(e) }, data);
    return { key: e.key, title: e.title || "", case: s.case, extends: e.extends || null, related: clone(e.related || []),
      ...real(s, e), software, softwareMode, headers: {} };
  });
  const sh = fromSpec({ ...(doc.shared || {}), files: {} }, data);
  const sr = real(sh, doc.shared || {});
  for (const item of Object.keys(sr.values)) if (NOT_SHARED(item)) { delete sr.values[item]; delete sr.provenance[item]; }
  return { format: SET_FORMAT, name: doc.set || "", active: "shared", taxa: {}, predict: undefined,
    shared: { case: entries[0]?.case || "subtomo", ...sr, software: sh.software || [] }, entries };
}

/** Same as `emdb-predep set init`: a tomogram (denoised version as an additional map) and two
 * subtomogram averages, from CTF-corrected and from denoised tomograms, each its own linked entry. */
export const TEMPLATE_TOMO_STA = {
  set: "my-study",
  shared: {},
  entries: [
    { key: "tomo", title: "TITLE, representative tomogram", experiment: { subtype: "tomography" },
      em: { em_experiment: { reconstruction_method: "TOMOGRAPHY" } },
      files: { primary_map: "tomo_ctf.mrc", additional_maps: ["tomo_denoised.mrc"], image: "tomo.png" } },
    { key: "sta_ctf", title: "TITLE, subtomogram average from CTF-corrected tomograms", experiment: { subtype: "subtomogram" },
      em: { em_experiment: { reconstruction_method: "SUBTOMOGRAM AVERAGING" }, em_3d_reconstruction: { resolution_method: "FSC 0.143 CUT-OFF" } },
      files: { primary_map: "sta_ctf.mrc", half_maps: ["sta_ctf_half1.mrc", "sta_ctf_half2.mrc"], masks: ["sta_mask.mrc"], image: "sta_ctf.png" },
      related: [{ entry: "tomo", type: null, details: "tomogram the particles were picked from" }] },
    { key: "sta_denoised", title: "TITLE, subtomogram average from denoised tomograms", extends: "sta_ctf",
      em: { "em_software+": [{ name: "DENOISER", version: null, category: "OTHER" }] },
      files: { primary_map: "sta_denoised.mrc", half_maps: ["sta_denoised_half1.mrc", "sta_denoised_half2.mrc"], masks: ["sta_mask.mrc"], image: "sta_denoised.png" },
      related: [{ entry: "tomo", type: null }, { entry: "sta_ctf", type: null, details: "same particles, CTF-corrected tomograms" }] },
  ],
};

/** Per-entry deposition specs (as `set expand`), from the form's set. */
export function entrySpecs(set, data) {
  const out = {};
  for (const e of set.entries) {
    const s = displayState(set, e.key, data);
    const spec = toSpec(s, data);
    spec.title = e.title || undefined;
    spec.related_entries = clone(e.related || []);
    spec.set = { name: set.name || null, entry: e.key, extends: chainKeys(set, e.key).slice(0, -1) };
    out[e.key] = spec;
  }
  return out;
}
