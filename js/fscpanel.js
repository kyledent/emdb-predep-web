// "Compute FSC here" panel under the half-map field. The half maps are read from disk by a
// background worker (js/fscworker.js) in this browser; nothing is uploaded.
import { BYTES_PER_VOXEL, DIP_NULL_DRAWS, MASK_BYTES_PER_VOXEL, SEARCH_BYTES_PER_VOXEL } from "./fsccompute.js?v=64427954c4";
import { DETAILS_INTRO, ZERO_MEAN_REL, stopgapBandShell, zeroMeanWarning, describeFsc, halfBit, halfmapFindings, maskSearchRows } from "./fsc.js?v=64427954c4";

export const WARN_VOXELS = 300 ** 3;   // ~27 M voxels: fine, but takes a while
export const MAX_BYTES = 0.9e9;        // ~420^3 unmasked, ~380^3 with a mask: beyond this browsers tend to run out of memory
export const SAVED = "fsc.halfmaps";   // key in state.headers (saved with the draft, without the maps)
export const SEARCH = "fsc.masksearch"; // spherical mask radius search result

let run = null;                         // {worker, stage, value} while a computation runs (not saved)

const mb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes < 1e6 ? "under 1 MB" : `${Math.round(bytes / 1e6)} MB`);

/** Forget a saved result, e.g. when the half maps or mask change (the radius search needs no mask file). */
export function clearHalfmapFsc(state, item) {
  delete state.headers[SAVED];
  if (item !== "files.masks") delete state.headers[SEARCH];
  if (state.headers.fsc?.source?.startsWith("half maps")) delete state.headers.fsc;
}

/** Corrected curves of a radius search, light (small sphere) to dark (large), over the unmasked curve. */
function plotSearch(saved, table, claimed) {
  const n = table.rows.length;
  const lines = table.rows.map((r, i) => ({ vals: r.tested, cls: "search", style: `opacity:${(0.3 + (0.7 * i) / Math.max(1, n - 1)).toFixed(2)}`, title: `radius ${r.radius} Å` }));
  return plot(saved, { unmasked: saved.curves.unmasked }, claimed, lines);
}

function plot(saved, curves, claimed, extra = []) {
  const W = 420, H = 190, L = 34, R = 10, T = 10, B = 30;
  const fmax = saved.freq[saved.freq.length - 1];
  const x = (f) => L + ((W - L - R) * f) / fmax, y = (v) => T + ((H - T - B) * (1 - v)) / 1.2;   // y from -0.2 to 1
  const line = (vals, cls, style = "", title = "") => `<polyline class="${cls}" fill="none"${style ? ` style="${style}"` : ""} points="${vals.map((v, k) => `${x(saved.freq[k]).toFixed(1)},${y(Math.max(-0.2, Math.min(1, v))).toFixed(1)}`).join(" ")}">${title ? `<title>${title}</title>` : ""}</polyline>`;
  const ticks = [];
  for (let k = 1; k <= 4; k++) {
    const f = (fmax * k) / 4;
    ticks.push(`<line class="grid" x1="${x(f)}" x2="${x(f)}" y1="${T}" y2="${H - B}"/><text x="${x(f)}" y="${H - B + 14}" text-anchor="middle">${(1 / f).toFixed(1)}</text>`);
  }
  for (const v of [0, 0.5, 1]) ticks.push(`<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 4}" text-anchor="end">${v}</text>`);
  const hb = saved.freq.map((_, k) => halfBit(k + 1));
  // past the band limit of filtered half maps a masked FSC can only be mask leakage: masked curves stop at the band
  const band = saved.band && saved.band < saved.freq.length ? saved.band : null;
  const cut = (vals) => (band ? vals.slice(0, band) : vals);
  const beyond = band ? `<rect class="beyond-band" x="${x(saved.freq[band - 1])}" y="${T}" width="${W - R - x(saved.freq[band - 1])}" height="${H - T - B}"><title>Past the band limit: the half maps carry no signal here, so masked curves are not drawn (any masked FSC here is mask leakage)</title></rect>` : "";
  const claim = claimed && 1 / claimed <= fmax ? `<line class="claim" x1="${x(1 / claimed)}" x2="${x(1 / claimed)}" y1="${T}" y2="${H - B}"/>` : "";
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="FSC curves" class="fsc-plot">${beyond}${ticks.join("")}
    <line class="t143" x1="${L}" x2="${W - R}" y1="${y(0.143)}" y2="${y(0.143)}"/>${line(hb, "halfbit")}${claim}
    ${line(curves.unmasked, "unmasked")}${curves.random ? line(cut(curves.random), "random") : ""}${curves.masked ? line(cut(curves.masked), "masked") : ""}${curves.corrected ? line(cut(curves.corrected), "corrected") : ""}${curves.tested && saved.dip ? line(cut(curves.tested), "tested") : ""}${extra.map((e) => line(cut(e.vals), e.cls, e.style, e.title)).join("")}
    <text x="${(W + L) / 2}" y="${H - 3}" text-anchor="middle">resolution (Å)</text></svg>`;
}

/**
 * ctx: {h, state, save, render, picked} where picked["files.half_maps"] / ["files.masks"] are the
 * File objects chosen in this page session (Files can't be saved, so after a reload they are re-picked).
 */
export function renderFscPanel(ctx) {
  const { h, state } = ctx;
  const halves = ctx.picked["files.half_maps"] || [];
  const maskFile = (ctx.picked["files.masks"] || [])[0] || null;
  const hd = (state.headers["files.half_maps"] || [])[0];
  const claimed = Number(state.values["em_3d_reconstruction.resolution"]) || null;
  const box = h("div", { class: "fsc-panel", id: "fsc-panel" });

  const saved = state.headers[SAVED];
  if (run) {
    box.append(h("div", {}, h("progress", { id: "fsc-progress", max: 1, value: run.value }), " ",
      h("span", { id: "fsc-stage" }, run.stage), " ",
      h("button", { class: "small", type: "button", onclick: () => { run.worker.terminate(); run = null; ctx.render(); } }, "Cancel")));
  } else if (halves.length === 2 && pairProblem(halves, state)) {
    box.append(h("div", { class: "msg warning" }, pairProblem(halves, state)));
  } else if (halves.length === 2) {
    const voxels = hd?.dims ? hd.dims.reduce((a, b) => a * b, 1) : null;
    const need = voxels ? voxels * BYTES_PER_VOXEL + (maskFile ? voxels * MASK_BYTES_PER_VOXEL : 0) : null;
    if (need && need > MAX_BYTES) {
      box.append(h("div", { class: "msg warning" }, `These half maps are ${hd.dims.join("×")} voxels: computing the FSC here would need about ${mb(need)} of memory, `,
        "more than a browser reliably gets. Run ", h("code", {}, "emdb-predep check"), " (or the desktop app) instead."));
    } else {
      const useMask = h("input", { type: "checkbox", checked: maskFile ? true : null, disabled: maskFile ? null : true });
      const go = h("button", { type: "button", onclick: () => start(ctx, halves, useMask.checked ? maskFile : null) },
        saved ? "Recompute FSC" : "Compute FSC from the half maps");
      box.append(h("div", { class: "row" }, go, " ",
        h("label", { class: "small", title: maskFile ? "" : "pick a mask under Masks to also get a masked FSC" }, useMask,
          maskFile ? `also masked, with ${maskFile.name}` : "masked (pick a mask under Mask(s) below)"), " ", drawsInput(ctx)),
        h("div", { class: "msg info" }, "Read from disk and computed in this browser; nothing is uploaded.",
          need ? ` Needs about ${mb(need)} of memory${voxels > WARN_VOXELS || (maskFile && voxels > 220 ** 3) ? " and may take a few minutes" : ""}.` : "",
          maskFile ? " With a mask it also computes the phase-randomised masked FSC, to correct for the mask (about 2.5× the time)." : "",
          maskFile ? ` If the unmasked FSC dips early, each dip-test draw adds about one more masked FSC (${draws} draws, set above).` : ""));
    }
    if (!(need && need > MAX_BYTES)) box.append(searchControls(ctx, halves, voxels));
  } else if (halves.length > 2) {
    box.append(h("div", { class: "msg warning" }, `${halves.length} files are chosen as half maps: choose exactly two to compute their FSC.`));
  } else if (halves.length === 1) {
    box.append(h("div", { class: "msg info" }, `1 of 2 half maps chosen (${halves[0].name}). Choose the other one to compute their FSC here.`));
  } else if (!saved) {
    box.append(h("div", { class: "msg info" }, hd ? "Choose the half maps again to compute their FSC here (the page keeps their names, not the files, between visits)."
      : "Choose both half maps to compute their FSC here, in this browser (nothing is uploaded)."));
  }

  if (saved) {
    const r = halfmapFindings(saved, claimed);
    box.append(
      h("div", {}, h("b", {}, `Half-map FSC (${r.label}): `), describeFsc(r.summary)),
      r.summary?.res_0143_masked_uncorrected !== undefined ? h("div", { class: "msg info" },
        r.summary.res_0143_masked_uncorrected == null ? "Before the correction the masked FSC never dropped below 0.143"
          : `Before the correction the masked FSC reached 0.143 at ${r.summary.res_0143_masked_uncorrected.toFixed(2)} Å`,
        saved.randShell ? `; phases randomised from ${(1 / saved.freq[saved.randShell - 1]).toFixed(1)} Å, where the unmasked FSC drops below 0.8 (as RELION).` : " (the unmasked FSC never drops below 0.8, so nothing was randomised).",
        saved.mask ? ` Mask: ${(100 * saved.mask.fraction_inside).toFixed(0)}% of the box inside, ${saved.mask.boundary_voxels && !saved.mask.soft_voxels ? "hard edge (binary)" : `edge about ${saved.mask.edge_width_A == null ? "–" : saved.mask.edge_width_A.toFixed(1)} Å wide`}.` : "") : null,
      h("div", { class: "fsc-findings" }, r.findings.length ? r.findings.map((f) => f.check === "deposit/details_text"
          ? h("div", { class: "msg info" }, DETAILS_INTRO.replace(/: $/, ":"),
            h("textarea", { class: "details-text", readonly: "", rows: "5", onfocus: (e) => e.target.select() }, f.text))
          : h("div", { class: `msg ${f.level}` }, f.message))
        : h("div", { class: "msg info" }, "No problems found in the curve.")),
      h("div", { html: plot(saved, r.curves, claimed) }),
      h("div", { class: "msg info" }, ...(r.curves.corrected ? [h("span", { class: "key corrected" }, "masked, corrected (RELION)"), " ",
        ...(saved.dip ? [h("span", { class: "key tested" }, "corrected, dip shells tested"), " "] : []), h("span", { class: "key masked" }, "masked, uncorrected"), " "] : []),
        ...(r.curves.random ? [h("span", { class: "key random" }, "phase-randomised, masked"), " "] : []),
        h("span", { class: "key unmasked" }, "unmasked"), " ",
        h("span", { class: "key halfbit" }, "½-bit"), " ", h("span", { class: "key t143" }, "0.143"), claimed ? [" ", h("span", { class: "key claim" }, `claimed ${claimed} Å`)] : null,
        ` · from ${saved.files.join(" + ")}${saved.maskName ? ` with mask ${saved.maskName}` : ""}, ${new Date(saved.when).toLocaleString()}.`,
        " Curve-shape checks use the unmasked curve, as EMDB's Validation Analysis does.",
        r.curves.masked && saved.band && saved.band < saved.freq.length ? " Masked curves stop at the band limit (shaded): past it the half maps carry no signal, so any masked FSC there is mask leakage." : ""));
  }
  const search = state.headers[SEARCH];
  if (search) box.append(searchResults(ctx, search, claimed));
  return box;
}

function searchControls(ctx, halves, voxels) {
  const { h } = ctx;
  const need = voxels ? voxels * SEARCH_BYTES_PER_VOXEL : null;
  if (need && need > MAX_BYTES) return h("div", { class: "msg info" }, `A mask radius search on this box needs about ${mb(need)} of memory: run `,
    h("code", {}, "emdb-predep fsc-mask-search"), " instead.");
  const edge = h("input", { type: "number", min: 0, step: 0.5, value: 6, class: "num", "aria-label": "soft edge (Å)" });
  const center = h("select", { "aria-label": "sphere centre" }, h("option", { value: "box" }, "box centre"), h("option", { value: "density" }, "density centre"));
  const radii = h("input", { type: "text", placeholder: "auto: 8 radii up to the box edge", class: "radii", "aria-label": "radii (Å)" });
  const go = h("button", { type: "button", onclick: () => {
    const list = radii.value.trim() ? parseRadii(radii.value) : null;
    if (list === undefined) { alertIn(ctx, "Radii: give numbers in Å separated by commas (30, 45, 60) or start:stop:step (30:90:10)."); return; }
    start(ctx, halves, null, { radii: list, edge: Math.max(0, Number(edge.value) || 0), center: center.value, draws });
  } }, "Mask radius search");
  return h("details", { class: "fsc-search" }, h("summary", {}, "Spherical mask radius search"),
    h("div", { class: "msg info" }, "Computes the phase-randomisation corrected FSC with soft spheres of growing radius, to see how much masking the ",
      "resolution depends on and whether a dip in the FSC goes away. Same as ", h("code", {}, "emdb-predep fsc-mask-search"), "."),
    h("div", { class: "row" }, h("label", { class: "small" }, "edge (Å) ", edge), " ", h("label", { class: "small" }, "centre ", center), " ",
      h("label", { class: "small" }, "radii (Å) ", radii), " ", drawsInput(ctx), " ", go),
    need ? h("div", { class: "msg info" }, `Needs about ${mb(need)} of memory; each radius takes about as long as one masked FSC, `,
      `plus one more per dip-test draw if the unmasked FSC dips early.`) : null);
}

/** Randomisations averaged for the early-dip test (shared by the FSC and the radius search). */
let draws = DIP_NULL_DRAWS;
function drawsInput(ctx) {
  return ctx.h("label", { class: "small", title: "If the unmasked FSC dips early, the dip shells are tested for each mask by randomising only them; this many independent randomisations are averaged (the CLI uses 10). Fewer is faster but noisier on small boxes." },
    "dip-test draws ", ctx.h("input", { type: "number", min: 1, max: 50, step: 1, value: draws, class: "num", "aria-label": "dip-test draws",
      onchange: (e) => { draws = Math.min(50, Math.max(1, Math.round(Number(e.target.value)) || DIP_NULL_DRAWS)); e.target.value = draws; } }));
}

/** "30, 45" or "30:90:10" → numbers; undefined if malformed. */
export function parseRadii(text) {
  const t = text.trim();
  if (t.includes(":")) {
    const [a, b, c] = t.split(":").map(Number);
    if (![a, b, c].every(Number.isFinite) || c <= 0 || b < a) return undefined;
    const out = [];
    for (let r = a; r <= b + 1e-9 && out.length < 40; r += c) out.push(Math.round(r * 1000) / 1000);
    return out;
  }
  const out = t.split(",").map((x) => x.trim()).filter(Boolean).map(Number);
  return out.length && out.every((x) => Number.isFinite(x) && x > 0) ? out : undefined;
}

function searchResults(ctx, saved, claimed) {
  const { h } = ctx;
  const table = maskSearchRows(saved, claimed);
  const f = (r) => (r == null ? (saved.band ? "beyond band limit" : "beyond Nyquist") : r.toFixed(2));
  const u = table.unmasked;
  const tr = (cells, cls) => h("tr", { class: cls || null }, ...cells.map((c) => h("td", {}, c)));
  const c = saved.center.map((v) => v.toFixed(1)).join(", ");
  return h("div", { class: "fsc-search-result" },
    h("div", {}, h("b", {}, "Spherical mask radius search"), ` · centre (z, y, x) ${c} voxels (${saved.centerMode}), edge ${saved.edge} Å`,
      saved.randShell ? `, phases randomised from ${(1 / saved.freq[saved.randShell - 1]).toFixed(1)} Å (as RELION)` : ", nothing randomised (the unmasked FSC stays above 0.8)"),
    saved.meanRel?.some((r) => Math.abs(r) < ZERO_MEAN_REL) ? h("div", { class: "msg warning" }, zeroMeanWarning(saved.meanRel).message) : null,
    saved.band && saved.meanRel?.every((r) => Math.abs(r) < ZERO_MEAN_REL) && saved.box && Math.abs(saved.band - stopgapBandShell(saved.box)) <= 1
      ? h("div", { class: "msg warning" }, "The filter edge and zero mean match STOPGAP's fixed output filter (low-pass at box/2 − 4 Fourier pixels, mean removed).") : null,
    saved.band ? h("div", { class: "msg warning" }, `The half maps are low-pass filtered: no signal beyond ${(1 / saved.freq[saved.band - 1]).toFixed(2)} Å, so crossings stop there ("beyond the band limit").`) : null,
    saved.dip ? h("div", { class: "msg info" }, `The unmasked FSC dips in shells ${saved.dip[0]}–${saved.dip[1]} (${(1 / saved.freq[saved.dip[0] - 1]).toFixed(1)}–${(1 / saved.freq[saved.dip[1] - 1]).toFixed(1)} Å). `,
      `For each mask those shells are tested by randomising only them (${saved.draws || 1} draws averaged): a dip counts as removed only if the masked FSC there beats what leaks in through the mask from stronger shells. `,
      "\"untestable\" means the mask is so tight that the shells still correlate after randomising them, so the test cannot decide.") : null,
    h("table", { class: "fsc-table" },
      h("thead", {}, tr(["radius (Å)", "inside", "0.143", "0.143 last", "dip", "½-bit", "0.5", "uncorrected 0.143", "flags"])),
      h("tbody", {}, tr(["unmasked", "", f(u.res_0143), f(u.res_0143_last), u.dip ? "yes" : "no", f(u.res_halfbit), f(u.res_05), "", ""], "unm"),
        ...table.rows.map((r) => tr([r.radius.toFixed(1), `${(100 * r.mask.fraction_inside).toFixed(1)}%`, f(r.res_0143), f(r.res_0143_last),
          r.dip == null ? "untestable" : r.dip ? "yes" : "no", f(r.res_halfbit), f(r.res_05), f(r.res_0143_uncorrected), r.flags.join(" ")], r.flags.length ? "flagged" : null)))),
    h("div", { class: "msg info" }, "0.143 is the first crossing, which is what EMDB's Validation Analysis reports (for the unmasked curve); ",
      "0.143 last is where the FSC finally stays below; dip means the curve climbs back above 0.243 after its first crossing. ",
      "Flags are the same mask checks as above (hover a curve for its radius)."),
    h("div", { html: plotSearch(saved, table, claimed) }),
    h("div", { class: "msg info" }, h("span", { class: "key search" }, saved.dip ? "corrected, dip tested, small → large radius" : "corrected, small → large radius"), " ", h("span", { class: "key unmasked" }, "unmasked"), " ",
      h("span", { class: "key halfbit" }, "½-bit"), " ", h("span", { class: "key t143" }, "0.143"),
      ` · from ${saved.files.join(" + ")}, ${new Date(saved.when).toLocaleString()}.`));
}

/** Problems visible before any work: the same file twice, or headers that don't match. */
function pairProblem([a, b], state) {
  if (a.name === b.name && a.size === b.size && a.lastModified === b.lastModified) return `The same file was chosen twice (${a.name}): choose the two different half maps.`;
  const hs = state.headers["files.half_maps"] || [];
  const [x, y] = [a, b].map((f) => hs.find((hd) => hd.name === f.name));
  if (x?.error || y?.error) return `Can't read ${x?.error ? a.name : b.name} as a map: ${(x?.error || y?.error)}`;
  if (x?.dims && y?.dims && x.dims.join() !== y.dims.join()) return `The half maps have different boxes (${x.dims.join("×")} vs ${y.dims.join("×")}); they must come from the same refinement.`;
  if (x?.voxel && y?.voxel && x.voxel.some((v, k) => Math.abs(v - y.voxel[k]) > 1e-4 * v)) return "The half maps have different voxel sizes; they must come from the same refinement.";
  return null;
}

function start(ctx, [half1, half2], mask, search = null) {
  const { state } = ctx;
  const worker = new Worker(new URL("./fscworker.js?v=64427954c4", import.meta.url), { type: "module" });
  run = { worker, stage: "starting", value: 0 };
  const notes = [];
  worker.onmessage = ({ data: m }) => {
    if (m.type === "progress") {
      run.stage = m.stage; run.value = m.value;
      const p = document.getElementById("fsc-progress"), s = document.getElementById("fsc-stage");
      if (p) p.value = m.value; if (s) s.textContent = m.stage;
      return;
    }
    if (m.type === "note") { notes.push(m.text); return; }
    worker.terminate(); run = null;
    if (m.type === "error") { ctx.render(); alertIn(ctx, m.text); return; }
    const res = m.result;
    const r5 = (v) => v.map((x) => +x.toFixed(5));
    if (search) {
      state.headers[SEARCH] = { files: [half1.name, half2.name], when: Date.now(), edge: res.edge, center: res.center, centerMode: search.center,
        freq: res.freq.map((v) => +v.toPrecision(6)), spacing: res.spacing, randShell: res.randShell, band: res.band, dip: res.dip, draws: res.draws, meanRel: res.meanRel, box: res.box, curves: { unmasked: r5(res.curves.unmasked) },
        rows: res.rows.map((row) => ({ radius: row.radius, mask: row.mask, curves: Object.fromEntries(Object.entries(row.curves).map(([k, v]) => [k, r5(v)])) })) };
      ctx.save(); ctx.render();
      for (const n of notes) alertIn(ctx, n);
      return;
    }
    state.headers[SAVED] = { files: [half1.name, half2.name], maskName: res.curves.masked ? mask.name : null, when: Date.now(),
      freq: res.freq.map((v) => +v.toPrecision(6)), spacing: res.spacing, randShell: res.randShell, band: res.band, dip: res.dip, draws: res.draws, meanRel: res.meanRel, box: res.box, mask: res.mask,
      curves: Object.fromEntries(Object.entries(res.curves).map(([k, v]) => [k, v.map((x) => +x.toFixed(5))])) };
    const r = halfmapFindings(state.headers[SAVED], null);
    if (r.summary) state.headers.fsc = { source: `half maps (computed here, ${r.label})`, ...r.summary };
    ctx.save(); ctx.render();
    for (const n of notes) alertIn(ctx, n);
  };
  worker.onerror = (e) => { worker.terminate(); run = null; ctx.render(); alertIn(ctx, e.message || "The FSC worker failed to start"); };
  worker.postMessage({ half1, half2, mask, search, draws });
  ctx.render();
}

function alertIn(ctx, text) {
  const panel = document.getElementById("fsc-panel");
  if (panel) panel.prepend(ctx.h("div", { class: "msg warning" }, text));
}
