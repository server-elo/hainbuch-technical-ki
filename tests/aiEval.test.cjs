const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

// Keep offline eval suite blazing fast (<1s) with deterministic BM25 fallback,
// while also testing the precomputed vector index math directly.
const { classifyIntent } = require("../server/services/intentRouter.cjs");
const { extractGeometry, retrieveKb, retrieveKbHybrid, retrieveShop } = require("../server/services/catalogService.cjs");
const { retrieveCatalog, retrieveCatalogHybrid, retrieveGoldStandards } = require("../server/services/goldStandardService.cjs");
const {
  computeThinWallRisk,
  computeCentrifugalClampingCheck,
  computeDeterministicRoi,
  buildDeterministicAnchor,
  extractClampingDossier,
} = require("../server/services/workholdingEngine.cjs");
const { parseStructuredOcrJson, structuredOcrToDimensions, structuredOcrToTranscript } = require("../server/services/visionService.cjs");
const { assembleSystemPrompt, MAX_SYSTEM_PROMPT_CHARS } = require("../server/services/promptAssembler.cjs");
const { postVerifyResponse } = require("../server/services/postVerifier.cjs");
const { reciprocalRankFusion, getEmbeddingStatus } = require("../server/services/embeddingService.cjs");

describe("AI Layers Offline Evaluation Suite", () => {
  test("5-way intent router classifies G-Code, smalltalk, product Q&A, clarify, followup, and engineering accurately", () => {
    assert.strictEqual(classifyIntent({ questionText: "Schreib mir ein Sinumerik G71 NC-Programm" }).intent, "gcode_guard");
    assert.strictEqual(classifyIntent({ questionText: "Hallo!" }).intent, "smalltalk");
    assert.strictEqual(classifyIntent({ questionText: "Was ist der Unterschied zwischen TOPlus und SPANNTOP?" }).intent, "product_qa");
    assert.strictEqual(classifyIntent({ questionText: "Ich will 200 Wellen drehen" }).intent, "clarify");
    assert.strictEqual(
      classifyIntent({ questionText: "Spannkraft & Fliehkraft-Reserve nachrechnen", hasPriorAnalysis: true, turnCount: 2 }).intent,
      "followup"
    );
    assert.strictEqual(
      classifyIntent({ questionText: "Flanschwelle 42CrMo4 Ø 65 h6, Bohrung Ø 40 H7, 150 Stk." }).intent,
      "engineering"
    );
    assert.strictEqual(
      classifyIntent({ questionText: "Was ist das?", hasImages: true }).intent,
      "engineering"
    );

    // Check task-tuned temperatures
    assert.strictEqual(classifyIntent({ questionText: "Hallo!" }).temperature, 0.5);
    assert.strictEqual(classifyIntent({ questionText: "Fliehkraft nachrechnen", hasPriorAnalysis: true }).temperature, 0.15);
    assert.strictEqual(classifyIntent({ questionText: "Welle Ø 50 h6" }).temperature, 0.2);
  });

  test("extractGeometry parses rectangular LxBxH blocks, SW hex profiles, wall thickness, RPM, and batch size", () => {
    const gRect = extractGeometry("Hochdruck-Verteilerblock 1.4301: 60x60x135 mm, Hauptbohrung Ø 22 H7, Losgröße 500 Stk.");
    assert.strictEqual(gRect.rects.length, 1);
    assert.strictEqual(gRect.rects[0].minSide, 60);
    assert.strictEqual(gRect.rects[0].maxSide, 60);
    assert.ok(Math.abs(gRect.rects[0].diagonalMm - 84.9) < 0.2);
    assert.ok(gRect.id.includes(22));
    assert.strictEqual(gRect.batchSize, 500);

    const gThin = extractGeometry("Titan-Hülse 3.7165 Außen-Ø 48 h6, Bohrung Ø 46 H7, Wandstärke 1,0 mm bei 4500 1/min, 250 Stück");
    assert.ok(gThin.od.includes(48));
    assert.ok(gThin.id.includes(46));
    assert.strictEqual(gThin.wallThicknessMm, 1.0);
    assert.strictEqual(gThin.rpm, 4500);
    assert.strictEqual(gThin.batchSize, 250);

    // Thread pitch M12x1.5 must NOT be misparsed as a rectangular block
    const gThread = extractGeometry("Welle Ø 30 h6 mit Gewinde M12x1,5");
    assert.strictEqual(gThread.rects.length, 0);
  });

  test("deterministic physics & ROI engines compute thin-wall risk, DIN EN 1550 speed check, and exact Euro ROI", () => {
    // Critical thin-wall titanium sleeve (s = 1.0 mm, s/D = 2.1%)
    const tw = computeThinWallRisk({ od: 48, id: 46, query: "Titan-Hülse 3.7165 dünnwandig" });
    assert.ok(tw);
    assert.strictEqual(tw.wallThicknessMm, 1);
    assert.strictEqual(tw.level, "critical");
    assert.strictEqual(tw.check.status, "warn");
    assert.ok(tw.promptLine.includes("KRITISCHES VERZUGS"));

    // RPM exceeding catalog n_max triggers warning
    const fakeCand = [{ name: "SPANNTOP nova Gr. 100", fields: { drehzahl_max: "5000", spannkraft_radial_kn: "65" } }];
    const overspeed = computeCentrifugalClampingCheck({ rpm: 6500, candidates: fakeCand, mode: "lathe" });
    assert.strictEqual(overspeed.exceeds, true);
    assert.strictEqual(overspeed.check.status, "warn");

    const safeSpeed = computeCentrifugalClampingCheck({ rpm: 3500, candidates: fakeCand, mode: "lathe" });
    assert.strictEqual(safeSpeed.exceeds, false);
    assert.strictEqual(safeSpeed.check.status, "ok");

    // Exact Euro ROI math: 33 min @ 95 €/h = 52,25 € / batch
    const roi = computeDeterministicRoi({ quantity: 150, mode: "lathe", hourlyRateEur: 95 });
    assert.strictEqual(roi.savedMin, 33);
    assert.strictEqual(roi.savedEurPerBatch, 52.25);
    assert.ok(roi.promptLine.includes("52,25 €"));
  });

  test("buildDeterministicAnchor handles rectangular milling blocks (60x60x135) with MANOK/HYDROK", () => {
    const q = "Hochdruck-Verteilerblock 1.4301: 60x60x135 mm, Bohrung Ø 22 H7, 5-Achs Fräsen, 500 Stk.";
    const cat = retrieveCatalog(q, 6);
    const anchor = buildDeterministicAnchor({ query: q, catalogHits: cat });
    assert.strictEqual(anchor.mode, "mill");
    assert.ok(anchor.block.includes("Umkreisdiagonale"));
    assert.ok(anchor.candidates.some((c) => /MANOK|HYDROK|InoFlex\s+VF/i.test(c.name)));
    assert.ok(anchor.engineeringChecks.some((c) => c.id === "roi"));
  });

  test("Stage-1 structured Vision JSON OCR parses cleanly and emits structured dimensions", () => {
    const rawJson = "```json\n" + JSON.stringify({
      workpieceType: "Lagerhülse",
      drawingNo: "ZN-4021-B",
      material: "3.7165",
      hardness: "",
      quantity: 250,
      outerDiameters: [48],
      innerDiameters: [46],
      rectangularDims: null,
      wallThicknessMm: 1.0,
      fits: ["Ø 48 h6", "Ø 46 H7"],
      threads: ["M14x1"],
      gdt: ["Rundlauf 0,005 |A"],
      roughness: ["Ra 0,4"],
      drawingErrors: ["Formtoleranz Rundheit enthält unzulässigen Bezug |A (ISO 1101)"],
      notes: "Dünnwandige Titan-Hülse",
    }) + "\n```";
    const ocr = parseStructuredOcrJson(rawJson);
    assert.ok(ocr);
    assert.strictEqual(ocr.material, "3.7165");
    assert.strictEqual(ocr.wallThicknessMm, 1.0);
    assert.deepStrictEqual(ocr.outerDiameters, [48]);
    assert.deepStrictEqual(ocr.innerDiameters, [46]);
    const dims = structuredOcrToDimensions(ocr);
    assert.ok(dims.some((d) => d.label === "Wandstärke" && d.value === "1 mm" && d.source === "OCR"));
    const transcript = structuredOcrToTranscript(ocr);
    assert.ok(transcript.includes("ISO 1101"));
  });

  test("promptAssembler respects context budget and suppresses German Gold Standards for non-German UI", () => {
    assert.strictEqual(retrieveGoldStandards("SPANNTOP Welle 42CrMo4", { uiLang: "en" }), "");
    const enPrompt = assembleSystemPrompt({
      intent: "engineering",
      uiLang: "en",
      anchorBlock: "\nANCHOR_MUST_SURVIVE",
      fitsContext: "\nFITS_MUST_SURVIVE",
      kbContext: "\n" + "X".repeat(20000),
      goldContext: "\nGERMAN_GOLD_LEAK",
    });
    assert.ok(enPrompt.length <= MAX_SYSTEM_PROMPT_CHARS + 50);
    assert.ok(enPrompt.includes("ANCHOR_MUST_SURVIVE"));
    assert.ok(enPrompt.includes("FITS_MUST_SURVIVE"));
    assert.ok(!enPrompt.includes("GERMAN_GOLD_LEAK"), "German gold standards must not be injected for English UI");
  });

  test("postVerifier catches hallucinated 100xxxxx SKUs, repairs broken images, fixes fits, and strips inline G-Code", () => {
    const dirty = [
      "### Lösung 1: TOPlus premium Gr. 65",
      "![TOPlus premium](/hero-img/non_existent_fake_999.jpg)",
      "- Echter Spannkopf Mat.-Nr. `10009530`",
      "- Erfundene Nummer Mat.-Nr. `10099999`",
      "```gcode",
      "G71 U2 R1",
      "```",
      "N10 G00 X50 Z2",
      "G96 S200 M03",
      "M30",
    ].join("\n");

    const res = postVerifyResponse(dirty, { uiLang: "de" });
    assert.ok(res.text.includes("10009530"), "Real shop SKU must be preserved");
    assert.ok(!res.text.includes("10099999"), "Hallucinated SKU must be neutralized");
    assert.strictEqual(res.stats.hallucinatedMatNrsFixed, 1);
    assert.strictEqual(res.stats.verifiedMatNrs.length, 1);
    assert.ok(res.text.includes("/hero-img/prod_toplus_premium.jpg"), `Broken image should be repaired to prod_toplus_premium.jpg, got:\n${res.text}`);
    assert.strictEqual(res.stats.brokenImagesFixed, 1);
    assert.strictEqual(res.stats.gcodeStripped, true);
    assert.ok(!/G71|G96|M30|N10 G00/i.test(res.text), "Both fenced and inline G-Code must be stripped");
  });

  test("Hybrid RRF fusion & precomputed 384d multilingual embeddings index are present and valid", () => {
    const embStatus = getEmbeddingStatus();
    assert.strictEqual(embStatus.dim, 384);
    assert.ok(embStatus.kbVectors >= 100, `Expected >= 100 precomputed KB vectors, got ${embStatus.kbVectors}`);
    assert.ok(embStatus.catalogVectors >= 200, `Expected >= 200 precomputed catalog vectors, got ${embStatus.catalogVectors}`);

    const fused = reciprocalRankFusion([5, 2, 9], [2, 7, 5]);
    assert.strictEqual(fused[0].idx, 2); // Ranked #2 in BM25 and #1 in Vector -> top fused rank

    // BM25 fallback paths work cleanly when queryVec is null
    assert.ok(retrieveKb("TOPlus premium Rundlauf", 4).length > 0);
    assert.ok(retrieveKbHybrid("TOPlus premium Rundlauf", null, 4).length > 0);
    assert.ok(retrieveCatalogHybrid("MANOK plus 5-Achs Fräsen", null, 4).length > 0);
    assert.ok(retrieveShop("60x60x135 mm MANOK Vierkant", 6).length > 0);
  });

  test("extractClampingDossier deduplicates identical catalog family SKUs and caps BOM at 5 distinct items", () => {
    const sample = [
      "## 1. HAINBUCH 1-Futter-Baukasten (MANDO Adapt)",
      "### Lösung 1: MANDO Adapt T212 RD mit Segmentspannbüchse SAD200",
      "- MANDO Adapt T212 RD (Mat.-Nr. `10000461`, `10000471`, `10000466`) für verschiedene Baugrößen.",
      "- MANDO Adapt T812 RD (Mat.-Nr. `10000462`, `10000477`, `10000478`) für Durchgangsspannung.",
      "- Segmentspannbüchse SAD200 24,00 mm rd (Mat.-Nr. `10008231`) für die Innenbohrung Ø 24 H7.",
      "Die Rüstzeit sinkt von 35 Minuten auf 2 Minuten. Pro Los sparen Sie 52,25 € bei 95 €/h.",
    ].join("\n");
    const dossier = extractClampingDossier({
      text: sample,
      questionText: "Passenden Spannkopf / Adaption & Materialnummern auflisten",
    });
    assert.ok(dossier, "Expected clamping dossier");
    assert.ok(dossier.bom.length <= 5, `BOM should cap at 5 items, got ${dossier.bom.length}`);
    const names = dossier.bom.map((b) => b.name.toLowerCase());
    assert.strictEqual(new Set(names).size, names.length, `Duplicate BOM names found: ${names.join(", ")}`);
    assert.strictEqual(
      names.filter((n) => n.includes("mando adapt t212 rd")).length,
      1,
      "Should emit only 1 MANDO Adapt T212 RD row"
    );
    assert.strictEqual(
      names.filter((n) => n.includes("mando adapt t812 rd")).length,
      1,
      "Should emit only 1 MANDO Adapt T812 RD row"
    );
    // Concrete Shop SKU (Segmentspannbüchse) should appear first before generic catalog families
    assert.strictEqual(dossier.bom[0].matNr, "10008231");
  });

  test("external threads (Außengewinde M72x1,5) and reverse raw-stock tube diameters (75 durchmesser) size to Größe 80", () => {
    // Regression #16: Vision OCR + extractGeometry must promote Außengewinde M72x1,5 -> OD 72 mm (Baugröße 80, not 65!)
    const ocr = parseStructuredOcrJson(JSON.stringify({
      workpieceType: "Verbindungsmuffe",
      material: "1.6580",
      outerDiameters: [64, 62.5],
      innerDiameters: [56, 52],
      threads: ["Außengewinde M72x1,5", "Innengewinde M58x1,5"],
    }));
    assert.ok(ocr.outerDiameters.includes(72), `Expected 72 in outerDiameters, got ${ocr.outerDiameters}`);
    assert.ok(ocr.innerDiameters.includes(58), `Expected 58 in innerDiameters, got ${ocr.innerDiameters}`);

    const m72Query = "Verbindungsmuffe Außen-Ø 64 mm, Innen-Ø 56 mm, Ø 52 mm, Außengewinde M72 × 1,5, Innengewinde M58 × 1,5";
    const g16 = extractGeometry(m72Query);
    assert.ok(g16.od.includes(72), `extractGeometry should include OD 72 from Außengewinde M72, got ${g16.od}`);
    const anchor16 = buildDeterministicAnchor({ query: m72Query, structuredOcr: ocr });
    assert.ok(anchor16.primaryDia >= 72, `primaryDia should be >= 72, got ${anchor16.primaryDia}`);
    assert.ok(
      anchor16.candidates.some((c) => /Größe\s*80|Gr\.\s*80/i.test(c.name)),
      `Expected Größe 80 chuck candidate for M72 OD, got: ${anchor16.candidates.map((c) => c.name).join(", ")}`
    );

    // Regression #17: "rohr material wird 75 durchmesser haben" -> engineering route + OD 75 + Größe 80 + no Gr. 52 vario quick
    const q17 = "rohr material wird 75 durchmesser haben";
    const route17 = classifyIntent({ questionText: q17, hasPriorAnalysis: true, turnCount: 2 });
    assert.strictEqual(route17.intent, "engineering", `Expected engineering intent for "${q17}", got ${route17.intent}`);
    const g17 = extractGeometry(q17);
    assert.ok(g17.od.includes(75), `Expected OD 75 from "${q17}", got ${g17.od}`);
    const anchor17 = buildDeterministicAnchor({ query: `${m72Query} ${q17}` });
    assert.strictEqual(anchor17.primaryDia, 75);
    assert.ok(
      anchor17.candidates.some((c) => /Größe\s*80|Gr\.\s*80/i.test(c.name)),
      `Expected Größe 80 for Ø 75 tube, got: ${anchor17.candidates.map((c) => c.name).join(", ")}`
    );
    const shopHits = retrieveShop(`${m72Query} ${q17} vario quick`, 6);
    assert.ok(
      !shopHits.some((s) => /vario\s*quick.*52/i.test(`${s.title} ${s.size || ""}`)),
      `Undersized vario quick Gr. 52 should not rank for Ø 75 OD: ${shopHits.map((s) => s.title).join(", ")}`
    );
  });
});
