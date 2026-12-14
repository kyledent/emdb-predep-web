// In-browser half-map FSC (js/fsccompute.js) against the CLI (emdb_predep.fsc) on synthetic maps.
// The fixture maps are synthetic noise (18×20×22 voxels, 1.3 Å, non-power-of-two edges), not data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fft3d, fscPacked, halfmapFsc, hash32, headerProblem, ifft3d, makeFft, randomizePacked, readHeader, readMapInto } from "../js/fsccompute.js";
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

});

test("phase-randomisation correction and mask checks equal the CLI's (whole worker pipeline)", async () => {
  const notes = [];
  const res = await halfmapFsc({ half1: file("fsc_h1.synthetic-mrc"), half2: file("fsc_h2.synthetic-mrc"), mask: file("fsc_mask.synthetic-mrc") },
    (m) => m.type === "progress" || notes.push(m));
  assert.deepEqual(notes, []);
  assert.equal(res.randShell, expected.randShell);
  const near = (a, b, what) => a.forEach((v, k) => assert.ok(Math.abs(v - b[k]) < 1e-6, `${what} shell ${k + 1}: ${v} vs ${b[k]}`));
  near(res.curves.unmasked, expected.unmasked, "unmasked");
  near(res.curves.masked, expected.masked, "masked");
  near(res.curves.random, expected.random, "phase-randomised masked");
  for (const [k, v] of Object.entries(expected.mask)) {
    if (v == null) assert.equal(res.mask[k], null, k); else assert.ok(Math.abs(res.mask[k] - v) < 1e-9, `mask ${k}: ${res.mask[k]} vs ${v}`);
  }
  const r = halfmapFindings(res, expected.claimed);
  near(r.curves.corrected, expected.corrected, "corrected");
  assert.equal(r.label, "masked, phase-randomisation corrected");
  for (const [k, v] of Object.entries(expected.summary)) {
    if (v == null) assert.equal(r.summary[k], null, k); else assert.ok(Math.abs(r.summary[k] - v) < 1e-6, k);
  }
  assert.ok(Math.abs(r.summary.res_0143_masked_uncorrected - expected.res_0143_masked_uncorrected) < 1e-6);
  assert.deepEqual(r.findings.map((f) => f.check).sort(), expected.checks);
});

test("random phases keep the randomised maps real (Hermitian) and leave low shells alone", () => {
  const nx = 9, ny = 10, nz = 7, n = nx * ny * nz;
  const a = Float32Array.from({ length: n }, (_, k) => Math.sin(k * 1.7) + Math.cos(k * 0.3));
  const b = Float32Array.from({ length: n }, (_, k) => Math.cos(k * 2.1));
  const re = Float64Array.from(a), im = Float64Array.from(b);
  fft3d(re, im, nx, ny, nz);
  const before = [re[1], im[1]];
  randomizePacked(re, im, nx, ny, nz, [1, 1, 1], 1);
  assert.deepEqual([re[1], im[1]], before);                 // shell 1 untouched
  ifft3d(re, im, nx, ny, nz);
  // the real and imaginary parts are the two randomised real maps; check they kept the power
  const pow = (x) => x.reduce((s, v) => s + v * v, 0);
  assert.ok(Math.abs(pow(re) - pow(a)) / pow(a) < 1e-9 && Math.abs(pow(im) - pow(b)) / pow(b) < 1e-9);
  assert.deepEqual([0, 1, 2].map(hash32), [0, 1753845952, 3507691905]);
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

test("spherical mask radius search equals the CLI's (fsc-mask-search), box and density centre", async () => {
  const { maskSearch } = await import("../js/fsccompute.js");
  const { maskSearchRows } = await import("../js/fsc.js");
  const { parseRadii } = await import("../js/fscpanel.js");
  const near = (a, b, what, tol = 1e-6) => assert.ok(a == null ? b == null : Math.abs(a - b) < tol, `${what}: ${a} vs ${b}`);
  for (const center of ["box", "density"]) {
    const exp = expected.search[center];
    const res = await maskSearch({ half1: file("fsc_h1.synthetic-mrc"), half2: file("fsc_h2.synthetic-mrc") },
      { ...expected.search_opts, center });
    res.center.forEach((v, k) => near(v, exp.center[k], `${center} centre ${k}`, 1e-9));
    assert.equal(res.randShell, exp.randShell);
    const t = maskSearchRows(res, expected.claimed);
    for (const k of ["res_0143", "res_0143_last", "res_05", "res_halfbit", "res_threesigma"]) near(t.unmasked[k], exp.unmasked[k], `${center} unmasked ${k}`);
    assert.equal(t.unmasked.dip, exp.unmasked.dip);
    t.rows.forEach((row, i) => {
      const e = exp.rows[i], w = `${center} r=${e.radius}`;
      assert.equal(row.radius, e.radius);
      res.rows[i].curves.masked.forEach((v, k) => near(v, exp.masked[i][k], `${w} masked shell ${k + 1}`));
      res.rows[i].curves.random.forEach((v, k) => near(v, e.fsc_random[k], `${w} random shell ${k + 1}`));
      row.corrected.forEach((v, k) => near(v, e.fsc_corrected[k], `${w} corrected shell ${k + 1}`));
      for (const k of ["res_0143", "res_0143_last", "res_05", "res_halfbit", "res_threesigma", "res_0143_uncorrected"]) near(row[k], e[k], `${w} ${k}`);
      assert.equal(row.dip, e.dip, `${w} dip`);
      for (const k of ["fraction_inside", "soft_voxels", "boundary_voxels", "max_on_box_faces"]) near(row.mask[k], e.mask[k], `${w} mask ${k}`, 1e-9);
      assert.deepEqual(row.flags, e.flags, w);
    });
  }
  {
    assert.deepEqual(parseRadii("40:60:10"), [40, 50, 60]);
    assert.deepEqual(parseRadii("30, 45"), [30, 45]);
    assert.equal(parseRadii("30:10:5"), undefined);
    assert.equal(parseRadii("a, 3"), undefined);
  }
});

test("lastCrossing and hasDip match the CLI's helpers", async () => {
  const { lastCrossing, hasDip } = await import("../js/fsc.js");
  const freq = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => k / 16), fsc = [1, 0.9, 0.1, 0.05, 0.6, 0.5, 0.1, 0.0];
  assert.ok(hasDip(fsc) && !hasDip([1, 0.5, 0.1, 0.2, 0.0]));
  assert.ok(Math.abs(1 / lastCrossing(freq, fsc) - (freq[5] + (0.5 - 0.143) / 0.4 / 16)) < 1e-12);
  assert.equal(lastCrossing(freq, freq.map(() => 0.9)), null);
});

test("the worker imports only names fsccompute.js exports", async () => {
  const src = readFileSync(new URL("../js/fscworker.js", import.meta.url), "utf8");
  const names = src.match(/import \{([^}]*)\} from "\.\/fsccompute\.js/)[1].split(",").map((s) => s.trim());
  const mod = await import("../js/fsccompute.js");
  for (const n of names) assert.equal(typeof mod[n], "function", n);
  assert.ok(/data\.search \? await maskSearch/.test(src));
});
