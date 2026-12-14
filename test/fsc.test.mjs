import { test } from "node:test";
import assert from "node:assert/strict";
import { crossing, describeFsc, fscSummary, halfBit, parseFscXml, shellsFromFreq, summariseFscXml, threeSigma } from "../js/fsc.js";

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

test("threshold curves match the CLI (VA formulas)", () => {
  // Values printed by emdb_predep.fsc.threshold_curves(40) for shells 1, 6, 21, 40
  for (const [j, hb, ts] of [[1, 0.836, 0.874], [6, 0.272, 0.191], [21, 0.2, 0.057], [40, 0.186, 0.03]]) {
    close(halfBit(j), hb, 6e-4); close(threeSigma(j), ts, 6e-4);
  }
});

test("crossing interpolates and returns null when never crossed", () => {
  const freq = [0.1, 0.2, 0.3, 0.4];
  close(crossing(freq, [0.9, 0.6, 0.2, 0], () => 0.4), 4);
  assert.equal(crossing(freq, [1, 1, 1, 1], () => 0.4), null);
});

test("summary from a RELION-like curve: half-bit sits between 0.143 and 0.5", () => {
  const box = 200, apix = 1.0, n = 100;
  const shell = Array.from({ length: n + 1 }, (_, i) => i);
  const freq = shell.map((i) => i / (box * apix));
  const fsc = freq.map((f) => 1 / (1 + Math.exp((f - 0.3) / 0.02)));   // falls through 0.5 at 3.33 Å
  const s = fscSummary(freq, fsc, shell);
  assert.equal(s.shells, n);
  close(s.res_05, 1 / 0.3, 0.02);
  assert.ok(s.res_0143 < s.res_halfbit && s.res_halfbit < s.res_05);
  assert.ok(s.res_threesigma < s.res_0143);   // 3σ is the most permissive at this box size
  assert.match(describeFsc(s), /½-bit → \d\.\d\d Å, 3σ → \d\.\d\d Å/);
});

test("FSC XML: parse, infer shell index, summarise", () => {
  const pts = Array.from({ length: 60 }, (_, i) => [(i + 1) / 240, 1 / (1 + Math.exp(((i + 1) / 240 - 0.15) / 0.01))]);
  const xml = `<?xml version='1.0' encoding='utf-8'?>\n<fsc title="Half-map FSC" xaxis="Resolution (A-1)" yaxis="Correlation Coefficient">\n`
    + pts.map(([x, y]) => `  <coordinate>\n    <x>${x.toFixed(6)}</x>\n    <y>${y.toFixed(6)}</y>\n  </coordinate>`).join("\n") + "\n</fsc>\n";
  const c = parseFscXml(xml);
  assert.equal(c.freq.length, 60); assert.equal(c.title, "Half-map FSC");
  assert.deepEqual(shellsFromFreq(c.freq).slice(0, 3), [1, 2, 3]);
  const s = summariseFscXml(xml);
  assert.ok(s.res_halfbit > 1 / 0.2 && s.res_halfbit < 1 / 0.1);
  assert.equal(summariseFscXml("<root/>"), null);
});
