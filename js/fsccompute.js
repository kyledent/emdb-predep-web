// Half-map FSC computed in the browser (runs in js/fscworker.js; also importable by Node tests).
// Port of emdb_predep.fsc.fsc_curve: same shells, same frequency grid, same rfft half-space
// weighting, so the curve matches `emdb-predep check` on the same maps.
//
// Memory: both half maps are packed into ONE complex volume (half1 real, half2 imaginary), so
// one 3D FFT gives both transforms: F1(k) = (Z(k) + conj Z(-k)) / 2, F2(k) = (Z(k) - conj Z(-k)) / 2i.
// That is 8 bytes per voxel, plus one map's raw data (≤ 4 bytes per voxel) while reading.
import { bandLimitShell, dipBand } from "./fsc.js?v=64427954c4";

export const BYTES_PER_VOXEL = 12;

// ---- MRC ---------------------------------------------------------------------------------
const MODES = { 0: [1, "Int8"], 1: [2, "Int16"], 2: [4, "Float32"], 6: [2, "Uint16"], 12: [2, "Float16"] };

/** Parse the 1024-byte MRC header. Data are (sections, rows, columns) = (z, y, x) as stored. */
export function parseMrcHeader(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, 1024);
  const stamp = dv.getUint8(212);
  let le = stamp !== 0x11;
  if (stamp === 0 && dv.getInt32(12, true) > 100) le = false;   // no machine stamp: guess from mode
  const i = (o) => dv.getInt32(o, le), f = (o) => dv.getFloat32(o, le);
  const nx = i(0), ny = i(4), nz = i(8), mode = i(12);
  const mx = i(28) || nx, my = i(32) || ny, mz = i(36) || nz;
  // Å per voxel along x, y, z, rounded to float32 as mrcfile's voxel_size is, so shell edges match the CLI
  const spacing = [Math.fround(f(40) / mx), Math.fround(f(44) / my), Math.fround(f(48) / mz)];
  return { nx, ny, nz, mode, le, spacing, offset: 1024 + Math.max(0, i(92)) };
}

async function readBytes(file, start, length) {
  if (!file.name.toLowerCase().endsWith(".gz")) return new Uint8Array(await file.slice(start, start + length).arrayBuffer());
  const reader = file.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const out = new Uint8Array(length);
  let pos = 0, filled = 0;
  while (filled < length) {
    const { value, done } = await reader.read();
    if (done) break;
    const from = Math.max(0, start - pos), to = Math.min(value.length, start + length - pos);
    if (to > from) { out.set(value.subarray(from, to), filled); filled += to - from; }
    pos += value.length;
  }
  reader.cancel().catch(() => {});
  if (filled < length) throw new Error(`${file.name}: file is shorter than its header says`);
  return out;
}

export async function readHeader(file) {
  const h = parseMrcHeader(await readBytes(file, 0, 1024));
  if (!(h.nx > 0 && h.ny > 0 && h.nz > 0)) throw new Error(`${file.name}: not an MRC/CCP4 map`);
  if (!MODES[h.mode]) throw new Error(`${file.name}: map mode ${h.mode} is not supported (use mode 2, float32)`);
  return h;
}

function f16(u) {
  const s = u & 0x8000 ? -1 : 1, e = (u >> 10) & 0x1f, m = u & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (m / 1024);
  if (e === 31) return m ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + m / 1024);
}

/** Read map values into out[0..n) (optionally multiplied by mul[]); returns whether any NaN was seen. */
export async function readMapInto(file, h, out, mul = null) {
  const n = h.nx * h.ny * h.nz;
  const [size, type] = MODES[h.mode];
  const bytes = await readBytes(file, h.offset, n * size);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let nan = false;
  const fast = h.le && type === "Float32" && bytes.byteOffset % 4 === 0 ? new Float32Array(bytes.buffer, bytes.byteOffset, n) : null;
  for (let k = 0; k < n; k++) {
    let v;
    if (fast) v = fast[k];
    else if (type === "Float16") v = f16(dv.getUint16(2 * k, h.le));
    else v = dv[`get${type}`](k * size, h.le);
    if (v !== v) nan = true;
    out[k] = mul ? v * mul[k] : v;
  }
  return nan;
}

// ---- FFT: radix-2 for powers of two, Bluestein for any other length ------------------------
class Radix2 {
  constructor(n) {
    this.n = n;
    this.cos = new Float64Array(n / 2); this.sin = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) { this.cos[k] = Math.cos((2 * Math.PI * k) / n); this.sin[k] = -Math.sin((2 * Math.PI * k) / n); }
    this.rev = new Uint32Array(n);
    for (let k = 0, bits = Math.log2(n); k < n; k++) {
      let r = 0; for (let b = 0, x = k; b < bits; b++, x >>= 1) r = (r << 1) | (x & 1);
      this.rev[k] = r;
    }
  }
  /** In-place forward transform (sign -1); inverse when inv. */
  run(re, im, inv = false) {
    const n = this.n, rev = this.rev, cs = this.cos, sn = this.sin, sg = inv ? -1 : 1;
    for (let k = 0; k < n; k++) {
      const r = rev[k];
      if (r > k) { let t = re[k]; re[k] = re[r]; re[r] = t; t = im[k]; im[k] = im[r]; im[r] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) {
        for (let j = 0, t = 0; j < half; j++, t += step) {
          const a = s + j, b = a + half;
          const wr = cs[t], wi = sg * sn[t];
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

class Bluestein {
  constructor(n) {
    this.n = n;
    let m = 1; while (m < 2 * n - 1) m <<= 1;
    this.m = m; this.fft = new Radix2(m);
    this.wr = new Float64Array(n); this.wi = new Float64Array(n);        // chirp exp(-i pi k^2 / n)
    for (let k = 0; k < n; k++) {
      const a = (Math.PI * ((k * k) % (2 * n))) / n;
      this.wr[k] = Math.cos(a); this.wi[k] = -Math.sin(a);
    }
    this.br = new Float64Array(m); this.bi = new Float64Array(m);        // FFT of conj chirp, wrapped
    this.br[0] = 1;
    for (let k = 1; k < n; k++) { this.br[k] = this.br[m - k] = this.wr[k]; this.bi[k] = this.bi[m - k] = -this.wi[k]; }
    this.fft.run(this.br, this.bi);
    this.ar = new Float64Array(m); this.ai = new Float64Array(m);
  }
  run(re, im) {
    const { n, m, wr, wi, ar, ai, br, bi } = this;
    ar.fill(0); ai.fill(0);
    for (let k = 0; k < n; k++) { ar[k] = re[k] * wr[k] - im[k] * wi[k]; ai[k] = re[k] * wi[k] + im[k] * wr[k]; }
    this.fft.run(ar, ai);
    for (let k = 0; k < m; k++) { const r = ar[k] * br[k] - ai[k] * bi[k]; ai[k] = ar[k] * bi[k] + ai[k] * br[k]; ar[k] = r; }
    this.fft.run(ar, ai, true);
    for (let k = 0; k < n; k++) {
      const r = ar[k] / m, i = ai[k] / m;
      re[k] = r * wr[k] - i * wi[k]; im[k] = r * wi[k] + i * wr[k];
    }
  }
}

export function makeFft(n) {
  if (n === 1) return { run() {} };
  return (n & (n - 1)) === 0 ? new Radix2(n) : new Bluestein(n);
}

/** In-place 3D FFT of a complex volume stored as re/im Float32Arrays, index (z*ny + y)*nx + x. */
export function fft3d(re, im, nx, ny, nz, onProgress = () => {}) {
  const passes = [[nx, 1, ny * nz], [ny, nx, nx * nz], [nz, nx * ny, nx * ny]];
  let done = 0;
  const total = ny * nz + nx * nz + nx * ny;
  passes.forEach(([len, stride], axis) => {
    const plan = makeFft(len), lr = new Float64Array(len), li = new Float64Array(len);
    // line starts for this axis
    const starts = axis === 0 ? (function* () { for (let k = 0; k < ny * nz; k++) yield k * nx; })()
      : axis === 1 ? (function* () { for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) yield z * nx * ny + x; })()
        : (function* () { for (let k = 0; k < nx * ny; k++) yield k; })();
    for (const s of starts) {
      for (let k = 0, p = s; k < len; k++, p += stride) { lr[k] = re[p]; li[k] = im[p]; }
      plan.run(lr, li);
      for (let k = 0, p = s; k < len; k++, p += stride) { re[p] = lr[k]; im[p] = li[k]; }
      if (++done % 4096 === 0) onProgress(done / total);
    }
  });
  onProgress(1);
}

const freqIndex = (i, n) => (i < Math.ceil(n / 2) ? i : i - n);   // numpy fftfreq numerator
// Frequencies are computed exactly as numpy does (index * (1 / (n * d))), because many grid points lie
// exactly on a shell edge and a different rounding would move them to the neighbouring shell.

/**
 * FSC of two real volumes already packed as re = half1, im = half2 (both transformed in place).
 * spacing = [sx, sy, sz] in Å. Returns {freq, fsc} for shells 1..nshell (1/Å), like the CLI.
 */
export function fscPacked(re, im, nx, ny, nz, spacing, onProgress) {
  fft3d(re, im, nx, ny, nz, onProgress);
  const [sx, sy, sz] = spacing;
  const boxLen = Math.min(nz * sz, ny * sy, nx * sx), dk = 1 / boxLen;
  const nyquist = 1 / (2 * Math.max(sx, sy, sz));
  const nshell = Math.floor(nyquist / dk);
  const num = new Float64Array(nshell + 1), d1 = new Float64Array(nshell + 1), d2 = new Float64Array(nshell + 1), cnt = new Float64Array(nshell + 1);
  const hx = Math.floor(nx / 2);                                      // rfft half-space: kx index 0..nx/2
  const vz = 1 / (nz * sz), vy = 1 / (ny * sy), vx = 1 / (nx * sx);
  for (let z = 0; z < nz; z++) {
    const kz = freqIndex(z, nz) * vz, zm = (nz - z) % nz;
    for (let y = 0; y < ny; y++) {
      const ky = freqIndex(y, ny) * vy, ym = (ny - y) % ny;
      const row = (z * ny + y) * nx, rowm = (zm * ny + ym) * nx;
      for (let x = 0; x <= hx; x++) {
        const kx = x * vx;
        const sh = Math.floor(Math.sqrt(kz * kz + ky * ky + kx * kx) / dk + 0.5);
        if (sh > nshell) continue;
        const p = row + x, q = rowm + ((nx - x) % nx);
        const zr = re[p], zi = im[p], cr = re[q], ci = -im[q];       // Z(k), conj Z(-k)
        const ar = (zr + cr) / 2, ai = (zi + ci) / 2;                 // F1
        const br = (zi - ci) / 2, bi = -(zr - cr) / 2;                // F2 = (Z - conjZ(-k)) / 2i
        num[sh] += ar * br + ai * bi;
        d1[sh] += ar * ar + ai * ai;
        d2[sh] += br * br + bi * bi;
        cnt[sh] += 1;
      }
    }
  }
  const freq = [], fsc = [], power = [];
  for (let s = 1; s <= nshell; s++) {
    freq.push(s * dk);
    const d = Math.sqrt(d1[s] * d2[s]);
    fsc.push(d > 0 && Number.isFinite(num[s] / d) ? num[s] / d : 0);
    power.push(cnt[s] > 0 ? (d1[s] + d2[s]) / 2 / cnt[s] : 0);   // mean power per voxel (band-limit detection)
  }
  return { freq, fsc, power };
}

/** Header checks shared by the page (before starting) and the worker. Returns an error string or null. */
export function headerProblem(h1, h2) {
  if (h1.nx !== h2.nx || h1.ny !== h2.ny || h1.nz !== h2.nz) return `The half maps have different boxes (${h1.nx}×${h1.ny}×${h1.nz} vs ${h2.nx}×${h2.ny}×${h2.nz})`;
  if (h1.spacing.some((s, k) => Math.abs(s - h2.spacing[k]) > 1e-4 * s)) return "The half maps have different voxel sizes";
  if (h1.spacing.some((s) => !(s > 0))) return "The half-map header has no valid voxel size";
  return null;
}

// ---- phase randomisation (Chen et al. 2013; same as emdb_predep.fsc) -----------------------

/** lowbias32 integer hash; same as emdb_predep.fsc._hash32. */
export function hash32(x) {
  x = x >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * In place, on a packed transform Z = F1 + i F2 (as left by fscPacked): replace the phases of F1
 * and F2 by random ones in the voxels `select(r2, shell)` picks (r2 = radius in shell units squared,
 * shell = rounded FSC shell), keeping amplitudes and Hermitian symmetry, so the inverse transform
 * gives real randomised half maps (half 1 in re, half 2 in im).
 * Random phase of voxel k: 2*pi*u(canon*4 + seed), canon = min(index of k, index of -k), negated
 * for the non-canonical member; 0 or pi when k = -k; for draw d > 0, u = hash32(u + d * 0x9E3779B9)
 * (independent draws for the dip null). Same rule as the CLI (random_phases).
 */
export function randomizePacked(re, im, nx, ny, nz, spacing, select, seeds = [1, 2], draw = 0) {
  const [sx, sy, sz] = spacing;
  const dk = 1 / Math.min(nz * sz, ny * sy, nx * sx);
  const vz = 1 / (nz * sz), vy = 1 / (ny * sy), vx = 1 / (nx * sx);
  const TWO_PI = 2 * Math.PI, dg = Math.imul(draw, 0x9e3779b9) >>> 0;
  for (let z = 0; z < nz; z++) {
    const kz = freqIndex(z, nz) * vz, zm = (nz - z) % nz;
    for (let y = 0; y < ny; y++) {
      const ky = freqIndex(y, ny) * vy, ym = (ny - y) % ny;
      for (let x = 0; x < nx; x++) {
        const p = (z * ny + y) * nx + x, q = (zm * ny + ym) * nx + ((nx - x) % nx);
        if (q < p) continue;                                       // each pair once, from its canonical member
        const kx = freqIndex(x, nx) * vx;
        const k2 = kz * kz + ky * ky + kx * kx;
        if (!select(k2 / (dk * dk), Math.floor(Math.sqrt(k2) / dk + 0.5))) continue;
        const zr = re[p], zi = im[p], cr = re[q], ci = -im[q];    // Z(p), conj Z(q)
        const ar = (zr + cr) / 2, ai = (zi + ci) / 2;              // F1(p)
        const br = (zi - ci) / 2, bi = -(zr - cr) / 2;             // F2(p)
        const amA = Math.hypot(ar, ai), amB = Math.hypot(br, bi);
        let h1 = hash32(p * 4 + seeds[0]), h2 = hash32(p * 4 + seeds[1]);
        if (draw) { h1 = hash32(h1 + dg); h2 = hash32(h2 + dg); }
        const u1 = h1 / 4294967296, u2 = h2 / 4294967296;
        let pa, pb;
        if (p === q) { pa = u1 < 0.5 ? Math.PI : 0; pb = u2 < 0.5 ? Math.PI : 0; } else { pa = TWO_PI * u1; pb = TWO_PI * u2; }
        const Ar = amA * Math.cos(pa), Ai = amA * Math.sin(pa), Br = amB * Math.cos(pb), Bi = amB * Math.sin(pb);
        re[p] = Ar - Bi; im[p] = Ai + Br;                          // Z'(p)  = A' + i B'
        if (p !== q) { re[q] = Ar + Bi; im[q] = -Ai + Br; }        // Z'(-p) = conj A' + i conj B'
      }
    }
  }
}

const R2_TOL = 1e-6;
/** RELION's rule: randomise every voxel with (radius in shells)^2 >= shell^2 (randomizePhasesBeyond). */
export const beyondShell = (shell) => (r2) => r2 >= shell * shell - R2_TOL;
/** Only the FSC shells lo..hi (rounded binning, as fscPacked). */
export const inShells = (lo, hi) => (r2, sh) => sh >= lo && sh <= hi;

/** In-place inverse 3D FFT (normalised), via conj(FFT(conj z)) / n. */
export function ifft3d(re, im, nx, ny, nz, onProgress) {
  for (let k = 0; k < im.length; k++) im[k] = -im[k];
  fft3d(re, im, nx, ny, nz, onProgress);
  const s = 1 / (nx * ny * nz);
  for (let k = 0; k < re.length; k++) { re[k] *= s; im[k] = -im[k] * s; }
}

export const MASK_SPREAD_FRACTION = 0.99;

/**
 * Fourier shell within which MASK_SPREAD_FRACTION of the mask's |FT|² lies, DC included; null if that
 * lies beyond Nyquist (same as emdb_predep.fsc.mask_spread_shell). Sums the rfft half-space with
 * weight 2 for 0 < kx < nx/2 (a conjugate pair each; kx = 0 and an even-nx Nyquist plane count once),
 * which equals the full-space sum.
 * Uses re/im as work space (overwritten).
 */
export function maskSpreadShell(m, re, im, nx, ny, nz, spacing, onProgress) {
  re.set(m); im.fill(0);
  fft3d(re, im, nx, ny, nz, onProgress);
  const [sx, sy, sz] = spacing;
  const dk = 1 / Math.min(nz * sz, ny * sy, nx * sx), nshell = Math.floor(1 / (2 * Math.max(sx, sy, sz)) / dk);
  const p = new Float64Array(nshell + 2), hx = Math.floor(nx / 2);
  const vz = 1 / (nz * sz), vy = 1 / (ny * sy), vx = 1 / (nx * sx);
  let tot = 0;
  for (let z = 0; z < nz; z++) {
    const kz = freqIndex(z, nz) * vz;
    for (let y = 0; y < ny; y++) {
      const ky = freqIndex(y, ny) * vy, row = (z * ny + y) * nx;
      for (let x = 0; x <= hx; x++) {
        const kx = x * vx, sh = Math.min(nshell + 1, Math.floor(Math.sqrt(kz * kz + ky * ky + kx * kx) / dk + 0.5));
        const wgt = x === 0 || 2 * x === nx ? 1 : 2;
        const v = wgt * (re[row + x] * re[row + x] + im[row + x] * im[row + x]);
        p[sh] += v; tot += v;
      }
    }
  }
  if (!(tot > 0)) return null;
  let cum = 0;
  for (let s = 0; s <= nshell; s++) { cum += p[s]; if (cum / tot >= MASK_SPREAD_FRACTION) return s; }
  return null;
}

/** Facts about a mask (same as emdb_predep.fsc.mask_metrics). h1, h2 are the raw half maps. */
export function maskMetrics(m, h1, h2, nx, ny, nz, voxel) {
  const n = nx * ny * nz;
  let min = Infinity, max = -Infinity, inside = 0, soft = 0, boundary = 0, faces = 0;
  const isIn = (i) => m[i] >= 0.5;
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const i = (z * ny + y) * nx + x, v = m[i];
    if (v < min) min = v; if (v > max) max = v;
    if (v > 0.01 && v < 0.99) soft++;
    if (z === 0 || z === nz - 1 || y === 0 || y === ny - 1 || x === 0 || x === nx - 1) faces = Math.max(faces, Math.abs(v));
    if (!isIn(i)) continue;
    inside++;
    if ((x > 0 && !isIn(i - 1)) || (x < nx - 1 && !isIn(i + 1)) || (y > 0 && !isIn(i - nx)) || (y < ny - 1 && !isIn(i + nx))
      || (z > 0 && !isIn(i - nx * ny)) || (z < nz - 1 && !isIn(i + nx * ny))) boundary++;
  }
  const out = { min, max, fraction_inside: inside / n, soft_voxels: soft, boundary_voxels: boundary,
    edge_width_A: boundary ? (soft / boundary) * voxel : null, max_on_box_faces: faces, density_outside: null };
  let ns = 0, s1 = 0;
  for (let i = 0; i < n; i++) if (m[i] < 0.01) { ns++; s1 += (h1[i] + h2[i]) / 2; }
  if (ns > 1000) {
    const mu = s1 / ns;
    let s2 = 0;
    for (let i = 0; i < n; i++) if (m[i] < 0.01) { const d = (h1[i] + h2[i]) / 2 - mu; s2 += d * d; }
    const thr = mu + 5 * Math.sqrt(s2 / ns);
    let strong = 0, outside = 0;
    for (let i = 0; i < n; i++) if ((h1[i] + h2[i]) / 2 > thr) { strong++; if (!isIn(i)) outside++; }
    if (strong) out.density_outside = outside / strong;
  }
  return out;
}

/** sum / sum|x| in double precision (the CLI's mean_rel): ~0 when the map's DC term was removed. */
export function meanRel(x) {
  let s = 0, t = 0;
  for (let k = 0; k < x.length; k++) { s += x[k]; t += Math.abs(x[k]); }
  return t > 0 ? s / t : 0;
}

// ---- the whole computation (run by js/fscworker.js; also called directly by the Node tests) ----

const RANDOMIZE_FSC_AT = 0.8;

/** Unmasked-curve decisions shared by both computations (same as the CLI's _Prepared). */
function plan(u) {
  const band = bandLimitShell(u.power);
  const n = band || u.fsc.length;
  const cut = u.fsc.slice(0, n);
  const below = cut.findIndex((v) => v < RANDOMIZE_FSC_AT);
  return { band, randShell: below >= 0 ? below + 1 : null, dip: dipBand(cut) };
}

/** Randomise the packed transform `re, im` (both halves), inverse-transform: two real randomised maps. */
function randomised(re, im, nx, ny, nz, spacing, select, seeds, stage, draw = 0) {
  randomizePacked(re, im, nx, ny, nz, spacing, select, seeds, draw);
  ifft3d(re, im, nx, ny, nz, stage);
}

/**
 * Half-map FSC of two map Files (and an optional mask File). Without a mask: unmasked FSC.
 * With a mask, as `emdb-predep check` / RELION:
 *   1. unmasked FSC (both halves packed in one complex FFT), band limit, mask checks
 *   2. phases randomised at radius >= the shell where the unmasked FSC drops below 0.8 (RELION's
 *      rule), inverse FFT, mask applied, FSC of the randomised masked maps
 *   3. if the unmasked FSC dips early and recovers: phases randomised in the dip shells only,
 *      masked, FSC (the dip-band null), averaged over `draws` independent randomisations (default 10)
 *   4. masked FSC
 * The corrected and dip-tested curves are computed in js/fsc.js (halfmapFindings).
 * post receives {type: "progress", stage, value} and {type: "note", text} messages.
 */
export const DIP_NULL_DRAWS = 10;

export async function halfmapFsc({ half1, half2, mask, draws = DIP_NULL_DRAWS }, post = () => {}) {
  draws = Math.max(1, Math.round(draws) || 1);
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
  let steps = m ? 3 : 1, step = 0;
  const stage = (s, frac) => post({ type: "progress", stage: s, value: Math.min(1, (step + frac) / steps) });
  const result = { nx, ny, nz, spacing, curves: {}, randShell: null, band: null, dip: null, mask: null, draws: null };

  const re = new Float32Array(n), im = new Float32Array(n);
  const readBoth = async (mul, what) => {
    stage(`reading ${half1.name}${what}`, 0);
    if (await readMapInto(half1, h1, re, mul)) throw new Error(`${half1.name} contains NaN values`);
    stage(`reading ${half2.name}${what}`, 0.05);
    if (await readMapInto(half2, h2, im, mul)) throw new Error(`${half2.name} contains NaN values`);
  };
  // the mask's own spread in Fourier space (re/im are free until the half maps are read)
  const spread = m ? maskSpreadShell(m, re, im, nx, ny, nz, spacing, (f) => stage("Fourier transform (mask)", 0.05 * f)) : null;
  // 1. unmasked
  await readBoth(null, "");
  result.meanRel = [meanRel(re), meanRel(im)];
  result.box = Math.min(nx, ny, nz);
  if (m) { stage("checking the mask", 0.08); result.mask = { ...maskMetrics(m, re, im, nx, ny, nz, Math.max(...spacing)), spread_shell_99: spread }; }
  const u = fscPacked(re, im, nx, ny, nz, spacing, (f) => stage("Fourier transform (unmasked)", 0.1 + 0.9 * f));
  result.freq = u.freq;
  result.curves.unmasked = u.fsc;
  result.power = u.power;
  Object.assign(result, plan(u));
  if (!m) return result;
  let ta = null, tb = null;
  if (result.dip) { steps = 3 + draws; result.draws = draws; ta = Float32Array.from(re); tb = Float32Array.from(im); }

  // 2. phase-randomised (RELION's rule), masked; re/im still hold the unmasked transform
  step = 1;
  if (result.randShell) {
    randomised(re, im, nx, ny, nz, spacing, beyondShell(result.randShell), [1, 2], (f) => stage("inverse transform (randomised maps)", 0.05 + 0.4 * f));
    for (let k = 0; k < n; k++) { re[k] *= m[k]; im[k] *= m[k]; }
    result.curves.random = fscPacked(re, im, nx, ny, nz, spacing, (f) => stage("Fourier transform (randomised, masked)", 0.45 + 0.55 * f)).fsc;
  }
  // 3. dip-band null, averaged over the draws (from a copy of the unmasked transform)
  if (result.dip) {
    let sum = null;
    for (let d = 0; d < draws; d++) {
      step = 2 + d;
      const what = `dip test ${d + 1}/${draws}`;
      re.set(ta); im.set(tb);
      randomised(re, im, nx, ny, nz, spacing, inShells(...result.dip), [3, 4], (f) => stage(`inverse transform (${what})`, 0.5 * f), d);
      for (let k = 0; k < n; k++) { re[k] *= m[k]; im[k] *= m[k]; }
      const c = fscPacked(re, im, nx, ny, nz, spacing, (f) => stage(`Fourier transform (${what}, masked)`, 0.5 + 0.5 * f)).fsc;
      sum = sum ? sum.map((v, k) => v + c[k]) : c.slice();
    }
    result.curves.dipNull = sum.map((v) => v / draws);
    ta = tb = null;
  }
  // 4. masked
  step = steps - 1;
  await readBoth(m, " (masked)");
  result.curves.masked = fscPacked(re, im, nx, ny, nz, spacing, (f) => stage("Fourier transform (masked)", 0.1 + 0.9 * f)).fsc;
  return result;
}

// ---- spherical mask radius search (same as emdb_predep.fsc.mask_radius_search) --------------

export const SEARCH_BYTES_PER_VOXEL = 44;   // half maps, randomised, unmasked transform + one dip-null pair (dip test), work pair, mask: 11 float32 volumes
export const MASK_BYTES_PER_VOXEL = 12;     // the mask, plus a copy of the unmasked transform for the dip test
const NULL_CACHE_BYTES = 512 * 2 ** 20;     // keep all dip-null map pairs in memory up to this, else remake them per radius

/** Centre voxel [z, y, x] as RELION takes it: n // 2. */
export const boxCenter = (nx, ny, nz) => [Math.floor(nz / 2), Math.floor(ny / 2), Math.floor(nx / 2)];

/** Centre of mass [z, y, x] (voxels) of the averaged half maps above mean + 3 sigma; box centre if none. */
export function densityCenter(a, b, nx, ny, nz) {
  const n = nx * ny * nz;
  let s = 0;
  for (let i = 0; i < n; i++) s += (a[i] + b[i]) / 2;
  const mean = s / n;
  let v = 0;
  for (let i = 0; i < n; i++) { const d = (a[i] + b[i]) / 2 - mean; v += d * d; }
  const thr = mean + 3 * Math.sqrt(v / n);
  let tot = 0, cz = 0, cy = 0, cx = 0;
  for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) {
    const w = (a[i] + b[i]) / 2;
    if (w > thr) { tot += w; cz += w * z; cy += w * y; cx += w * x; }
  }
  return tot > 0 ? [cz / tot, cy / tot, cx / tot] : boxCenter(nx, ny, nz);
}

/** Soft sphere into `out` (float32): 1 inside radius (Å), raised-cosine edge over `edge` Å, 0 beyond. */
export function sphericalMask(out, nx, ny, nz, spacing, radius, edge, [cz, cy, cx]) {
  const [sx, sy, sz] = spacing;
  for (let z = 0, i = 0; z < nz; z++) {
    const dz = (z - cz) * sz;
    for (let y = 0; y < ny; y++) {
      const dy = (y - cy) * sy;
      for (let x = 0; x < nx; x++, i++) {
        const dx = (x - cx) * sx, r = Math.sqrt(dz * dz + dy * dy + dx * dx);
        out[i] = edge <= 0 ? (r <= radius ? 1 : 0)
          : r <= radius ? 1 : r >= radius + edge ? 0 : 0.5 * (1 + Math.cos((Math.PI * (r - radius)) / edge));
      }
    }
  }
  return out;
}

/** n radii (Å, to 0.1) from a quarter of the largest to the largest sphere whose edge fits in the box. */
export function defaultRadii(nx, ny, nz, spacing, edge, n = 8) {
  const [sx, sy, sz] = spacing;
  const rmax = Math.min(nz * sz, ny * sy, nx * sx) / 2 - edge, rmin = rmax / 4;
  return Array.from({ length: n }, (_, k) => Math.floor((rmin + (k * (rmax - rmin)) / (n - 1)) * 10 + 0.5) / 10);
}

/**
 * Corrected masked FSC for soft spherical masks of growing radius. The randomised half maps (RELION's
 * rule, and the dip-band null when the unmasked FSC dips) are made once and reused for every radius,
 * as the CLI does. opts: {radii (Å, or null for defaultRadii), edge (Å, default 6),
 * center: "box" | "density" | [z, y, x], draws (dip-null randomisations averaged, default 10)}.
 */
export async function maskSearch({ half1, half2 }, opts = {}, post = () => {}) {
  const h1 = await readHeader(half1), h2 = await readHeader(half2);
  const bad = headerProblem(h1, h2);
  if (bad) throw new Error(bad);
  const { nx, ny, nz, spacing } = h1, n = nx * ny * nz;
  const edge = opts.edge ?? 6;
  const radii = opts.radii?.length ? opts.radii : defaultRadii(nx, ny, nz, spacing, edge);
  const draws = Math.max(1, Math.round(opts.draws ?? DIP_NULL_DRAWS) || 1);
  const steps = 1 + radii.length;
  let step = 0;
  const stage = (s, frac) => post({ type: "progress", stage: s, value: (step + frac) / steps });

  const a = new Float32Array(n), b = new Float32Array(n);
  stage(`reading ${half1.name}`, 0);
  if (await readMapInto(half1, h1, a)) throw new Error(`${half1.name} contains NaN values`);
  stage(`reading ${half2.name}`, 0.05);
  if (await readMapInto(half2, h2, b)) throw new Error(`${half2.name} contains NaN values`);
  const mr = [meanRel(a), meanRel(b)];
  const center = Array.isArray(opts.center) ? opts.center : opts.center === "density" ? densityCenter(a, b, nx, ny, nz) : boxCenter(nx, ny, nz);
  let ra = Float32Array.from(a), rb = Float32Array.from(b);
  const u = fscPacked(ra, rb, nx, ny, nz, spacing, (f) => stage("Fourier transform (unmasked)", 0.1 + 0.3 * f));
  const { band, randShell, dip } = plan(u);
  let ta = null, tb = null, cache = null;
  const nullPair = (d, into, stg) => {   // draw d of the dip-band null maps, from the unmasked transform
    into[0].set(ta); into[1].set(tb);
    randomised(into[0], into[1], nx, ny, nz, spacing, inShells(...dip), [3, 4], stg, d);
    return into;
  };
  if (dip) {   // the dip-band null needs the unmasked transform too: copy it before randomising
    ta = Float32Array.from(ra); tb = Float32Array.from(rb);
    if (draws * 2 * n * 4 <= (opts.cacheBytes ?? NULL_CACHE_BYTES)) {
      cache = Array.from({ length: draws }, (_, d) => nullPair(d, [new Float32Array(n), new Float32Array(n)],
        (f) => stage(`inverse transform (dip test ${d + 1}/${draws})`, 0.4 + (0.3 * (d + f)) / draws)));
      ta = tb = null;
    }
  }
  if (randShell) randomised(ra, rb, nx, ny, nz, spacing, beyondShell(randShell), [1, 2], (f) => stage("inverse transform (randomised maps)", 0.7 + 0.3 * f));
  else ra = rb = null;

  const wr = new Float32Array(n), wi = new Float32Array(n), m = new Float32Array(n);
  const spare = dip && !cache ? [new Float32Array(n), new Float32Array(n)] : null;
  const pass = (x, y, what, f0, f1) => {
    for (let k = 0; k < n; k++) { wr[k] = x[k] * m[k]; wi[k] = y[k] * m[k]; }
    return fscPacked(wr, wi, nx, ny, nz, spacing, (f) => stage(what, f0 + (f1 - f0) * f)).fsc;
  };
  const rows = [];
  for (const radius of radii) {
    step++;
    sphericalMask(m, nx, ny, nz, spacing, radius, edge, center);
    const spread = maskSpreadShell(m, wr, wi, nx, ny, nz, spacing);
    const curves = { masked: pass(a, b, `radius ${radius} Å: masked FSC`, 0, 0.2) };
    if (ra) curves.random = pass(ra, rb, `radius ${radius} Å: phase-randomised masked FSC`, 0.2, 0.4);
    if (dip) {
      let sum = null;
      for (let d = 0; d < draws; d++) {
        const f0 = 0.4 + (0.6 * d) / draws, f1 = 0.4 + (0.6 * (d + 1)) / draws, what = `radius ${radius} Å: dip test ${d + 1}/${draws}`;
        const [x, y] = cache ? cache[d] : nullPair(d, spare, (f) => stage(what, f0 + ((f1 - f0) / 2) * f));
        const c = pass(x, y, what, cache ? f0 : (f0 + f1) / 2, f1);
        sum = sum ? sum.map((v, k) => v + c[k]) : c.slice();
      }
      curves.dipNull = sum.map((v) => v / draws);
    }
    rows.push({ radius, curves, mask: { ...maskMetrics(m, a, b, nx, ny, nz, Math.max(...spacing)), spread_shell_99: spread } });
  }
  return { nx, ny, nz, spacing, freq: u.freq, power: u.power, edge, center, randShell, band, dip, draws: dip ? draws : null,
    meanRel: mr, box: Math.min(nx, ny, nz), curves: { unmasked: u.fsc }, rows };
}
