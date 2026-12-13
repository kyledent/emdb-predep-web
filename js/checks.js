// Cross-field checks found in real EMDB data (emdb-sta-bfactor's Q1–Q10; thresholds in
// data/quality_checks.json). Mirrors emdb_predep.metadata.checks. All are warnings or
// notes: each also fires on some correct entries, so none blocks an export.
//
// Not here: Q3 (tomograms vs particles: the form has no tomogram count), Q6a (defocus
// min > max: validate.js), Q6b (defocus range: the ranges in sections.json), Q10 (no
// software: the software check).

const TILT_CASES = new Set(["subtomo", "tomo"]);
const num = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));
const up = (v) => String(v ?? "").toUpperCase();
const fmt = (x) => Math.round(x).toLocaleString("en");

/** The detector classes the Q1 constants are given for. */
export function detectorClass(model) {
  const u = up(model);
  if (/\bK3\b/.test(u)) return "K3";
  if (/FALCON 4I/.test(u)) return "Falcon 4i";
  if (/FALCON (IV|4)\b/.test(u)) return "Falcon 4 / IV (ambiguous)";
  if (/FALCON/.test(u)) return "Falcon (other)";
  return null;
}

/** Q1: pixel × nominal magnification should be the detector's constant × a usual sampling factor. */
export function pixelMagnification(checks, caseId, detector, magnification, pixel) {
  const q = checks?.Q1;
  const cls = detectorClass(detector);
  const mag = num(magnification), px = num(pixel);
  if (!q || !cls || !(q.constants[cls]) || !(mag > 1000) || !(px > 0)) return null;
  const ratio = (px * mag) / q.constants[cls];
  const factors = TILT_CASES.has(caseId) ? q.factors_sta : q.factors_spa;
  if (factors.some((k) => Math.abs(ratio / k - 1) <= q.tolerance)) return null;
  return { level: "warning", id: "Q1",
    msg: `Map pixel × magnification = ${fmt(px * mag)}; for a ${cls} it is usually ${fmt(q.constants[cls])} × `
      + `${factors.length > 3 ? "a binning factor" : "1, 2 or 0.5"} (here ${ratio.toFixed(2)}). Check the magnification and the map's pixel size.` };
}

/**
 * Checks for one item, given the whole form. Returns {level, msg, id} or null.
 * values: item -> value; pixel: the primary map's pixel size in Å (or undefined).
 */
export function qualityCheck(item, values, caseId, pixel, checks) {
  if (!checks) return null;
  const v = values[item];
  switch (item) {
    case "em_imaging.nominal_magnification":
      return pixelMagnification(checks, caseId, values["em_image_recording.film_or_detector_model"], v, pixel);
    case "em_image_recording.avg_electron_dose_per_image": {
      const max = checks.Q2?.max_dose_per_image;
      if (TILT_CASES.has(caseId) && num(v) > max)
        return { level: "warning", id: "Q2", msg: `Over ${max} e⁻/Å² for one tilt image: is this the whole tilt-series dose? Per image is usually 1–5 e⁻/Å².` };
      return null;
    }
    case "em_3d_reconstruction.num_particles": {
      const picked = num(values["em_particle_selection.num_particles_selected"]);
      const f = checks.Q4?.max_used_over_picked;
      if (picked > 0 && num(v) > f * picked)
        return { level: "warning", id: "Q4", msg: `More particles in the final reconstruction than were selected (${fmt(picked)}).` };
      return null;
    }
    case "em_image_recording.film_or_detector_model":
      if (detectorClass(v) === "Falcon 4 / IV (ambiguous)")
        return { level: "info", id: "Q5", msg: "If this was a Falcon 4i, choose TFS FALCON 4i: many Falcon 4i datasets were deposited as Falcon IV." };
      return null;
    case "em_3d_reconstruction.resolution":
      if (num(pixel) > 0 && num(v) < 2 * num(pixel))
        return { level: "warning", id: "Q7", msg: `Finer than the map's Nyquist limit (2 × ${num(pixel).toFixed(3)} Å).` };
      return null;
    case "em_imaging.accelerating_voltage": {
      const micro = up(values["em_imaging.microscope_model"]);
      const kv = num(v);
      for (const [family, want] of Object.entries(checks.Q8?.voltage_kv || {})) {
        if (micro.includes(family) && Number.isFinite(kv) && kv !== want)
          return { level: "warning", id: "Q8", msg: `A ${family[0] + family.slice(1).toLowerCase()} normally runs at ${want} kV.` };
      }
      return null;
    }
    case "em_imaging_optics.energyfilter_slit_width": {
      const [lo, hi] = checks.Q9?.slit_ev || [];
      if (Number.isFinite(num(v)) && (num(v) < lo || num(v) > hi))
        return { level: "warning", id: "Q9", msg: `Slit widths are usually ${lo}–${hi} eV.` };
      return null;
    }
    default:
      return null;
  }
}
