// In-browser harvesters. Files are read locally; nothing leaves the browser.
// Ports of emdb_predep.metadata.relion / star and the mmCIF KB harvester.

import { describeFsc, fscSummary, shellsFromFreq, summariseFscXml } from "./fsc.js?v=bf1248b1b9";

// ---- line streaming (handles multi-GB STAR files and .gz) ---------------------------
async function* lines(file) {
  let stream = file.stream();
  if (file.name.toLowerCase().endsWith(".gz")) stream = stream.pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { yield buf.slice(0, i); buf = buf.slice(i + 1); }
  }
  if (buf) yield buf;
}

function split(line) {
  return line.match(/"[^"]*"|'[^']*'|\S+/g)?.map((t) => t.replace(/^(["'])(.*)\1$/, "$2")) ?? [];
}

// ---- STAR ----------------------------------------------------------------------------
/** Parse STAR; loops in blocks listed in countOnly are counted, not stored. */
export async function readStar(file, countOnly = []) {
  const blocks = {};
  let cur = null, inLoop = false;
  for await (const raw of lines(file)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) { if (inLoop && cur && (cur.rows.length || cur.count)) inLoop = false; continue; }
    if (line.startsWith("data_")) {
      cur = { name: line.slice(5), values: {}, columns: [], rows: [], count: 0 };
      blocks[cur.name] = cur; inLoop = false; continue;
    }
    if (!cur) continue;
    if (line.startsWith("loop_")) { inLoop = true; continue; }
    if (line.startsWith("_")) {
      const parts = split(line);
      if (inLoop && !cur.rows.length && !cur.count) cur.columns.push(parts[0]);
      else { inLoop = false; cur.values[parts[0]] = parts[1] ?? ""; }
      continue;
    }
    if (inLoop) {
      if (countOnly.includes(cur.name)) cur.count++;
      else cur.rows.push(split(line));
    }
  }
  return blocks;
}

function first(block, label) {
  if (!block) return null;
  if (label in block.values) return block.values[label];
  const i = block.columns.indexOf(label);
  return i >= 0 && block.rows.length ? block.rows[0][i] : null;
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const base = (p) => (p ? String(p).split(/[\\/]/).pop() : p);

// ---- harvesters: each returns {label, values, software, notes} --------------------------
async function relionPostprocess(file) {
  const b = await readStar(file);
  const g = b.general;
  const values = {};
  const res = num(first(g, "_rlnFinalResolution"));
  if (res) { values["em_3d_reconstruction.resolution"] = Math.round(res * 100) / 100; values["em_3d_reconstruction.resolution_method"] = "FSC 0.143 CUT-OFF"; }
  const h1 = first(g, "_rlnUnfilteredMapHalf1"), h2 = first(g, "_rlnUnfilteredMapHalf2");
  if (h1 && h2) values["files.half_maps"] = [base(h1), base(h2)];
  const mask = first(g, "_rlnMaskName");
  if (mask) values["files.masks"] = [base(mask)];
  const notes = [];
  const fsc = b.fsc;
  if (fsc && fsc.columns.includes("_rlnResolution")) {
    const col = (name) => fsc.columns.indexOf(name);
    const iRes = col("_rlnResolution"), iIdx = col("_rlnSpectralIndex");
    const curveCol = ["_rlnFourierShellCorrelationCorrected", "_rlnFourierShellCorrelationMaskedMaps", "_rlnFourierShellCorrelationUnmaskedMaps"]
      .find((c) => col(c) >= 0);
    let summary = null;
    if (curveCol) {
      const freq = fsc.rows.map((r) => Number(r[iRes])), curve = fsc.rows.map((r) => Number(r[col(curveCol)]));
      summary = fscSummary(freq, curve, iIdx >= 0 ? fsc.rows.map((r) => Number(r[iIdx])) : shellsFromFreq(freq));
    }
    const kind = { _rlnFourierShellCorrelationCorrected: "masked, corrected", _rlnFourierShellCorrelationMaskedMaps: "masked",
      _rlnFourierShellCorrelationUnmaskedMaps: "unmasked" }[curveCol];
    notes.push(summary ? `FSC (${kind}, ${summary.shells} shells): ${describeFsc(summary)}`
      : `FSC curve with ${fsc.rows.length} shells found`);
    notes.push("use emdb-predep metadata harvest --fsc-xml-out to write EMDB FSC XML");
    return { label: "RELION PostProcess", values, software: [{ name: "RELION", category: "RECONSTRUCTION" }], notes, fsc: summary };
  }
  return { label: "RELION PostProcess", values, software: [{ name: "RELION", category: "RECONSTRUCTION" }], notes };
}

async function relionData(file) {
  const b = await readStar(file, ["particles"]);
  const values = {};
  const kv = num(first(b.optics, "_rlnVoltage")), cs = num(first(b.optics, "_rlnSphericalAberration"));
  if (kv) values["em_imaging.accelerating_voltage"] = Math.round(kv);
  if (cs != null) values["em_imaging.nominal_cs"] = cs;
  if (b.particles?.count) values["em_3d_reconstruction.num_particles"] = b.particles.count;
  const px = num(first(b.optics, "_rlnImagePixelSize"));
  return { label: "RELION particles/optics", values, software: [], notes: px ? [`particle pixel size ${px} Å`] : [] };
}

async function relionJob(file) {
  const b = await readStar(file);
  const o = b.job_options;
  const values = {};
  if (o) {
    const iv = o.columns.indexOf("_rlnJobOptionVariable"), ival = o.columns.indexOf("_rlnJobOptionValue");
    const sym = o.rows.find((r) => r[iv] === "sym_name")?.[ival];
    if (sym) { values["em_single_particle_entity.point_symmetry"] = sym.toUpperCase(); values["em_3d_reconstruction.symmetry_type"] = "POINT"; }
  }
  return { label: "RELION job.star", values, software: [], notes: [] };
}

// ---- mmCIF (em_* categories of a previous entry or metadata template) -------------------
export async function readCifEm(file) {
  const tokens = [];
  let text = null;
  for await (const raw of lines(file)) {
    if (text !== null) {
      if (raw.startsWith(";")) { tokens.push(text.replace(/\n$/, "")); text = null; } else text += raw + "\n";
      continue;
    }
    if (raw.startsWith(";")) { text = raw.slice(1) + "\n"; continue; }
    const line = raw.replace(/(^|\s)#.*$/, "");
    for (const t of line.match(/'[^']*'(?=\s|$)|"[^"]*"(?=\s|$)|\S+/g) || []) tokens.push(t.replace(/^(["'])(.*)\1$/s, "$2"));
  }
  const cats = {};
  for (let i = 0; i < tokens.length; ) {
    const t = tokens[i];
    if (t === "loop_") {
      const tags = [];
      i++;
      while (i < tokens.length && tokens[i].startsWith("_")) tags.push(tokens[i++]);
      const rows = [];
      while (i < tokens.length && !tokens[i].startsWith("_") && tokens[i] !== "loop_" && !tokens[i].startsWith("data_")) {
        rows.push(tokens.slice(i, i + tags.length)); i += tags.length;
      }
      if (tags.length && tags[0].toLowerCase().startsWith("_em_")) {
        const cat = tags[0].toLowerCase().split(".")[0].slice(1);
        cats[cat] = rows.map((r) => Object.fromEntries(tags.map((tg, k) => [tg.split(".")[1].toLowerCase(), r[k]])));
      }
    } else if (t.startsWith("_") && i + 1 < tokens.length) {
      if (t.toLowerCase().startsWith("_em_")) {
        const [cat, key] = t.toLowerCase().slice(1).split(".");
        ((cats[cat] ??= [{}])[0])[key] = tokens[i + 1];
      }
      i += 2;
    } else i++;
  }
  return cats;
}

async function mmcifEntry(file, data) {
  const cats = await readCifEm(file);
  const values = {}, software = [];
  const known = new Set(Object.keys(data.items));
  for (const [cat, rows] of Object.entries(cats)) {
    if (cat === "em_software") {
      for (const r of rows) if (r.name && r.name !== "?") software.push(Object.fromEntries(["name", "version", "category"].filter((k) => r[k] && r[k] !== "?" && r[k] !== ".").map((k) => [k, r[k]])));
      continue;
    }
    if (rows.length !== 1) continue;
    for (const [key, v] of Object.entries(rows[0])) {
      const item = `${cat}.${key}`;
      if (known.has(item) && v !== "?" && v !== ".") values[item] = v;
    }
  }
  // weak: values from an older entry are defaults; profiles and processing outputs replace them
  return { label: "previous entry (mmCIF)", weak: true, values, software, notes: [`${Object.keys(values).length} fields, ${software.length} programs`] };
}

// ---- MRC/CCP4 header -------------------------------------------------------------------
export async function readMrcHeader(file) {
  let blob = file;
  if (file.name.toLowerCase().endsWith(".gz")) {
    const reader = file.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const chunks = []; let got = 0;
    while (got < 1024) { const { value, done } = await reader.read(); if (done) break; chunks.push(value); got += value.length; }
    reader.cancel();
    blob = new Blob(chunks);
  }
  const buf = await blob.slice(0, 1024).arrayBuffer();
  if (buf.byteLength < 1024) return { name: file.name, error: "file too small for an MRC header" };
  const dv = new DataView(buf);
  const le = dv.getUint8(212) !== 0x11;           // MACHST: 0x44 little-endian, 0x11 big-endian
  const i32 = (o) => dv.getInt32(o, le), f32 = (o) => dv.getFloat32(o, le);
  const dims = [i32(0), i32(4), i32(8)];
  const grid = [i32(28), i32(32), i32(36)];
  const cell = [f32(40), f32(44), f32(48)];
  const voxel = cell.map((c, k) => (grid[k] ? c / grid[k] : NaN));
  const tag = String.fromCharCode(dv.getUint8(208), dv.getUint8(209), dv.getUint8(210), dv.getUint8(211));
  return {
    name: file.name, dims, mode: i32(12), voxel, axis: [i32(64), i32(68), i32(72)],
    origin: [f32(196), f32(200), f32(204)], nstart: [i32(16), i32(20), i32(24)],
    ok: tag === "MAP " && dims.every((d) => d > 0) && voxel.every((v) => v > 0),
  };
}

async function fscXml(file) {
  const summary = summariseFscXml(await file.text());
  if (!summary) return null;
  return { label: "EMDB FSC XML", values: { "files.fsc_xml": file.name }, software: [],
    notes: [`FSC (${summary.shells} shells): ${describeFsc(summary)}`], fsc: summary };
}

// ---- dispatcher ------------------------------------------------------------------------
export async function harvestFile(file, data) {
  const full = file.name.toLowerCase();
  const n = full.replace(/\.gz$/, "");
  if (/\.cif$/.test(n)) return mmcifEntry(file, data);
  if (n === "postprocess.star") return relionPostprocess(file);
  if (/^run.*_data\.star$/.test(n)) return relionData(file);
  if (n === "job.star") return relionJob(file);
  if (/\.xml$/.test(n) && file.size < 5e6) return fscXml(file);
  return null;
}
