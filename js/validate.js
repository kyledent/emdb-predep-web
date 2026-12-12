// Field validation, mirroring emdb_predep.metadata.spec (same ranges via sections.json).
import { isEmpty, isRequired } from "./model.js";

const NUMERIC = new Set(["float", "int", "positive_int", "float-range", "int-range"]);

export function validOrcid(orcid) {
  const d = String(orcid).replace("https://orcid.org/", "").replaceAll("-", "").toUpperCase();
  if (!/^\d{15}[\dX]$/.test(d)) return false;
  let total = 0;
  for (const ch of d.slice(0, 15)) total = (total + Number(ch)) * 2;
  const check = (12 - (total % 11)) % 11;
  return d[15] === (check === 10 ? "X" : String(check));
}

function closest(value, options, n = 3) {
  const v = String(value).toUpperCase();
  const score = (o) => {
    const u = o.toUpperCase();
    if (u.includes(v) || v.includes(u)) return 0;
    const words = v.split(/\W+/).filter(Boolean);
    return -words.filter((w) => u.includes(w)).length;
  };
  return options.map((o) => [score(o), o]).filter(([s]) => s < 0 || s === 0).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, o]) => o);
}

/** Returns {level: "error"|"warning"|"missing"|null, msg} */
export function checkField(field, value, state, data) {
  const required = isRequired(field, state.case);
  if (field.type === "software") return softwareCheck(state, required);
  if (isEmpty(value)) return required ? { level: "missing", msg: "Usually required" } : { level: null };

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
    return { level: "warning", msg: "Not in OneDep's controlled list" + (near.length ? `; did you mean ${near.join(" / ")}?` : "") };
  }
  if (item === "em_imaging.nominal_defocus_max") {
    const lo = Number(state.values["em_imaging.nominal_defocus_min"]);
    if (Number.isFinite(lo) && Math.abs(lo) > Math.abs(Number(value))) return { level: "warning", msg: "Smaller than defocus min" };
  }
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
