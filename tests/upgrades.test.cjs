const fs = require("fs");
const path = require("path");
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");

const { parseDxfText, parseDxfBase64 } = require("../server/services/dxfService.cjs");
const { extractFitSolutions } = require("../server/services/fitsService.cjs");
const { expandQueryTerms, extractDiameters, parseDiaRange, retrieveShop, retrieveKb } = require("../server/services/catalogService.cjs");
const { getStatusLabel } = require("../server/prompts/systemPrompt.cjs");
const { isOriginAllowed, isMutationOriginAllowed } = require("../server/app.cjs");
const { buildDeterministicAnchor, parseDrawingDimensions, extractClampingDossier } = require("../server/services/workholdingEngine.cjs");
const { retrieveCatalog } = require("../server/services/goldStandardService.cjs");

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

  test("enriched official HAINBUCH KB and catalog retrieve 2025/2026 innovations & accessories cleanly with valid photos", () => {
    const { getHeroForProduct } = require("../server/services/catalogService.cjs");
    const kbQueries = ["B-teX", "MAXXOS T212", "Microspanndorn", "centroteX S4", "TOPlus premium", "TOPlus IQ", "DockLock", "Mehrfachspannplatten", "Ausdrehringe", "Vorschubzangen"];
    for (const q of kbQueries) {
      const hits = retrieveKb(q, 5);
      assert.ok(hits.length > 0, `Expected KB hit for ${q}`);
    }
    const catChecks = [
      ["B-teX 250", /B-teX/i],
      ["MAXXOS T212", /^MAXXOS T212/i],
      ["Microspanndorn", /^Microspanndorn/i],
      ["TOPlus IQ", /^TOPlus IQ/i],
      ["MANDO IQ", /^MANDO IQ/i],
      ["TOPlus AC", /^TOPlus AC/i],
      ["centroteX S4", /^centroteX S4/i],
      ["DockLock AC", /^DockLock AC/i],
      ["Pflege-Set", /Pflege/i],
      ["Spannkopf-Wechselvorrichtungen", /Wechselvorrichtung/i],
      ["Spanntürme", /Spanntürme/i],
    ];
    for (const [q, rx] of catChecks) {
      const hits = retrieveCatalog(q, 3);
      assert.ok(hits.length > 0 && rx.test(hits[0].name), `Expected top catalog hit matching ${rx} for "${q}", got "${hits[0]?.name}"`);
      const img = getHeroForProduct(hits[0].name);
      assert.ok(img, `Expected hero image for "${hits[0].name}"`);
      const exists = fs.existsSync(path.join(__dirname, "..", "catalog", img)) || fs.existsSync(path.join(__dirname, "..", "catalog", "shop", img));
      assert.ok(exists, `Image file "${img}" missing for "${hits[0].name}"`);
    }
  });

  test("all product catalog images exist as non-empty files in public/hero-img/ or catalog/shop/", () => {
    const catalogSrc = fs.readFileSync(path.join(__dirname, "..", "src", "data", "hainbuchCatalog.ts"), "utf8");
    const heroMatches = [...catalogSrc.matchAll(/image:\s*'(\/hero-img\/[^']+)'/g)].map((m) => m[1]);
    const shopMatches = [...catalogSrc.matchAll(/image:\s*'(\/shop-img\/[^']+)'/g)].map((m) => m[1]);
    assert.ok(heroMatches.length >= 25, `Expected >= 25 hero image entries, found ${heroMatches.length}`);
    for (const rel of new Set(heroMatches)) {
      const filePath = path.join(__dirname, "..", "public", rel);
      assert.ok(fs.existsSync(filePath), `Missing image asset: ${rel}`);
      assert.ok(fs.statSync(filePath).size > 1000, `Image asset appears empty/corrupt: ${rel}`);
    }
    for (const rel of new Set(shopMatches)) {
      const fileName = rel.replace(/^\/shop-img\//, "");
      const filePath = path.join(__dirname, "..", "catalog", "shop", fileName);
      assert.ok(fs.existsSync(filePath), `Missing shop image asset: ${rel}`);
      assert.ok(fs.statSync(filePath).size > 1000, `Shop image asset appears empty/corrupt: ${rel}`);
    }
  });
});

describe("Workholding Engine & Origin Mutation Security", () => {
  test("buildDeterministicAnchor matches diameter to right chuck size and distinguishes mill vs lathe", () => {
    const catLathe = retrieveCatalog("TOPlus SPANNTOP Ø 52 mm drehen", 8);
    const latheAnchor = buildDeterministicAnchor({
      query: "Welle aus 42CrMo4 Ø 52 h6 drehen",
      machine: { name: "DMG NLX 2500", type: "lathe", spindle: "A2-6" },
      catalogHits: catLathe,
    });
    assert.strictEqual(latheAnchor.mode, "lathe");
    assert.strictEqual(latheAnchor.primaryDia, 52);
    assert.ok(latheAnchor.block.includes("DETERMINISTISCHER BAUGRÖSSEN"));
    assert.ok(latheAnchor.candidates.length > 0);

    const catMill = retrieveCatalog("MANOK HYDROK 5-Achs Fräsen Lagerbock", 8);
    const millAnchor = buildDeterministicAnchor({
      query: "Lagerbock 5-Achs Fräsen",
      machine: { name: "DMU 50", type: "mill", spindle: "T-Nuten 14 mm" },
      catalogHits: catMill,
    });
    assert.strictEqual(millAnchor.mode, "mill");
  });

  test("parseDrawingDimensions and extractClampingDossier structure verified data accurately", () => {
    const dims = parseDrawingDimensions({
      visionTranscript: "Welle Ø 65 h6, Bohrung Ø 40 H7, M12x1,5, Ra 0,8, Werkstoff 42CrMo4, Losgröße 150 Stk.",
      dxfParsedList: [{ bbox: { width: 140, height: 65 }, circles: [{ diameterMm: 40, count: 2 }], texts: [] }],
      questionText: "",
    });
    assert.ok(dims.some((d) => d.source === "DXF" && d.label === "Hüllmaß"));
    assert.ok(dims.some((d) => d.label === "Passung" && d.value.includes("65 h6")));
    assert.ok(dims.some((d) => d.label === "Werkstoff" && d.value === "42CrMo4"));

    const sampleAnswer = [
      "## 1. Bauteil-Check",
      "Flanschwelle 42CrMo4, Ø 65 h6, Ø 40 H7, 150 Stück.",
      "## 2. Drei HAINBUCH-Lösungen",
      "### Lösung 1: TOPlus mini Axzug Größe 65",
      "- TOPlus mini Axzug Gr. 65 mit Spannkopf SE 65 (Mat-Nr: `10014283`)",
      "## 3. OP 10 (Hauptspannung)",
      "Spannkraft F_sp = 42 kN, Betriebsdruck 18 bar.",
      "## 4. Rüstzeit- & Euro-Ersparnis-Rechnung (ROI)",
      "Sie sparen 38 min pro Los = 60,17 €.",
    ].join("\n");

    const cat = retrieveCatalog("TOPlus mini Größe 65", 4);
    const dossier = extractClampingDossier({
      text: sampleAnswer,
      questionText: "150 Stück 42CrMo4 Ø 65 h6",
      machine: { name: "DMG CTX", spindle: "A2-6" },
      catalogHits: cat,
      shopHits: [],
      anchorCandidates: cat,
    });
    assert.ok(dossier);
    assert.ok(/TOPlus/i.test(dossier.clamping.system));
    assert.strictEqual(dossier.material, "42CrMo4");
    assert.strictEqual(dossier.quantity, 150);
    assert.strictEqual(dossier.clamping.spindle, "A2-6");
    assert.ok(dossier.bom.length >= 1);
    assert.ok(dossier.bom[0].shopUrl.includes("shop.hainbuch.com"));
  });

  test("isMutationOriginAllowed blocks unknown origins and unreferenced public Cloudflare mutations", () => {
    assert.strictEqual(isMutationOriginAllowed({ headers: { origin: "https://hainbuchki.web.app" } }), true);
    assert.strictEqual(isMutationOriginAllowed({ headers: { origin: "https://evil.example" } }), false);
    assert.strictEqual(isMutationOriginAllowed({ headers: { "cf-ray": "abc123" } }), false);
    assert.strictEqual(
      isMutationOriginAllowed({ headers: { "cf-ray": "abc123", referer: "https://hainbuchki.web.app/" } }),
      true
    );
    assert.strictEqual(isMutationOriginAllowed({ headers: {} }), true);
  });

  test("OD vs ID diameter separation prevents bore diameter from boosting outer collets", () => {
    const { extractDiametersByRole } = require("../server/services/catalogService.cjs");
    const roles = extractDiametersByRole("Flanschwelle Außen-Ø 65 h6 und Innenbohrung Ø 40 H7");
    assert.ok(roles.od.includes(65));
    assert.ok(roles.id.includes(40));
    assert.ok(!roles.od.includes(40));
    const hits = retrieveShop("Flanschwelle Außen-Ø 65 h6 und Innenbohrung Ø 40 H7", 10);
    const top40OuterCollets = hits.slice(0, 3).filter((h) => /spannkopf/i.test(h.title) && String(h.clampDiaMm) === "40");
    assert.strictEqual(top40OuterCollets.length, 0, "Ø 40 outer collets must not dominate top results for an Ø 40 H7 inner bore");
  });

  test("Solution-1 runout is not polluted by conventional 3-jaw chuck comparison later in response", () => {
    const textWithComparison = [
      "## 1. Check",
      "Flanschwelle 42CrMo4 Ø 65 h6, 150 Stück.",
      "## 2. Lösungen",
      "### Lösung 1: TOPlus premium Gr. 65",
      "- 1× TOPlus premium Gr. 65 (Axzug)",
      "- Rüstzeit Spannkopfwechsel: unter 2 Minuten",
      "Höchste Präzision mit Rundlauf ≤ 5 µm und Sechseck-Spannkopf SE 65 glatt.",
      "### Lösung 2: SPANNTOP nova Gr. 65",
      "Runder Spannkopf für hohe Dämpfung.",
      "## 4. ROI",
      "**Ersparnis-Kalkulation (Basis: 150 Stück, Maschinenstundensatz 95 €/h):**",
      "Ein konventionelles 3-Backenfutter hat nur Rundlauf 0,030 mm und kostet 40 min Rüstzeit. Durch den extrem schnellen Spannkopfwechsel im 1-Futter-Baukasten ergibt sich für Ihr Serienlos von 150 Stück eine direkte Einsparung von ca. 220 € pro Los plus deutlich weniger Ausschuss und kürzere Nebenzeiten im Schichtbetrieb.",
    ].join("\n");
    const dossier = extractClampingDossier({ text: textWithComparison, questionText: "Ø 65 h6 42CrMo4", catalogHits: [], shopHits: [], anchorCandidates: [] });
    assert.ok(dossier);
    assert.strictEqual(dossier.clamping.size, "Gr. 65");
    assert.ok(dossier.clamping.runout && /5\s*µm|0,005/i.test(dossier.clamping.runout), `Unexpected runout: ${dossier.clamping.runout}`);
    assert.ok(!dossier.clamping.colletOrJaw.endsWith("."), `Trailing punctuation in colletOrJaw: ${dossier.clamping.colletOrJaw}`);
    assert.ok(dossier.bom.some((b) => b.name === "TOPlus premium Gr. 65"), `Expected clean BOM name without 1× prefix, got: ${JSON.stringify(dossier.bom)}`);
    assert.ok(!dossier.bom.some((b) => /Rüstzeit/i.test(b.name)), `Setup-time bullet leaked into BOM: ${JSON.stringify(dossier.bom)}`);
    assert.ok(dossier.roiSummary && dossier.roiSummary.includes("220 €") && !dossier.roiSummary.endsWith(":"), `ROI summary should pick real savings not €/h header: ${dossier.roiSummary}`);
  });
});
