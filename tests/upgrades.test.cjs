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

describe("Complete Alle-Daten Integration (244 PDFs / 12,061 Pages, 9 Collections, 17,495 ONNX Vectors)", () => {
  test("all 9 collections are loaded in RAM with real 384d multilingual ONNX vectors (17,495 total)", () => {
    const { getCounts } = require("../server/services/catalogService.cjs");
    const { getEmbeddingStatus } = require("../server/services/embeddingService.cjs");
    const counts = getCounts();
    assert.ok(counts.kb >= 123, `Expected >= 123 KB entries, got ${counts.kb}`);
    assert.ok(counts.catalog >= 246, `Expected >= 246 catalog datasheets, got ${counts.catalog}`);
    assert.ok(counts.pdfs >= 244, `Expected >= 244 PDFs, got ${counts.pdfs}`);
    assert.ok(counts.pdfPages >= 12061, `Expected >= 12,061 PDF pages, got ${counts.pdfPages}`);
    assert.ok(counts.metallTables >= 28, `Expected >= 28 Metall norm tables, got ${counts.metallTables}`);
    assert.ok(counts.cncMachines >= 47, `Expected >= 47 CNC machines, got ${counts.cncMachines}`);
    assert.ok(counts.maintenanceDocs >= 28, `Expected >= 28 maintenance/diagnostic docs, got ${counts.maintenanceDocs}`);
    assert.ok(counts.competitorDocs >= 15, `Expected >= 15 competitor/retrofit docs, got ${counts.competitorDocs}`);

    const emb = getEmbeddingStatus();
    assert.strictEqual(emb.enabled, true);
    assert.strictEqual(emb.dim, 384);
    assert.ok(/paraphrase-multilingual-MiniLM-L12-v2/i.test(emb.model), `Expected real multilingual ONNX model, got ${emb.model}`);
    assert.strictEqual(emb.kbVectors, counts.kb);
    assert.strictEqual(emb.catalogVectors, counts.catalog);
    assert.strictEqual(emb.pdfVectors, counts.pdfs);
    assert.ok(emb.pdfPageVectors >= 12061, `Expected >= 12,061 pdfPage vectors, got ${emb.pdfPageVectors}`);
    assert.strictEqual(emb.shopVectors, counts.shop);
    assert.strictEqual(emb.metallVectors, counts.metallTables);
    assert.strictEqual(emb.machineVectors, counts.cncMachines);
    assert.strictEqual(emb.maintenanceVectors, counts.maintenanceDocs);
    assert.strictEqual(emb.competitorVectors, counts.competitorDocs);
    assert.ok(emb.totalVectors >= 17495, `Expected >= 17,495 total vectors, got ${emb.totalVectors}`);
  });

  test("buildPdfRagContext retrieves machine-specific PDFs, Betriebsanleitungen & HSW manuals with official https hainbuch.com links", () => {
    const { buildPdfRagContext } = require("../server/services/catalogService.cjs");
    const emag = buildPdfRagContext("SPANNTOP nova Spannfutter für EMAG VSC 10001846", 3);
    assert.ok(emag.includes("VERIFIZIERTE HAINBUCH PDF-"), "Expected PDF RAG header");
    assert.ok(emag.includes("https://www.hainbuch.com/"), "Expected live official hainbuch.com URL");
    assert.ok(!emag.includes("](#pdf:"), "Must use official https URLs, not #pdf: anchor links");
    assert.ok(/EMAG|10001846/i.test(emag), `Expected EMAG hit, got: ${emag}`);

    const lehmann = buildPdfRagContext("pL Lehmann Rundtisch TOPlus mini Zugrohradapter 10001281", 3);
    assert.ok(/Lehmann|10001281/i.test(lehmann), `Expected pL Lehmann hit, got: ${lehmann}`);

    const t812 = buildPdfRagContext("MANDO T812 Radialspannung ohne Axialzug", 3);
    assert.ok(/T812|MANDO/i.test(t812), `Expected MANDO T812 hit, got: ${t812}`);

    const hsw = buildPdfRagContext("HSW Spannkopf Ausdrehanleitung weicher Spannkopf ausdrehen", 3);
    assert.ok(/HSW|Ausdreh|Spannkopf/i.test(hsw), `Expected HSW manual hit, got: ${hsw}`);
  });

  test("buildMachinesRagContext, buildMaintenanceRagContext, and buildCompetitorRagContext retrieve verified engineering knowledge", () => {
    const {
      buildMachinesRagContext,
      buildMaintenanceRagContext,
      buildCompetitorRagContext,
    } = require("../server/services/catalogService.cjs");

    const mach = buildMachinesRagContext("DMG MORI NLX 2500 Spindelnase Zugrohr", 2);
    assert.ok(mach.includes("CNC-MASCHINEN-"), `Expected CNC machines header, got: ${mach}`);
    assert.ok(/DMG|NLX/i.test(mach), `Expected DMG NLX match, got: ${mach}`);

    const maint = buildMaintenanceRagContext("Wartung Fettpresse 10015179 DIN EN 1550 Passungsrost", 2);
    assert.ok(maint.includes("WARTUNGS-"), `Expected maintenance header, got: ${maint}`);
    assert.ok(/10015179|DIN EN 1550|Passungsrost|Fett/i.test(maint), `Expected maintenance match, got: ${maint}`);

    const comp = buildCompetitorRagContext("Umrüstung von SCHUNK ROTA THW auf HAINBUCH Vergleich", 2);
    assert.ok(comp.includes("WETTBEWERBS-"), `Expected competitor header, got: ${comp}`);
    assert.ok(/SCHUNK|ROTA|HAINBUCH/i.test(comp), `Expected SCHUNK retrofit match, got: ${comp}`);
  });

  test("buildMetallRagContext retrieves verified DIN/ISO tables for threads, spindle noses & materials", () => {
    const { buildMetallRagContext } = require("../server/services/catalogService.cjs");
    const thread = buildMetallRagContext("Kernlochdurchmesser für Gewinde M12 DIN 13", 2);
    assert.ok(thread.includes("DIN / ISO METALL-"), "Expected Metall RAG header");
    assert.ok(/M12|10[.,]2|Gewinde/i.test(thread), `Expected M12 thread table hit, got: ${thread}`);

    const spindle = buildMetallRagContext("Spindelnase Kurzkegel KK6 A2-6 Abmessungen DIN 55026", 2);
    assert.ok(/KK|A2-6|55026|Spindel/i.test(spindle), `Expected spindle nose table hit, got: ${spindle}`);

    const steel = buildMetallRagContext("Schnittdaten Schnittgeschwindigkeit 42CrMo4 drehen", 2);
    assert.ok(/42CrMo4|Schnitt/i.test(steel), `Expected 42CrMo4 cutting data hit, got: ${steel}`);
  });

  test("postVerifier accepts verified PDF/machine/maintenance Mat.-Nr., blocks hallucinated SKUs, and resolves cross-dir & new hero photos", () => {
    const { postVerifyResponse, VERIFIED_MATNRS } = require("../server/services/postVerifier.cjs");
    assert.ok(VERIFIED_MATNRS.size >= 6000, `Expected >= 6000 verified Mat.-Nr. across Shop+Catalog+PDFs+Machines+Maint, got ${VERIFIED_MATNRS.size}`);
    for (const realMat of ["10015179", "10001846", "10001281", "10000599", "10001489"]) {
      assert.ok(VERIFIED_MATNRS.has(realMat), `Expected official Mat.-Nr. ${realMat} in VERIFIED_MATNRS`);
    }

    const res = postVerifyResponse(
      "Für EMAG VSC empfehlen wir SPANNTOP nova (Mat.-Nr. 10001846) und MANDO T812. Halluziniert: 10099999.\n![Spannturm](/hero-img/80034.jpg)\n\n## Quellen\n- https://www.hainbuch.com",
      { uiLang: "de" }
    );
    assert.ok(res.text.includes("10001846"), "Verified PDF Mat.-Nr. must be preserved");
    assert.ok(!res.text.includes("10099999"), "Hallucinated Mat.-Nr. must be neutralized");
    assert.strictEqual(res.stats.hallucinatedMatNrsFixed, 1);
    assert.ok(res.text.includes("![Spannturm](/shop-img/80034.jpg)"), "Cross-directory shop image must auto-resolve cleanly");
  });

  test("all 14 new product photos exist in both catalog/ and public/hero-img/", () => {
    const newPhotos = [
      "hero_produktkatalog.jpg",
      "prod_ausdrehringe.jpg",
      "prod_docklock_zubehoer.jpg",
      "prod_emag_spanntop.jpg",
      "prod_ersatzteile.jpg",
      "prod_lehmann_mini.jpg",
      "prod_mando_t812.jpg",
      "prod_manok_cfk.jpg",
      "prod_segmentbuechse_se.jpg",
      "prod_spannbacken.jpg",
      "prod_toplus_premium.jpg",
      "prod_torok_cfk.jpg",
      "prod_vischer_bolli.jpg",
      "prod_vorschubzangen.jpg",
    ];
    for (const f of newPhotos) {
      for (const dir of ["catalog", path.join("public", "hero-img")]) {
        const full = path.join(__dirname, "..", dir, f);
        assert.ok(fs.existsSync(full), `Missing new photo ${dir}/${f}`);
        assert.ok(fs.statSync(full).size > 5000, `Photo ${dir}/${f} appears too small/corrupt`);
      }
    }
  });

  test("postVerifier snaps mismatched existing hero photos (e.g. MANOK hero_242.jpg for centroteX S4) to canonical photo", () => {
    const { postVerifyResponse } = require("../server/services/postVerifier.cjs");
    const wrong = "#### centroteX S4\n\n![centroteX S4 (Mechanisches Schnellwechselsystem)](/hero-img/hero_242.jpg)\n\nWechsel < 2 Min.";
    const res = postVerifyResponse(wrong, { uiLang: "de" });
    assert.ok(
      res.text.includes("![centroteX S4 (Mechanisches Schnellwechselsystem)](/hero-img/prod_centrotex_s4.png)"),
      `Expected centroteX S4 image snapped to prod_centrotex_s4.png, got:\n${res.text}`
    );
    assert.strictEqual(res.stats.brokenImagesFixed, 1);
  });

  test("catalog retrieval excludes TESTit/TEST Modul measuring gear from clamping queries unless measuring is requested", () => {
    const clampingHits = retrieveCatalog("Werkstück mit nur 1,5 mm Spannlänge von außen spannen", 10);
    assert.ok(clampingHits.length > 0);
    assert.strictEqual(
      clampingHits.some((h) => /^TEST(?:it|[\s-]*Modul)/i.test(h.name)),
      false,
      `Measuring gear must not leak into clamping hits: ${clampingHits.map((h) => h.name).join(", ")}`
    );
    const measuringHits = retrieveCatalog("TESTit Spannkraftmessung dynamisch prüfen", 5);
    assert.ok(
      measuringHits.some((h) => /^TEST(?:it|[\s-]*Modul)/i.test(h.name)),
      "Explicit measuring query must still retrieve TESTit"
    );
  });
});
