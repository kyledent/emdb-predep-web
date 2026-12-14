// node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { DRAFT_FORMAT, fromDraftFile, isUnconfirmedDefault, newState, toDraftFile, toSpec } from "../js/model.js";
import { applyPredictions, loadModel } from "../js/predict.js";

const read = (f) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));
const data = { sections: read("sections.json"), items: read("items.json").items, links: read("links.json"), countries: [],
  predict: loadModel(read("predict_sta.json")), checks: read("quality_checks.json") };

test("a draft file reopens exactly as saved, unconfirmed and rejected values included", () => {
  const s = newState(data, "subtomo");
  s.name = "half done";
  s.values["em_imaging.microscope_model"] = "TFS KRIOS"; s.provenance["em_imaging.microscope_model"] = { source: "manual" };
  s.values["em_imaging_optics.energyfilter_name"] = "My in-house filter"; s.provenance["em_imaging_optics.energyfilter_name"] = { source: "manual" };
  delete s.values["em_imaging.mode"]; s.provenance["em_imaging.mode"] = { source: "rejected" };   // as clearing a prediction does
  s.software.push({ name: "RELION", version: "5.0", category: "RECONSTRUCTION" });
  s.headers["files.primary_map"] = [{ name: "avg.mrc", dims: [64, 64, 64], voxel: [2.1, 2.1, 2.1], mode: 2, ok: true }];
  applyPredictions(data.predict, s, data);
  const predicted = Object.keys(s.provenance).filter((k) => s.provenance[k].source === "predicted");
  assert.ok(predicted.length > 0);

  // through a file: JSON text, as written and read back
  const doc = JSON.parse(JSON.stringify(toDraftFile(s)));
  assert.equal(doc.format, DRAFT_FORMAT);
  const back = fromDraftFile(doc, data);
  assert.deepEqual(back.values, s.values);
  assert.deepEqual(back.provenance, s.provenance);
  assert.deepEqual(back.software, s.software);
  assert.deepEqual(back.headers, s.headers);
  assert.equal(back.name, "half done");
  // still unconfirmed, still left out of exports; the rejection still holds after re-predicting
  for (const item of predicted) assert.ok(isUnconfirmedDefault(back, item));
  applyPredictions(data.predict, back, data);
  assert.equal(back.provenance["em_imaging.mode"].source, "rejected");
  assert.equal(back.values["em_imaging.mode"], undefined);
  assert.deepEqual(toSpec(back, data), toSpec(s, data));
});

test("other files are refused with a reason", () => {
  assert.throws(() => fromDraftFile({ format: "emdb-predep-spec" }, data), /not a draft file/);
  assert.throws(() => fromDraftFile({ format: DRAFT_FORMAT, state: { case: "nope", values: {} } }, data), /unknown case/);
});
