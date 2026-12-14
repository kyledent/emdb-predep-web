// "Compute FSC here" panel under the half-map field. The half maps are read from disk by a
// background worker (js/fscworker.js) in this browser; nothing is uploaded.
import { BYTES_PER_VOXEL } from "./fsccompute.js?v=5aacf0107b";
import { describeFsc, halfBit, halfmapFindings } from "./fsc.js?v=5aacf0107b";

export const WARN_VOXELS = 300 ** 3;   // ~27 M voxels: fine, but takes a while
export const MAX_BYTES = 0.9e9;        // ~420^3 unmasked, ~380^3 with a mask: beyond this browsers tend to run out of memory
export const SAVED = "fsc.halfmaps";   // key in state.headers (saved with the draft, without the maps)

let run = null;                         // {worker, stage, value} while a computation runs (not saved)

const mb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes < 1e6 ? "under 1 MB" : `${Math.round(bytes / 1e6)} MB`);

/** Forget a saved result, e.g. when the half maps or mask change. */
export function clearHalfmapFsc(state) {
  delete state.headers[SAVED];
  if (state.headers.fsc?.source?.startsWith("half maps")) delete state.headers.fsc;
}

function plot(saved, curves, claimed) {
  const W = 420, H = 190, L = 34, R = 10, T = 10, B = 30;
  const fmax = saved.freq[saved.freq.length - 1];
  const x = (f) => L + ((W - L - R) * f) / fmax, y = (v) => T + ((H - T - B) * (1 - v)) / 1.2;   // y from -0.2 to 1
  const line = (vals, cls) => `<polyline class="${cls}" fill="none" points="${vals.map((v, k) => `${x(saved.freq[k]).toFixed(1)},${y(Math.max(-0.2, Math.min(1, v))).toFixed(1)}`).join(" ")}"/>`;
  const ticks = [];
  for (let k = 1; k <= 4; k++) {
    const f = (fmax * k) / 4;
    ticks.push(`<line class="grid" x1="${x(f)}" x2="${x(f)}" y1="${T}" y2="${H - B}"/><text x="${x(f)}" y="${H - B + 14}" text-anchor="middle">${(1 / f).toFixed(1)}</text>`);
  }
  for (const v of [0, 0.5, 1]) ticks.push(`<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 4}" text-anchor="end">${v}</text>`);
  const hb = saved.freq.map((_, k) => halfBit(k + 1));
  const claim = claimed && 1 / claimed <= fmax ? `<line class="claim" x1="${x(1 / claimed)}" x2="${x(1 / claimed)}" y1="${T}" y2="${H - B}"/>` : "";
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="FSC curves" class="fsc-plot">${ticks.join("")}
    <line class="t143" x1="${L}" x2="${W - R}" y1="${y(0.143)}" y2="${y(0.143)}"/>${line(hb, "halfbit")}${claim}
    ${line(curves.unmasked, "unmasked")}${curves.random ? line(curves.random, "random") : ""}${curves.masked ? line(curves.masked, "masked") : ""}${curves.corrected ? line(curves.corrected, "corrected") : ""}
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
    const need = voxels ? voxels * BYTES_PER_VOXEL + (maskFile ? voxels * 4 : 0) : null;
    if (need && need > MAX_BYTES) {
      box.append(h("div", { class: "msg warning" }, `These half maps are ${hd.dims.join("×")} voxels: computing the FSC here would need about ${mb(need)} of memory, `,
        "more than a browser reliably gets. Run ", h("code", {}, "emdb-predep check"), " (or the desktop app) instead."));
    } else {
      const useMask = h("input", { type: "checkbox", checked: maskFile ? true : null, disabled: maskFile ? null : true });
      const go = h("button", { type: "button", onclick: () => start(ctx, halves, useMask.checked ? maskFile : null) },
        saved ? "Recompute FSC" : "Compute FSC from the half maps");
      box.append(h("div", { class: "row" }, go, " ",
        h("label", { class: "small", title: maskFile ? "" : "pick a mask under Masks to also get a masked FSC" }, useMask,
          maskFile ? `also masked, with ${maskFile.name}` : "masked (pick a mask under Mask(s) below)")),
        h("div", { class: "msg info" }, "Read from disk and computed in this browser; nothing is uploaded.",
          need ? ` Needs about ${mb(need)} of memory${voxels > WARN_VOXELS || (maskFile && voxels > 220 ** 3) ? " and may take a few minutes" : ""}.` : "",
          maskFile ? " With a mask it also computes the phase-randomised masked FSC, to correct for the mask (about 2.5× the time)." : ""));
    }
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
        saved.randShell ? `; phases randomised beyond ${(1 / saved.freq[saved.randShell - 1]).toFixed(1)} Å, where the unmasked FSC drops below 0.8.` : " (the unmasked FSC never drops below 0.8, so nothing was randomised).",
        saved.mask ? ` Mask: ${(100 * saved.mask.fraction_inside).toFixed(0)}% of the box inside, ${saved.mask.boundary_voxels && !saved.mask.soft_voxels ? "hard edge (binary)" : `edge about ${saved.mask.edge_width_A == null ? "–" : saved.mask.edge_width_A.toFixed(1)} Å wide`}.` : "") : null,
      h("div", { class: "fsc-findings" }, r.findings.length ? r.findings.map((f) => h("div", { class: `msg ${f.level}` }, f.message))
        : h("div", { class: "msg info" }, "No problems found in the curve.")),
      h("div", { html: plot(saved, r.curves, claimed) }),
      h("div", { class: "msg info" }, ...(r.curves.corrected ? [h("span", { class: "key corrected" }, "masked, corrected"), " ", h("span", { class: "key masked" }, "masked, uncorrected"), " "] : []),
        ...(r.curves.random ? [h("span", { class: "key random" }, "phase-randomised, masked"), " "] : []),
        h("span", { class: "key unmasked" }, "unmasked"), " ",
        h("span", { class: "key halfbit" }, "½-bit"), " ", h("span", { class: "key t143" }, "0.143"), claimed ? [" ", h("span", { class: "key claim" }, `claimed ${claimed} Å`)] : null,
        ` · from ${saved.files.join(" + ")}${saved.maskName ? ` with mask ${saved.maskName}` : ""}, ${new Date(saved.when).toLocaleString()}.`,
        " Curve-shape checks use the unmasked curve, as EMDB's Validation Analysis does."));
  }
  return box;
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

function start(ctx, [half1, half2], mask) {
  const { state } = ctx;
  const worker = new Worker(new URL("./fscworker.js?v=5aacf0107b", import.meta.url), { type: "module" });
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
    state.headers[SAVED] = { files: [half1.name, half2.name], maskName: res.curves.masked ? mask.name : null, when: Date.now(),
      freq: res.freq.map((v) => +v.toPrecision(6)), spacing: res.spacing, randShell: res.randShell, mask: res.mask,
      curves: Object.fromEntries(Object.entries(res.curves).map(([k, v]) => [k, v.map((x) => +x.toFixed(5))])) };
    const r = halfmapFindings(state.headers[SAVED], null);
    if (r.summary) state.headers.fsc = { source: `half maps (computed here, ${r.label})`, ...r.summary };
    ctx.save(); ctx.render();
    for (const n of notes) alertIn(ctx, n);
  };
  worker.onerror = (e) => { worker.terminate(); run = null; ctx.render(); alertIn(ctx, e.message || "The FSC worker failed to start"); };
  worker.postMessage({ half1, half2, mask });
  ctx.render();
}

function alertIn(ctx, text) {
  const panel = document.getElementById("fsc-panel");
  if (panel) panel.prepend(ctx.h("div", { class: "msg warning" }, text));
}
