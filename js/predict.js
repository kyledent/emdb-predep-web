// Predictive fill from EMDB statistics (data/predict_sta.json, built by emdb-predep's
// scripts/build_predict_data.py from emdb-sta-bfactor's outputs).
//
// For each field the form knows, the predictor looks at the fields already filled that
// EMDB data says are informative (one at a time, as in the held-out test), and takes the
// prediction with the highest confidence: the lower 95% Wilson bound of the top value's
// share ("lb"). A predicted value used as evidence passes its own confidence on (damping).
//
// Modes:  auto    - fill empty fields when lb >= threshold; show the rest as suggestions
//         suggest - fill nothing; show suggestions
//         off     - nothing; predicted values that were not confirmed are removed
// A filled prediction is marked "predicted" and, like an assumed default, is left out of
// every export until the depositor confirms it.

import { caseFields, fieldActive, isEmpty } from "./model.js?v=6fa3720f4a";

export const MODES = ["auto", "suggest", "off"];
export const PIXEL = "em_map.pixel_spacing_x";

/** The statistics' value normalisation (emdb-sta-bfactor norm_cat; norm_key in build_predict_data.py):
 * upper case, collapsed spaces, no trailing "(NK X MK)", no leading vendor name, then whole-value
 * synonyms. "TFS KRIOS" and "FEI TITAN KRIOS" are both "KRIOS"; FALCON IV and FALCON 4I stay distinct. */
const VENDOR = /^(FEI\/PHILIPS|FEI|TFS|THERMO FISHER SCIENTIFIC|THERMO FISHER|THERMOFISHER)\s+(?=\S)/;
const SIZE = /\s*\(\s*\d+K\s*X\s*\d+K\s*\)$/;
const SYNONYMS = { "TITAN KRIOS": "KRIOS", "TECNAI ARCTICA": "TALOS ARCTICA" };
export function normKey(s) {
  const x = String(s ?? "").split(/\s+/).filter(Boolean).join(" ").toUpperCase().replace(SIZE, "").replace(VENDOR, "");
  return SYNONYMS[x] ?? x;
}

/** Index the JSON once: single-field and pair tables keyed by normalised value. */
export function loadModel(json) {
  if (!json || json.format !== "emdb-predep-predict/2") return null;
  const key = (ev, k) => (json.bins[ev] ? k : normKey(k));
  const targets = {};
  for (const [item, t] of Object.entries(json.targets)) {
    const cond = {}, cond2 = {};
    for (const [ev, rows] of Object.entries(t.cond)) {
      cond[ev] = new Map(Object.entries(rows).map(([k, row]) => [key(ev, k), row]));
    }
    for (const [pair, rows] of Object.entries(t.cond2 || {})) {
      const [a, b] = pair.split("|");
      cond2[pair] = { a, b, rows: new Map(Object.entries(rows).map(([k, row]) => {
        const [ka, kb] = k.split("|");
        return [`${key(a, ka)}|${key(b, kb)}`, row];
      })) };
    }
    targets[item] = { ...t, cond, cond2 };
  }
  return { ...json, targets };
}

/** Bin label as the statistics use it: (-inf,a], (a,b], ..., (z,inf]. */
export function binLabel(edges, x) {
  const fmt = (v) => String(Number(v));
  let lo = "-inf";
  for (const e of edges) {
    if (x <= e) return `(${lo},${fmt(e)}]`;
    lo = fmt(e);
  }
  return `(${lo},inf]`;
}

/** The value of an evidence field and how much it can be trusted (1 unless it was itself predicted). */
function evidence(item, state) {
  if (item === PIXEL) {
    const v = state.headers?.["files.primary_map"]?.[0]?.voxel?.[0];
    return v ? { value: v, trust: 1 } : null;
  }
  const v = state.values[item];
  const p = state.provenance[item];
  if (isEmpty(v) || p?.source === "default") return null;
  return { value: v, trust: p?.source === "predicted" ? p.p ?? 0 : 1 };
}

function topOf(t, row) {
  if (t.type === "categorical") return row.top?.[0] ? { value: row.top[0][0], share: row.top[0][1], top: row.top } : null;
  return row.mode !== undefined ? { value: row.mode, share: row.mode_share, range: row.q } : null;
}

/**
 * Best prediction for one field, or null.
 * {value, lb, n, share, because: [{item, value}] , range?: {5, 50, 95}, top?: [[value, share], ...]}
 */
export function predictField(model, item, state, field = {}) {
  return candidates(model, item, state, field)[0] || null;
}

/** Every prediction the statistics support for a field, most confident first. */
function candidates(model, item, state, field = {}) {
  const t = model?.targets[item];
  if (!t || field.predict === false) return [];
  const cands = [];
  const m = topOf(t, t.marginal);
  // The statistics count entries that have a value; where "none" is a common answer
  // (energy filter), the marginal alone would mislead, so evidence is required.
  if (m && t.marginal.lb !== undefined && field.predict !== "with_evidence") cands.push({ ...m, lb: t.marginal.lb, n: t.marginal.n, because: [] });
  const lookup = (ev) => {
    if (ev === item) return null;
    const e = evidence(ev, state);
    if (!e) return null;
    const num = Number(e.value);
    const key = model.bins[ev] ? (Number.isFinite(num) ? binLabel(model.bins[ev], num) : null) : normKey(e.value);
    return key ? { ...e, key, item: ev } : null;
  };
  const add = (row, evs) => {
    if (!row || row.lb === undefined) return;
    const top = topOf(t, row);
    const trust = evs.reduce((x, e) => x * e.trust, 1);
    if (top) cands.push({ ...top, lb: row.lb * trust, n: row.n, because: evs.map((e) => ({ item: e.item, value: e.value })) });
  };
  for (const [ev, rows] of Object.entries(t.cond)) {
    const e = lookup(ev);
    if (e) add(rows.get(e.key), [e]);
  }
  // pairs: only kept by the build where they helped on the held-out entries
  for (const { a, b, rows } of Object.values(t.cond2 || {})) {
    const ea = lookup(a), eb = lookup(b);
    if (ea && eb) add(rows.get(`${ea.key}|${eb.key}`), [ea, eb]);
  }
  cands.sort((a, b) => b.lb - a.lb || b.n - a.n);
  return cands;
}

/**
 * The values to list first in a field's dropdown: the most common values among EMDB entries like
 * this one (the best evidence row's top values), in the form's spelling. Any mode but off; shown
 * whatever the confidence, since the depositor picks. [{value, share, n, because, lb}]
 */
export function rankedValues(model, state, field, data, k = 3) {
  if (!applies(model, state) || predictSettings(state).mode === "off") return [];
  const best = predictField(model, field.item, state, field);
  if (!best) return [];
  const rows = best.top ? best.top : [[best.value, best.share]];
  const out = [];
  for (const [v, share] of rows) {
    const value = canonical(v, field, data);
    if (value === null || out.some((o) => o.value === value)) continue;
    out.push({ value, share, n: best.n, lb: v === best.value ? best.lb : undefined, because: best.because, range: best.range });
    if (out.length >= k) break;
  }
  return out;
}

/** The form's spelling of a predicted value; null if the field has a controlled list that lacks it. */
export function canonical(value, field, data) {
  const d = data.items[field.item] || {};
  if (typeof value === "number") return String(value);
  const want = normKey(value);
  for (const list of [d.enum, field.suggest]) {
    const hits = (list || []).filter((o) => normKey(o) === want);
    // "KRIOS" matches FEI TITAN KRIOS and TFS KRIOS: prefer the current vendor name
    const hit = hits.find((o) => /^TFS /i.test(o)) || hits[0];
    if (hit) return hit;
  }
  return d.enum?.length ? null : String(value);
}

function replaceable(state, item) {
  const s = state.provenance[item]?.source;
  if (s === "rejected") return false;        // the depositor cleared a prediction here
  return isEmpty(state.values[item]) || s === "default" || s === "predicted";
}

function restore(state, field) {
  if ("default" in field) { state.values[field.item] = field.default; state.provenance[field.item] = { source: "default" }; }
  else { delete state.values[field.item]; delete state.provenance[field.item]; }
}

export function applies(model, state) {
  return !!model && model.cases.includes(state.case);
}

/**
 * Bring the form's predicted values up to date. Returns the items whose value changed.
 * Never touches a value from any other source (typed, harvested, profile, confirmed).
 */
export function applyPredictions(model, state, data) {
  const cfg = predictSettings(state);
  const fields = caseFields(data, state.case).filter((f) => fieldActive(f, state, data) && model?.targets[f.item]);
  const changed = new Set();
  const on = applies(model, state) && cfg.mode === "auto";
  for (let pass = 0; pass < 4; pass++) {          // chains: a prediction can be evidence for the next
    let any = false;
    for (const f of fields) {
      if (!replaceable(state, f.item)) continue;
      const wasPredicted = state.provenance[f.item]?.source === "predicted";
      const best = on ? predictField(model, f.item, state, f) : null;
      const value = best && best.lb >= autoThreshold(model, f.item) ? canonical(best.value, f, data) : null;
      if (value !== null) {
        if (wasPredicted && String(state.values[f.item]) === value && state.provenance[f.item].p === best.lb) continue;
        state.values[f.item] = value;
        state.provenance[f.item] = { source: "predicted", p: best.lb, n: best.n, share: best.share,
          because: best.because.map((b) => b.item), evidence: Object.fromEntries(best.because.map((b) => [b.item, b.value])) };
        changed.add(f.item); any = true;
      } else if (wasPredicted) {
        restore(state, f);
        changed.add(f.item); any = true;
      }
    }
    if (!any) break;
  }
  return [...changed];
}

/** A suggestion to show under a field (any mode but off), or null. */
export function suggestion(model, state, field, data) {
  const cfg = predictSettings(state);
  if (!applies(model, state) || cfg.mode === "off" || !replaceable(state, field.item)) return null;
  const best = predictField(model, field.item, state, field);
  if (!best || best.lb < model.suggest_threshold) return null;
  const value = canonical(best.value, field, data);
  if (value === null || String(state.values[field.item] ?? "") === value) return null;
  return { ...best, value };
}

/**
 * Each field has its own auto-fill threshold, set by the build from the held-out 2025–26 entries:
 * the lowest at which at most 2% of filled values were wrong. Infinity: suggestions only.
 */
export function autoThreshold(model, item) {
  const a = model?.targets[item]?.auto;
  return a === null || a === undefined ? Infinity : a;
}

export function predictSettings(state) {
  state.predict ??= { mode: "auto" };
  return state.predict;
}

/**
 * "Usually none": optional fields (phase plate, ...) where few entries record any value, overall or
 * for the detector / microscope entered. Shown as a note; "none" is not a value the form can fill.
 * Note: presence measures what depositors entered, not the hardware (only 32% of K3 BioQuantum
 * entries record an energy filter), so it never lowers a prediction.
 */
export function usuallyNone(model, state, field, maxShare = 0.15) {
  const p = model?.presence?.[field.item];
  if (!p || !applies(model, state) || !isEmpty(state.values[field.item])) return null;
  for (const [ev, table] of Object.entries(p.by || {})) {
    const v = state.values[ev];
    const row = !isEmpty(v) && table[normKey(v)];
    if (row && row.n >= 20) return row.ub < maxShare ? { ...row, because: { item: ev, value: v } } : null;
  }
  return p.overall.ub < maxShare ? { ...p.overall, because: null } : null;
}

/** "98.7% of 1,504 STA entries with Microscope = FEI TITAN KRIOS" */
export function explain(p, labelOf) {
  const conf = p.p ?? p.lb;
  const ev = (p.because || []).map((b) => (typeof b === "string" ? { item: b, value: p.evidence?.[b] } : b))
    .map((b) => `${labelOf(b.item)} = ${b.value}`).join(", ");
  const share = p.share !== undefined ? `${(100 * p.share).toFixed(1)}% of ` : "";
  return `${share}${Number(p.n).toLocaleString("en")} EMDB subtomogram-averaging entries${ev ? ` with ${ev}` : ""}`
    + (conf !== undefined ? ` · confidence ${conf.toFixed(3)}` : "");
}
