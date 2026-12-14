// node --test test/   (no dependencies; uses the real data files)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyDefaults, isUnconfirmedDefault, newState, toSpec } from "../js/model.js";
import { applyPredictions, autoThreshold, binLabel, canonical, loadModel, normKey, predictField, predictSettings, rankedValues, suggestion, usuallyNone } from "../js/predict.js";
import { detectorClass, qualityCheck } from "../js/checks.js";

const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));
const items = read("items.json");
const data = { sections: read("sections.json"), items: items.items, links: read("links.json"), countries: [],
  predict: loadModel(read("predict_sta.json")), checks: read("quality_checks.json") };
const fieldOf = (item) => data.sections.sections.flatMap((s) => s.fields).find((f) => f.item === item);

function sta(values = {}) {
  const s = newState(data, "subtomo");
  for (const [k, v] of Object.entries(values)) { s.values[k] = v; s.provenance[k] = { source: "manual" }; }
  return s;
}

test("bin labels match the statistics' format", () => {
  assert.equal(binLabel([3500, 4500], 100), "(-inf,3500]");
  assert.equal(binLabel([3500, 4500], 4000), "(3500,4500]");
  assert.equal(binLabel([2, 2.7], 3), "(2.7,inf]");
});

test("detector → energy filter suggestion uses the dictionary's spelling", () => {
  const s = sta({ "em_image_recording.film_or_detector_model": "GATAN K2 QUANTUM (4k x 4k)" });
  const p = predictField(data.predict, "em_imaging_optics.energyfilter_name", s);
  assert.equal(p.value, "GIF QUANTUM LS");
  assert.equal(p.because[0].item, "em_image_recording.film_or_detector_model");
  assert.ok(p.lb > 0.7 && p.lb < 0.95, String(p.lb));
  const f = fieldOf("em_imaging_optics.energyfilter_name");
  const c = canonical(p.value, f, data);
  assert.ok(c && c.toUpperCase() === "GIF QUANTUM LS", c);
  // below the auto-fill threshold: a suggestion, not a value
  applyPredictions(data.predict, s, data);
  assert.equal(s.values["em_imaging_optics.energyfilter_name"], undefined);
  assert.equal(suggestion(data.predict, s, f, data).value, c);
});

test("auto-fill fills only at each field's threshold, marks the value and keeps it out of the export", () => {
  const s = sta();
  const changed = applyPredictions(data.predict, s, data);
  assert.ok(changed.length > 0, "some fields predicted from the marginals");
  for (const item of changed) {
    assert.equal(s.provenance[item].source, "predicted");
    assert.ok(s.provenance[item].p >= autoThreshold(data.predict, item));
    assert.ok(isUnconfirmedDefault(s, item));
  }
  const spec = toSpec(s, data);
  for (const item of changed) {
    const [cat, key] = item.split(".");
    assert.equal(spec.em[cat]?.[key], undefined, `${item} must not be exported unconfirmed`);
    assert.equal(spec.provenance[item], undefined);
  }
});

test("typed values are never replaced, and changing evidence re-predicts", () => {
  const s = sta({ "em_imaging.microscope_model": "FEI TITAN KRIOS" });
  applyPredictions(data.predict, s, data);
  assert.equal(s.values["em_imaging.accelerating_voltage"], "300");
  assert.deepEqual(s.provenance["em_imaging.accelerating_voltage"].because, ["em_imaging.microscope_model"]);
  // evidence changes: the prediction follows; a typed value would not
  s.values["em_imaging.microscope_model"] = "FEI TECNAI 12";
  applyPredictions(data.predict, s, data);
  assert.notEqual(s.values["em_imaging.accelerating_voltage"], "300");
  s.values["em_imaging.accelerating_voltage"] = "200"; s.provenance["em_imaging.accelerating_voltage"] = { source: "manual" };
  s.values["em_imaging.microscope_model"] = "FEI TITAN KRIOS";
  applyPredictions(data.predict, s, data);
  assert.equal(s.values["em_imaging.accelerating_voltage"], "200");
});

test("off and suggest-only remove unconfirmed predictions, keep confirmed ones", () => {
  const s = sta({ "em_imaging.microscope_model": "FEI TITAN KRIOS" });
  applyPredictions(data.predict, s, data);
  const filled = Object.keys(s.provenance).filter((k) => s.provenance[k].source === "predicted");
  const keep = filled[0];
  s.provenance[keep] = { ...s.provenance[keep], source: "confirmed prediction" };
  s.predict.mode = "off";
  applyPredictions(data.predict, s, data);
  assert.equal(Object.values(s.provenance).filter((p) => p.source === "predicted").length, 0);
  assert.equal(s.provenance[keep].source, "confirmed prediction");
  // defaults that a prediction had replaced come back as assumed defaults
  for (const item of filled.slice(1)) {
    const f = fieldOf(item);
    if ("default" in f) assert.equal(s.provenance[item].source, "default");
    else assert.equal(s.values[item], undefined);
  }
  s.predict.mode = "suggest";
  applyPredictions(data.predict, s, data);
  assert.equal(Object.values(s.provenance).filter((p) => p.source === "predicted").length, 0);
});

test("a rejected prediction is not filled again", () => {
  const s = sta({ "em_imaging.microscope_model": "FEI TITAN KRIOS" });
  s.provenance["em_imaging.accelerating_voltage"] = { source: "rejected" };
  applyPredictions(data.predict, s, data);
  assert.equal(s.values["em_imaging.accelerating_voltage"], undefined);
});

test("fields where 'none' is common are not guessed from the overall distribution", () => {
  const s = sta();
  assert.equal(suggestion(data.predict, s, fieldOf("em_imaging_optics.phase_plate"), data), null);
  assert.equal(suggestion(data.predict, s, fieldOf("em_imaging_optics.energyfilter_slit_width"), data), null);
  // with evidence (the detector), the energy filter is suggested
  s.values["em_image_recording.film_or_detector_model"] = "GATAN K3 BIOQUANTUM (6k x 4k)";
  s.provenance["em_image_recording.film_or_detector_model"] = { source: "manual" };
  assert.match(suggestion(data.predict, s, fieldOf("em_imaging_optics.energyfilter_name"), data).value, /bioquantum/i);
});

test("values are normalised like the statistics (emdb-sta-bfactor norm_cat)", () => {
  assert.equal(normKey("FEI TITAN KRIOS"), "KRIOS");
  assert.equal(normKey("TFS KRIOS"), "KRIOS");
  assert.equal(normKey("  gatan K3 BioQuantum (6k x 4k) "), "GATAN K3 BIOQUANTUM");
  assert.equal(normKey("TFS FALCON 4i (4k x 4k)"), "FALCON 4I");
  assert.equal(normKey("FEI FALCON IV (4k x 4k)"), "FALCON IV");
  assert.equal(normKey("FEI TECNAI ARCTICA"), "TALOS ARCTICA");
  assert.equal(normKey("FEI TITAN KRIOS AUTOGRID HOLDER"), "TITAN KRIOS AUTOGRID HOLDER");   // synonyms are whole-value
  // a predicted "KRIOS" is written with the current vendor name
  assert.equal(canonical("KRIOS", fieldOf("em_imaging.microscope_model"), data), "TFS KRIOS");
});

test("each field has the threshold its held-out test supports", () => {
  // resolution method was wrong for ~5% of 2025-26 entries at every threshold: suggestions only
  assert.equal(autoThreshold(data.predict, "em_3d_reconstruction.resolution_method"), Infinity);
  assert.equal(autoThreshold(data.predict, "em_imaging.electron_source"), 0.9);
  assert.equal(autoThreshold(data.predict, "em_imaging.mode"), 0.98);
  assert.equal(data.predict.source.absent_evidence, "drop");   // thresholds from a test that matches the form
  const s = sta({ "em_imaging.microscope_model": "TFS KRIOS", "em_image_recording.film_or_detector_model": "GATAN K3 BIOQUANTUM (6k x 4k)" });
  applyPredictions(data.predict, s, data);
  assert.notEqual(s.provenance["em_3d_reconstruction.resolution_method"]?.source, "predicted");
  assert.equal(s.provenance["em_imaging.electron_source"]?.source, "predicted");
});

test("pairs are used where the build kept them", () => {
  // find a pair table over two categorical fields, fill in its most confident row, expect at least that lb
  const found = Object.entries(data.predict.targets).flatMap(([item, t]) => Object.values(t.cond2)
    .filter(({ a, b }) => !data.predict.bins[a] && !data.predict.bins[b] && a !== "em_map.pixel_spacing_x" && b !== "em_map.pixel_spacing_x")
    .map((c) => [item, c]));
  assert.ok(Object.values(data.predict.targets).some((t) => Object.keys(t.cond2).length > 0), "some pair tables");
  if (!found.length) return;   // all remaining pairs involve numeric bins (lookup covered by the bin-label test)
  const [item, { a, b, rows }] = found[0];
  const [key, row] = [...rows.entries()].sort((x, y) => y[1].lb - x[1].lb)[0];
  const [ka, kb] = key.split("|");
  const p = predictField(data.predict, item, sta({ [a]: ka, [b]: kb }));
  assert.ok(p.lb >= row.lb);
});

test("phase plate: usually none, never predicted", () => {
  const s = sta();
  const none = usuallyNone(data.predict, s, fieldOf("em_imaging_optics.phase_plate"));
  assert.ok(none && none.share < 0.1);
  assert.equal(suggestion(data.predict, s, fieldOf("em_imaging_optics.phase_plate"), data), null);
  // presence never applies to fields that are commonly recorded
  assert.equal(usuallyNone(data.predict, s, fieldOf("em_imaging_optics.energyfilter_name")), null);
});

test("dropdown lists the most common values for entries like this one, in the dictionary's spelling", () => {
  const f = fieldOf("em_imaging_optics.energyfilter_name");
  const s = sta({ "em_image_recording.film_or_detector_model": "GATAN K3 BIOQUANTUM (6k x 4k)" });
  const r = rankedValues(data.predict, s, f, data);
  assert.ok(r.length >= 1 && r.length <= 3);
  assert.equal(r[0].because[0].item, "em_image_recording.film_or_detector_model");
  for (const o of r) assert.ok(data.items[f.item].enum.includes(o.value), o.value);   // canonical spelling only
  assert.ok(r.every((o, i) => i === 0 || o.share <= r[i - 1].share));
  // off: no suggestions anywhere
  predictSettings(s).mode = "off";
  assert.deepEqual(rankedValues(data.predict, s, f, data), []);
});

test("no predictions for cases without statistics", () => {
  const s = newState(data, "spa_model");
  s.values["em_imaging.microscope_model"] = "FEI TITAN KRIOS"; s.provenance["em_imaging.microscope_model"] = { source: "manual" };
  assert.deepEqual(applyPredictions(data.predict, s, data), []);
  assert.equal(suggestion(data.predict, s, fieldOf("em_imaging.accelerating_voltage"), data), null);
  applyDefaults(s, data);
});

test("quality checks (same rules as emdb_predep.metadata.checks)", () => {
  const q = (item, values, caseId = "subtomo", pixel) => qualityCheck(item, values, caseId, pixel, data.checks)?.id ?? null;
  assert.equal(detectorClass("TFS FALCON 4i (4k x 4k)"), "Falcon 4i");
  const k3 = { "em_image_recording.film_or_detector_model": "GATAN K3 (6k x 4k)", "em_imaging.nominal_magnification": 105000 };
  assert.equal(q("em_imaging.nominal_magnification", k3, "spa_model", 0.828), null);
  assert.equal(q("em_imaging.nominal_magnification", k3, "subtomo", 3.312), null);
  assert.equal(q("em_imaging.nominal_magnification", k3, "spa_model", 3.312), "Q1");
  assert.equal(q("em_image_recording.avg_electron_dose_per_image", { "em_image_recording.avg_electron_dose_per_image": 120 }), "Q2");
  assert.equal(q("em_image_recording.avg_electron_dose_per_image", { "em_image_recording.avg_electron_dose_per_image": 120 }, "spa_model"), null);
  assert.equal(q("em_3d_reconstruction.num_particles", { "em_3d_reconstruction.num_particles": 2000, "em_particle_selection.num_particles_selected": 1000 }), "Q4");
  assert.equal(q("em_image_recording.film_or_detector_model", { "em_image_recording.film_or_detector_model": "FEI FALCON IV (4k x 4k)" }), "Q5");
  assert.equal(q("em_3d_reconstruction.resolution", { "em_3d_reconstruction.resolution": 1.0 }, "subtomo", 0.8), "Q7");
  assert.equal(q("em_imaging.accelerating_voltage", { "em_imaging.accelerating_voltage": 200, "em_imaging.microscope_model": "TFS KRIOS" }), "Q8");
  assert.equal(q("em_imaging.accelerating_voltage", { "em_imaging.accelerating_voltage": 300, "em_imaging.microscope_model": "TFS KRIOS" }), null);
  assert.equal(q("em_imaging_optics.energyfilter_slit_width", { "em_imaging_optics.energyfilter_slit_width": 300 }), "Q9");
});
