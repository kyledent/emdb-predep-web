// In-browser half-map FSC (js/fsccompute.js) against the CLI (emdb_predep.fsc) on synthetic maps.
// The fixture maps are synthetic noise (18×20×22 voxels, 1.3 Å, non-power-of-two edges), not data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fft3d, fscPacked, headerProblem, makeFft, readHeader, readMapInto } from "../js/fsccompute.js";
import { countPeaks, halfmapFindings, shapeMetrics } from "../js/fsc.js";

const dir = new URL("./fixtures/", import.meta.url);
const file = (n) => new File([readFileSync(new URL(n, dir))], n);
const expected = JSON.parse(readFileSync(new URL("fsc_expected.json", dir)));

function naiveDft(re, im, sign = -1) {
  const n = re.length, or = new Float64Array(n), oi = new Float64Array(n);
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) {
    const a = (sign * 2 * Math.PI * j * k) / n;
    or[k] += re[j] * Math.cos(a) - im[j] * Math.sin(a); oi[k] += re[j] * Math.sin(a) + im[j] * Math.cos(a);
  }
  return [or, oi];
}

test("1D FFT matches a direct DFT for power-of-two and other lengths", () => {
  for (const n of [1, 2, 8, 64, 3, 5, 12, 30, 45, 97]) {
    const re = Float64Array.from({ length: n }, (_, k) => Math.sin(k * 1.7) + 0.3 * k);
    const im = Float64Array.from({ length: n }, (_, k) => Math.cos(k * 0.9));
    const [er, ei] = naiveDft(re, im);
    makeFft(n).run(re, im);
    for (let k = 0; k < n; k++) { assert.ok(Math.abs(re[k] - er[k]) < 1e-8 * n, `n=${n}`); assert.ok(Math.abs(im[k] - ei[k]) < 1e-8 * n); }
  }
});

test("3D FFT of a single voxel is a plane wave", () => {
  const [nx, ny, nz] = [6, 5, 4], re = new Float32Array(nx * ny * nz), im = new Float32Array(re.length);
  re[(1 * ny + 2) * nx + 3] = 1;   // z=1, y=2, x=3
  fft3d(re, im, nx, ny, nz);
  const z = 2, y = 1, x = 4, p = (z * ny + y) * nx + x;
  const a = -2 * Math.PI * (3 * x / nx + 2 * y / ny + 1 * z / nz);
  assert.ok(Math.abs(re[p] - Math.cos(a)) < 1e-6 && Math.abs(im[p] - Math.sin(a)) < 1e-6);
});

test("half-map FSC equals the CLI's on the same files (unmasked and masked)", async () => {
  const h1 = file("fsc_h1.synthetic-mrc"), h2 = file("fsc_h2.synthetic-mrc"), m = file("fsc_mask.synthetic-mrc");
  const hd = await readHeader(h1);
  assert.equal(headerProblem(hd, await readHeader(h2)), null);
  const n = hd.nx * hd.ny * hd.nz;
  const mask = new Float32Array(n);
  await readMapInto(m, await readHeader(m), mask);   // int8 mode
  const run = async (mul) => {
    const re = new Float32Array(n), im = new Float32Array(n);
    await readMapInto(h1, hd, re, mul); await readMapInto(h2, hd, im, mul);
    return fscPacked(re, im, hd.nx, hd.ny, hd.nz, hd.spacing);
  };
  const u = await run(null), mk = await run(mask);
  assert.equal(u.freq.length, expected.freq.length);
  u.freq.forEach((f, k) => assert.ok(Math.abs(f - expected.freq[k]) < 1e-9));
  u.fsc.forEach((v, k) => assert.ok(Math.abs(v - expected.unmasked[k]) < 1e-6, `unmasked shell ${k + 1}`));
  mk.fsc.forEach((v, k) => assert.ok(Math.abs(v - expected.masked[k]) < 1e-6, `masked shell ${k + 1}`));

  const r = halfmapFindings({ freq: u.freq, curves: { unmasked: u.fsc, masked: mk.fsc }, spacing: hd.spacing }, expected.claimed);
  for (const [k, v] of Object.entries(expected.summary)) {
    if (v == null) assert.equal(r.summary[k], null, k); else assert.ok(Math.abs(r.summary[k] - v) < 1e-6, k);
  }
  assert.deepEqual(r.findings.map((f) => f.check).sort(), expected.checks);
});

test("mismatched half maps are refused before any work", () => {
  const a = { nx: 10, ny: 10, nz: 10, spacing: [1, 1, 1] };
  assert.match(headerProblem(a, { ...a, nz: 12 }), /different boxes/);
  assert.match(headerProblem(a, { ...a, spacing: [1.1, 1.1, 1.1] }), /voxel sizes/);
});

test("shape metrics and peak counting follow VA", () => {
  const x = Array.from({ length: 120 }, (_, i) => (i * 6 * Math.PI) / 119);
  assert.equal(countPeaks(x.map(Math.sin)), 3);
  assert.equal(countPeaks(x.map((v) => 0.02 * Math.sin(v))), 0);
  const cliff = [...Array(10).fill(1), ...Array(15).fill(0)];
  assert.ok(shapeMetrics(cliff).largest_gradient > 0.1);
});
