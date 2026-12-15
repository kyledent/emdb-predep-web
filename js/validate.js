// Field validation, mirroring emdb_predep.metadata.spec (same ranges via sections.json).
import { fieldActive, isEmpty, isRequired, isUnconfirmedDefault } from "./model.js?v=6fa3720f4a";
import { qualityCheck } from "./checks.js?v=6fa3720f4a";

const NUMERIC = new Set(["float", "int", "positive_int", "float-range", "int-range"]);

export function validOrcid(orcid) {
  const d = String(orcid).replace("https://orcid.org/", "").replaceAll("-", "").toUpperCase();
  if (!/^\d{15}[\dX]$/.test(d)) return false;
  let total = 0;
  for (const ch of d.slice(0, 15)) total = (total + Number(ch)) * 2;
  const check = (12 - (total % 11)) % 11;
  return d[15] === (check === 10 ? "X" : String(check));
}

// Vendor renames that make old names look unlike the current OneDep ones (FEI became TFS).
const normName = (s) => String(s).toUpperCase().replace(/^FEI (TITAN )?(?=KRIOS|GLACIOS|TALOS|TUNDRA)/, "TFS ")
  .replace(/^FEI (?=FALCON 4I)/, "TFS ").replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();

function bigrams(s) {
  const out = new Map();
  for (let i = 0; i < s.length - 1; i++) { const b = s.slice(i, i + 2); out.set(b, (out.get(b) || 0) + 1); }
  return out;
}

/** Closest controlled-vocabulary values by character-pair (Dice) similarity. */
function closest(value, options, n = 3) {
  const a = bigrams(normName(value));
  const size = [...a.values()].reduce((x, y) => x + y, 0);
  const dice = (o) => {
    const b = bigrams(normName(o));
    let shared = 0, total = size;
    for (const [k, c] of b) { total += c; shared += Math.min(c, a.get(k) || 0); }
    return total ? (2 * shared) / total : 0;
  };
  return options.map((o) => [dice(o), o]).filter(([s]) => s >= 0.4).sort((x, y) => y[0] - x[0]).slice(0, n).map(([, o]) => o);
}

/** Returns {level: "error"|"warning"|"missing"|null, msg} */
export function checkField(field, value, state, data) {
  if (!fieldActive(field, state, data)) return { level: null };
  const required = isRequired(field, state.case, state.values);
  if (field.type === "software") return softwareCheck(state, required);
  if (isEmpty(value)) return required ? { level: "missing", msg: "Usually required" } : { level: null };
  // An assumed default or a prediction counts as not filled until confirmed (it is left out of exports).
  if (isUnconfirmedDefault(state, field.item))
    return { level: "unconfirmed", msg: state.provenance[field.item]?.source === "predicted"
      ? "Predicted from EMDB data: confirm or change it, or it is left out of the export"
      : "Assumed value: confirm or change it, or it is left out of the export" };
  if (field.type === "taxon" || field.type === "taxid") return taxonCheck(field, value, state);

  const item = field.item;
  if (field.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return { level: "error", msg: "Not an e-mail address" };
  if (field.type === "orcids") {
    const bad = value.filter((o) => !validOrcid(o));
    return bad.length ? { level: "error", msg: `Invalid ORCID iD: ${bad.join(", ")}` } : { level: null };
  }
  if (field.type === "country" && data.countries.length && !data.countries.includes(value))
    return { level: "error", msg: "Use a country name from the list (OneDep's list)" };
  if (field.type === "maps" && field.count && value.length !== field.count)
    return { level: "error", msg: `Exactly ${field.count} files expected` };
  if (field.type === "float" && !Number.isFinite(Number(value))) return { level: "error", msg: "Expected a number" };

  const d = data.items[item];
  if (!d) return { level: null };
  if (NUMERIC.has(d.type)) {
    const n = Number(value);
    if (!Number.isFinite(n)) return { level: "error", msg: "Expected a number" };
    if (d.type.includes("int") && !Number.isInteger(n)) return { level: "error", msg: "Expected a whole number" };
    if (d.type === "positive_int" && n <= 0) return { level: "error", msg: "Must be positive" };
    const r = data.sections.ranges[item];
    if (r && (n < r[0] || n > r[1])) return { level: "warning", msg: `Unusual value; expected ${r[0]}–${r[1]} ${r[2]}` };
  }
  if (d.enum.length && !d.enum.map((e) => e.toUpperCase()).includes(String(value).toUpperCase())) {
    const near = closest(value, d.enum);
    return { level: "warning", msg: "Custom value, not in OneDep's controlled list (allowed; the annotators will check it)" + (near.length ? `; did you mean ${near.join(" / ")}?` : "") };
  }
  if (item === "em_imaging.nominal_defocus_max") {
    const lo = Number(state.values["em_imaging.nominal_defocus_min"]);
    if (Number.isFinite(lo) && Math.abs(lo) > Math.abs(Number(value))) return { level: "warning", msg: "Smaller than defocus min" };
  }
  const pixel = state.headers?.["files.primary_map"]?.[0]?.voxel?.[0];
  return qualityCheck(item, state.values, state.case, pixel, data.checks) || { level: null };
}

/** Organism name and taxonomy id are checked as a pair against the NCBI record fetched for the id. */
function taxonCheck(field, value, state) {
  const idItem = field.type === "taxon" ? field.taxid_item : field.item;
  const nameItem = field.type === "taxon" ? field.item : field.name_item;
  const id = state.values[idItem], name = state.values[nameItem];
  const rec = (state.taxa || {})[idItem];
  if (field.type === "taxid" && !/^\d+$/.test(String(value))) return { level: "error", msg: "A taxonomy id is a whole number" };
  if (isEmpty(id)) return { level: "warning", msg: "No taxonomy id: pick the organism from the NCBI suggestions" };
  if (rec?.pending && rec.taxid === Number(id)) return { level: "info", msg: "Checking NCBI…" };
  if (!rec || rec.taxid !== Number(id)) return { level: "info", msg: "Not checked against NCBI (lookups off or offline)" };
  if (rec.status === "unknown") return { level: "error", msg: `NCBI has no taxon ${id}` };
  if (rec.mergedInto) return { level: "warning", msg: `NCBI merged ${id} into ${rec.mergedInto}; use the current id` };
  if (!isEmpty(name) && rec.name && rec.name.toLowerCase() !== String(name).toLowerCase())
    return { level: "warning", msg: `NCBI lists ${id} as "${rec.name}"` };
  return { level: null };
}

function softwareCheck(state, required) {
  const rows = state.software.filter((r) => r.name);
  if (!rows.length) return required ? { level: "missing", msg: "Add the programs used" } : { level: null };
  if (rows.some((r) => !r.category)) return { level: "warning", msg: "Give each program a category" };
  return { level: null };
}

/** Grid consistency between the primary map and half maps / masks (from local headers). */
export function gridIssues(state) {
  const h = state.headers;
  const p = h["files.primary_map"]?.[0];
  if (!p) return [];
  const issues = [];
  for (const key of ["files.half_maps", "files.masks"]) {
    for (const o of h[key] || []) {
      if (o.error) continue;
      if (o.dims.join() !== p.dims.join()) issues.push(`${o.name}: box ${o.dims.join("×")} ≠ primary ${p.dims.join("×")}`);
      if (o.voxel.some((v, i) => Math.abs(v - p.voxel[i]) > 1e-3 * p.voxel[i])) issues.push(`${o.name}: voxel ${fmtVoxel(o.voxel)} ≠ primary ${fmtVoxel(p.voxel)}`);
    }
  }
  const halves = h["files.half_maps"] || [];
  if (halves.length === 2 && halves[0].name === halves[1].name) issues.push("Both half maps are the same file");
  return issues;
}

export function fmtVoxel(v) {
  return v.every((x) => Math.abs(x - v[0]) < 1e-4) ? `${v[0].toFixed(4)} Å` : v.map((x) => x.toFixed(4)).join(" × ") + " Å";
}
