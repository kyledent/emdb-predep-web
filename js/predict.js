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

import { caseFields, fieldActive, isEmpty } from "./model.js";

export const MODES = ["auto", "suggest", "off"];
export const PIXEL = "em_map.pixel_spacing_x";

/** Vendor renames and formatting that make the same instrument look different (FEI → TFS, "(4k x 4k)"). */
export const normKey = (s) => String(s).toUpperCase().replace(/^FEI (TITAN )?(?=KRIOS|GLACIOS|TALOS|TUNDRA)/, "TFS ")
  .replace(/^FEI (?=FALCON 4I)/, "TFS ").replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();

/** Index the JSON once: evidence tables keyed by normalised value (the build already merged
 * values that normalise alike, with the same rules as norm_key in build_predict_data.py). */
export function loadModel(json) {
  if (!json || json.format !== "emdb-predep-predict/1") return null;
  const targets = {};
  for (const [item, t] of Object.entries(json.targets)) {
    const cond = {};
    for (const [ev, rows] of Object.entries(t.cond)) {
      const m = new Map();
      for (const [k, row] of Object.entries(rows)) m.set(json.bins[ev] ? k : normKey(k), row);
      cond[ev] = m;
    }
    targets[item] = { ...t, cond };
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
  if (t.type === "categorical") return row.top?.[0] ? { value: row.top[0][0], share: row.top[0][1] } : null;
  return row.mode !== undefined ? { value: row.mode, share: row.mode_share, range: row.q } : null;
}

/**
 * Best prediction for one field, or null.
 * {value, lb, n, share, because: [{item, value}] , range?: {5, 50, 95}}
 */
export function predictField(model, item, state, field = {}) {
  const t = model?.targets[item];
  if (!t || field.predict === false) return null;
  const cands = [];
  const m = topOf(t, t.marginal);
  // The statistics count entries that have a value; where "none" is a common answer
  // (energy filter), the marginal alone would mislead, so evidence is required.
  if (m && t.marginal.lb !== undefined && field.predict !== "with_evidence") cands.push({ ...m, lb: t.marginal.lb, n: t.marginal.n, because: [] });
  for (const [ev, rows] of Object.entries(t.cond)) {
    if (ev === item) continue;
    const e = evidence(ev, state);
    if (!e) continue;
    const num = Number(e.value);
    const key = model.bins[ev] ? (Number.isFinite(num) ? binLabel(model.bins[ev], num) : null) : normKey(e.value);
    const row = key && rows.get(key);
    if (!row || row.lb === undefined) continue;
    const top = topOf(t, row);
    if (top) cands.push({ ...top, lb: row.lb * e.trust, n: row.n, because: [{ item: ev, value: e.value }] });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.lb - a.lb || b.n - a.n);
  return cands[0];
}

/** The form's spelling of a predicted value; null if the field has a controlled list that lacks it. */
export function canonical(value, field, data) {
  const d = data.items[field.item] || {};
  if (typeof value === "number") return String(value);
  const want = normKey(value);
  for (const list of [d.enum, field.suggest]) {
    const hit = (list || []).find((o) => normKey(o) === want);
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
  const cfg = predictSettings(state, model);
  const fields = caseFields(data, state.case).filter((f) => fieldActive(f, state, data) && model?.targets[f.item]);
  const changed = new Set();
  const on = applies(model, state) && cfg.mode === "auto";
  for (let pass = 0; pass < 4; pass++) {          // chains: a prediction can be evidence for the next
    let any = false;
    for (const f of fields) {
      if (!replaceable(state, f.item)) continue;
      const wasPredicted = state.provenance[f.item]?.source === "predicted";
      const best = on ? predictField(model, f.item, state, f) : null;
      const value = best && best.lb >= cfg.threshold ? canonical(best.value, f, data) : null;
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
  const cfg = predictSettings(state, model);
  if (!applies(model, state) || cfg.mode === "off" || !replaceable(state, field.item)) return null;
  const best = predictField(model, field.item, state, field);
  if (!best || best.lb < model.suggest_threshold) return null;
  const value = canonical(best.value, field, data);
  if (value === null || String(state.values[field.item] ?? "") === value) return null;
  return { ...best, value };
}

export function predictSettings(state, model) {
  state.predict ??= { mode: "auto", threshold: model?.threshold ?? 0.98 };
  return state.predict;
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
