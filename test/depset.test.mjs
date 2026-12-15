// node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { absorb, displayState, entrySpecs, fromSetFile, inherited, overrides, resetToInherited, resolveSetFile, setFindings,
  TEMPLATE_TOMO_STA, toSetFile } from "../js/depset.js";

const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));
const data = { sections: read("sections.json"), items: read("items.json").items, links: read("links.json"), countries: [] };
const CASES = JSON.parse(readFileSync(new URL("fixtures/depset_expected.json", import.meta.url), "utf8"));
const pairs = (f) => f.map((x) => [x.check, x.level]).sort();

for (const c of CASES) {
  test(`set file "${c.name}": same resolution and findings as the CLI`, () => {
    if (c.resolved.error) assert.throws(() => resolveSetFile(c.doc));
    else assert.deepEqual(JSON.parse(JSON.stringify(resolveSetFile(c.doc))), c.resolved);
    assert.deepEqual(pairs(setFindings(c.doc)), c.findings);
  });
}

const complete = () => fromSetFile(CASES.find((c) => c.name === "complete").doc, data);

test("form layering: shared values flow in, extends carries all but per-reconstruction facts and files", () => {
  const set = complete();
  assert.deepEqual(set.entries.map((e) => [e.key, e.case, e.extends]), [["tomo", "tomo", null], ["sta_ctf", "subtomo", null], ["sta_dn", "subtomo", "sta_ctf"]]);
  const dn = displayState(set, "sta_dn", data);
  assert.equal(dn.values["em_imaging.microscope_model"], "TFS KRIOS");
  assert.equal(dn.provenance["em_imaging.microscope_model"].source, "set: shared");
  assert.equal(dn.values["em_3d_reconstruction.resolution_method"], "FSC 0.143 CUT-OFF");
  assert.equal(dn.provenance["em_3d_reconstruction.resolution_method"].source, "set: extends sta_ctf");
  assert.equal(dn.values["em_3d_reconstruction.resolution"], 7.6);
  assert.equal(dn.values["em_3d_reconstruction.num_particles"], undefined);
  assert.equal(dn.values["map.contour"], undefined);
  assert.equal(dn.values["files.primary_map"], "sta_dn.mrc");
  assert.deepEqual(dn.software.map((r) => r.name), ["RELION", "cryoCARE"]);
  assert.equal(dn.name, "X, STA (denoised)");
  const tomo = displayState(set, "tomo", data);
  assert.equal(tomo.values["em_experiment.reconstruction_method"], "TOMOGRAPHY");
});

test("absorb keeps only what an entry changes; resetting brings the inherited value back", () => {
  const set = complete();
  let s = displayState(set, "sta_dn", data);
  absorb(set, "sta_dn", s);                                       // untouched: nothing new becomes its own
  const own = () => Object.keys(set.entries[2].values).sort();
  assert.deepEqual(own(), ["em_3d_reconstruction.resolution", "files.primary_map"]);
  s.values["em_imaging.accelerating_voltage"] = 200; s.provenance["em_imaging.accelerating_voltage"] = { source: "manual" };
  absorb(set, "sta_dn", s);
  assert.deepEqual(overrides(set, "sta_dn"), { "em_imaging.accelerating_voltage": 300 });
  resetToInherited(set, "sta_dn", "em_imaging.accelerating_voltage");
  assert.equal(displayState(set, "sta_dn", data).values["em_imaging.accelerating_voltage"], 300);
  // editing the shared view reaches every entry that does not override it
  s = displayState(set, "shared", data);
  s.values["em_imaging.nominal_cs"] = 2.7; s.provenance["em_imaging.nominal_cs"] = { source: "manual" };
  absorb(set, "shared", s);
  for (const k of ["tomo", "sta_ctf", "sta_dn"]) assert.equal(displayState(set, k, data).values["em_imaging.nominal_cs"], 2.7);
});

test("software: appending keeps the inherited list, removing an inherited program replaces it", () => {
  const set = complete();
  const s = displayState(set, "sta_dn", data);
  s.software.push({ name: "Warp", version: "2", category: "OTHER" });
  absorb(set, "sta_dn", s);
  assert.equal(set.entries[2].softwareMode, "append");
  assert.deepEqual(set.entries[2].software.map((r) => r.name), ["cryoCARE", "Warp"]);
  s.software = s.software.filter((r) => r.name !== "RELION");
  absorb(set, "sta_dn", s);
  assert.equal(set.entries[2].softwareMode, "replace");
  assert.deepEqual(displayState(set, "sta_dn", data).software.map((r) => r.name), ["cryoCARE", "Warp"]);
  assert.ok(toSetFile(set, data).entries[2].em.em_software);    // replace -> em_software, not em_software+
});

test("assumed defaults and predictions are never stored as an entry's own values", () => {
  const set = complete();
  const s = displayState(set, "tomo", data);
  const defaults = Object.entries(s.provenance).filter(([, p]) => ["default", "case"].includes(p.source)).map(([k]) => k);
  assert.ok(defaults.length);
  absorb(set, "tomo", s);
  for (const k of defaults) assert.ok(!(k in set.entries[0].values), k);
});

test("round trip through the set file: the CLI's resolution of the export equals the form's view", () => {
  const set = complete();
  const doc = JSON.parse(JSON.stringify(toSetFile(set, data)));
  assert.deepEqual(pairs(setFindings(doc)), []);
  const r = resolveSetFile(doc);
  const specs = entrySpecs(set, data);
  for (const k of ["tomo", "sta_ctf", "sta_dn"]) {
    for (const [cat, row] of Object.entries(specs[k].em)) {
      if (cat === "em_software") { assert.deepEqual(r[k].spec.em.em_software.map((x) => x.name), row.map((x) => x.name), k); continue; }
      for (const [item, v] of Object.entries(row)) assert.deepEqual(r[k].spec.em[cat]?.[item], v, `${k} ${cat}.${item}`);
    }
    assert.equal(r[k].spec.files.primary_map, specs[k].files.primary_map);
    assert.equal(r[k].spec.experiment.subtype, specs[k].experiment.subtype);
  }
  const back = fromSetFile(doc, data);
  for (const k of ["tomo", "sta_ctf", "sta_dn"]) assert.deepEqual(displayState(back, k, data).values, displayState(set, k, data).values, k);
});

test("the tomogram + subtomogram averages template: only the link types are left to fill", () => {
  const set = fromSetFile(TEMPLATE_TOMO_STA, data);
  assert.deepEqual(set.entries.map((e) => [e.key, e.case]), [["tomo", "tomo"], ["sta_ctf", "subtomo"], ["sta_denoised", "subtomo"]]);
  const f = setFindings(toSetFile(set, data));
  assert.ok(f.every((x) => x.level === "warning" && x.check.endsWith("/related")), JSON.stringify(f));
  const dn = displayState(set, "sta_denoised", data);
  assert.deepEqual(dn.values["files.additional_maps"], undefined);
  assert.deepEqual(displayState(set, "tomo", data).values["files.additional_maps"], ["tomo_denoised.mrc"]);
  assert.deepEqual(inherited(set, "sta_denoised").software, []);
  assert.deepEqual(dn.software.map((r) => r.name), ["DENOISER"]);
});
