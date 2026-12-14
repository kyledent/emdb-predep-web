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
