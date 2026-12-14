// Half-map FSC computed in the browser (runs in js/fscworker.js; also importable by Node tests).
// Port of emdb_predep.fsc.fsc_curve: same shells, same frequency grid, same rfft half-space
// weighting, so the curve matches `emdb-predep check` on the same maps.
//
// Memory: both half maps are packed into ONE complex volume (half1 real, half2 imaginary), so
// one 3D FFT gives both transforms: F1(k) = (Z(k) + conj Z(-k)) / 2, F2(k) = (Z(k) - conj Z(-k)) / 2i.
// That is 8 bytes per voxel, plus one map's raw data (≤ 4 bytes per voxel) while reading.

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
  const num = new Float64Array(nshell + 1), d1 = new Float64Array(nshell + 1), d2 = new Float64Array(nshell + 1);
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
      }
    }
  }
  const freq = [], fsc = [];
  for (let s = 1; s <= nshell; s++) {
    freq.push(s * dk);
    const d = Math.sqrt(d1[s] * d2[s]);
    fsc.push(d > 0 && Number.isFinite(num[s] / d) ? num[s] / d : 0);
  }
  return { freq, fsc };
}

/** Header checks shared by the page (before starting) and the worker. Returns an error string or null. */
export function headerProblem(h1, h2) {
  if (h1.nx !== h2.nx || h1.ny !== h2.ny || h1.nz !== h2.nz) return `The half maps have different boxes (${h1.nx}×${h1.ny}×${h1.nz} vs ${h2.nx}×${h2.ny}×${h2.nz})`;
  if (h1.spacing.some((s, k) => Math.abs(s - h2.spacing[k]) > 1e-4 * s)) return "The half maps have different voxel sizes";
  if (h1.spacing.some((s) => !(s > 0))) return "The half-map header has no valid voxel size";
  return null;
}
