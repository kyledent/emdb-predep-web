// node --test test/   (no dependencies; uses the real data files)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { applyDefaults, isUnconfirmedDefault, newState, toSpec } from "../js/model.js";
import { applyPredictions, binLabel, canonical, loadModel, predictField, predictSettings, suggestion } from "../js/predict.js";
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
  assert.ok(p.lb > 0.8 && p.lb < 0.9);
  const f = fieldOf("em_imaging_optics.energyfilter_name");
  const c = canonical(p.value, f, data);
  assert.ok(c && c.toUpperCase() === "GIF QUANTUM LS", c);
  // below the auto-fill threshold: a suggestion, not a value
  applyPredictions(data.predict, s, data);
  assert.equal(s.values["em_imaging_optics.energyfilter_name"], undefined);
  assert.equal(suggestion(data.predict, s, f, data).value, c);
});

test("auto-fill fills only at the threshold, marks the value and keeps it out of the export", () => {
  const s = sta();
  predictSettings(s, data.predict).threshold = 0.95;   // the strict default (0.98) fills little from one field
  const changed = applyPredictions(data.predict, s, data);
  assert.ok(changed.length > 0, "some fields predicted from the marginals");
  for (const item of changed) {
    assert.equal(s.provenance[item].source, "predicted");
    assert.ok(s.provenance[item].p >= 0.95);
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
  predictSettings(s, data.predict).threshold = 0.95;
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
  predictSettings(s, data.predict).threshold = 0.95;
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
  predictSettings(s, data.predict).threshold = 0.95;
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
