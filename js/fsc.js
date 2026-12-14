// FSC curve thresholds, computed in the browser from a curve you already have
// (RELION postprocess.star or EMDB FSC XML). Port of emdb_predep.fsc.
//
// The 1/2-bit and 3-sigma curves (van Heel & Schatz 2005) use the formulas and
// effective voxel count of EMDB Validation Analysis (va 0.0.1.dev135 on PyPI,
// Copyright EMBL-EBI, Apache License 2.0), so the numbers match EMDB's VA pages.

/** Effective independent voxels for shell index j >= 1 (VA shell j-1 spans radii [j-1, j]). */
function neff(j, asym = 1) {
  const i = j - 1;
  const nvox = (4 / 3) * Math.PI * ((i + 1) ** 3 - i ** 3);
  return Math.max((nvox * (1.5 * 0.66) ** 2) / (2 * asym), 1);
}

export const halfBit = (j) => { const r = Math.sqrt(neff(j)); return (0.2071 + 1.9102 / r) / (1.2071 + 0.9102 / r); };
export const threeSigma = (j) => 3 / (Math.sqrt(neff(j)) + 2);

/** Resolution (Å) where fsc first drops below threshold(k); null if it never does. */
export function crossing(freq, fsc, threshold) {
  let prev = null;
  for (let k = 0; k < freq.length; k++) {
    const d = fsc[k] - threshold(k);
    if (d < 0) {
      if (prev === null) return 1 / freq[k];
      const [f0, d0] = prev;
      const f = d0 !== d ? f0 + (d0 * (freq[k] - f0)) / (d0 - d) : freq[k];
      return 1 / f;
    }
    prev = [freq[k], d];
  }
  return null;
}

/**
 * Summarise a curve. freq in 1/Å; shell[k] is the Fourier shell index of point k
 * (RELION's _rlnSpectralIndex). Points at the origin (shell 0) are ignored.
 */
export function fscSummary(freq, fsc, shell) {
  const keep = freq.map((_, k) => k).filter((k) => shell[k] >= 1 && Number.isFinite(fsc[k]) && freq[k] > 0);
  const F = keep.map((k) => freq[k]), C = keep.map((k) => fsc[k]), S = keep.map((k) => shell[k]);
  if (F.length < 3) return null;
  return {
    shells: F.length,
    nyquist: 1 / F[F.length - 1],
    res_0143: crossing(F, C, () => 0.143),
    res_05: crossing(F, C, () => 0.5),
    res_halfbit: crossing(F, C, (k) => halfBit(S[k])),
    res_threesigma: crossing(F, C, (k) => threeSigma(S[k])),
  };
}

/** Shell indices for a curve sampled on a uniform frequency grid (FSC XML has no index). */
export function shellsFromFreq(freq) {
  const steps = freq.slice(1).map((f, k) => f - freq[k]).filter((d) => d > 0).sort((a, b) => a - b);
  if (!steps.length) return freq.map(() => 0);
  const dx = steps[Math.floor(steps.length / 2)];
  return freq.map((f) => Math.round(f / dx));
}

/** Parse EMDB FSC XML text: <coordinate><x>..</x><y>..</y></coordinate>. */
export function parseFscXml(text) {
  if (!/<fsc[\s>]/i.test(text)) return null;
  const freq = [], fsc = [];
  for (const m of text.matchAll(/<coordinate>\s*<x>\s*([^<]+?)\s*<\/x>\s*<y>\s*([^<]+?)\s*<\/y>\s*<\/coordinate>/gi)) {
    freq.push(Number(m[1])); fsc.push(Number(m[2]));
  }
  return freq.length ? { freq, fsc, title: text.match(/<fsc[^>]*\btitle="([^"]*)"/i)?.[1] || "" } : null;
}

/** Summary from FSC XML text, or null. */
export function summariseFscXml(text) {
  const c = parseFscXml(text);
  return c ? fscSummary(c.freq, c.fsc, shellsFromFreq(c.freq)) : null;
}

const fmt = (r) => (r == null ? "beyond Nyquist" : `${r.toFixed(2)} Å`);

/** One-line description, e.g. "0.143 → 3.10 Å, ½-bit → 3.25 Å, 3σ → 2.98 Å (0.5 → 3.9 Å)". */
export function describeFsc(s) {
  if (!s) return "";
  return `0.143 → ${fmt(s.res_0143)}, ½-bit → ${fmt(s.res_halfbit)}, 3σ → ${fmt(s.res_threesigma)}, 0.5 → ${fmt(s.res_05)}`;
}

// ---- half-map FSC analysis (port of emdb_predep.fsc.check_fsc and VA's FSCChecks) -----------

/** Count peaks like scipy.signal.find_peaks(y, distance, prominence). */
export function countPeaks(y, distance = 5, prominence = 0.1) {
  const n = y.length, cand = [], prom = new Map();
  for (let i = 1; i < n - 1; i++) if (y[i] > y[i - 1] && y[i] >= y[i + 1]) cand.push(i);
  for (const i of cand) {
    let l = i, lmin = y[i]; while (l > 0 && y[l - 1] <= y[i]) { l--; lmin = Math.min(lmin, y[l]); }
    let r = i, rmin = y[i]; while (r < n - 1 && y[r + 1] <= y[i]) { r++; rmin = Math.min(rmin, y[r]); }
    prom.set(i, y[i] - Math.max(lmin, rmin));
  }
  const kept = [];
  for (const i of [...cand].sort((a, b) => y[b] - y[a])) if (kept.every((k) => Math.abs(i - k) >= distance)) kept.push(i);
  return kept.filter((i) => prom.get(i) >= prominence).length;
}

/** VA's curve metrics after the first 4 shells (VA prepends FSC(0)=1 and drops 5 points). */
export function shapeMetrics(fsc, skip = 4, w = 5) {
  const y = fsc.slice(skip);
  if (y.length < w + 1) return null;
  let grad = 0;
  for (let i = 0; i + w < y.length; i++) grad = Math.max(grad, Math.abs(y[i + w - 1] - y[i]) / (w - 1));
  const smooth = [];
  for (let i = 0; i + w <= y.length; i++) smooth.push(y.slice(i, i + w).reduce((a, b) => a + b, 0) / w);
  return { min: Math.min(...y), end: y[y.length - 1], peaks: countPeaks(smooth), largest_gradient: grad };
}

export function shapeWarnings(m, nyquistReached) {
  if (!m) return [];
  const out = [];
  const w = (check, message) => out.push({ level: "warning", check, message });
  if (m.min < -0.1) w("fsc/shape_min", `Unmasked FSC dips to ${m.min.toFixed(2)} (below −0.1): strongly negative correlation usually means one half map is inverted, shifted or filtered differently.`);
  if (m.end > 0.1 && !nyquistReached) w("fsc/shape_end", `Unmasked FSC ends at ${m.end.toFixed(2)} at Nyquist (above 0.1): the half maps may not be independent, or share a mask or filter artefact.`);
  if (m.peaks > 2) w("fsc/shape_peaks", `Unmasked FSC has ${m.peaks} bumps after smoothing (more than 2): often a sharp mask edge, or over-sharpened or mismatched half maps.`);
  if (m.largest_gradient > 0.1) w("fsc/shape_gradient", `Unmasked FSC drops abruptly (mean slope ${m.largest_gradient.toFixed(2)} per shell over 5 shells, above 0.1): typical of a low-pass filter or hard resolution cut on the half maps. Small boxes (few shells) trip this more easily.`);
  return out;
}

/** RELION's correction (as emdb_predep.fsc.corrected_fsc): masked up to shell+2, then (m - r) / (1 - r). */
export function correctedFsc(masked, random, shell) {
  return masked.map((m, k) => {
    if (k + 1 <= shell + 2) return m;
    const r = random[k];
    return r < 1 ? (m - r) / (1 - r) : 0;
  });
}

/** Mask warnings, same rules and thresholds as emdb_predep.fsc.mask_findings. */
export function maskWarnings(mm, randomAtRes, resMasked, resCorrected) {
  const out = [];
  const w = (check, message) => out.push({ level: "warning", check, message });
  if (!mm) return out;
  if (mm.min < -0.01 || mm.max > 1.01) w("mask/range", `Mask values run from ${mm.min.toFixed(2)} to ${mm.max.toFixed(2)}; a mask should lie between 0 and 1.`);
  if (mm.boundary_voxels === 0) w("mask/empty", "Mask has no edge inside the box (empty, or covering the whole box).");
  else if (mm.soft_voxels === 0) w("mask/hard", "Mask is binary (hard-edged): a sharp edge creates correlation between the half maps at high resolution. Use a soft edge of several Å (e.g. 5–10 Å, cosine fall-off).");
  else if (mm.edge_width_A != null && mm.edge_width_A < 3) w("mask/sharp", `Mask edge is only about ${mm.edge_width_A.toFixed(1)} Å wide: soften it to several Å (e.g. 5–10 Å) to avoid mask-induced correlation.`);
  if (mm.max_on_box_faces > 0.01) w("mask/box_edge", "Mask reaches the edge of the box: the masked map wraps around in Fourier space; keep the mask inside the box.");
  if (mm.density_outside != null && mm.density_outside > 0.05) w("mask/coverage", `${Math.round(100 * mm.density_outside)}% of the strong density (above 5σ of the solvent) lies outside the mask: the mask may be too tight and exclude ordered parts of the map.`);
  if (randomAtRes != null && randomAtRes > 0.1) w("mask/random_fsc", `At the corrected resolution the phase-randomised masked FSC is still ${randomAtRes.toFixed(2)}: the mask itself creates correlation (too tight or too sharp).`);
  if (resCorrected && (resMasked == null || resCorrected > resMasked * 1.05)) {
    const before = resMasked == null ? "never drops below 0.143" : `gives ${resMasked.toFixed(2)} Å`;
    w("mask/inflation", `Uncorrected masked FSC ${before} but the phase-randomisation corrected FSC gives ${resCorrected.toFixed(2)} Å: the mask inflates the resolution; report the corrected value.`);
  }
  return out;
}

/**
 * Findings for a computed half-map FSC, same rules as `emdb-predep check`.
 * res = {freq, spacing, curves: {unmasked, masked?, random?}, randShell?, mask?}; claimed in Å or null.
 * Returns {summary, label, nyquist, findings, curves} with curves.corrected when a mask was used.
 */
export function halfmapFindings(res, claimed, tolerance = 0.1) {
  const shell = res.freq.map((_, k) => k + 1);
  const nyq = 2 * Math.max(...res.spacing);
  const curves = { ...res.curves };
  let label = "unmasked", fsc = curves.unmasked;
  if (curves.masked) {
    curves.corrected = res.randShell ? correctedFsc(curves.masked, curves.random, res.randShell) : curves.masked.slice();
    label = "masked, phase-randomisation corrected";
    fsc = curves.corrected;
  }
  const s = fscSummary(res.freq, fsc, shell);
  const out = [];
  if (!s) return { summary: null, label, nyquist: nyq, curves, findings: [{ level: "warning", check: "fsc/short", message: "Too few Fourier shells to analyse" }] };
  s.nyquist = nyq;
  if (s.res_0143 == null) {
    out.push({ level: "warning", check: "fsc/nyquist", message: `FSC never drops below 0.143 before Nyquist (${nyq.toFixed(2)} Å): the half maps may not be independent, or the map is over-binned.` });
  } else if (claimed) {
    const rel = Math.abs(s.res_0143 - claimed) / claimed;
    if (rel > tolerance) out.push({ level: "warning", check: "fsc/claimed", message: `Claimed resolution ${claimed.toFixed(2)} Å differs from the half-map FSC = 0.143 estimate ${s.res_0143.toFixed(2)} Å by ${Math.round(100 * rel)}% (${label}).` });
  }
  if (curves.masked) {
    const resMasked = fscSummary(res.freq, curves.masked, shell)?.res_0143 ?? null;
    let rAt = null;
    if (res.randShell && curves.random) {
      let i = res.freq.length - 1;
      if (s.res_0143 != null) { let best = Infinity; res.freq.forEach((f, k) => { const d = Math.abs(f - 1 / s.res_0143); if (d < best) { best = d; i = k; } }); }
      rAt = i + 1 > res.randShell + 2 ? curves.random[i] : null;
    }
    s.res_0143_masked_uncorrected = resMasked;
    out.push(...maskWarnings(res.mask, rAt, resMasked, s.res_0143));
  }
  const u143 = fscSummary(res.freq, curves.unmasked, shell)?.res_0143 ?? null;
  out.push(...shapeWarnings(shapeMetrics(curves.unmasked), u143 == null));
  if (claimed && claimed < nyq) out.push({ level: "warning", check: "fsc/claimed_nyquist", message: `Claimed resolution ${claimed.toFixed(2)} Å is finer than Nyquist ${nyq.toFixed(2)} Å.` });
  return { summary: s, label, nyquist: nyq, curves, findings: out };
}

// ---- spherical mask radius search (same as emdb_predep.fsc) -------------------------------------

export const DIP_MARGIN = 0.1;

/** Resolution of the LAST downward crossing (after which the FSC stays below); null if it ends above. */
export function lastCrossing(freq, fsc, t = 0.143) {
  if (fsc[fsc.length - 1] >= t) return null;
  let last = -1;
  fsc.forEach((v, k) => { if (v >= t) last = k; });
  if (last < 0) return 1 / freq[0];
  const i = last + 1, f0 = freq[i - 1], f1 = freq[i], c0 = fsc[i - 1], c1 = fsc[i];
  return 1 / (c0 !== c1 ? f0 + ((c0 - t) * (f1 - f0)) / (c0 - c1) : f1);
}

/** True if the FSC drops below t and later climbs back above t + DIP_MARGIN. */
export function hasDip(fsc, t = 0.143) {
  const i = fsc.findIndex((v) => v < t);
  return i >= 0 && Math.max(...fsc.slice(i)) > t + DIP_MARGIN;
}

const ROW_FLAGS = (c) => c.startsWith("mask/") || c === "fsc/claimed" || c === "fsc/nyquist";

/**
 * Table rows for a mask radius search result (from maskSearch): per radius the corrected crossings,
 * first and last 0.143 crossing, dip, uncorrected 0.143 and flags (same as the CLI's table).
 */
export function maskSearchRows(res, claimed) {
  const shell = res.freq.map((_, k) => k + 1);
  const unm = fscSummary(res.freq, res.curves.unmasked, shell);
  const unmasked = { ...unm, res_0143_last: lastCrossing(res.freq, res.curves.unmasked), dip: hasDip(res.curves.unmasked) };
  const rows = res.rows.map((row) => {
    const r = halfmapFindings({ freq: res.freq, spacing: res.spacing, randShell: res.randShell, mask: row.mask,
      curves: { unmasked: res.curves.unmasked, ...row.curves } }, claimed);
    const c = r.curves.corrected;
    return { radius: row.radius, ...r.summary, res_0143_uncorrected: r.summary?.res_0143_masked_uncorrected ?? null,
      res_0143_last: lastCrossing(res.freq, c), dip: hasDip(c), mask: row.mask, corrected: c,
      flags: r.findings.map((x) => x.check).filter(ROW_FLAGS).sort() };
  });
  return { unmasked, rows };
}
