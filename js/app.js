import { applyDefaults, caseFields, DRAFT_FORMAT, fieldActive, fromDraftFile, fromSpec, isEmpty, isRequired, isUnconfirmedDefault, newState, SPEC_FORMAT, tabActive, toDraftFile, toSpec } from "./model.js?v=0bb0695fab";
import * as tax from "./taxonomy.js?v=0bb0695fab";
import { checkField, fmtVoxel, gridIssues } from "./validate.js?v=0bb0695fab";
import { harvestFile, readMrcHeader } from "./harvest.js?v=0bb0695fab";
import { describeFsc, summariseFscXml } from "./fsc.js?v=0bb0695fab";
import { clearHalfmapFsc, renderFscPanel } from "./fscpanel.js?v=0bb0695fab";
import { download, profilesFromKb, profilesToKb, toMmcif } from "./export.js?v=0bb0695fab";
import { helpContent } from "./help.js?v=0bb0695fab";
import { desktop, desktopPanel, rememberPaths } from "./desktop.js?v=0bb0695fab";
import { absorb, displayState, entryOf, entrySpecs, fromSetFile, overrides, PER_ENTRY, resetToInherited, setFindings, TEMPLATE_TOMO_STA, toSetFile } from "./depset.js?v=0bb0695fab";
import { applies, applyPredictions, explain, loadModel, PIXEL, predictSettings, rankedValues, suggestion, usuallyNone } from "./predict.js?v=0bb0695fab";

const KEY = { current: "emdb-predep:current", drafts: "emdb-predep:drafts", profiles: "emdb-predep:profiles",
  set: "emdb-predep:set", sets: "emdb-predep:sets" };
const UNITS = { kilovolts: "kV", millimetres: "mm", nanometres: "nm", angstroms: "Å", electrons_angstrom_squared: "e⁻/Å²",
  kelvins: "K", degrees: "°", microns: "µm", seconds: "s", mg_per_ml: "mg/mL" };
const PROFILE_SECTIONS = { facility: ["specimen"], instrument: ["imaging", "recording"], lab: ["depositor", "sample", "specimen", "software"], person: ["depositor"] };

const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
};

let data, state, set = null;   // set: a deposition set being edited (js/depset.js), else null
const CONTROLLERS = new Set();   // items named in show_if / required_if
const ui = { tab: {} };          // active tab per section (not saved)
const picked = {};               // File objects chosen in this page session, by item (not saved)
const inFlight = new Set();      // taxid items being checked against NCBI right now
const SETTINGS_KEY = "emdb-predep:settings";
const settings = (() => { try { return { lookups: true, ...JSON.parse(localStorage.getItem(SETTINGS_KEY)) }; } catch { return { lookups: true }; } })();
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const store = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const save = () => {
  state.updated = Date.now();
  if (set) { absorb(set, set.active, state); set.updated = state.updated; store(KEY.set, set); }
  else store(KEY.current, state);
};

// ---- boot -------------------------------------------------------------------------------
// all modules linked (js/boot.js reloads the page once if this never runs)
window.__emdbPredepModules = true;
// the release stamped into index.html by scripts/stamp.mjs: data files are fetched for the same release
const APP_VERSION = document.querySelector('meta[name="app-version"]')?.content || "";

async function boot() {
  const get = (f) => fetch(`data/${f}${APP_VERSION ? `?v=${APP_VERSION}` : ""}`).then((r) => { if (!r.ok) throw new Error(`data/${f}: ${r.status}`); return r.json(); });
  const [sections, items, links, countries, predictJson, checks] = await Promise.all([get("sections.json"), get("items.json"), get("links.json"),
    get("countries.json").catch(() => []), get("predict_sta.json").catch(() => null), get("quality_checks.json").catch(() => null)]);
  data = { sections, items: items.items, dictVersion: items.dictionary_version, links, countries, predict: loadModel(predictJson), checks };
  set = load(KEY.set, null);
  if (set && !set.entries?.every((e) => data.sections.cases[e.case])) set = null;
  state = set ? displayState(set, set.active, data) : load(KEY.current, null);
  if (!state || !data.sections.cases[state.case]) state = newState(data, "spa_model");
  else applyDefaults(state, data);   // also migrates drafts saved before case/field defaults were split
  state.taxa ??= {};
  for (const sec of data.sections.sections) {
    for (const t of sec.tabs || []) Object.keys(t.show_if || {}).forEach((k) => CONTROLLERS.add(k));
    for (const f of sec.fields) Object.keys(f.required_if || {}).forEach((k) => CONTROLLERS.add(k));
  }
  const lk = $("#lookups");
  lk.checked = settings.lookups;
  lk.addEventListener("change", () => { settings.lookups = lk.checked; localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); render(); });
  $("#dict-version").textContent = `PDBx/mmCIF dictionary ${data.dictVersion}`;
  $("#predict-mode").addEventListener("change", (e) => {
    predictSettings(state, data.predict).mode = e.target.value;
    applyPredictions(data.predict, state, data); save(); render();
  });
  const sel = $("#case-select");
  for (const [id, c] of Object.entries(data.sections.cases)) sel.append(h("option", { value: id }, c.label));
  sel.addEventListener("change", () => { state.case = sel.value; applyDefaults(state, data); save(); render(); });
  $("#draft-name").addEventListener("input", (e) => { state.name = e.target.value; save(); });
  $("#btn-review").addEventListener("click", openReview);
  $("#btn-drafts").addEventListener("click", openDrafts);
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveDraftFile(); }
  });
  $("#btn-profiles").addEventListener("click", openProfiles);
  $("#btn-help").addEventListener("click", () => openHelp());
  $("#btn-import").addEventListener("click", () => $("#import-input").click());
  $("#import-input").addEventListener("change", (e) => { handleFiles([...e.target.files]); e.target.value = ""; });
  setupDrop();
  render();
  window.__emdbPredep = { get state() { return state; }, get set() { return set; }, data, toSpec: () => toSpec(state, data), toMmcif: () => toMmcif(toSpec(state, data), data.links) };
}

// ---- rendering ----------------------------------------------------------------------------
function render() {
  if (applyPredictions(data.predict, state, data).length) save();
  const pm = $("#predict-mode");
  pm.value = predictSettings(state, data.predict).mode;
  pm.disabled = !applies(data.predict, state);
  const src = data.predict?.source;
  $("#predict-label").title = applies(data.predict, state)
    ? `Predict values from ${src.n_train?.toLocaleString("en")} EMDB subtomogram-averaging entries (released before ${src.split_date}). `
      + `Each field auto-fills only at the confidence where at most 2% of 2025–26 entries would have been filled wrongly; `
      + `other fields get suggestions. Predicted values are left out of the export until you confirm them.`
    : "Predictions are available for subtomogram averaging only, for now (single-particle statistics are not built yet).";
  $("#case-select").value = state.case;
  $("#draft-name").value = state.name || "";
  $("#draft-label").firstChild.textContent = !set ? "Draft " : set.active === "shared" ? "Set " : "Entry title ";
  $("#draft-name").placeholder = !set ? "name this deposition" : set.active === "shared" ? "name this set" : "this entry's title";
  renderSetBar();
  const fields = formFields();
  const container = $("#sections");
  container.replaceChildren();
  for (const sec of formSections()) {
    const secFields = fields.filter((f) => f.section === sec.id);
    const body = sec.id === "software" ? renderSoftware(secFields[0])
      : h("div", {}, h("div", { class: "grid" }, secFields.filter((f) => !f.tab).map(renderField)),
          sec.tabs?.length ? renderTabs(sec, secFields) : null);
    container.append(h("section", { class: "section", id: `sec-${sec.id}` },
      h("h2", {}, sec.label, h("span", { class: "badge", id: `badge-${sec.id}` })),
      sec.help ? h("p", { class: "help" }, sec.help) : null,
      sec.id === "files" ? h("div", { class: "facts", id: "grid-issues" }) : null,
      body));
  }
  refresh();
  verifyPendingTaxa();
}

/** In a set's shared view: no files, no contour, nothing that describes one reconstruction. */
const sharedView = () => set?.active === "shared";
const PER_ENTRY_ITEMS = new Set(Object.entries(PER_ENTRY).flatMap(([c, ks]) => ks.map((k) => `${c}.${k}`)));
const formFields = () => caseFields(data, state.case).filter((f) => !sharedView() || !PER_ENTRY_ITEMS.has(f.item));
const formSections = () => data.sections.sections.filter((s) => data.sections.cases[state.case].sections.includes(s.id)
  && !(sharedView() && ["files", "map"].includes(s.id)));

function refresh() {
  const fields = formFields();
  const nav = $("#nav");
  nav.replaceChildren();
  for (const sec of formSections()) {
    let req = 0, done = 0, errs = 0, unconf = 0;
    for (const f of fields.filter((x) => x.section === sec.id)) {
      const r = checkField(f, f.type === "software" ? null : state.values[f.item], state, data);
      if (fieldActive(f, state, data) && isRequired(f, state.case, state.values)) { req++; if (r.level !== "missing" && r.level !== "unconfirmed") done++; }
      if (r.level === "error") errs++;
      if (r.level === "unconfirmed") unconf++;
      updateFieldMsg(f, r);
    }
    const cls = errs ? "err" : done === req && !unconf ? "done" : "todo";
    const text = errs ? `${errs} error${errs > 1 ? "s" : ""}` : (req ? `${done}/${req}` : "optional") + (unconf ? ` · ${unconf} to confirm` : "");
    const badge = $(`#badge-${sec.id}`);
    if (badge) { badge.className = `badge ${cls}`; badge.textContent = text; }
    nav.append(h("a", { href: `#sec-${sec.id}` }, sec.label, h("span", { class: `badge ${cls}` }, text)));
  }
  const gi = $("#grid-issues");
  if (gi) { const issues = gridIssues(state); gi.replaceChildren(...issues.map((i) => h("div", { class: "bad" }, "⚠ " + i))); }
  if (set) { const n = setFindings(toSetFile(set, data)).length; $("#set-checks").textContent = n ? `Set checks & export (${n})` : "Set checks & export"; }
}

function updateFieldMsg(f, r) {
  const wrap = document.querySelector(`[data-item="${CSS.escape(f.item)}"]`);
  if (!wrap) return;
  wrap.classList.toggle("missing", r.level === "missing");
  wrap.classList.toggle("has-error", r.level === "error");
  wrap.classList.toggle("unconfirmed", r.level === "unconfirmed");
  const req = $("label .req", wrap);
  if (req) req.textContent = fieldActive(f, state, data) && isRequired(f, state.case, state.values) ? "*" : "";
  if (f.type === "taxon") showTaxonInfo(f);
  const msg = $(".msg", wrap);
  msg.className = `msg ${["missing", "unconfirmed"].includes(r.level) ? "warning" : r.level || ""}`;
  msg.textContent = r.level === "missing" ? "" : r.msg || "";
  const src = $(".src", wrap);
  const p = state.provenance[f.item];
  const confirm = h("button", { class: "small", type: "button", onclick: () => confirmDefaults([f.item]) }, "Confirm");
  if (p?.source === "predicted" && isUnconfirmedDefault(state, f.item)) {
    src.replaceChildren(h("span", { class: "predicted", title: explain(p, labelOf) }, "predicted ⓘ"), " ", confirm);
  } else if (isUnconfirmedDefault(state, f.item)) {
    src.replaceChildren("assumed default ", confirm);
  } else if (p?.source === "case") {
    src.replaceChildren("set by the case");
  } else {
    src.replaceChildren(...(p && !isEmpty(state.values[f.item]) && p.source !== "manual" ? ["from ", h("b", { title: p.n ? explain(p, labelOf) : null }, p.source)] : []));
  }
  if (set && !sharedView()) setFieldNote(f, src);
  const none = usuallyNone(data.predict, state, f);
  if (none) {
    src.append(" ", h("span", { class: "predicted", title: `${(100 * none.share).toFixed(1)}% of ${none.n.toLocaleString("en")} EMDB subtomogram-averaging entries`
      + `${none.because ? ` with ${labelOf(none.because.item)} = ${none.because.value}` : ""} record one` },
      `usually none: leave empty if not used`));
  }
  const fsc = state.headers?.fsc;
  if (f.item === "em_3d_reconstruction.resolution" && fsc) {
    src.append(h("div", { class: "fsc-note", title: "Computed in this browser from the FSC curve in the file. "
      + "½-bit and 3σ use the same formulas as EMDB Validation Analysis." }, `FSC from ${fsc.source}: ${describeFsc(fsc)}`));
  }
}

const labelOf = (item) => item === PIXEL ? "map pixel size"
  : (caseFields(data, state.case).find((f) => f.item === item)?.label || item);

function confirmDefaults(items) {
  for (const item of items) {
    if (!isUnconfirmedDefault(state, item)) continue;
    const p = state.provenance[item];
    state.provenance[item] = p.source === "predicted" ? { ...p, source: "confirmed prediction" } : { source: "confirmed default" };
  }
  save(); refresh();
}

function unconfirmedFields() {
  return caseFields(data, state.case).filter((f) => isUnconfirmedDefault(state, f.item));
}

function setValue(item, value, source = "manual", extra = {}) {
  if (isEmpty(value)) {
    // clearing a predicted value rejects it: it is not predicted again for this draft
    const was = state.provenance[item]?.source;
    delete state.values[item]; delete state.provenance[item];
    if (was === "predicted" || was === "rejected") state.provenance[item] = { source: "rejected" };
  } else { state.values[item] = value; state.provenance[item] = { ...extra, source }; }
  const predicted = applyPredictions(data.predict, state, data);
  save();
  // values other parts of the form depend on (e.g. the sample source switches the expression tab),
  // or predictions that changed other fields' values
  if (CONTROLLERS.has(item) || predicted.length) render(); else refresh();
}

function renderField(f) {
  const d = data.items[f.item] || {};
  const units = UNITS[d.units] || f.units && UNITS[f.units] || "";
  const value = state.values[f.item];
  let input;
  const onText = (e) => setValue(f.item, e.target.value.trim());
  switch (f.type) {
    case "orcids":
      input = h("input", { value: (value || []).join(", "), placeholder: "0000-0000-0000-0000", onchange: (e) => setValue(f.item, e.target.value.split(/[,\s]+/).filter(Boolean)) });
      break;
    case "country":
      input = h("input", { value: value || "", list: "dl-countries", onchange: onText });
      if (!$("#dl-countries")) document.body.append(h("datalist", { id: "dl-countries" }, data.countries.map((c) => h("option", { value: c }))));
      break;
    case "map": case "maps": case "file":
      return renderFileField(f);
    case "taxon":
      return renderTaxonField(f);
    case "taxid":
      input = h("input", { value: value ?? "", inputmode: "numeric", placeholder: "e.g. 9606",
        onchange: (e) => { const v = e.target.value.trim(); setValue(f.item, v ? Number(v) : null); if (v) verifyTaxid(f.item, f.name_item); } });
      break;
    case "readonly": {
      const hd = state.headers["files.primary_map"]?.[0];
      input = h("input", { value: hd?.voxel ? fmtVoxel(hd.voxel) : "", readonly: true, placeholder: "pick the primary map under Files" });
      break;
    }
    default:
      if (d.enum?.length || f.suggest?.length || data.predict?.targets[f.item]) {
        input = renderCombo(f, d, value);
      } else {
        input = h("input", { value: value ?? "", type: f.type === "email" ? "email" : "text",
          inputmode: ["float", "int", "positive_int"].includes(d.type) || f.type === "float" ? "decimal" : null, onchange: onText });
      }
  }
  return h("div", { class: "field", "data-item": f.item },
    h("label", {}, f.label, h("span", { class: "req", title: "usually required" }, isRequired(f, state.case, state.values) ? "*" : ""), h("code", { title: "mmCIF item / spec key" }, f.item)),
    h("div", { class: "row" }, input, units ? h("span", { class: "unit" }, units) : null),
    h("div", { class: "msg" }), h("div", { class: "src" }));
}

/**
 * A text field with a dropdown: EMDB suggestions for this entry first, then OneDep's controlled list
 * (or common values), filtered by what is typed. Anything else can be typed as a custom value;
 * a value outside a controlled list gets a warning, not a refusal.
 */
function renderCombo(f, d, value) {
  const list = h("div", { class: "suggest combo-list", role: "listbox", hidden: true });
  const numeric = ["float", "int", "positive_int"].includes(d.type) || f.type === "float";
  const sug = suggestion(data.predict, state, f, data);
  const known = d.enum?.length ? d.enum : f.suggest || [];
  const input = h("input", { value: value ?? "", autocomplete: "off", role: "combobox", "aria-expanded": "false",
    placeholder: sug ? `${sug.value} (EMDB suggestion)` : known.length ? "pick or type" : "",
    inputmode: numeric ? "decimal" : null, type: f.type === "email" ? "email" : "text" });
  let opts = [], active = -1;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  const pick = (o) => {
    close();
    input.value = o.value;
    if (o.kind === "emdb") {
      setValue(f.item, o.value, "EMDB suggestion", { p: o.lb, n: o.n, share: o.share,
        because: o.because.map((b) => b.item), evidence: Object.fromEntries(o.because.map((b) => [b.item, b.value])) });
    } else setValue(f.item, o.value);
    render();
  };
  const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
  const build = (all = false) => {
    const q = all ? "" : input.value.trim().toUpperCase();
    const has = (v) => !q || String(v).toUpperCase().includes(q);
    const ranked = rankedValues(data.predict, state, f, data).filter((r) => has(r.value));
    const base = known.filter((v) => has(v) && !ranked.some((r) => same(r.value, v)));
    const typed = input.value.trim();
    const isKnown = [...ranked.map((r) => r.value), ...known].some((v) => same(v, typed));
    opts = [
      ...ranked.map((r) => ({ ...r, kind: "emdb" })),
      ...base.slice(0, 200).map((v) => ({ value: v, kind: "list" })),
      ...(typed && !isKnown ? [{ value: typed, kind: "custom" }] : []),
    ];
    const head = (t) => h("div", { class: "combo-head" }, t);
    const rows = [];
    opts.forEach((o, i) => {
      const prev = opts[i - 1]?.kind;
      if (o.kind === "emdb" && prev !== "emdb") rows.push(head("Suggested from similar EMDB entries"));
      if (o.kind === "list" && prev !== "list") rows.push(head(d.enum?.length ? "OneDep controlled list" : "Common values"));
      const text = o.kind === "emdb"
        ? [h("b", {}, o.value), h("span", { class: "unit" }, ` · ${o.share < 0.01 ? "<1" : (100 * o.share).toFixed(0)}% of ${Number(o.n).toLocaleString("en")} entries`
          + (o.because.length ? ` with ${o.because.map((b) => `${labelOf(b.item)} = ${b.value}`).join(", ")}` : ""))]
        : o.kind === "custom"
          ? [`Use “${o.value}”`, h("span", { class: "unit" }, d.enum?.length ? " · custom, not in OneDep's list" : " · custom value")]
          : [o.value];
      rows.push(h("div", { class: `opt ${i === active ? "on" : ""}`, role: "option", "data-i": String(i),
        title: o.kind === "emdb" ? explain(o, labelOf) : null,
        onmousedown: (ev) => { ev.preventDefault(); pick(o); } }, ...text));
    });
    list.replaceChildren(...rows);
    list.hidden = !opts.length;
    input.setAttribute("aria-expanded", String(!list.hidden));
  };
  input.addEventListener("focus", () => build(true));
  input.addEventListener("input", () => { active = -1; build(); });
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (list.hidden) build(true);
      e.preventDefault();
      active = Math.max(0, Math.min(opts.length - 1, active + (e.key === "ArrowDown" ? 1 : -1)));
      list.querySelectorAll(".opt").forEach((el) => el.classList.toggle("on", Number(el.dataset.i) === active));
      list.querySelector(`.opt[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && !list.hidden && active >= 0) { e.preventDefault(); pick(opts[active]); }
    else if (e.key === "Escape") close();
  });
  // typed and left without picking from the list: the typed (custom or matching) value
  input.addEventListener("change", () => setTimeout(() => {
    if (String(state.values[f.item] ?? "") !== input.value.trim()) setValue(f.item, input.value.trim());
  }, 160));
  const toggle = h("button", { type: "button", class: "combo-toggle", tabindex: "-1", title: "Show suggestions and the controlled list",
    onmousedown: (e) => { e.preventDefault(); if (list.hidden) { input.focus(); build(true); } else close(); } }, "▾");
  return h("div", { class: "suggest-wrap combo" }, input, toggle, list);
}

// A dropdown never outlives a click elsewhere or Escape, even if it opened without taking focus
// or its field was re-rendered while it was open.
const closeCombos = (keep) => document.querySelectorAll(".combo-list:not([hidden])").forEach((l) => {
  if (!keep || !l.parentElement.contains(keep)) l.hidden = true;
});
document.addEventListener("mousedown", (e) => closeCombos(e.target));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeCombos(null); });

function renderFileField(f) {
  const multiple = f.type === "maps";
  const isMap = f.type !== "file";
  const names = [].concat(state.values[f.item] || []);
  const headers = state.headers[f.item] || [];
  const facts = h("div", { class: "facts" });
  const showFacts = () => facts.replaceChildren(...names.map((n, i) => {
    const hd = headers.find((x) => x.name === n) || headers[i];
    if (hd?.fsc && hd.name === n) return h("div", {}, `• ${n}: ${describeFsc(hd.fsc)}`);
    if (!isMap && hd?.error && hd.name === n) return h("div", { class: "bad" }, `• ${n}: ${hd.error}`);
    if (!isMap || !hd || hd.name !== n) return h("div", {}, `• ${n}`);
    if (hd.error) return h("div", { class: "bad" }, `• ${n}: ${hd.error}`);
    return h("div", { class: hd.ok ? "" : "bad" }, `• ${n}: ${hd.dims.join("×")} voxels, ${fmtVoxel(hd.voxel)}, mode ${hd.mode}` +
      (hd.mode !== 2 ? " (mode 2 / float32 recommended)" : "") + (hd.axis.join() !== "1,2,3" ? `, axis order ${hd.axis}` : "") + (hd.ok ? "" : " — header looks invalid"));
  }));
  showFacts();
  // The native file box is hidden: the page redraws after each pick, which would reset its
  // "N files" text to "No file chosen" even though the files were taken. The chosen names are
  // listed below the button instead.
  const input = h("input", { type: "file", hidden: true, multiple: multiple || null, accept: f.accept || (isMap ? ".mrc,.map,.ccp4,.gz" : null),
    onchange: async (e) => {
      let files = [...e.target.files];
      if (!files.length) return;
      // Half maps chosen one at a time: the second pick completes the pair instead of replacing it.
      const prev = picked[f.item] || [];
      if (f.item === "files.half_maps" && files.length === 1 && prev.length === 1 && names.length === 1 && names[0] === prev[0].name) files = [prev[0], files[0]];
      rememberPaths(state, files);
      picked[f.item] = files;
      if (f.item === "files.half_maps" || f.item === "files.masks") clearHalfmapFsc(state, f.item);
      if (isMap) state.headers[f.item] = await Promise.all(files.map((fl) => readMrcHeader(fl).catch((err) => ({ name: fl.name, error: String(err) }))));
      if (f.item === "files.fsc_xml") {
        const fsc = summariseFscXml(await files[0].text());
        state.headers[f.item] = [fsc ? { name: files[0].name, fsc } : { name: files[0].name, error: "no FSC curve found in this XML" }];
        if (fsc) state.headers.fsc = { source: files[0].name, ...fsc };
        else if (/\.xml$/i.test(state.headers.fsc?.source || "")) delete state.headers.fsc;   // don't keep the old file's numbers
      }
      const vals = files.map((fl) => fl.name);
      setValue(f.item, multiple ? vals : vals[0], "file picker");
      if (["files.primary_map", "files.fsc_xml", "files.half_maps", "files.masks"].includes(f.item)) render(); else { names.splice(0, names.length, ...vals); headers.splice(0, headers.length, ...(state.headers[f.item] || [])); showFacts(); }
    } });
  return h("div", { class: "field", "data-item": f.item },
    h("label", {}, f.label, isRequired(f, state.case, state.values) ? h("span", { class: "req" }, "*") : null),
    input,
    h("div", { class: "row" }, h("button", { type: "button", class: "small", onclick: () => input.click() },
      f.item === "files.half_maps" && names.length === 1 && (picked[f.item] || []).length === 1 ? "Add the other half map…"
        : names.length ? (multiple ? "Choose other files…" : "Choose another file…") : (multiple ? "Choose files…" : "Choose file…"))),
    names.length ? h("div", { class: "row" }, h("button", { class: "link small", type: "button", onclick: () => {
      delete state.headers[f.item]; delete picked[f.item];
      if (state.headers.fsc?.source === names[0]) delete state.headers.fsc;
      if (f.item === "files.half_maps" || f.item === "files.masks") clearHalfmapFsc(state, f.item);
      setValue(f.item, null); render(); } }, "clear")) : null,
    facts, h("div", { class: "msg" }), h("div", { class: "src" }),
    f.item === "files.half_maps" ? renderFscPanel({ h, state, save, render, picked }) : null);
}

// ---- tabs and NCBI taxonomy ---------------------------------------------------------------
const showIfText = (t) => Object.entries(t.show_if || {}).map(([item, vals]) =>
  `${item.split(".").pop().replace(/_/g, " ")} is ${vals.join(" or ")}`).join(" and ");

function renderTabs(sec, secFields) {
  const tabs = sec.tabs;
  const active = (t) => tabActive(t, state.values);
  let cur = tabs.find((t) => t.id === ui.tab[sec.id]) || tabs.find(active) || tabs[0];
  const bar = h("div", { class: "tabbar", role: "tablist" }, tabs.map((t) => h("button", {
    type: "button", role: "tab", class: `tab ${t === cur ? "on" : ""} ${active(t) ? "" : "na"}`, "aria-selected": t === cur ? "true" : "false",
    title: active(t) ? null : `Applies when ${showIfText(t)}`,
    onclick: () => { ui.tab[sec.id] = t.id; render(); document.getElementById(`sec-${sec.id}`)?.scrollIntoView({ block: "nearest" }); },
  }, t.label, active(t) ? null : h("span", { class: "unit" }, " (n/a)"))));
  const fields = secFields.filter((f) => f.tab === cur.id);
  const panel = active(cur)
    ? h("div", { class: "tabpanel" },
        cur.help ? h("p", { class: "help" }, cur.help) : null,
        cur.quick_picks ? h("div", { class: "quickpicks" }, h("span", { class: "unit" }, "Common systems: "),
          cur.quick_picks.map((q) => h("button", { type: "button", class: "small", disabled: settings.lookups ? null : true,
            title: settings.lookups ? `Looks up "${q.organism}" in NCBI Taxonomy` : "Turn on NCBI lookups to use",
            onclick: () => applyQuickPick(fields, q) }, q.label))) : null,
        h("div", { class: "grid" }, fields.map(renderField)))
    : h("div", { class: "tabpanel help" }, `Applies when ${showIfText(cur)}. Set it in the fields above.`);
  return h("div", { class: "tabs" }, bar, panel);
}

function renderTaxonField(f) {
  const value = state.values[f.item] ?? "";
  const list = h("div", { class: "suggest", role: "listbox", hidden: true });
  let timer = null, seq = 0;
  const input = h("input", {
    value, autocomplete: "off", placeholder: settings.lookups ? "type 3+ letters to search NCBI Taxonomy" : "scientific name",
    oninput: (e) => {
      if (!settings.lookups) return;
      clearTimeout(timer);
      const q = e.target.value, my = ++seq;
      timer = setTimeout(async () => {
        try {
          const hits = await tax.suggest(q);
          if (my !== seq) return;
          list.replaceChildren(...hits.map((s) => h("div", { class: "opt", role: "option",
            onmousedown: (ev) => { ev.preventDefault(); list.hidden = true; pickTaxon(f, s); } },
            h("b", {}, s.name), ` ${s.rank || ""}`, s.common ? ` · ${s.common}` : "", h("span", { class: "unit" }, ` · ${s.taxid}`))));
          list.hidden = !hits.length;
        } catch (err) { list.replaceChildren(h("div", { class: "msg error" }, `NCBI lookup failed: ${err.message}`)); list.hidden = false; }
      }, 300);
    },
    onblur: () => setTimeout(() => { list.hidden = true; }, 150),
    onchange: async (e) => {
      const name = e.target.value.trim();
      setValue(f.item, name);
      // typed without picking: link the id if NCBI knows the exact name
      if (name && settings.lookups && isEmpty(state.values[f.taxid_item])) {
        try { const hit = await tax.byName(name); if (hit) pickTaxon(f, hit, "manual"); } catch { /* offline: leave as typed */ }
      }
    },
  });
  return h("div", { class: "field taxon", "data-item": f.item },
    h("label", {}, f.label, h("span", { class: "req", title: "usually required" }, ""), h("code", { title: "mmCIF item / spec key" }, f.item)),
    h("div", { class: "suggest-wrap" }, input, list),
    h("div", { class: "taxinfo" }), h("div", { class: "msg" }), h("div", { class: "src" }));
}

async function pickTaxon(f, s, nameSource = "NCBI Taxonomy") {
  state.values[f.item] = s.name; state.provenance[f.item] = { source: nameSource === "manual" ? "manual" : "NCBI Taxonomy" };
  state.values[f.taxid_item] = s.taxid; state.provenance[f.taxid_item] = { source: "NCBI Taxonomy" };
  save(); render();
  await verifyTaxid(f.taxid_item, f.item);
}

async function verifyTaxid(idItem, nameItem) {
  const id = state.values[idItem];
  if (!settings.lookups || isEmpty(id)) return;
  state.taxa[idItem] = { taxid: Number(id), pending: true };
  inFlight.add(idItem);
  refresh();
  try {
    const rec = await tax.details(id);
    inFlight.delete(idItem);
    if (Number(state.values[idItem]) !== rec.taxid) return;   // changed meanwhile; a newer check runs
    state.taxa[idItem] = rec;
    if (rec.name && isEmpty(state.values[nameItem])) { state.values[nameItem] = rec.name; state.provenance[nameItem] = { source: "NCBI Taxonomy" }; render(); }
    save(); refresh();
  } catch (err) { inFlight.delete(idItem); delete state.taxa[idItem]; refresh(); log(`NCBI lookup for taxon ${id} failed: ${err.message}`); }
}

/** Check organism/taxid pairs that came from imports, profiles or old entries. */
function verifyPendingTaxa() {
  if (!settings.lookups) return;
  for (const f of caseFields(data, state.case)) {
    if (f.type !== "taxon" || !fieldActive(f, state, data)) continue;
    const id = state.values[f.taxid_item];
    const rec = state.taxa[f.taxid_item];
    if (!isEmpty(id) && (rec?.taxid !== Number(id) || (rec.pending && !inFlight.has(f.taxid_item)))) verifyTaxid(f.taxid_item, f.item);
  }
}

function showTaxonInfo(f) {
  const box = document.querySelector(`[data-item="${CSS.escape(f.item)}"] .taxinfo`);
  if (!box) return;
  const id = state.values[f.taxid_item], rec = state.taxa[f.taxid_item];
  if (isEmpty(id) || !rec || rec.pending || rec.taxid !== Number(id) || rec.status === "unknown") { box.replaceChildren(); return; }
  const fixes = [];
  if (rec.mergedInto) fixes.push(h("button", { class: "small", type: "button", onclick: () => { setValue(f.taxid_item, rec.mergedInto, "NCBI Taxonomy"); verifyTaxid(f.taxid_item, f.item); } }, `use ${rec.mergedInto}`));
  if (rec.name && String(state.values[f.item] || "").toLowerCase() !== rec.name.toLowerCase())
    fixes.push(h("button", { class: "small", type: "button", onclick: () => setValue(f.item, rec.name, "NCBI Taxonomy") }, `use "${rec.name}"`));
  const L = rec.lineage || [];
  const lineage = L.length > 4 ? [L[0], "…", ...L.slice(-3)].join(" › ") : L.join(" › ");
  box.replaceChildren(
    h("a", { href: tax.ncbiLink(rec.taxid), target: "_blank", rel: "noopener" }, `NCBI ${rec.taxid}`),
    ` · ${rec.rank || "no rank"}${rec.common ? ` · ${rec.common}` : ""}${lineage ? ` · ${lineage}` : ""} `, ...fixes);
}

async function applyQuickPick(fields, q) {
  const taxonField = fields.find((f) => f.type === "taxon");
  try {
    const hit = await tax.byName(q.organism);
    if (!hit) { log(`NCBI Taxonomy has no exact match for "${q.organism}"`); return; }
    if (q.cell) { const cellItem = fields.find((f) => f.item.endsWith(".cell"))?.item; if (cellItem) { state.values[cellItem] = q.cell; state.provenance[cellItem] = { source: "quick pick" }; } }
    await pickTaxon(taxonField, hit);
  } catch (err) { log(`NCBI lookup failed: ${err.message}`); }
}

function renderSoftware(f) {
  const cats = data.items["em_software.category"].enum;
  const listId = "dl-software";
  const table = h("table", { class: "sw" }, h("tr", {}, h("th", {}, "Program"), h("th", {}, "Version"), h("th", {}, "Used for"), h("th", {})));
  const rowEl = (r, i) => h("tr", {},
    h("td", {}, h("input", { value: r.name || "", list: listId, onchange: (e) => { r.name = e.target.value.trim(); save(); refresh(); } })),
    h("td", {}, h("input", { value: r.version || "", onchange: (e) => { r.version = e.target.value.trim(); save(); } })),
    h("td", {}, h("select", { onchange: (e) => { r.category = e.target.value; save(); refresh(); } }, h("option", { value: "" }, "—"),
      cats.map((c) => h("option", { value: c, selected: (r.category || "").toUpperCase() === c }, c)))),
    h("td", {}, h("button", { class: "small", type: "button", onclick: () => { state.software.splice(i, 1); save(); render(); } }, "✕")));
  state.software.forEach((r, i) => table.append(rowEl(r, i)));
  return h("div", { class: "field", "data-item": f.item },
    table, h("datalist", { id: listId }, (f.suggest_names || []).map((n) => h("option", { value: n }))),
    h("div", {}, h("button", { type: "button", onclick: () => { state.software.push({}); save(); render(); } }, "+ Add program")),
    h("div", { class: "msg" }), h("div", { class: "src" }));
}

// ---- dropping / importing files -----------------------------------------------------------
function setupDrop() {
  const dz = $("#dropzone");
  dz.addEventListener("click", (e) => { if (e.target === dz || e.target.tagName === "STRONG" || e.target.tagName === "SPAN") $("#drop-input").click(); });
  $("#drop-input").addEventListener("change", (e) => { handleFiles([...e.target.files]); e.target.value = ""; });
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("over"));
  dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); handleFiles([...e.dataTransfer.files]); });
}

function log(...parts) { $("#drop-log").prepend(h("div", {}, ...parts)); }

async function handleFiles(files) {
  rememberPaths(state, files);
  for (const file of files) {
    try {
      const n = file.name.toLowerCase();
      if (n.endsWith(".json")) { importJson(JSON.parse(await file.text()), file.name); continue; }
      if (/\.(mrc|map|ccp4)(\.gz)?$/.test(n)) {
        const hd = await readMrcHeader(file);
        log(`${file.name}: ${hd.error || `${hd.dims.join("×")}, ${fmtVoxel(hd.voxel)}, mode ${hd.mode}`} — assign it under Files`);
        continue;
      }
      const res = await harvestFile(file, data);
      if (!res) { log(`${file.name}: no harvester for this file`); continue; }
      applyHarvest(res, file.name);
    } catch (err) { log(`${file.name}: ${err.message || err}`); }
  }
}

function applyHarvest(res, fileName) {
  const source = `${fileName}`;
  let filled = 0;
  const conflicts = [];
  for (const [item, v] of Object.entries(res.values)) {
    const cur = state.values[item];
    if (replaceable(item, !!res.weak)) { state.values[item] = v; state.provenance[item] = { source, harvester: res.label, ...(res.weak ? { weak: true } : {}) }; filled++; }
    else if (JSON.stringify(cur).toUpperCase() !== JSON.stringify(v).toUpperCase()) conflicts.push([item, cur, v]);
  }
  const sw = mergeSoftware(res.software || []);
  if (res.fsc) {
    state.headers.fsc = { source: fileName, ...res.fsc };
    if (res.label === "EMDB FSC XML") state.headers["files.fsc_xml"] = [{ name: fileName, fsc: res.fsc }];
  }
  save(); render();
  log(h("b", {}, fileName), ` (${res.label}): filled ${filled} field${filled === 1 ? "" : "s"}` + (sw ? `, ${sw} program${sw > 1 ? "s" : ""}` : "") + (res.notes?.length ? ` · ${res.notes.join(" · ")}` : ""));
  for (const [item, cur, v] of conflicts) {
    const btn = h("button", { class: "small", type: "button", onclick: () => { setValue(item, v, source); btn.replaceWith(" ✓ used"); render(); } }, "use file value");
    log(`  ↳ kept ${item} = ${JSON.stringify(cur)}; file says ${JSON.stringify(v)} `, btn);
  }
}

/** Empty, default and weak (old-entry) values may be replaced; a weak source never replaces a firm one. */
function replaceable(item, incomingWeak = false) {
  if (isEmpty(state.values[item])) return true;
  const p = state.provenance[item];
  if (!p || p.source === "manual" || p.source === "file picker") return false;
  return p.source === "default" || (p.weak && !incomingWeak);
}

function mergeSoftware(rows) {
  let added = 0;
  for (const r of rows) {
    const key = (x) => `${(x.name || "").toUpperCase()}|${(x.category || "").toUpperCase()}`;
    const ex = state.software.find((s) => key(s) === key(r));
    if (ex) { for (const [k, v] of Object.entries(r)) if (!ex[k]) ex[k] = v; }
    else { state.software.push({ ...r }); added++; }
  }
  return added;
}

function importJson(doc, name) {
  if (doc.scopes) {
    const incoming = profilesFromKb(doc);
    const profiles = load(KEY.profiles, []).filter((p) => !incoming.some((q) => q.scope === p.scope));
    store(KEY.profiles, [...profiles, ...incoming]);
    log(`${name}: imported ${incoming.length} profile(s): ${incoming.map((p) => p.scope).join(", ")}`);
    return;
  }
  if (Array.isArray(doc.entries) && ("shared" in doc || "set" in doc)) {
    const wasSet = !!set, kept = set ? stashSet() : keepCurrent();
    openSetData(fromSetFile(doc, data));
    log(`${name}: opened as the deposition set "${set.name || "unnamed"}" (${set.entries.length} entries)`
      + (kept ? `; the previous ${wasSet ? "set" : "form"} is under Drafts as "${kept}"` : ""));
    return;
  }
  if (doc.format === DRAFT_FORMAT) {
    const next = fromDraftFile(doc, data);
    const kept = keepCurrent();
    state = next; save(); render();
    log(`${name}: draft opened as it was saved (${new Date(doc.saved).toLocaleString()})` + (kept ? `; the previous form is under Drafts as "${kept}"` : ""));
    return;
  }
  if (doc.format === SPEC_FORMAT || doc.em || doc.files) {
    const kept = keepCurrent();
    state = fromSpec(doc, data); save(); render();
    log(`${name}: loaded as the current deposition` + (kept ? `; the previous form is under Drafts as "${kept}"` : ""));
    return;
  }
  log(`${name}: not a deposition spec or profile file`);
}

/** Before a file replaces the form: keep what was there under Drafts, if anything was typed. Returns its name. */
function keepCurrent() {
  const touched = Object.entries(state.provenance).some(([, p]) => p && !["default", "case", "predicted", "rejected"].includes(p.source))
    || state.software.length;
  if (!touched) return null;
  const drafts = load(KEY.drafts, {});
  const name = `${state.name || "Untitled"} (before import ${new Date().toLocaleString()})`;
  drafts[name] = structuredClone(state); store(KEY.drafts, drafts);
  return name;
}

const draftFileName = () => `${(state.name || "deposition").replace(/[^\w.-]+/g, "_")}.draft.json`;
const saveDraftFile = () => (set
  ? download(`${(set.name || "deposition-set").replace(/[^\w.-]+/g, "_")}.set.json`, (save(), JSON.stringify(toSetFile(set, data), null, 2)))
  : download(draftFileName(), JSON.stringify(toDraftFile(state), null, 1)));


// ---- deposition sets ------------------------------------------------------------------------
// One form edits one view at a time: the set's shared values, or one entry (its own values over
// what it inherits). save() writes the view back into the set (absorb), so switching views keeps everything.

function openSetData(next) {
  set = next;
  set.active = set.active && (set.active === "shared" || entryOf(set, set.active)) ? set.active : "shared";
  state = displayState(set, set.active, data);
  store(KEY.set, set); render();
}

function switchView(view) {
  save();
  set.active = view;
  state = displayState(set, view, data);
  store(KEY.set, set); render();
  window.scrollTo({ top: 0 });
}

const caseLabel = (c) => data.sections.cases[c]?.label || c;

function renderSetBar() {
  const bar = $("#setbar");
  bar.hidden = !set;
  if (!set) { bar.replaceChildren(); return; }
  const tab = (view, label, title) => h("button", { type: "button", class: `settab${set.active === view ? " active" : ""}`, title, onclick: () => switchView(view) }, label);
  bar.replaceChildren(
    h("span", { class: "setname" }, "Set ", h("b", {}, set.name || "unnamed")),
    tab("shared", "Shared", "Values every entry inherits (no files: each entry names its own maps)"),
    ...set.entries.map((e) => tab(e.key, h("span", {}, e.key, h("small", {}, ` ${caseLabel(e.case).split(" ")[0].toLowerCase()}`)),
      `${e.title || "no title yet"} · ${caseLabel(e.case)}${e.extends ? ` · extends ${e.extends}` : ""}`)),
    h("button", { type: "button", class: "small", onclick: () => addEntryDialog() }, "+ Entry"),
    h("button", { type: "button", id: "set-checks", class: "small", onclick: openSet }, "Set checks & export"),
    h("button", { type: "button", class: "small", title: "Keep the set under Drafts and go back to a single deposition", onclick: closeSet }, "Close set"),
    h("p", { class: "help" }, sharedView()
      ? "Shared: what every entry inherits. An entry can still set its own value; files, the contour and per-reconstruction facts (resolution, particle count) are set per entry."
      : `Entry ${set.active}: values marked "from set: …" are inherited; change one here and only this entry changes.`));
}

/** Under a field in an entry view: this entry overrides an inherited value, or could share its own. */
function setFieldNote(f, src) {
  const own = entryOf(set, set.active).values;
  const ov = overrides(set, set.active);
  if (f.item in ov) {
    const was = Array.isArray(ov[f.item]) ? ov[f.item].join(", ") : ov[f.item];
    src.append(" ", h("span", { class: "override", title: `This entry sets its own value; the set gives ${was}` }, "overrides the set"), " ",
      h("button", { class: "small", type: "button", onclick: () => { resetToInherited(set, set.active, f.item); state = displayState(set, set.active, data); save(); render(); } },
        `use set value (${was})`));
  } else if (f.item in own && !f.item.startsWith("files.") && !f.item.startsWith("map.") && !PER_ENTRY_ITEMS.has(f.item)
    && !isEmpty(state.values[f.item]) && !isUnconfirmedDefault(state, f.item)) {
    src.append(" ", h("button", { class: "small", type: "button", title: "Move this value to the set's shared values, so every entry has it",
      onclick: () => {
        save();
        set.shared.values[f.item] = structuredClone(own[f.item]); set.shared.provenance[f.item] = { source: "manual" };
        delete own[f.item]; delete entryOf(set, set.active).provenance[f.item];
        state = displayState(set, set.active, data); save(); render();
      } }, "share with all entries"));
  }
}

const KEY_RE = /^[A-Za-z][\w-]*$/;

function addEntryDialog() {
  const key = h("input", { placeholder: "e.g. sta_ctf", pattern: KEY_RE.source });
  const title = h("input", { placeholder: "entry title" });
  const kind = h("select", {}, Object.keys(data.sections.cases).map((c) => h("option", { value: c, selected: c === state.case }, caseLabel(c))));
  const ext = h("select", {}, h("option", { value: "" }, "nothing (shared values only)"), set.entries.map((e) => h("option", { value: e.key }, `${e.key} (all but its files, resolution, particle count)`)));
  ext.addEventListener("change", () => { const p = entryOf(set, ext.value); if (p) kind.value = p.case; });
  const msg = h("p", { class: "msg error" });
  dialog("Add an entry to the set",
    h("div", { class: "form-rows" },
      h("label", {}, "Key ", key), h("label", {}, "Title ", title), h("label", {}, "Kind ", kind), h("label", {}, "Start from ", ext)),
    msg,
    h("div", { class: "actions" }, h("button", { class: "primary", type: "button", onclick: () => {
      const k = key.value.trim();
      if (!KEY_RE.test(k)) { msg.textContent = "A key starts with a letter and holds letters, digits, _ or -."; return; }
      if (entryOf(set, k)) { msg.textContent = `There is already an entry '${k}'.`; return; }
      save();
      const parent = ext.value ? entryOf(set, ext.value) : null;
      set.entries.push({ key: k, title: title.value.trim(), case: kind.value, extends: ext.value || null,
        related: [], values: {}, provenance: {}, software: [], softwareMode: "append", headers: {} });
      $("#dialog").close(); switchView(k);
    } }, "Add")));
}

/** Deposit order: what an entry links to or extends goes first, so its EMD id can be cited. */
function depositOrder() {
  const out = [], seen = new Set();
  const visit = (k, path = new Set()) => {
    const e = entryOf(set, k);
    if (!e || seen.has(k) || path.has(k)) return;
    path.add(k);
    for (const d of [e.extends, ...(e.related || []).map((r) => r.entry)]) if (d) visit(d, path);
    seen.add(k); out.push(k);
  };
  set.entries.forEach((e) => visit(e.key));
  return out;
}

function renameEntry(e, k) {
  for (const o of set.entries) {
    if (o.extends === e.key) o.extends = k;
    for (const r of o.related || []) if (r.entry === e.key) r.entry = k;
  }
  if (set.active === e.key) set.active = k;
  e.key = k;
}

function openSet() {
  save();
  const doc = toSetFile(set, data);
  const findings = setFindings(doc);
  const specs = entrySpecs(set, data);
  const base = (set.name || "deposition-set").replace(/[^\w.-]+/g, "_");
  const redraw = () => { store(KEY.set, set); state = displayState(set, set.active, data); render(); openSet(); };
  const missingOf = (key) => {
    const s = displayState(set, key, data);
    return caseFields(data, s.case).filter((f) => fieldActive(f, s, data) && checkField(f, f.type === "software" ? null : s.values[f.item], s, data).level === "missing").length;
  };
  const linkRow = (e, r, i) => h("div", { class: "linkrow" },
    h("select", { onchange: (ev) => { if (ev.target.value === "@id") { delete r.entry; r.id = r.id || ""; } else { r.entry = ev.target.value; delete r.id; } redraw(); } },
      set.entries.filter((o) => o.key !== e.key).map((o) => h("option", { value: o.key, selected: r.entry === o.key }, o.key)),
      h("option", { value: "@id", selected: !r.entry }, "an EMD / EMPIAR id…")),
    !r.entry ? h("input", { value: r.id || "", placeholder: "EMD-12345 or EMPIAR-10164", onchange: (ev) => { r.id = ev.target.value.trim(); redraw(); } }) : null,
    h("input", { value: r.type || "", placeholder: "content type (as OneDep's Related entries page lists it)", onchange: (ev) => { r.type = ev.target.value.trim() || null; redraw(); } }),
    h("input", { value: r.details || "", placeholder: "details (optional)", onchange: (ev) => { r.details = ev.target.value.trim() || undefined; redraw(); } }),
    h("button", { class: "small", type: "button", onclick: () => { e.related.splice(i, 1); redraw(); } }, "remove"));
  const rows = set.entries.map((e, i) => h("div", { class: "setentry" },
    h("div", { class: "setentry-head" },
      h("input", { value: e.key, class: "key", title: "Key: how other entries refer to this one", onchange: (ev) => {
        const k = ev.target.value.trim();
        if (KEY_RE.test(k) && !entryOf(set, k)) renameEntry(e, k);
        redraw();
      } }),
      h("span", {}, caseLabel(e.case)),
      h("label", {}, "extends ", h("select", { onchange: (ev) => { e.extends = ev.target.value || null; redraw(); } },
        h("option", { value: "" }, "—"), set.entries.filter((o) => o.key !== e.key).map((o) => h("option", { value: o.key, selected: e.extends === o.key }, o.key)))),
      h("span", { class: "src" }, (() => { const n = missingOf(e.key); return n ? `${n} usually-required field${n > 1 ? "s" : ""} empty` : "required fields filled"; })()),
      h("span", { class: "actions" },
        h("button", { class: "small", type: "button", disabled: i === 0, title: "Move up", onclick: () => { set.entries.splice(i - 1, 0, ...set.entries.splice(i, 1)); redraw(); } }, "↑"),
        h("button", { class: "small", type: "button", onclick: () => { $("#dialog").close(); switchView(e.key); } }, "Edit"),
        h("button", { class: "small", type: "button", onclick: () => download(`${e.key}.deposition.json`, JSON.stringify(specs[e.key], null, 2)) }, "deposition.json"),
        h("button", { class: "small", type: "button", onclick: () => download(`${e.key}_metadata.cif`, toMmcif(specs[e.key], data.links, e.key), "chemical/x-mmcif") }, "metadata mmCIF"),
        h("button", { class: "small", type: "button", onclick: () => {
          if (!confirm(`Remove entry '${e.key}' and its own values from the set?`)) return;
          set.entries.splice(i, 1);
          for (const o of set.entries) { if (o.extends === e.key) o.extends = null; o.related = (o.related || []).filter((r) => r.entry !== e.key); }
          if (set.active === e.key) set.active = "shared";
          redraw();
        } }, "remove"))),
    h("div", { class: "src" }, e.title || "no title yet"),
    h("div", { class: "links" }, h("b", {}, "Related entries "), ...(e.related || []).map((r, j) => linkRow(e, r, j)),
      h("button", { class: "small", type: "button", onclick: () => { (e.related ||= []).push({ entry: set.entries.find((o) => o.key !== e.key)?.key, type: null }); redraw(); } }, "+ link"))));
  dialog(`Deposition set: ${set.name || "unnamed"}`,
    h("p", { class: "help" }, "Each entry is deposited on its own in OneDep, with its own maps and title; the set keeps what they share in one place. ",
      "Deposit in this order, so later entries can cite the EMD ids of earlier ones: ", h("b", {}, depositOrder().join(" → ")), ". ",
      "Then fill in each Related entries page with the EMD ids the earlier depositions got."),
    findings.length ? h("div", {}, findings.map((x) => h("div", { class: `msg ${x.level}` }, `${x.level === "error" ? "⚠" : "•"} ${x.message}`)))
      : h("p", { class: "msg" }, "No set problems found."),
    ...rows,
    h("div", { class: "actions" },
      h("button", { class: "primary", type: "button", title: "For the emdb-predep CLI: emdb-predep set validate|expand|check",
        onclick: () => download(`${base}.set.json`, JSON.stringify(doc, null, 2)) }, "Download set file"),
      h("button", { type: "button", onclick: () => addEntryDialog() }, "Add entry")),
    h("p", { class: "help" }, "The set file opens again here (Import, or drop it on the form) and in the CLI: ",
      h("code", {}, "emdb-predep set expand set.json"), " writes one deposition file per entry, ",
      h("code", {}, "emdb-predep set check set.json"), " runs the map checks for every entry. ",
      "Link content types are free text for now: use the wording OneDep's Related entries page offers."));
}

function startSet(fromTemplate) {
  if (fromTemplate) {
    const kept = keepCurrent();
    openSetData(fromSetFile(TEMPLATE_TOMO_STA, data));
    log("Started a tomogram + subtomogram averages set (CTF-corrected and denoised)" + (kept ? `; the previous form is under Drafts as "${kept}"` : ""));
    return;
  }
  // the current form becomes the shared values and the first entry
  const cur = structuredClone(state);
  const next = { name: cur.name || "", active: "e1", taxa: cur.taxa, predict: cur.predict,
    shared: { case: cur.case, values: {}, provenance: {}, software: [] },
    entries: [{ key: "e1", title: cur.name || "", case: cur.case, extends: null, related: [], values: {}, provenance: {}, software: [], softwareMode: "append", headers: cur.headers || {} }] };
  absorb(next, "shared", { ...cur, values: Object.fromEntries(Object.entries(cur.values).filter(([k]) => !k.startsWith("files.") && !k.startsWith("map.") && !PER_ENTRY_ITEMS.has(k))) });
  absorb(next, "e1", cur);
  openSetData(next);
  log("This form is now a deposition set: its values are shared, its files belong to entry e1. Add the other entries with + Entry.");
}

/** Keep the open set under Drafts (a different name if one is taken). Returns the name. */
function stashSet() {
  save();
  const sets = load(KEY.sets, {});
  let name = set.name || "unnamed set";
  if (name in sets && JSON.stringify(sets[name].entries) !== JSON.stringify(set.entries)) name = `${name} (${new Date().toLocaleString()})`;
  sets[name] = structuredClone(set); store(KEY.sets, sets);
  return name;
}

function closeSet() {
  const name = stashSet();
  set = null; localStorage.removeItem(KEY.set);
  state = load(KEY.current, null) || newState(data, "spa_model");
  if (!data.sections.cases[state.case]) state = newState(data, "spa_model");
  render();
  log(`The set is kept under Drafts as "${name}"`);
}

// ---- dialogs ------------------------------------------------------------------------------
function dialog(title, ...body) {
  const dlg = $("#dialog");
  $("#dialog-body").replaceChildren(
    h("div", { class: "dlg-head" }, h("h3", {}, title), h("button", { type: "button", onclick: () => dlg.close() }, "Close")),
    h("div", { class: "dlg-body" }, ...body));
  if (!dlg.open) dlg.showModal();
}

function openHelp() {
  dialog("Help: using the exported files", h("div", { class: "helpdoc" }, ...helpContent(h)));
}

function openReview() {
  if (sharedView()) { openSet(); return; }
  if (set) save();
  const spec = set ? entrySpecs(set, data)[set.active] : toSpec(state, data);
  const fields = caseFields(data, state.case);
  const missing = [], problems = [];
  for (const f of fields) {
    const r = checkField(f, f.type === "software" ? null : state.values[f.item], state, data);
    if (r.level === "missing") missing.push(f.label);
    else if (r.level === "error" || r.level === "warning") problems.push(`${f.label}: ${r.msg}`);
  }
  problems.push(...gridIssues(state));
  const base = set ? set.active : (state.name || "deposition").replace(/[^\w.-]+/g, "_");
  const copyBtn = (text) => h("button", { class: "small copy", type: "button", onclick: (e) => { navigator.clipboard.writeText(String(text)); e.target.textContent = "copied"; } }, "copy");
  const caseDef = data.sections.cases[state.case];
  const crib = [];
  for (const sec of data.sections.sections.filter((s) => caseDef.sections.includes(s.id))) {
    const rows = [];
    for (const f of fields.filter((x) => x.section === sec.id)) {
      if (f.type === "software") {
        for (const r of state.software.filter((x) => x.name)) rows.push(h("tr", {}, h("td", {}, r.category || "software"), h("td", {}, `${r.name} ${r.version || ""}`), h("td", {}, copyBtn(r.name))));
        continue;
      }
      let v = state.values[f.item];
      if (f.type === "readonly") { const hd = state.headers["files.primary_map"]?.[0]; v = hd?.voxel ? fmtVoxel(hd.voxel) : null; }
      if (isEmpty(v) || isUnconfirmedDefault(state, f.item) || !fieldActive(f, state, data)) continue;
      const text = Array.isArray(v) ? v.join(", ") : v;
      const units = UNITS[data.items[f.item]?.units] || "";
      rows.push(h("tr", {}, h("td", {}, f.label), h("td", {}, `${text}${units ? " " + units : ""}`, state.provenance[f.item]?.source && state.provenance[f.item].source !== "manual" ? h("div", { class: "src" }, `from ${state.provenance[f.item].source}`) : null), h("td", {}, copyBtn(text))));
    }
    if (rows.length) crib.push(h("h4", {}, sec.label), h("table", { class: "crib" }, rows));
  }
  dialog(set ? `Review: entry ${set.active} of set ${set.name || "unnamed"} (${caseDef.label})` : `Review: ${caseDef.label}`,
    h("div", { class: "actions" },
      h("button", { class: "primary", type: "button", onclick: () => download(`${base}.json`, JSON.stringify(spec, null, 2)) }, "Download deposition.json"),
      h("button", { type: "button", onclick: () => download(`${base}_metadata.cif`, toMmcif(spec, data.links, base), "chemical/x-mmcif") }, "Download metadata mmCIF"),
      h("button", { type: "button", onclick: () => window.print() }, "Print crib sheet")),
    h("p", { class: "help" },
      "deposition.json is for the emdb-predep CLI and re-import. The metadata mmCIF holds the em_* categories: for map + model entries, ",
      "merge it into your model (", h("code", {}, "emdb-predep metadata to-cif"), " or pdb_extract) and upload that; for map-only entries, upload it as the metadata file ",
      "(not yet confirmed on a OneDep site). Or copy values from this sheet into the OneDep pages. ",
      h("button", { class: "small", type: "button", onclick: () => openHelp() }, "How to use these files")),
    desktop ? desktopPanel(h, { spec, state, onState: save }) : null,
    unconfirmedFields().length ? h("div", { class: "unconfirmed-box" },
      h("p", { class: "msg warning" }, `Assumed defaults and predicted values, left out of the exports until confirmed (${unconfirmedFields().length}):`),
      h("ul", {}, unconfirmedFields().map((f) => h("li", {}, `${f.label}: ${state.values[f.item]}`,
        state.provenance[f.item]?.source === "predicted" ? h("span", { class: "src" }, ` — predicted: ${explain(state.provenance[f.item], labelOf)}`) : ""))),
      h("button", { type: "button", onclick: () => { confirmDefaults(unconfirmedFields().map((f) => f.item)); openReview(); } }, "Confirm all of these")) : null,
    missing.length ? h("p", { class: "msg warning" }, `Still missing (${missing.length}): ${missing.join(", ")}`) : h("p", { class: "msg" }, "All usually-required fields are filled."),
    problems.length ? h("div", {}, problems.map((p) => h("div", { class: "msg error" }, "⚠ " + p))) : null,
    ...crib);
}

function openDrafts() {
  const drafts = load(KEY.drafts, {});
  const list = h("div", { class: "list" }, Object.entries(drafts).sort((a, b) => b[1].updated - a[1].updated).map(([name, d]) =>
    h("div", { class: "item" }, h("span", {}, h("b", {}, name), ` · ${data.sections.cases[d.case]?.label || d.case} · ${new Date(d.updated).toLocaleString()}`),
      h("span", {}, h("button", { type: "button", onclick: () => { state = structuredClone(d); save(); render(); $("#dialog").close(); } }, "Open"), " ",
        h("button", { type: "button", onclick: () => { delete drafts[name]; store(KEY.drafts, drafts); openDrafts(); } }, "Delete")))));
  dialog("Drafts (stored in this browser)",
    h("div", { class: "actions" },
      h("button", { class: "primary", type: "button", onclick: () => {
        const name = state.name || prompt("Name this draft") || "";
        if (!name) return;
        state.name = name; drafts[name] = structuredClone(state); store(KEY.drafts, drafts); save(); render(); openDrafts();
      } }, "Save current draft"),
      h("button", { type: "button", onclick: () => { if (confirm("Start a new, empty deposition? Unsaved changes to the current one are lost.")) { if (set) closeSet(); state = newState(data, state.case); save(); render(); $("#dialog").close(); } } }, "New deposition"),
      h("button", { type: "button", title: "The whole form as it stands, unconfirmed values included. Open it again with Import or by dropping it on the form.",
        onclick: saveDraftFile }, "Save draft to file")),
    h("p", { class: "help" }, "Drafts here stay in this browser. To keep a copy or carry on on another computer, ",
      h("b", {}, "Save draft to file"), " (", h("code", {}, ".draft.json"), "): it reopens exactly as saved. ",
      "Maps are not stored in it, only their names and header facts; re-pick them to check them again. ",
      "For the CLI or OneDep, use Review & export instead."),
    Object.keys(drafts).length ? list : h("p", { class: "help" }, "No saved drafts yet."),
    h("h4", {}, "Deposition sets: several linked entries"),
    h("p", { class: "help" }, "For data deposited as several EMDB entries that share most of their metadata, e.g. tomograms with the ",
      "subtomogram averages made from them. Shared values are entered once; each entry has its own maps, title and resolution."),
    set ? h("p", { class: "help" }, `The set "${set.name || "unnamed"}" is open.`) : h("div", { class: "actions" },
      h("button", { type: "button", onclick: () => { $("#dialog").close(); startSet(true); } }, "New set: tomogram + subtomogram averages (CTF-corrected and denoised)"),
      h("button", { type: "button", onclick: () => { $("#dialog").close(); startSet(false); } }, "Turn this form into a set")),
    (() => {
      const sets = load(KEY.sets, {});
      return Object.keys(sets).length ? h("div", { class: "list" }, Object.entries(sets).map(([name, st]) =>
        h("div", { class: "item" }, h("span", {}, h("b", {}, name), ` · ${st.entries.map((e) => e.key).join(", ")}`),
          h("span", {}, h("button", { type: "button", disabled: !!set, onclick: () => { keepCurrent(); delete sets[name]; store(KEY.sets, sets); openSetData(st); $("#dialog").close(); } }, "Open"), " ",
            h("button", { type: "button", onclick: () => { delete sets[name]; store(KEY.sets, sets); openDrafts(); } }, "Delete"))))) : null;
    })());
}

function openProfiles() {
  const profiles = load(KEY.profiles, []);
  const caseDef = data.sections.cases[state.case];
  const overwrite = h("input", { type: "checkbox" });
  const list = h("div", { class: "list" }, profiles.map((p, i) =>
    h("div", { class: "item" }, h("span", {}, h("b", {}, p.scope), ` · ${Object.keys(p.values).length} fields${p.software?.length ? `, ${p.software.length} programs` : ""}`),
      h("span", {}, h("button", { type: "button", onclick: () => { applyProfile(p, overwrite.checked); $("#dialog").close(); } }, "Apply"), " ",
        h("button", { type: "button", onclick: () => { profiles.splice(i, 1); store(KEY.profiles, profiles); openProfiles(); } }, "Delete")))));
  const kind = h("select", {}, Object.keys(PROFILE_SECTIONS).map((k) => h("option", { value: k }, k)));
  const name = h("input", { placeholder: "e.g. krios-1, smith-lab" });
  const checks = h("div", { class: "checks" });
  const drawChecks = () => checks.replaceChildren(...data.sections.sections.filter((s) => s.id !== "files" && s.id !== "map" && caseDef.sections.includes(s.id)).map((s) =>
    h("label", {}, h("input", { type: "checkbox", value: s.id, checked: PROFILE_SECTIONS[kind.value].includes(s.id) }), s.label)));
  kind.addEventListener("change", drawChecks);
  drawChecks();
  dialog("Profiles: reusable facility / instrument / lab values",
    h("p", { class: "help" }, "Profiles fill empty fields in any deposition. Export them to share with colleagues or to load into the emdb-predep knowledge base (",
      h("code", {}, "emdb-predep kb ingest profiles.json"), ")."),
    h("label", {}, overwrite, " Overwrite fields that already have values when applying"),
    profiles.length ? list : h("p", { class: "help" }, "No profiles yet."),
    h("h4", {}, "Save a profile from the current deposition"),
    h("div", { class: "actions" }, kind, name, h("button", { class: "primary", type: "button", onclick: () => {
      if (!name.value.trim()) { name.focus(); return; }
      const secs = [...checks.querySelectorAll("input:checked")].map((c) => c.value);
      const fields = caseFields(data, state.case).filter((f) => secs.includes(f.section) && f.type !== "software");
      // profiles carry what the depositor stands behind: no unconfirmed defaults, no case-defined values
      const values = Object.fromEntries(fields.filter((f) => !isEmpty(state.values[f.item]) && !isUnconfirmedDefault(state, f.item)
        && state.provenance[f.item]?.source !== "case").map((f) => [f.item, state.values[f.item]]));
      const scope = `${kind.value}:${name.value.trim().replace(/\s+/g, "-")}`;
      const p = { scope, parents: [], values, software: secs.includes("software") ? structuredClone(state.software.filter((s) => s.name)) : [] };
      store(KEY.profiles, [...profiles.filter((x) => x.scope !== scope), p]);
      openProfiles();
    } }, "Save profile")),
    checks,
    h("h4", {}, "Share"),
    h("div", { class: "actions" },
      h("button", { type: "button", onclick: () => download("profiles.json", JSON.stringify(profilesToKb(profiles), null, 2)) }, "Export all profiles"),
      h("button", { type: "button", onclick: () => $("#import-input").click() }, "Import profiles…")));
}

function applyProfile(p, overwrite) {
  let n = 0;
  for (const [item, v] of Object.entries(p.values)) {
    if (overwrite || replaceable(item)) { state.values[item] = structuredClone(v); state.provenance[item] = { source: p.scope }; n++; }
  }
  const sw = mergeSoftware(p.software || []);
  save(); render();
  log(h("b", {}, p.scope), `: applied ${n} field${n === 1 ? "" : "s"}${sw ? `, ${sw} program(s)` : ""}`);
}

boot().catch((err) => {
  document.body.prepend(h("div", { class: "section msg error" }, `Could not start: ${err.message}. Serve this folder over http (e.g. python -m http.server) rather than opening the file directly.`));
});
