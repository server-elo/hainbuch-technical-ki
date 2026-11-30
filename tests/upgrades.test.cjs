const fs = require("fs");
const path = require("path");
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { parseDxfText, parseDxfBase64 } = require("../server/services/dxfService.cjs");
const { extractFitSolutions } = require("../server/services/fitsService.cjs");
const { expandQueryTerms, extractDiameters, parseDiaRange, retrieveShop, retrieveKb } = require("../server/services/catalogService.cjs");
const { getStatusLabel } = require("../server/prompts/systemPrompt.cjs");
const { isOriginAllowed } = require("../server/app.cjs");

describe("DXF CAD Parser", () => {
  const sampleDxf = [
    "0", "SECTION",
    "2", "ENTITIES",
    "0", "CIRCLE",
    "8", "BOHRUNG",
    "10", "0",
    "20", "0",
    "40", "24",
    "0", "CIRCLE",
    "8", "AUSSEN",
    "10", "0",
    "20", "0",
    "40", "40",
    "0", "LINE",
    "8", "KONTUR",
    "10", "0",
    "20", "0",
    "11", "120",
    "21", "0",
    "0", "MTEXT",
    "8", "MASSE",
    "1", "\\A1;%%c48 H7 / Ra 0,8 / Werkstoff 42CrMo4",
    "0", "ENDSEC",
    "0", "EOF",
  ].join("\n");

  test("extracts circles, bounding box, and clean MTEXT annotations from DXF", () => {
    const res = parseDxfText(sampleDxf);
    assert.ok(res);
    assert.strictEqual(res.entityCount, 4);
    assert.strictEqual(res.bbox.width, 160);
    assert.strictEqual(res.bbox.height, 80);
    assert.ok(res.summary.includes("Ø 80 mm"));
    assert.ok(res.summary.includes("Ø 48 mm"));
    assert.ok(res.summary.includes("Ø48 H7"));
    assert.ok(res.summary.includes("42CrMo4"));
  });

  test("decodes base64 DXF payloads cleanly", () => {
    const b64 = Buffer.from(sampleDxf, "utf8").toString("base64");
    const res = parseDxfBase64(b64);
    assert.ok(res && res.summary.includes("DXF-CAD-DATEI ANALYSIERT"));
  });
});

describe("Structured ISO 286 FitSolutions & Catalog Upgrades", () => {
  test("extractFitSolutions returns structured FitDiagram data for explicit & single fits", () => {
    const fits = extractFitSolutions("Bohrung Ø50 H7/f7 und Lagerzapfen Ø35 h6");
    assert.ok(fits.length >= 2);
    const f50 = fits.find((x) => x.designation === "Ø50 H7/f7");
    assert.ok(f50);
    assert.strictEqual(f50.fitType, "Spielpassung");
    assert.strictEqual(f50.holeGo, 50.025);
    assert.strictEqual(f50.holeGu, 50);
    assert.strictEqual(f50.psh, 0.075);
    assert.strictEqual(f50.puh, 0.025);
  });

  test("domain synonyms and numeric diameter extraction boost relevant clamping products", () => {
    const terms = expandQueryTerms("Innenspannung dünnwandige Hülse Ø 48 mm");
    assert.ok(terms.includes("mando"));
    assert.ok(terms.includes("spanntop"));
    const dias = extractDiameters("Außen-Ø 48 h6, Bohrung Ø 22 H7");
    assert.ok(dias.includes(48));
    assert.ok(dias.includes(22));
    assert.deepStrictEqual(parseDiaRange("4 - 65 mm"), [4, 65]);
    const hits = retrieveShop("Innenspannung Ø 48 mm", 5);
    assert.ok(Array.isArray(hits));
  });

  test("all status label keys exist across all 7 languages without German fallback", () => {
    const keys = ["rag", "searching", "transcribing", "drawing", "raw", "draft", "qa", "moment"];
    for (const lang of ["de", "en", "zh", "es", "fr", "it", "tr"]) {
      for (const k of keys) {
        const val = getStatusLabel(k, lang);
        assert.ok(val && val !== "Verarbeitung…", `Missing key ${k} for lang ${lang}`);
      }
    }
  });

  test("CORS origin allowlist permits production site & localhost and rejects unknown domains", () => {
    assert.strictEqual(isOriginAllowed("https://hainbuchki.web.app"), true);
    assert.strictEqual(isOriginAllowed("https://hainbuchki.firebaseapp.com"), true);
    assert.strictEqual(isOriginAllowed("http://localhost:5173"), true);
    assert.strictEqual(isOriginAllowed("https://evil-phishing-site.example"), false);
  });

  test("enriched official HAINBUCH KB retrieves 2025/2026 innovations cleanly", () => {
    const queries = ["B-teX", "MAXXOS T212", "Microspanndorn", "centroteX S4", "TOPlus premium", "TOPlus IQ", "DockLock"];
    for (const q of queries) {
      const hits = retrieveKb(q, 5);
      assert.ok(hits.length > 0, `Expected KB hit for ${q}`);
    }
  });

  test("all product catalog images exist as non-empty files in public/hero-img/", () => {
    const catalogSrc = fs.readFileSync(path.join(__dirname, "..", "src", "data", "hainbuchCatalog.ts"), "utf8");
    const matches = [...catalogSrc.matchAll(/image:\s*'(\/hero-img\/[^']+)'/g)].map((m) => m[1]);
    assert.ok(matches.length >= 25, `Expected >= 25 catalog image entries, found ${matches.length}`);
    for (const rel of new Set(matches)) {
      const filePath = path.join(__dirname, "..", "public", rel);
      assert.ok(fs.existsSync(filePath), `Missing image asset: ${rel}`);
      assert.ok(fs.statSync(filePath).size > 1000, `Image asset appears empty/corrupt: ${rel}`);
    }
  });
});
