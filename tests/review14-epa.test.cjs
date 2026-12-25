"use strict";
/*
 * Regression tests for index.html (Wind EPA Rating Check) - Oasis Engineering Review 14.
 *
 * Run from the repository root (Node >= 18, no dependencies, no network):
 *     node --test tests/review14-epa.test.cjs
 * Test another copy of the page (for example the pre-fix revision) without moving files:
 *     REVIEW14_EPA_HTML=/path/to/index.html node --test tests/review14-epa.test.cjs
 *
 * Every fixture is synthetic. No manufacturer or product data is used.
 *
 * Expected values are computed inside this file from the closed forms the page states it
 * implements. They do not call page code, so a control cannot pass by agreeing with itself.
 * The terrain constants below are the ones the page states for ASCE 7-22; confirming them
 * against the licensed standard and its errata is a PE REVIEW item, not something these tests do.
 *
 *   control  = passes on EPA-Wind-Rating-Calc@1027d2d97d3da5970b0f846ed17d22c0bca6bf11 and after the fix
 *   R14-n    = regression test for Review 14 finding n: fails on that commit, passes after the fix
 *   guard    = passes on both; stops the fix from over-correcting
 */
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadPage } = require("./page-harness.cjs");

const HTML = process.env.REVIEW14_EPA_HTML || path.join(__dirname, "..", "index.html");

/* ---------- independent closed forms (stated basis of the page) ---------- */
const TERRAIN = { B: [7.5, 3280], C: [9.8, 2460], D: [11.5, 1935] }; // [alpha, zg ft] as stated by the page
const G = 0.85;
const kz = (z, exp) => 2.41 * Math.pow(Math.max(z, 15) / TERRAIN[exp][1], 2 / TERRAIN[exp][0]);
const pressure = (z, exp, kzt, V) => 0.00256 * kz(z, exp) * kzt * V * V * G; // psf acting on an EPA

/** Base-moment check. attachments: [[EPA ft2, mount height ft], ...]; shaft: EPA ft2 (0 = none). */
function expected({ H, epaRated, vRated, vDesign, exposure = "C", kzt = 1, shaft = 0, attachments }) {
  const zs = 0.6 * H;
  const mCap = pressure(H, "C", 1, vRated) * epaRated * H + pressure(zs, "C", 1, vRated) * shaft * zs;
  const mAvail = mCap - pressure(zs, exposure, kzt, vDesign) * shaft * zs;
  const mDem = attachments.reduce((t, [epa, h]) => t + pressure(h, exposure, kzt, vDesign) * epa * h, 0);
  return { mCap, mAvail, mDem, sf: mAvail / mDem };
}

const close = (actual, wanted, rel, msg) =>
  assert.ok(Math.abs(actual - wanted) <= rel * Math.max(1, Math.abs(wanted)), `${msg}: got ${actual}, expected ${wanted}`);

/* ---------- page driver ---------- */
const ORDER = ["poleHeight", "epaRated", "vRated", "epaAttach", "hAttach", "vDesign", "exposure", "kzt", "epaShaft"];
function open(inputs) {
  const page = loadPage(HTML);
  ORDER.filter((k) => k in inputs).forEach((k) => page.set(k, inputs[k]));
  Object.keys(inputs).filter((k) => !ORDER.includes(k)).forEach((k) => page.set(k, inputs[k]));
  return page;
}
function shown(page) {
  const visible = page.visible("output");
  return {
    visible,
    placeholder: page.visible("placeholder"),
    title: visible ? page.text("statusTitle") : null,
    banner: visible ? page.el("banner").className : null,
    sf: visible ? page.text("sfVal") : null,
    epaAllow: visible ? page.text("epaAllow") : null,
    warnings: visible ? page.rawHtml("warnings") : "",
  };
}
const raw = (page) => page.evalIn("compute(readState())"); // full-precision numbers behind the display
const pdfResultLine = (page) => {
  page.fire("pdfBtn", "click");
  const line = page.record.pdf.find((c) => c.text && c.text.startsWith("RESULT:"));
  assert.ok(line, "PDF export wrote no RESULT line");
  return line.text;
};

const POLE = { poleHeight: 30, epaRated: 10, vRated: 120, exposure: "C", kzt: 1.0, epaShaft: "" };

/* =====================================================================================
 * CONTROLS
 * ===================================================================================== */
test("control: stated reduction EPA_allow = EPA_rated x (Vr/Vd)^2 for Exposure C, top mount, Vd <= Vr", () => {
  const page = open({ ...POLE, epaAttach: 4.0, hAttach: "", vDesign: 100 });
  const r = raw(page), s = shown(page);
  close(r.epaAllow, 10 * (120 / 100) ** 2, 1e-12, "allowable EPA (ft2)");
  close(r.sf, 3.6, 1e-12, "safety factor");
  assert.equal(s.title, "Pass");
  assert.equal(s.sf, "3.60");
  assert.match(s.epaAllow, /^14\.40 ft. @ 100 mph$/);
});

test("control: capacity, shaft and demand moments equal the independent base-moment closed form", () => {
  const inp = { poleHeight: 25, epaRated: 7, vRated: 110, epaAttach: 2, hAttach: "", vDesign: 150, exposure: "C", kzt: 1, epaShaft: 8 };
  const r = raw(open(inp));
  const e = expected({ H: 25, epaRated: 7, vRated: 110, vDesign: 150, shaft: 8, attachments: [[2, 25]] });
  close(r.mStrength, e.mCap, 1e-12, "capacity moment (lb-ft)");
  close(r.mAvail, e.mAvail, 1e-12, "available moment (lb-ft)");
  close(r.mDemand, e.mDem, 1e-12, "demand moment (lb-ft)");
  close(r.sf, e.sf, 1e-12, "safety factor");
  close(r.sf, 0.882713, 1e-5, "safety factor (hand value)");
  assert.equal(shown(open(inp)).title, "Fail");
});

test("control: Kz follows the stated power law, is floored at 15 ft, and is 1.00 at 33 ft in Exposure C", () => {
  const page = open({ ...POLE, epaAttach: 4, vDesign: 120 });
  for (const exp of ["B", "C", "D"]) for (const z of [8, 15, 20, 30, 45, 60]) {
    close(page.evalIn(`kz(${z}, "${exp}")`), kz(z, exp), 1e-13, `Kz(${z} ft, ${exp})`);
  }
  assert.equal(page.evalIn('kz(8, "C")'), page.evalIn('kz(15, "C")'), "15 ft floor");
  close(page.evalIn('kz(33, "C")'), 1.0, 1e-3, "Kz(33 ft, C) - reference condition of the basic wind speed");
});

test("control: two mounting heights - height enters through Kz and the lever arm only", () => {
  const top = raw(open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 120 }));
  const low = raw(open({ ...POLE, epaAttach: 4, hAttach: 12, vDesign: 120 }));
  close(top.sf, 2.5, 1e-12, "SF at pole top");
  close(low.mDemand / top.mDemand, (kz(12, "C") * 12) / (kz(30, "C") * 30), 1e-12, "demand ratio 12 ft / 30 ft");
  close(low.sf, expected({ H: 30, epaRated: 10, vRated: 120, vDesign: 120, attachments: [[4, 12]] }).sf, 1e-12, "SF at 12 ft");
  assert.equal(low.mStrength, top.mStrength, "capacity does not depend on the mounting height");
});

test("control: exposure changes site demand only; capacity stays on the Exposure C rating basis", () => {
  const b = raw(open({ ...POLE, exposure: "B", epaAttach: 4, hAttach: 30, vDesign: 120 }));
  const d = raw(open({ ...POLE, exposure: "D", epaAttach: 4, hAttach: 30, vDesign: 120 }));
  close(d.mDemand / b.mDemand, kz(30, "D") / kz(30, "B"), 1e-12, "demand ratio D/B");
  assert.equal(b.mRated, d.mRated);
});

test("control: a missing pole rating gives no decision at all", () => {
  for (const patch of [{ epaRated: "" }, { vRated: "" }, { epaRated: 0 }]) {
    const s = shown(open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 120, ...patch }));
    assert.equal(s.visible, false, `result must be hidden for ${JSON.stringify(patch)}`);
    assert.equal(s.placeholder, true);
  }
  // a decision already on screen is withdrawn when the rating is cleared
  const page = open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 120 });
  assert.equal(shown(page).title, "Pass");
  page.set("epaRated", "");
  assert.equal(shown(page).visible, false);
});

test("control: speed scaling is quadratic only while every other term is constant and no bound governs", () => {
  const at = (v, shaft) => raw(open({ ...POLE, epaShaft: shaft, epaAttach: 4, hAttach: 30, vDesign: v }));
  const a = at(100, ""), b = at(200, "");
  close(b.pDem / a.pDem, 4, 1e-12, "pressure ratio 200/100 mph");
  close(b.mDemand / a.mDemand, 4, 1e-12, "demand moment ratio");
  close(a.epaAllow / b.epaAllow, 4, 1e-12, "allowable EPA ratio (no shaft EPA)");
  // with a shaft EPA the deducted shaft moment also grows, so the allowable is NOT inverse-quadratic
  const c = at(100, 8), d = at(200, 8);
  assert.ok(Math.abs(c.epaAllow / d.epaAllow - 4) > 1, "shaft term must break pure V^2 scaling");
  close(d.sf, expected({ H: 30, epaRated: 10, vRated: 120, vDesign: 200, shaft: 8, attachments: [[4, 30]] }).sf, 1e-12, "SF with shaft at 200 mph");
});

test("control: the PDF export repeats the decision shown on screen", () => {
  const page = open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 120 });
  const s = shown(page);
  assert.equal(s.title, "Pass");
  assert.match(pdfResultLine(page), /^RESULT: PASS\b/);
  const fail = open({ ...POLE, epaAttach: 12, hAttach: 30, vDesign: 120 });
  assert.equal(shown(fail).title, "Fail");
  assert.match(pdfResultLine(fail), /^RESULT: FAIL\b/);
});

/* =====================================================================================
 * R14-1  A capacity the page itself calls an upper bound must never be shown as Pass
 * ===================================================================================== */
test("R14-1: design speed above rated speed with no shaft EPA is not a Pass on screen or in the PDF", () => {
  const inp = { poleHeight: 25, epaRated: 7, vRated: 110, epaAttach: 2, hAttach: "", vDesign: 150, exposure: "C", kzt: 1, epaShaft: "" };
  const page = open(inp);
  const s = shown(page), r = raw(page);
  close(r.sf, 7 * (110 / 150) ** 2 / 2, 1e-12, "upper-bound SF is still 1.882");
  assert.notEqual(s.title, "Pass", "an upper-bound SF of 1.88 was displayed as Pass");
  assert.doesNotMatch(s.banner, /\bpass\b/, "banner must not use the pass style");
  assert.match(s.sf, /^\u2264 1\.88$/, "the displayed SF must be marked as an upper bound");
  assert.match(s.epaAllow, /^\u2264 3\.76 /, "the displayed allowable EPA must be marked as an upper bound");
  assert.doesNotMatch(pdfResultLine(page), /RESULT: PASS/, "the PDF must not report PASS");
  // entering a shaft EPA makes the same case determinate: the page's own shaft model then fails it
  const withShaft = open({ ...inp, epaShaft: 8 });
  assert.equal(shown(withShaft).title, "Fail");
  assert.equal(shown(withShaft).sf, "0.88");
});

test("R14-1: shaft pressure raised by exposure rather than speed is also only an upper bound", () => {
  const s = shown(open({ ...POLE, exposure: "D", epaAttach: 4, hAttach: 30, vDesign: 120 }));
  assert.notEqual(s.title, "Pass", "Exposure D at Vd = Vr with no shaft EPA was displayed as Pass");
  const kztCase = shown(open({ ...POLE, kzt: 1.3, epaAttach: 4, hAttach: 30, vDesign: 120 }));
  assert.notEqual(kztCase.title, "Pass", "Kzt = 1.3 at Vd = Vr with no shaft EPA was displayed as Pass");
});

test("R14-1 guard (also passes at 1027d2d): an upper bound that already fails stays Fail, and Vd <= Vr can still pass", () => {
  assert.equal(shown(open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 200 })).title, "Fail");
  assert.equal(shown(open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 120 })).title, "Pass");
  assert.equal(shown(open({ ...POLE, exposure: "B", epaAttach: 4, hAttach: 30, vDesign: 120 })).title, "Pass");
});

/* =====================================================================================
 * R14-3  All fixtures on the pole are checked together
 * ===================================================================================== */
test("R14-3: two fixtures at different heights are summed in base-moment terms", () => {
  // each fixture alone passes ...
  const f1 = raw(open({ ...POLE, epaAttach: 6, hAttach: 30, vDesign: 120 }));
  const f2 = raw(open({ ...POLE, epaAttach: 8, hAttach: 20, vDesign: 120 }));
  close(f1.sf, 1.666667, 1e-6, "fixture 1 alone");
  close(f2.sf, 2.036753, 1e-6, "fixture 2 alone");
  // ... but the pole carries both
  const e = expected({ H: 30, epaRated: 10, vRated: 120, vDesign: 120, attachments: [[6, 30], [8, 20]] });
  close(e.sf, 0.916609, 1e-6, "independent combined SF");
  close(1 / (1 / f1.sf + 1 / f2.sf), e.sf, 1e-12, "superposition identity");
  const probe = loadPage(HTML);
  assert.ok(probe.has("epaAttach2") && probe.has("hAttach2"),
    "the page has no way to enter a second attachment, so two fixtures that each show Pass (SF 1.67 and 2.04) are never checked together (combined SF 0.92 = Fail)");
  const page = open({ ...POLE, epaAttach: 6, hAttach: 30, vDesign: 120, epaAttach2: 8, hAttach2: 20 });
  const r = raw(page);
  close(r.mDemand, e.mDem, 1e-12, "combined demand moment (lb-ft)");
  close(r.sf, e.sf, 1e-12, "combined safety factor");
  assert.equal(shown(page).title, "Fail");
  assert.equal(shown(page).sf, "0.92");
  // order of entry does not matter
  const swapped = raw(open({ ...POLE, epaAttach: 8, hAttach: 20, vDesign: 120, epaAttach2: 6, hAttach2: 30 }));
  close(swapped.sf, e.sf, 1e-12, "combined SF with rows swapped");
});

test("R14-3: an empty optional row adds nothing and a third row is included", () => {
  const probe = loadPage(HTML);
  assert.ok(probe.has("epaAttach3"), "the page has no third attachment row");
  const one = raw(open({ ...POLE, epaAttach: 4, hAttach: 30, vDesign: 120, hAttach2: 20 })); // height typed, area blank
  close(one.sf, 2.5, 1e-12, "blank row must not count");
  const three = raw(open({ ...POLE, epaAttach: 2, hAttach: 30, vDesign: 120, epaAttach2: 2, hAttach2: 22, epaAttach3: 1.5, hAttach3: 14 }));
  const e = expected({ H: 30, epaRated: 10, vRated: 120, vDesign: 120, attachments: [[2, 30], [2, 22], [1.5, 14]] });
  close(three.sf, e.sf, 1e-12, "three-attachment SF");
});

/* =====================================================================================
 * R14-5  Raw projected area is not EPA: Cf is applied exactly once, and only to raw area
 * ===================================================================================== */
test("R14-5: the same 6.5 ft2 gives different demand as EPA and as raw area x Cf", () => {
  const asEpa = open({ ...POLE, epaAttach: 6.5, hAttach: 30, vDesign: 120 });
  close(raw(asEpa).sf, 10 / 6.5, 1e-12, "6.5 ft2 EPA");
  assert.equal(shown(asEpa).title, "Pass");
  const probe = loadPage(HTML);
  assert.ok(probe.has("areaBasis") && probe.has("cfAttach"),
    "the page cannot tell raw projected area from EPA: 6.5 ft2 of raw area is accepted as 6.5 ft2 of EPA (Pass, SF 1.54) with no force coefficient applied");
  const CF = 1.6; // synthetic coefficient for the test only - not a code value
  const asRaw = open({ ...POLE, epaAttach: 6.5, hAttach: 30, vDesign: 120, areaBasis: "raw", cfAttach: CF });
  const r = raw(asRaw);
  close(r.demand[0].epa, 6.5 * CF, 1e-12, "EPA used = raw area x Cf, once");
  close(r.sf, 10 / (6.5 * CF), 1e-12, "raw 6.5 ft2 with Cf 1.6");
  assert.equal(shown(asRaw).title, "Fail");
  assert.match(shown(asRaw).warnings, /raw projected area/);
});

test("R14-5: raw area without Cf gives no decision; a Cf typed beside an EPA is never applied", () => {
  const probe = loadPage(HTML);
  assert.ok(probe.has("areaBasis") && probe.has("cfAttach"), "no area-basis control on the page");
  const noCf = open({ ...POLE, epaAttach: 6.5, hAttach: 30, vDesign: 120, areaBasis: "raw" });
  assert.equal(shown(noCf).visible, false, "raw area with a blank Cf must not produce a result");
  const staleCf = open({ ...POLE, epaAttach: 6.5, hAttach: 30, vDesign: 120, cfAttach: 1.6, areaBasis: "epa" });
  close(raw(staleCf).sf, 10 / 6.5, 1e-12, "EPA must be used as entered even if a Cf value is present");
});

/* =====================================================================================
 * R14-m1  Inputs outside the limits the page itself declares give no decision
 * ===================================================================================== */
test("R14-m1: Kzt below 1.00 is rejected instead of halving the demand", () => {
  const base = { ...POLE, epaAttach: 8, hAttach: 30, vDesign: 120 };
  close(raw(open(base)).sf, 1.25, 1e-12, "Kzt = 1.00");
  const half = shown(open({ ...base, kzt: 0.5 }));
  assert.equal(half.visible, false, "Kzt = 0.50 produced a result (SF 2.50 Pass instead of 1.25 Marginal)");
  assert.equal(shown(open({ ...base, kzt: 0 })).visible, false, "Kzt = 0 must not be silently replaced by 1");
  // a legitimate Kzt still works and still scales demand linearly
  const k = raw(open({ ...base, vDesign: 100, kzt: 1.2, epaShaft: 5 }));
  const k1 = raw(open({ ...base, vDesign: 100, kzt: 1.0, epaShaft: 5 }));
  close(k.mDemand / k1.mDemand, 1.2, 1e-12, "demand ratio for Kzt 1.2");
});

test("R14-m1: a design speed below the field's declared minimum, or a negative shaft EPA, gives no decision", () => {
  const base = { ...POLE, epaAttach: 4, hAttach: 30 };
  assert.equal(shown(open({ ...base, vDesign: 70 })).visible, false, "V = 70 mph is below the declared minimum of 85 mph");
  assert.equal(shown(open({ ...base, vDesign: 120, epaShaft: -3 })).visible, false, "negative shaft EPA was silently treated as none");
  assert.equal(shown(open({ ...base, vDesign: 85 })).visible, true);
});

test("R14-m1: a blank result says which entries are missing, and a raw area marks its blank Cf", () => {
  const list = (page) => { assert.ok(page.has("missingList"), "the page never says why there is no result"); return page.text("missingList"); };
  assert.match(list(open({ ...POLE, epaRated: "", epaAttach: 4, vDesign: 70 })), /rated EPA, design wind speed\.$/);
  const noCf = open({ ...POLE, epaAttach: 6.5, vDesign: 120, areaBasis: "raw" });
  assert.match(list(noCf), /attachment 1 Cf\.$/);
  assert.equal(noCf.el("cfAttach").classList.contains("bad"), true);
  assert.equal(list(open({ ...POLE, epaAttach: 4, vDesign: 120 })), "");
});

/* =====================================================================================
 * PDF layout: no text under a table, nothing past the footer line
 * ===================================================================================== */
test("PDF: the recommendation clears the input table and long notes move to a second page", () => {
  const page = open({ ...POLE, epaAttach: 1, vDesign: 180, exposure: "B", kzt: 1.4, hAttach: 12, areaBasis: "raw", cfAttach: 1.2,
    epaAttach2: 0.5, hAttach2: 14, areaBasis2: "raw", cfAttach2: 1.2 });
  assert.equal(shown(page).title, "Not verified");
  page.fire("pdfBtn", "click");
  const pdf = page.record.pdf;
  const rec = pdf.find((c) => c.text && /^Site wind pressure on the pole shaft exceeds/.test(c.text));
  const table = pdf.find((c) => c.table);
  assert.ok(rec.bottom + 4 <= table.startY, `recommendation ends at ${rec.bottom.toFixed(0)} pt, table starts at ${table.startY} pt`);
  const footer = pdf.find((c) => c.text && /^Wind EPA Rating Check v/.test(c.text));
  pdf.filter((c) => c.text && c !== footer).forEach((c) =>
    assert.ok(c.bottom < footer.y - 6, `"${c.text.slice(0, 40)}" ends at ${c.bottom.toFixed(0)} pt, footer is at ${footer.y} pt`));
  assert.ok(pdf.some((c) => c.text && /^DISCLAIMER/.test(c.text)));
});
