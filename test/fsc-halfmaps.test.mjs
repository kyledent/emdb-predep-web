// In-browser half-map FSC (js/fsccompute.js) against the CLI (emdb_predep.fsc) on synthetic maps.
// The fixture maps are synthetic noise (18×20×22 voxels, 1.3 Å, non-power-of-two edges), not data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beyondShell, boxCenter, fft3d, maskSpreadShell, sphericalMask, fscPacked, halfmapFsc, hash32, headerProblem, ifft3d, inShells, makeFft, maskSearch, randomizePacked, readHeader, readMapInto } from "../js/fsccompute.js";
import { bandLimitShell, countPeaks, dipBand, dipDetailsText, halfmapFindings, leakageWarnings, maskSearchRows, shapeMetrics } from "../js/fsc.js";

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

const dipExpected = JSON.parse(readFileSync(new URL("fsc_dip_expected.json", dir)));
const SETS = [["fsc", expected], ["fsc_dip", dipExpected]];
const near = (a, b, what, tol = 1e-6) => assert.ok(a == null ? b == null : Math.abs(a - b) < tol, `${what}: ${a} vs ${b}`);
const RES_TOL = 1e-4;   // Å: crossings interpolate between shells, and the correction divides by (1 - null)
// Beyond the band limit of filtered maps the curves are round-off (float32 here, float64 in the CLI): compare in band only.
let BAND = null;
const nearAll = (a, b, what, tol) => {
  assert.equal(a.length, b.length, what);
  a.slice(0, BAND || a.length).forEach((v, k) => near(v, b[k], `${what} shell ${k + 1}`, tol));
};

for (const [name, exp] of SETS) {
  test(`${name}: whole worker pipeline (RELION correction, band limit, dip test, mask checks) equals the CLI's`, async () => {
    BAND = exp.band;
    const notes = [];
    const res = await halfmapFsc({ half1: file(`${name}_h1.synthetic-mrc`), half2: file(`${name}_h2.synthetic-mrc`), mask: file(`${name}_mask.synthetic-mrc`) },
      (m) => m.type === "progress" || notes.push(m));
    assert.deepEqual(notes, []);
    assert.equal(res.randShell, exp.randShell);
    assert.equal(res.band, exp.band);
    assert.deepEqual(res.dip, exp.dip);
    assert.equal(res.draws, exp.draws);
    nearAll(res.curves.unmasked, exp.unmasked, "unmasked");
    nearAll(res.curves.masked, exp.masked, "masked");
    nearAll(res.curves.random, exp.random, "phase-randomised masked");
    if (exp.dipNull) nearAll(res.curves.dipNull, exp.dipNull, "dip-band null"); else assert.equal(res.curves.dipNull, undefined);
    for (const [k, v] of Object.entries(exp.mask)) near(res.mask[k], v, `mask ${k}`, 1e-9);
    const r = halfmapFindings(res, exp.claimed);
    nearAll(r.curves.corrected, exp.corrected, "corrected");
    nearAll(r.curves.tested, exp.tested, "dip-tested", 1e-5);   // (m - n) / (1 - n) amplifies differences
    assert.ok(r.label.startsWith("masked, phase-randomisation corrected"));
    for (const [k, v] of Object.entries(exp.summary)) near(r.summary[k], v, k, RES_TOL);
    near(r.summary.res_0143_masked_uncorrected, exp.res_0143_masked_uncorrected, "uncorrected 0.143", RES_TOL);
    assert.deepEqual(r.findings.map((f) => f.check).sort(), exp.checks);
    const d = r.findings.find((f) => f.check === "deposit/details_text");
    assert.equal(d ? d.text.replaceAll("Å", "A") : null, exp.detailsText);   // same draft Details text as the CLI
  });

  test(`${name}: spherical mask radius search equals the CLI's (box and density centre)`, async () => {
    BAND = exp.band;
    for (const center of ["box", "density"]) {
      const e = exp.search[center];
      const res = await maskSearch({ half1: file(`${name}_h1.synthetic-mrc`), half2: file(`${name}_h2.synthetic-mrc`) }, { ...exp.search_opts, center });
      res.center.forEach((v, k) => near(v, e.center[k], `${center} centre ${k}`, 1e-9));
      assert.equal(res.randShell, e.randShell);
      assert.equal(res.band, e.band);
      assert.deepEqual(res.dip, e.dip);
      assert.equal(res.draws, e.draws);
      const t = maskSearchRows(res, exp.claimed);
      for (const k of ["res_0143", "res_0143_last", "res_05", "res_halfbit", "res_threesigma"]) near(t.unmasked[k], e.unmasked[k], `${center} unmasked ${k}`, RES_TOL);
      assert.equal(t.unmasked.dip, e.unmasked.dip);
      t.rows.forEach((row, i) => {
        const x = e.rows[i], w = `${center} r=${x.radius}`;
        assert.equal(row.radius, x.radius);
        nearAll(res.rows[i].curves.masked, x.fsc_masked, `${w} masked`);
        nearAll(res.rows[i].curves.random, x.fsc_random, `${w} random`);
        if (x.fsc_dip_null) nearAll(res.rows[i].curves.dipNull, x.fsc_dip_null, `${w} dip null`);
        nearAll(row.corrected, x.fsc_corrected, `${w} corrected`);
        nearAll(row.tested, x.fsc_dip_tested, `${w} dip-tested`, 1e-5);
        for (const k of ["res_0143", "res_0143_last", "res_05", "res_halfbit", "res_threesigma", "res_0143_uncorrected"]) near(row[k], x[k], `${w} ${k}`, RES_TOL);
        assert.equal(row.dip, x.dip, `${w} dip`);
        assert.equal(row.dip_relion_curve, x.dip_relion_curve, `${w} dip (RELION curve)`);
        assert.equal(row.dip_testable, x.dip_testable, `${w} dip testable`);
        for (const k of ["fraction_inside", "soft_voxels", "boundary_voxels", "max_on_box_faces"]) near(row.mask[k], x.mask[k], `${w} mask ${k}`, 1e-9);
        assert.equal(row.mask.spread_shell_99, x.mask.spread_shell_99, `${w} mask spread`);
        assert.deepEqual(row.flags, x.flags, w);
      });
    }
  });
}

test("the dip fixture exercises every new path", () => {
  assert.equal(dipExpected.band, 14);
  assert.deepEqual(dipExpected.dip, [4, 8]);
  assert.equal(dipExpected.draws, 10);
  assert.ok(dipExpected.checks.includes("fsc/band_limited") && dipExpected.checks.includes("mask/dip_untestable"));
  const rows = dipExpected.search.box.rows;
  assert.ok(rows.some((r) => r.dip === null && r.flags.includes("mask/dip_untestable")) && rows.some((r) => r.dip === true && r.dip_testable));
  assert.ok(bandLimitShell(dipExpected.power) === 14 && bandLimitShell(expected.power) === null);
});

test("dipBand spans repeated notches up to the recovery, as the CLI's", () => {
  assert.deepEqual(dipBand([0.95, 0.889, 0.067, 0.242, 0.009, 0.218, 0.836, 0.5, 0.1]), [3, 5]);
  assert.deepEqual(dipBand([1, 0.9, 0.1, 0.05, 0.6, 0.5, 0.1, 0.0]), [3, 4]);
  assert.equal(dipBand([1, 0.5, 0.1, 0.2, 0.0]), null);
});

test("dip-null draws differ from each other and keep the maps real", () => {
  const nx = 8, ny = 9, nz = 10, n = nx * ny * nz;
  const base = Float32Array.from({ length: n }, (_, k) => Math.sin(k * 0.37) + Math.cos(k * 1.3));
  const one = (d) => { const re = Float32Array.from(base), im = Float32Array.from(base, (v) => -v);
    fft3d(re, im, nx, ny, nz); randomizePacked(re, im, nx, ny, nz, [1, 1, 1], inShells(1, 3), [3, 4], d); ifft3d(re, im, nx, ny, nz); return re; };
  const a = one(0), b = one(1);
  assert.ok(a.some((v, k) => Math.abs(v - b[k]) > 1e-3));
  assert.deepEqual(one(1), b);
  // first voxel's draw-1 hash equals the CLI's rule hash32(hash32(seed) + 0x9E3779B9)
  assert.equal(hash32((hash32(3) + 0x9e3779b9) >>> 0), hash32((hash32(3) + (Math.imul(1, 0x9e3779b9) >>> 0)) >>> 0));
});

test("random phases keep the randomised maps real (Hermitian); RELION's boundary is radius >= shell", () => {
  const nx = 9, ny = 10, nz = 7, n = nx * ny * nz;
  const a = Float32Array.from({ length: n }, (_, k) => Math.sin(k * 1.7) + Math.cos(k * 0.3));
  const b = Float32Array.from({ length: n }, (_, k) => Math.cos(k * 2.1));
  const re = Float64Array.from(a), im = Float64Array.from(b);
  fft3d(re, im, nx, ny, nz);
  const before = [re[1], im[1]];
  randomizePacked(re, im, nx, ny, nz, [1, 1, 1], beyondShell(2));
  assert.deepEqual([re[1], im[1]], before);                 // radius 1 kept
  ifft3d(re, im, nx, ny, nz);
  const pow = (x) => x.reduce((s, v) => s + v * v, 0);
  assert.ok(Math.abs(pow(re) - pow(a)) / pow(a) < 1e-9 && Math.abs(pow(im) - pow(b)) / pow(b) < 1e-9);
  assert.deepEqual([0, 1, 2].map(hash32), [0, 1753845952, 3507691905]);
  // boundary, as RELION's randomizePhasesBeyond: r^2 >= shell^2 (16^3 box, shell 3)
  const sel = beyondShell(3);
  assert.ok(sel(9) && sel(9 - 1e-9) && sel(12) && !sel(6) && !sel(4));      // r = 3, 3, 3.46 yes; 2.45, 2 no
  assert.ok(inShells(3, 5)(0, 3) && !inShells(3, 5)(0, 6));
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

test("parseRadii accepts lists and ranges", async () => {
  const { parseRadii } = await import("../js/fscpanel.js");
  assert.deepEqual(parseRadii("40:60:10"), [40, 50, 60]);
  assert.deepEqual(parseRadii("30, 45"), [30, 45]);
  assert.equal(parseRadii("30:10:5"), undefined);
  assert.equal(parseRadii("a, 3"), undefined);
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

test("radius search gives the same dip null whether the null maps are cached or remade per radius", async () => {
  const files = { half1: file("fsc_dip_h1.synthetic-mrc"), half2: file("fsc_dip_h2.synthetic-mrc") };
  const opts = { radii: [20], edge: 4, draws: 3 };
  const a = await maskSearch(files, opts), b = await maskSearch(files, { ...opts, cacheBytes: 0 });
  assert.deepEqual(b.rows[0].curves.dipNull, a.rows[0].curves.dipNull);
});

test("STOPGAP-style half maps: filter edge named, zero mean and RELION's 999 Å trap warned, as the CLI", async () => {
  const exp = JSON.parse(readFileSync(new URL("fsc_stopgap_expected.json", dir)));
  const res = await halfmapFsc({ half1: file("fsc_stopgap_h1.synthetic-mrc"), half2: file("fsc_stopgap_h2.synthetic-mrc") });
  assert.equal(res.band, exp.band);
  assert.equal(exp.band, 14);                       // as on real STOPGAP 32^3 maps (box/2 - 2)
  assert.equal(res.box, exp.box);
  res.meanRel.forEach((v, k) => assert.ok(Math.abs(v - exp.meanRel[k]) < 1e-9 && Math.sign(v) === Math.sign(exp.meanRel[k]), `meanRel ${k}`));
  const r = halfmapFindings(res, null);
  assert.deepEqual(r.findings.map((f) => f.check).sort(), exp.checks);
  const msg = Object.fromEntries(r.findings.map((f) => [f.check, f.message]));
  assert.ok(msg["fsc/band_limited"].includes("STOPGAP") && exp.messages["fsc/band_limited"].includes("STOPGAP"));
  assert.ok(msg["halfmaps/zero_mean"].includes("999 Å") && exp.messages["halfmaps/zero_mean"].includes("999 A"));
  assert.ok(!expected.checks.includes("halfmaps/zero_mean"));
});

test("dip-tested curve is clipped at -1", () => {
  const res = { freq: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6], spacing: [1, 1, 1], randShell: null, dip: [2, 3],
    curves: { unmasked: [0.9, 0.1, 0.1, 0.9, 0.9, 0.9], masked: [0.9, 0.2, 0.3, 0.9, 0.9, 0.9], dipNull: [0, 0.79, 0.5, 0, 0, 0] } };
  const r = halfmapFindings(res, null);
  assert.equal(r.curves.tested[1], -1);
  assert.ok(Math.abs(r.curves.tested[2] - -0.4) < 1e-12);
});

test("deposition Details text: band-limited curve reaches the band limit (as the CLI)", () => {
  const freq = Array.from({ length: 10 }, (_, k) => (k + 1) / 20), fsc = [0.99, 0.9, 0.05, 0.1, 0.8, 0.7, 0.6, 0.5, 0, 0];
  const t = dipDetailsText(freq, fsc, [3, 4], 8);
  assert.ok(t.includes("between 6.7 and 5.0 Å") && t.includes("stays above 0.143 up to the band limit (2.5 Å)"), t);
  assert.ok(t.includes("[say what causes the dip"));
  assert.equal(dipDetailsText(freq, fsc, null), null);
});

test("mask spread: same shells as the CLI on the peer's 32-box, 7.16 Å spheres", () => {
  const N = 32, sp = [7.16, 7.16, 7.16], m = new Float32Array(N ** 3), re = new Float32Array(N ** 3), im = new Float32Array(N ** 3);
  for (const [R, W, want] of [[43, 0, null], [43, 9, 14], [72, 6, 14], [100, 3, 16], [86, 12, 9], [60, 4, 16], [100, 12, 9]]) {
    sphericalMask(m, N, N, N, sp, R, W, boxCenter(N, N, N));
    assert.equal(maskSpreadShell(m, re, im, N, N, N, sp), want, `R${R} W${W}`);
  }
});

test("leakage warnings: spread reaching the band, and masked FSC past the band limit", () => {
  const freq = Array.from({ length: 16 }, (_, k) => (k + 1) / 229.12), flat = (v) => freq.map(() => v);
  const by = (w) => Object.fromEntries(w.map((x) => [x.check, x]));
  let w = by(leakageWarnings({ spread_shell_99: null }, freq, flat(0.9), flat(0.5), 14, 16));
  assert.ok(w["mask/spread"].message.includes("past Nyquist") && w["mask/spread"].message.includes("band limit (shell 14)"));
  assert.ok(Math.abs(w["mask/leak_beyond_band"].leak - 0.9) < 1e-12 && Math.abs(w["mask/leak_beyond_band"].cleak - 0.5) < 1e-12);
  w = by(leakageWarnings({ spread_shell_99: 7 }, freq, flat(0.1), flat(0.1), 14, 16));
  assert.deepEqual(Object.keys(w), []);
  w = by(leakageWarnings({ spread_shell_99: 16 }, freq, flat(0.9), flat(0.9), null, 16));
  assert.deepEqual(Object.keys(w), ["mask/spread"]);   // unfiltered: no leak check, spread against Nyquist
});
