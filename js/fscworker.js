// Background worker: half-map FSC from local files. Nothing is sent anywhere; the files are
// read from disk with File.slice and the results are posted back to the page.
import { fscPacked, headerProblem, readHeader, readMapInto } from "./fsccompute.js?v=77bdccce4b";

self.onmessage = async ({ data: { half1, half2, mask } }) => {
  const post = (m) => self.postMessage(m);
  try {
    const h1 = await readHeader(half1), h2 = await readHeader(half2);
    const bad = headerProblem(h1, h2);
    if (bad) throw new Error(bad);
    const { nx, ny, nz, spacing } = h1, n = nx * ny * nz;
    let m = null;
    if (mask) {
      const hm = await readHeader(mask);
      if (hm.nx === nx && hm.ny === ny && hm.nz === nz) { m = new Float32Array(n); await readMapInto(mask, hm, m); }
      else post({ type: "note", text: `Mask ${mask.name} has a different box (${hm.nx}×${hm.ny}×${hm.nz}); computing the unmasked FSC only` });
    }
    const passes = m ? ["unmasked", "masked"] : ["unmasked"];
    const result = { nx, ny, nz, spacing, curves: {} };
    for (const [p, label] of passes.entries()) {
      const re = new Float32Array(n), im = new Float32Array(n);
      const stage = (s, frac) => post({ type: "progress", stage: s, value: (p + frac) / passes.length });
      stage(`reading ${half1.name} (${label})`, 0);
      if (await readMapInto(half1, h1, re, label === "masked" ? m : null)) throw new Error(`${half1.name} contains NaN values`);
      stage(`reading ${half2.name} (${label})`, 0.05);
      if (await readMapInto(half2, h2, im, label === "masked" ? m : null)) throw new Error(`${half2.name} contains NaN values`);
      const { freq, fsc } = fscPacked(re, im, nx, ny, nz, spacing, (f) => stage(`Fourier transform (${label})`, 0.1 + 0.85 * f));
      result.freq = freq;
      result.curves[label] = fsc;
    }
    post({ type: "done", result });
  } catch (err) {
    post({ type: "error", text: err.message || String(err) });
  }
};
