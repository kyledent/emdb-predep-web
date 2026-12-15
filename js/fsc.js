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
  const f = (r) => (r == null && s.band_limit ? `beyond the band limit (${s.band_limit.toFixed(1)} Å)` : fmt(r));
  return `0.143 → ${f(s.res_0143)}, ½-bit → ${f(s.res_halfbit)}, 3σ → ${f(s.res_threesigma)}, 0.5 → ${f(s.res_05)}`;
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

export function shapeWarnings(m, nyquistReached, bandLimited = false) {
  if (!m) return [];
  const out = [];
  const w = (check, message) => out.push({ level: "warning", check, message });
  if (m.min < -0.1) w("fsc/shape_min", `Unmasked FSC dips to ${m.min.toFixed(2)} (below −0.1): strongly negative correlation usually means one half map is inverted, shifted or filtered differently.`);
  if (m.end > 0.1 && !nyquistReached && !bandLimited) w("fsc/shape_end", `Unmasked FSC ends at ${m.end.toFixed(2)} at Nyquist (above 0.1): the half maps may not be independent, or share a mask or filter artefact.`);
  if (m.peaks > 2) w("fsc/shape_peaks", `Unmasked FSC has ${m.peaks} bumps after smoothing (more than 2): often a sharp mask edge, or over-sharpened or mismatched half maps.`);
  if (m.largest_gradient > 0.1) w("fsc/shape_gradient", `Unmasked FSC drops abruptly (mean slope ${m.largest_gradient.toFixed(2)} per shell over 5 shells, above 0.1): typical of a low-pass filter or hard resolution cut on the half maps. Small boxes (few shells) trip this more easily.`);
  return out;
}

/** RELION's correction (as emdb_predep.fsc.corrected_fsc): masked for shells < shell+2, then (m - r) / (1 - r). */
export function correctedFsc(masked, random, shell) {
  return masked.map((m, k) => {
    if (k + 1 < shell + 2) return m;
    const r = random[k];
    return r < 1 ? (m - r) / (1 - r) : 0;
  });
}

/** Mask warnings, same rules and thresholds as emdb_predep.fsc.mask_findings. */
export const LEAK_BEYOND_BAND = 0.143;

/** Mask-leakage warnings (same as emdb_predep.fsc.leakage_findings). nshell: shells to Nyquist. */
export function leakageWarnings(mm, freq, masked, corrected, band, nshell) {
  const out = [], lim = band || nshell, sp = mm?.spread_shell_99;
  if (mm && lim && (sp == null || sp >= lim)) {
    const where = sp == null ? "past Nyquist" : sp >= 1 ? `out to shell ${sp} (${(1 / freq[sp - 1]).toFixed(1)} Å)` : "at shell 0";
    const edge = band ? `the band limit (shell ${band})` : `Nyquist (shell ${nshell})`;
    out.push({ level: "warning", check: "mask/spread", message: `99% of the mask's Fourier power lies ${where}, as far as ${edge}: masking spreads each shell's signal that far, so the masked FSC at high resolution can be correlation leaked from lower shells, which the phase-randomisation correction does not remove. Use a wider or softer mask.` });
  }
  if (band && band < nshell) {
    const mean = (c) => c.slice(band, nshell).reduce((a, v) => a + v, 0) / (nshell - band);
    const leak = mean(masked), cleak = mean(corrected);
    if (leak >= LEAK_BEYOND_BAND) out.push({ level: "warning", check: "mask/leak_beyond_band", leak, cleak,
      message: `Past the band limit (${(1 / freq[band - 1]).toFixed(2)} Å) the half maps carry no signal, yet the masked FSC there averages ${leak.toFixed(2)} (${cleak.toFixed(2)} after the phase-randomisation correction): that is correlation leaked through the mask from lower shells, and the same leakage raises the masked FSC inside the band. Treat the masked resolution as optimistic, and use a wider or softer mask.` });
  }
  return out;
}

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

export const BAND_POWER_RATIO = 1e-8;

/** Last 1-based shell with signal when all later shells have mean power below BAND_POWER_RATIO of the
 * peak (hard low-pass filtered half maps); null if power reaches Nyquist. Same as band_limit_shell. */
export function bandLimitShell(power) {
  if (!power || power.length < 3) return null;
  const max = Math.max(...power);
  if (!(max > 0)) return null;
  let last = -1;
  power.forEach((p, k) => { if (p >= BAND_POWER_RATIO * max) last = k; });
  last += 1;
  return last < power.length ? last : null;
}

/** [first, last] 1-based shells of an early dip (first shell below t to the shell before the curve is
 * back at t), or null without a dip. Same as emdb_predep.fsc.dip_band. */
export function dipBand(fsc, t = 0.143) {
  if (!hasDip(fsc, t)) return null;
  const lo = fsc.findIndex((v) => v < t);
  const rec = lo + fsc.slice(lo).findIndex((v) => v > t + DIP_MARGIN);
  let hi = lo;
  for (let k = lo; k < rec; k++) if (fsc[k] < t) hi = k;
  return [lo + 1, hi + 1];
}

/** |sum(map)| / sum(|map|) below this: the DC term was removed (e.g. STOPGAP's output filter). */
export const ZERO_MEAN_REL = 1e-5;
/** Last non-zero shell of STOPGAP's output low-pass (floor(box/2) - 4, Gaussian edge): about box/2 - 2. */
export const stopgapBandShell = (box) => Math.floor(box / 2) - 2;

/** Warning for half maps with their DC term removed; meanRel = sum / sum|x| per half (same as the CLI). */
export function zeroMeanWarning(meanRel, zero = meanRel.map((r) => Math.abs(r) < ZERO_MEAN_REL)) {
  const which = zero.every(Boolean) ? "Both half maps have" : `Half map ${zero[0] ? 1 : 2} has`;
  let msg = `${which} zero mean (|sum| / sum of |values| = ${meanRel.map((r) => Math.abs(r).toExponential(1)).join(", ")}): the zero-frequency (DC) term was removed, as STOPGAP's output filter does. The FSC here is unaffected (it starts at shell 1)`;
  if (meanRel[0] * meanRel[1] <= 0) msg += ". The two leftover DC terms have opposite signs (or one is exactly zero), so RELION's postprocess without a mask sees an FSC of −1 at shell 0, writes an all-zero map and reports 999 Å (also when it rejects a mask and falls back to unmasked). Use a mask with --force_mask, or for an unmasked run add the same constant to both halves (never before masking)";
  return { level: "warning", check: "halfmaps/zero_mean", message: msg + "." };
}

/** Dip-band null at or above this in a dip shell: (m - n) / (1 - n) is ill-conditioned, the dip untestable. */
export const DIP_NULL_MAX = 0.8;

/** Crossing / claimed-resolution warnings for the headline curve (same as the CLI's _curve_findings). */
function curveWarnings(F, s, claimed, nyq, label, tolerance, band) {
  const out = [];
  const w = (check, message) => out.push({ level: "warning", check, message });
  if (band) {
    const edge = 1 / F[F.length - 1], dk = F[0];
    if (s.res_0143 == null || 1 / s.res_0143 >= F[F.length - 1] - dk) {
      const where = s.res_0143 == null ? "never drops below 0.143 before" : `crosses 0.143 at ${s.res_0143.toFixed(2)} Å, at`;
      w("fsc/band_edge", `FSC (${label}) ${where} the band limit of the half maps (${edge.toFixed(2)} Å): the crossing reflects the low-pass filter, not the resolution (a mask spreads in-band signal past the filter edge, which phase randomisation cannot remove).`);
      return out;
    }
  } else if (s.res_0143 == null) {
    w("fsc/nyquist", `FSC never drops below 0.143 before Nyquist (${nyq.toFixed(2)} Å): the half maps may not be independent, or the map is over-binned.`);
    return out;
  }
  if (claimed) {
    const rel = Math.abs(s.res_0143 - claimed) / claimed;
    if (rel > tolerance) w("fsc/claimed", `Claimed resolution ${claimed.toFixed(2)} Å differs from the half-map FSC = 0.143 estimate ${s.res_0143.toFixed(2)} Å by ${Math.round(100 * rel)}% (${label}).`);
  }
  return out;
}

/**
 * Findings for a computed half-map FSC, same rules as `emdb-predep check`.
 * res = {freq, spacing, curves: {unmasked, masked?, random?, dipNull?}, randShell?, band?, dip?, mask?};
 * claimed in Å or null. Crossings and shape checks stop at the band limit of filtered half maps; with
 * an early dip, the dip shells of the masked curve are tested against the dip-band null.
 * Returns {summary, label, nyquist, band, findings, curves} with curves.corrected (RELION) and
 * curves.tested (headline: corrected, dip shells tested) when a mask was used.
 */
export const DETAILS_CAUSE = "[say what causes the dip, e.g. lattice or filament spacing, a filter, a mask]";
export const DETAILS_OUTSIDE = "[say what, e.g. solvent, a detergent micelle, neighbouring particles]";

/**
 * Draft text for the deposition's 3D reconstruction Details (_em_3d_reconstruction.details) when the
 * unmasked FSC dips below 0.143 and recovers (same as the CLI's dip_details_text, with Å for A).
 * masked: null (no mask, or untestable) or { tested, dip, res_0143 }.
 */
export function dipDetailsText(freq, ufsc, dip, band = null, masked = null, draws = 10) {
  if (!dip) return null;
  const end = band || ufsc.length, f = freq.slice(0, end), u = ufsc.slice(0, end);
  const [lo, hi] = dip;
  const lim = band ? `the band limit (${(1 / f[end - 1]).toFixed(1)} Å)` : `Nyquist (${(1 / f[end - 1]).toFixed(1)} Å)`;
  const reach = (c) => { const r = lastCrossing(f, c); return r != null ? `crosses 0.143 for the last time at ${r.toFixed(1)} Å` : `stays above 0.143 up to ${lim}`; };
  const first = crossing(f, u, () => 0.143);
  const txt = `The unmasked half-map FSC (as in the EMDB validation report) falls below 0.143 between ${(1 / f[lo - 1]).toFixed(1)} and ${(1 / f[hi - 1]).toFixed(1)} Å, then recovers and ${reach(u)}. `;
  const understates = `a resolution read from its first 0.143 crossing (${first.toFixed(1)} Å) understates the information in the map`;
  const how = `randomising the phases of only those shells and comparing within the mask (averaged over ${draws} random draws)`;
  if (!masked) return txt + `${DETAILS_CAUSE}. The FSC beyond the dip is real, so ${understates}.`;
  const tested = masked.tested.slice(0, end);
  if (masked.dip) return txt + `${DETAILS_CAUSE}. The dip was tested by ${how}; it persists, so it is a property of the data, not of the mask. The FSC beyond the dip is real nonetheless: the masked, phase-randomisation corrected FSC ${reach(tested)}, so ${understates}.`;
  const r = masked.res_0143, at = r != null ? `crosses 0.143 at ${r.toFixed(1)} Å` : `stays above 0.143 up to ${lim}`;
  return txt + `Within the mask the dip is absent: after ${how} the FSC stays above 0.143 through those shells, and the masked, phase-randomisation corrected FSC ${at}. The dip in the unmasked FSC therefore comes from density outside the mask ${DETAILS_OUTSIDE} and does not reflect the information in the masked map.`;
}

export const DETAILS_INTRO = "Suggested text for the deposition's 3D reconstruction Details field (_em_3d_reconstruction.details), so readers of the validation report know the FSC dip does not limit the map. Edit it, and fill in the cause, before use: ";

export function halfmapFindings(res, claimed, tolerance = 0.1) {
  const band = res.band ?? null, n = band || res.freq.length;
  const F = res.freq.slice(0, n), shell = F.map((_, k) => k + 1);
  const nyq = 2 * Math.max(...res.spacing);
  const curves = { ...res.curves };
  const out = [];
  const zero = (res.meanRel || []).map((r) => Math.abs(r) < ZERO_MEAN_REL);
  if (band) {
    let msg = `The half maps carry no signal beyond ${(1 / res.freq[band - 1]).toFixed(2)} Å (shell power falls by more than 10⁸): they were low-pass filtered. FSC values beyond that are round-off, so crossings and curve-shape checks stop there. EMDB expects unfiltered half maps; its Validation Analysis will still compute its flags on the round-off`;
    if (zero.length === 2 && zero.every(Boolean) && res.box && Math.abs(band - stopgapBandShell(res.box)) <= 1)
      msg += ". This matches STOPGAP's fixed output filter (low-pass at box/2 − 4 Fourier pixels with a soft edge, and the mean removed), which every STOPGAP half map gets: STOPGAP cannot write unfiltered half maps as it stands";
    out.push({ level: "warning", check: "fsc/band_limited", message: msg + "." });
  }
  if (zero.some(Boolean)) out.push(zeroMeanWarning(res.meanRel, zero));
  let label = "unmasked", fsc = curves.unmasked;
  if (curves.masked) {
    curves.corrected = res.randShell ? correctedFsc(curves.masked, curves.random, res.randShell) : curves.masked.slice();
    curves.tested = curves.corrected.slice();
    label = "masked, phase-randomisation corrected";
    if (res.dip && curves.dipNull) {
      const [lo, hi] = res.dip;
      for (let i = lo - 1; i < hi; i++) { const m = curves.masked[i], nn = curves.dipNull[i]; curves.tested[i] = nn < 1 ? Math.max(-1, (m - nn) / (1 - nn)) : 0; }   // clipped: see the CLI
      label += `; dip shells ${lo}-${hi} tested by randomising only them`;   // (same label as the CLI)
    }
    fsc = curves.tested;
  }
  const s = fscSummary(F, fsc.slice(0, n), shell);
  if (!s) return { summary: null, label, nyquist: nyq, band, curves, findings: [{ level: "warning", check: "fsc/short", message: "Too few Fourier shells to analyse" }] };
  s.nyquist = nyq;
  s.band_limit = band ? 1 / res.freq[band - 1] : null;
  out.push(...curveWarnings(F, s, claimed, nyq, label, tolerance, band));
  if (curves.masked) {
    const resMasked = fscSummary(F, curves.masked.slice(0, n), shell)?.res_0143 ?? null;
    let rAt = null;
    if (res.randShell && curves.random) {
      let i = res.freq.length - 1;
      if (s.res_0143 != null) { let best = Infinity; res.freq.forEach((f, k) => { const d = Math.abs(f - 1 / s.res_0143); if (d < best) { best = d; i = k; } }); }
      rAt = i + 1 >= res.randShell + 2 ? curves.random[i] : null;
    }
    s.res_0143_masked_uncorrected = resMasked;
    out.push(...maskWarnings(res.mask, rAt, resMasked, s.res_0143));
    out.push(...leakageWarnings(res.mask, res.freq, curves.masked, curves.corrected, band, res.freq.length));
    const t = curves.tested.slice(0, n);
    s.dip = hasDip(t);
    s.dip_relion_curve = hasDip(curves.corrected.slice(0, n));
    s.res_0143_last = lastCrossing(F, t);
    s.dip_testable = true;
    if (res.dip && curves.dipNull) {
      const [lo, hi] = res.dip, worst = Math.max(...curves.dipNull.slice(lo - 1, hi));
      if (worst >= DIP_NULL_MAX) {
        s.dip_testable = false; s.dip = null;
        out.push({ level: "warning", check: "mask/dip_untestable", message: `The unmasked FSC dips below 0.143 at ${(1 / res.freq[lo - 1]).toFixed(1)}-${(1 / res.freq[hi - 1]).toFixed(1)} Å, but with this mask randomising only those shells still leaves an FSC of ${worst.toFixed(2)} there: the mask itself makes the dip shells correlate, so whether the dip is real cannot be tested. The mask is too tight; use a wider or softer one, or the unmasked FSC.` });
      }
    }
    if (res.dip && s.dip_testable && s.dip && !s.dip_relion_curve) {
      const [lo, hi] = res.dip;
      out.push({ level: "warning", check: "mask/dip_hidden", message: `The unmasked FSC dips below 0.143 at ${(1 / res.freq[lo - 1]).toFixed(1)}-${(1 / res.freq[hi - 1]).toFixed(1)} Å. The mask makes the dip disappear, but randomising only those shells shows the masked FSC there comes from stronger shells leaking through the mask: the dip is real and the mask only hides it.` });
    }
  }
  const uc = curves.unmasked.slice(0, n);
  const u143 = fscSummary(F, uc, shell)?.res_0143 ?? null;
  out.push(...shapeWarnings(shapeMetrics(uc), u143 == null, !!band));
  if (claimed && claimed < nyq) out.push({ level: "warning", check: "fsc/claimed_nyquist", message: `Claimed resolution ${claimed.toFixed(2)} Å is finer than Nyquist ${nyq.toFixed(2)} Å.` });
  const mk = curves.masked && s.dip_testable ? { tested: curves.tested, dip: s.dip, res_0143: s.res_0143 } : null;
  const details = dipDetailsText(res.freq, curves.unmasked, res.dip, band, mk, res.draws ?? 10);
  if (details) out.push({ level: "info", check: "deposit/details_text", message: DETAILS_INTRO + details, text: details });
  return { summary: s, label, nyquist: nyq, band, curves, findings: out };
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

const ROW_FLAGS = (c) => c.startsWith("mask/") || c === "fsc/claimed" || c === "fsc/nyquist" || c === "fsc/band_edge";

/**
 * Table rows for a mask radius search result (from maskSearch): per radius the headline (dip-tested,
 * corrected) crossings, first and last 0.143 crossing, dip, uncorrected 0.143 and flags (same as the
 * CLI's table). Crossings stop at the band limit of filtered half maps.
 */
export function maskSearchRows(res, claimed) {
  const n = res.band || res.freq.length;
  const F = res.freq.slice(0, n), shell = F.map((_, k) => k + 1), uc = res.curves.unmasked.slice(0, n);
  const unmasked = { ...fscSummary(F, uc, shell), res_0143_last: lastCrossing(F, uc), dip: hasDip(uc) };
  const rows = res.rows.map((row) => {
    const r = halfmapFindings({ freq: res.freq, spacing: res.spacing, randShell: res.randShell, band: res.band, dip: res.dip, mask: row.mask,
      curves: { unmasked: res.curves.unmasked, ...row.curves } }, claimed);
    return { radius: row.radius, ...r.summary, res_0143_uncorrected: r.summary?.res_0143_masked_uncorrected ?? null,
      mask: row.mask, corrected: r.curves.corrected, tested: r.curves.tested,
      flags: r.findings.map((x) => x.check).filter(ROW_FLAGS).sort() };
  });
  return { unmasked, rows };
}
