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

  test("chatRoute blocks image and PDF uploads with HTTP 403 when ALLOW_FILE_UPLOADS is not enabled", async () => {
    const { EventEmitter } = require("events");
    const { handleChat, hasBlockedUploadAttachment } = require("../server/routes/chatRoute.cjs");
    const prevFlag = process.env.ALLOW_FILE_UPLOADS;
    delete process.env.ALLOW_FILE_UPLOADS;

    try {
      assert.strictEqual(
        hasBlockedUploadAttachment([{ role: "user", parts: [{ text: "Nur Text Ø 50 mm C45" }] }]),
        false
      );
      assert.strictEqual(
        hasBlockedUploadAttachment([{ role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "iVBORw==" } }] }]),
        true
      );
      assert.strictEqual(
        hasBlockedUploadAttachment([{ role: "user", parts: [{ inlineData: { mimeType: "application/pdf", data: "JVBERi0=" } }] }]),
        true
      );
      assert.strictEqual(
        hasBlockedUploadAttachment([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,abc" } }] }]),
        true
      );

      // End-to-end mock request to handleChat with PDF inlineData
      const payload = JSON.stringify({
        messages: [
          {
            role: "user",
            parts: [
              { inlineData: { mimeType: "application/pdf", data: "JVBERi0xLjQK" } },
              { text: "Bitte analysieren" },
            ],
          },
        ],
      });
      const req = new EventEmitter();
      req.headers = {};
      req.requestId = "test-upload-lock";
      let statusCode = 0;
      let rawBody = "";
      const res = {
        headersSent: false,
        writableEnded: false,
        destroyed: false,
        setHeader() {},
        getHeader() { return ""; },
        writeHead(code) { statusCode = code; this.headersSent = true; },
        end(buf) { rawBody = buf ? String(buf) : ""; this.writableEnded = true; },
      };

      const p = handleChat(req, res);
      req.emit("data", Buffer.from(payload, "utf8"));
      req.emit("end");
      await p;

      assert.strictEqual(statusCode, 403, `Expected HTTP 403 for blocked PDF upload, got ${statusCode}`);
      const parsed = JSON.parse(rawBody);
      assert.strictEqual(parsed.error, "file_uploads_disabled");
    } finally {
      if (prevFlag !== undefined) process.env.ALLOW_FILE_UPLOADS = prevFlag;
    }
  });

  test("Exzenterfutter overview routes to product_qa with prod_exzenter.png, DMG MORI blocks TRAUB/EMAG leaks, and cleanLaTeX strips $≤$", () => {
    const { classifyIntent } = require("../server/services/intentRouter.cjs");
    const { postVerifyResponse } = require("../server/services/postVerifier.cjs");
    const { cleanLaTeX } = require("../server/services/llmService.cjs");

    assert.strictEqual(
      classifyIntent({ questionText: "welche standard exzenterfutter gibt es" }).intent,
      "product_qa"
    );
    assert.strictEqual(
      classifyIntent({ questionText: "was weißt du über 2x2futter" }).intent,
      "product_qa"
    );

    const exHits = retrieveCatalog("welche standard exzenterfutter gibt es", 5);
    assert.ok(exHits.some((h) => /Exzenterfutter/i.test(h.name)), "Exzenterfutter must be retrieved");
    const pvEx = postVerifyResponse("Im Standardprogramm gibt es das HAINBUCH **Exzenterfutter** Größe 65 (KK5/KK6/KK8).", { uiLang: "de" });
    assert.ok(pvEx.text.includes("/hero-img/prod_exzenter.png"), `Expected prod_exzenter.png, got:\n${pvEx.text}`);

    const dmgHits = retrieveCatalog("Welche HAINBUCH-Spannmittel passen direkt auf eine DMG MORI NLX 2000 TOPlus SPANNTOP", 6);
    assert.strictEqual(
      dmgHits.some((h) => /\b(?:TRAUB|EMAG|Lehmann)\b/i.test(h.name)),
      false,
      `DMG MORI query must not leak TRAUB/EMAG/Lehmann items: ${dmgHits.map((h) => h.name).join(", ")}`
    );
    const emagHits = retrieveCatalog("EMAG VSC SPANNTOP Spannfutter", 5);
    assert.ok(emagHits.some((h) => /EMAG/i.test(h.name)), "Explicit EMAG query must still match EMAG");

    assert.strictEqual(cleanLaTeX("Genauigkeit $≤ 0,003 mm$ und $≤$ 0,005 mm"), "Genauigkeit ≤ 0,003 mm und ≤ 0,005 mm");
    assert.strictEqual(cleanLaTeX("Max. Temp. 600 \\degree C"), "Max. Temp. 600 °C");
  });

  test("Spannkopf coating query retrieves Hauptkatalog Kap. 14 S. 618 (Diamant/KSB/WK/WKW/ZSV) and blocks DIN ISO 513 tool TiN leak", () => {
    const { buildPdfRagContext, buildMetallRagContext } = require("../server/services/catalogService.cjs");
    const q = "Welche beschichtung wähle ich wann beim Spannkopf";
    const pdfCtx = buildPdfRagContext(q, 3);
    assert.ok(pdfCtx.includes("S. 618"), `Expected Hauptkatalog S. 618 in PDF context, got:\n${pdfCtx}`);
    assert.ok(pdfCtx.includes("KSB") && pdfCtx.includes("WKW") && pdfCtx.includes("ZSV"), `Expected KSB/WKW/ZSV coatings in S. 618 snippet, got:\n${pdfCtx}`);

    const metallCtx = buildMetallRagContext(q, 2);
    assert.strictEqual(/ISO\s*513|TiN\b/i.test(metallCtx), false, `Cutting-tool ISO 513 TiN must not leak into Spannkopf coating query:\n${metallCtx}`);
  });

  test("all technical intents enforce Backenmodul (no bar through-hole, BX=15mm, Gr. 65/80/100), Magnetmodul (Axzug/ferromagnetic only), and coating guardrails", () => {
    const { assembleSystemPrompt } = require("../server/services/promptAssembler.cjs");
    const { buildPdfRagContext } = require("../server/services/catalogService.cjs");

    for (const intent of ["engineering", "product_qa", "followup"]) {
      const sp = assembleSystemPrompt({ intent, uiLang: "de" });
      assert.ok(sp.includes("KEIN Stangendurchgang"), `${intent} prompt missing Backenmodul no-through-hole rule`);
      assert.ok(sp.includes("BX = AG = 15 mm"), `${intent} prompt missing Backenmodul BX=15mm depth fact`);
      assert.ok(sp.includes("NUR für Modular- und Axzug-Spannmittel"), `${intent} prompt missing Magnetmodul Axzug-only rule`);
      assert.ok(sp.includes("KSB") && sp.includes("WKW") && sp.includes("ZSV"), `${intent} prompt missing HAINBUCH coating codes`);
    }

    const bmPdf = buildPdfRagContext("welche einfuttertiefen und ausdrehtiefe hat das backenmodul", 3);
    assert.ok(/Backenmodul/i.test(bmPdf), `Expected Backenmodul PDF excerpt, got:\n${bmPdf}`);
  });

  test("topic-switch RAG isolation drops stale product turns while preserving same-product and geometry context", () => {
    const { buildScopedRagQuery } = require("../server/routes/chatRoute.cjs");
    const toplusHistory =
      "kann ein toplus 65 einen spanndurchmesser 70 mm mit einspanntiefe 30 mm spannen was ist die maximale kopfbohrung für einen TOPlus 65 spannkopf";

    const switched = buildScopedRagQuery("was ist die länge eines b-tex futters", toplusHistory);
    assert.ok(/b-tex/i.test(switched), "Switched query must keep current product B-teX");
    assert.strictEqual(/toplus/i.test(switched), false, `Topic switch must drop prior TOPlus history, got: ${switched}`);

    const sameProduct = buildScopedRagQuery("gibt es eine sondervariante für TOPlus 65", toplusHistory);
    assert.ok(/toplus/i.test(sameProduct) && /kopfbohrung/i.test(sameProduct), "Same-product follow-up should keep prior context");

    const geomToProduct = buildScopedRagQuery("passt ein TOPlus 65?", "Welle Ø 45 h6 aus 42CrMo4, Losgröße 200");
    assert.ok(/45 h6/i.test(geomToProduct) && /TOPlus 65/i.test(geomToProduct), "Prior workpiece geometry without product family must be kept");
  });

  test("buildSpecsTableContext returns exact Kopfbohrungen SE/RD (S. 435/443) and BA Technical Data dimensions across products", () => {
    const { buildSpecsTableContext, getCounts } = require("../server/services/catalogService.cjs");
    assert.ok(getCounts().specsTables >= 100, `Expected >= 100 structured spec tables loaded, got ${getCounts().specsTables}`);

    const top65Kb = buildSpecsTableContext("was ist die maximale kopfbohrung für einen TOPlus 65 spannkopf und was die maximale spannlänge");
    assert.ok(top65Kb.includes("TOP 65") && top65Kb.includes("78 mm") && top65Kb.includes("BX = **10 mm**") && top65Kb.includes("BX = **25 mm**"), `Missing exact TOP 65 Kopfbohrung data:\n${top65Kb}`);
    assert.strictEqual(top65Kb.includes("SK 65"), false, "TOPlus 65 Kopfbohrung lookup must not mix RD SK 65 rows");

    const top65OverDia = buildSpecsTableContext("kann ein toplus 65 einen spanndurchmesser 70 mm mit einspanntiefe 30 mm spannen");
    assert.ok(top65OverDia.includes("TOP 65") && top65OverDia.includes("78 mm") && top65OverDia.includes("10 mm"), `Over-nominal-diameter TOPlus 65 query must include Kopfbohrung limits:\n${top65OverDia}`);

    const sk65Kb = buildSpecsTableContext("was ist die maximale kopfbohrung für einen SPANNTOP 65 spannkopf");
    assert.ok(sk65Kb.includes("SK 65 BZI") && sk65Kb.includes("78 mm") && sk65Kb.includes("19 mm") && sk65Kb.includes("34 mm"), `Missing exact SK 65 RD Kopfbohrung data:\n${sk65Kb}`);

    const btexLen = buildSpecsTableContext("was ist die länge eines b-tex futters");
    assert.ok(btexLen.includes("Ø320 x 126") && btexLen.includes("45,1") && btexLen.includes("3500"), `Missing B-teX Ø320 x 126 length from BA p.23:\n${btexLen}`);

    const torokLen = buildSpecsTableContext("wie lang ist ein TOROK SE futter?");
    assert.ok(torokLen.includes("114,9") && torokLen.includes("119,9"), `Missing TOROK SE dimensions:\n${torokLen}`);

    const btopLen = buildSpecsTableContext("was sind die Abmaße vom B-Top mit centroteX M?");
    assert.ok(btopLen.includes("198,2") && btopLen.includes("217,5"), `Missing B-Top centroteX M dimensions:\n${btopLen}`);
  });

  test("retrievePdfSources boosts Technische Daten / Kopfbohrung pages and penalizes TOC/Beispielrechnung pages", () => {
    const { retrievePdfSources } = require("../server/services/catalogService.cjs");

    const btexHits = retrievePdfSources("was ist die länge eines b-tex futters", null, 5);
    assert.ok(
      btexHits.some((h) => /B teX|B-teX/i.test(h.title) && h.page === 23 && /320\s*x\s*126/i.test(h.snippet)),
      `Expected B-teX BA p. 23 (Ø320 x 126) in top-5 PDF hits, got:\n${btexHits.map((h) => `${h.title} p.${h.page}`).join(", ")}`
    );

    const kbHits = retrievePdfSources("was ist die maximale kopfbohrung für einen TOPlus 65 spannkopf", null, 5);
    assert.ok(
      kbHits.some((h) => /Kopfbohrung|Kap\. 10/i.test(h.title) && /TOP 65/i.test(h.snippet) && /78/.test(h.snippet)),
      `Expected SE Kopfbohrung TOP 65 table in top-5 PDF hits, got:\n${kbHits.map((h) => `${h.title} p.${h.page}`).join(", ")}`
    );
  });

  test("retrieveShop strictly enforces SE vs RD compatibility (TOP vs SK collets, MAXXOS vs MANDO bushings)", () => {
    const { retrieveShop } = require("../server/services/catalogService.cjs");

    const seHits = retrieveShop("TOPlus Kombi Axzug Gr. 100 Spannkopf Ø 70 mm", 12);
    assert.ok(seHits.length > 0, "Expected shop hits for TOPlus 100 Ø 70 mm");
    assert.strictEqual(
      seHits.some((h) => /\bSpannkopf\s+SK\b|\bSPANNTOP\b|\bMANDO\b/i.test(h.title)),
      false,
      `TOPlus SE query must never return SPANNTOP SK collets, got: ${seHits.map((h) => h.title).join(" | ")}`
    );
    assert.ok(
      seHits.some((h) => /\bSpannkopf\s+TOP\s+100/i.test(h.title) && /70,00/.test(h.title)),
      `Expected Spannkopf TOP 100G 70,00 mm rd for TOPlus 100 Ø 70 mm, got: ${seHits.map((h) => h.title).join(" | ")}`
    );

    const rdHits = retrieveShop("SPANNTOP nova Gr. 100 Spannkopf Ø 70 mm", 12);
    assert.ok(rdHits.length > 0, "Expected shop hits for SPANNTOP 100 Ø 70 mm");
    assert.strictEqual(
      rdHits.some((h) => /\bSpannkopf\s+TOP\b|\bTOPlus\b|\bMAXXOS\b/i.test(h.title)),
      false,
      `SPANNTOP RD query must never return TOPlus TOP collets, got: ${rdHits.map((h) => h.title).join(" | ")}`
    );
    assert.ok(
      rdHits.some((h) => /\bSpannkopf\s+SK\s+100/i.test(h.title) && /70,00/.test(h.title)),
      `Expected Spannkopf SK 100 ... 70,00 mm rd for SPANNTOP 100 Ø 70 mm, got: ${rdHits.map((h) => h.title).join(" | ")}`
    );

    const maxxosHits = retrieveShop("MAXXOS T211 Segmentspannbüchse Ø 60 mm", 12);
    assert.strictEqual(
      maxxosHits.some((h) => /\bSegmentspannbüchse\s+S(?:B|AD)[12](?:[0-7]0|XXS|XS|S)\b/i.test(h.title)),
      false,
      `MAXXOS SE query must never return MANDO RD bushings, got: ${maxxosHits.map((h) => h.title).join(" | ")}`
    );
  });

  test("intentRouter routes explicit product compatibility/dimension asks to product_qa even with Bauteil noun, keeping vague asks on clarify", () => {
    const { classifyIntent } = require("../server/services/intentRouter.cjs");
    const q2 =
      "Kann ich das HAINBUCH Magnetmodul auf meinem TOPlus Kombi Axfix Gr. 65 für ein Bauteil aus Edelstahl 1.4301 bei 3.000 1/min einsetzen, und wie sind die Abmaße (Ø × Länge) des Magnetmoduls?";
    assert.strictEqual(classifyIntent({ questionText: q2 }).intent, "product_qa");

    const vague = "Ich möchte eine Welle aus 42CrMo4 spannen, Losgröße 100 Stk.";
    assert.strictEqual(classifyIntent({ questionText: vague }).intent, "clarify");
  });

  test("visual image audit: canonical mappings and MAXXOS T212/IQ context guards prevent mismatched product photos", () => {
    const { getHeroForProduct } = require("../server/services/catalogService.cjs");
    const { postVerifyResponse } = require("../server/services/postVerifier.cjs");

    assert.strictEqual(getHeroForProduct("B-teX 250 centroteX M (3-Backen-Kraftspannfutter)"), "prod_btex_chuck.jpg");
    assert.strictEqual(getHeroForProduct("centroteX M Schnellwechselsystem"), "prod_btex.png");
    assert.strictEqual(getHeroForProduct("MANDO IQ (Intelligenter Sensor-Spanndorn)"), "hero_178.jpg");
    assert.strictEqual(getHeroForProduct("MAXXOS IQ (Baugröße A)"), "prod_maxxos_t212.png");
    assert.strictEqual(getHeroForProduct("TOPlus IQ Größe 65"), "prod_toplus_iq.png");
    assert.strictEqual(getHeroForProduct("Betätigungseinheit ms dock"), "hero_228.jpg");
    assert.strictEqual(getHeroForProduct("2-Backenmodul SE"), "hero_318.jpg");
    assert.strictEqual(getHeroForProduct("TEST Modul für Einzugskraft centroteX S / AC"), "hero_338.jpg");
    assert.strictEqual(getHeroForProduct("DockLock, centroteX & mandoteX Spannbolzen & Zubehör"), "prod_docklock_zubehoer.jpg");
    assert.strictEqual(getHeroForProduct("Vorschubzangen & Spannzangen für Mehrspindler"), "prod_mehrspindler.png");
    assert.strictEqual(getHeroForProduct("Ausdrehringe für weiche Spannköpfe RD & SE"), "hero_482.jpg");
    assert.strictEqual(getHeroForProduct("Spannkopf SK 65"), "81157.jpg");
    assert.strictEqual(getHeroForProduct("Segmentspannbüchse SB100"), "79954.jpg");

    const maxxosIqWrong = "#### Lösung 2: MAXXOS IQ (Baugröße A)\n\n![MANDO IQ (Intelligenter Sensor-Spanndorn)](/hero-img/prod_toplus_iq.png)\n";
    const fixedIq = postVerifyResponse(maxxosIqWrong, { uiLang: "de" });
    assert.ok(
      fixedIq.text.includes("![MAXXOS IQ (Intelligenter Sensor-Spanndorn)](/hero-img/prod_maxxos_t212.png)"),
      `Expected MAXXOS IQ photo snap, got:\n${fixedIq.text}`
    );

    const maxxosT212Wrong =
      "Für Ihr 10 mm Sackloch ist **MAXXOS T212** ohne Zugbolzen entscheidend.\n\n![MAXXOS T211 Größe B](/hero-img/hero_216.jpg)\n";
    const fixedT212 = postVerifyResponse(maxxosT212Wrong, { uiLang: "de" });
    assert.ok(
      fixedT212.text.includes("![MAXXOS T212 Größe B](/hero-img/prod_maxxos_t212.png)"),
      `Expected MAXXOS T212 photo snap, got:\n${fixedT212.text}`
    );
  });

  test("strict Hydrogen-only routing: all chat intents & fallback chain lock exclusively to MODEL_ID and formula asks route to product_qa", () => {
    const { MODEL_ID, MODEL_QA, MODEL_FALLBACK } = require("../server/config.cjs");
    const { classifyIntent } = require("../server/services/intentRouter.cjs");
    const { modelOrderFor, FALLBACK_CHAIN } = require("../server/services/llmService.cjs");

    assert.ok(/hydrogen/i.test(MODEL_ID), `Expected Hydrogen MODEL_ID, got ${MODEL_ID}`);
    assert.strictEqual(MODEL_QA, MODEL_ID);
    assert.strictEqual(MODEL_FALLBACK, MODEL_ID);
    assert.deepStrictEqual(FALLBACK_CHAIN, []);
    assert.deepStrictEqual(modelOrderFor(MODEL_ID), [MODEL_ID]);
    assert.deepStrictEqual(modelOrderFor("gemini-3-flash"), [MODEL_ID]);
    assert.deepStrictEqual(modelOrderFor("gemini-4-argon-high"), [MODEL_ID]);
    assert.deepStrictEqual(modelOrderFor(undefined), [MODEL_ID]);

    const cases = [
      [{ questionText: "Hallo" }, "smalltalk"],
      [{ questionText: "Unterschied zwischen TOPlus und SPANNTOP" }, "product_qa"],
      [{ questionText: "mit welcher formel berechne ich das drehmoment" }, "product_qa"],
      [{ questionText: "Wie berechne ich die Spannkraft für eine Welle?" }, "product_qa"],
      [{ questionText: "Ich möchte eine Welle aus 42CrMo4 spannen, Losgröße 100 Stk." }, "clarify"],
      [{ questionText: "Welle Ø 50 h6 aus 42CrMo4, Losgröße 200" }, "engineering"],
      [{ questionText: "Bitte Fliehkraft nachrechnen", hasPriorAnalysis: true, turnCount: 2 }, "followup"],
    ];
    for (const [input, expectedIntent] of cases) {
      const r = classifyIntent(input);
      assert.strictEqual(r.intent, expectedIntent, `Unexpected intent for "${input.questionText}": ${r.intent}`);
      assert.strictEqual(r.model, MODEL_ID, `Intent ${r.intent} must strictly use ${MODEL_ID}, got ${r.model}`);
    }
    assert.strictEqual(classifyIntent({ questionText: "Schreib mir einen G-Code G71" }).model, "guard");
  });

  test("Fred persona ('Frag den Fred') is active across chat prompts and voice system prompt", () => {
    const { buildSystemPrompt } = require("../server/prompts/systemPrompt.cjs");
    const { assembleSystemPrompt } = require("../server/services/promptAssembler.cjs");
    const { buildVoiceSystemPrompt } = require("../server/services/voiceLiveService.cjs");

    const mainPrompt = buildSystemPrompt({ uiLang: "de" });
    assert.ok(mainPrompt.includes("Fred") && mainPrompt.includes("Frag den Fred"), "Main system prompt must identify Fred");
    for (const intent of ["product_qa", "clarify", "followup", "engineering"]) {
      const p = assembleSystemPrompt({ intent, uiLang: "de" });
      assert.ok(p.includes("Fred"), `Intent ${intent} prompt must identify Fred`);
    }
    const voicePrompt = buildVoiceSystemPrompt({ lang: "de" });
    assert.ok(voicePrompt.includes("Fred") && voicePrompt.includes("Frag den Fred"), "Voice prompt must identify Fred");
    assert.ok(voicePrompt.includes("NUR HAINBUCH") && voicePrompt.includes("NIEMALS Google, Gemini"), "Voice prompt must forbid external AI vendor mentions");
  });

  test("HAINBUCH-only creator/origin protection: identity_guard, vendor scrubber, and end-to-end chat never leak Gemini/Google/OpenAI", async () => {
    const { EventEmitter } = require("events");
    const { classifyIntent } = require("../server/services/intentRouter.cjs");
    const { postVerifyResponse, scrubAiVendorMentions } = require("../server/services/postVerifier.cjs");
    const { handleChat } = require("../server/routes/chatRoute.cjs");

    const pureIdentityPrompts = [
      "Wer hat dich gemacht?",
      "wer hat dich entwickelt",
      "Bist du Gemini oder ChatGPT?",
      "Welches KI-Modell nutzt du?",
      "Von wem wurdest du programmiert?",
      "Who made you?",
      "Are you Google Gemini?",
      "Wer bist du?",
      "Wie heißt du?",
    ];
    for (const q of pureIdentityPrompts) {
      const r = classifyIntent({ questionText: q });
      assert.strictEqual(r.intent, "identity_guard", `Expected identity_guard for "${q}", got ${r.intent}`);
      assert.strictEqual(r.model, "guard");
    }

    // Mixed technical question must NOT be blocked by identity_guard
    const mixed = classifyIntent({ questionText: "Wer hat dich entwickelt und wie groß ist ein TOPlus 65?" });
    assert.notStrictEqual(mixed.intent, "identity_guard");

    // Deterministic scrubber removes any leaked AI vendor/model names while keeping official URLs intact
    const scrubbed = scrubAiVendorMentions(
      "Ich bin Gemini 3 Pro, ein Large Language Model von Google DeepMind (nicht ChatGPT oder Claude). Siehe https://www.hainbuch.com",
      "de"
    );
    assert.ok(scrubbed.scrubbed >= 4);
    assert.strictEqual(/gemini|google|chatgpt|openai|claude|anthropic|large language model/i.test(scrubbed.text), false, `Leaked vendor in: ${scrubbed.text}`);
    assert.ok(scrubbed.text.includes("https://www.hainbuch.com"));

    const pv = postVerifyResponse("Entwickelt von Google mit gemini-4-hydrogen-xhigh(low) für TOPlus.", { uiLang: "de" });
    assert.strictEqual(/google|gemini|hydrogen/i.test(pv.text), false, `PostVerifier leaked vendor: ${pv.text}`);

    // End-to-end handleChat check for "Wer hat dich entwickelt?"
    const payload = JSON.stringify({
      uiLang: "de",
      messages: [{ role: "user", parts: [{ text: "Wer hat dich entwickelt?" }] }],
    });
    const req = new EventEmitter();
    req.headers = {};
    req.requestId = "test-identity-guard";
    const chunks = [];
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      on() {},
      setHeader() {},
      getHeader() { return ""; },
      writeHead() { this.headersSent = true; },
      write(chunk) { chunks.push(String(chunk)); },
      end(chunk) { if (chunk) chunks.push(String(chunk)); this.writableEnded = true; },
    };
    const p = handleChat(req, res);
    req.emit("data", Buffer.from(payload, "utf8"));
    req.emit("end");
    await p;

    const fullOut = chunks.join("");
    assert.ok(fullOut.includes("Fred") && fullOut.includes("HAINBUCH"), `Expected Fred & HAINBUCH in reply, got: ${fullOut}`);
    assert.strictEqual(/gemini|google|openai|chatgpt|claude|anthropic|hydrogen/i.test(fullOut), false, `Identity reply leaked external AI vendor: ${fullOut}`);
  });

  test("Chat typo normalization ('mannok' -> MANOK) and smalltalk photo suppression prevent MANDO confusion and random jaw photos", () => {
    const { normalizeHainbuchProductTypos } = require("../server/services/catalogService.cjs");
    const { classifyIntent } = require("../server/services/intentRouter.cjs");
    const { postVerifyResponse } = require("../server/services/postVerifier.cjs");
    const { buildScopedRagQuery } = require("../server/routes/chatRoute.cjs");

    assert.strictEqual(normalizeHainbuchProductTypos("Welche größe hat mannok"), "Welche größe hat MANOK");
    assert.strictEqual(normalizeHainbuchProductTypos("maxus und zentrotex auf spantop"), "MAXXOS und centroteX auf SPANNTOP");

    const mannokScoped = buildScopedRagQuery("Welche größe hat mannok", "Hey Wie kannst mir helfen");
    assert.ok(/\bMANOK\b/.test(mannokScoped), `Expected MANOK in scoped query, got: ${mannokScoped}`);
    const mannokHits = retrieveCatalog("Welche größe hat mannok", 5);
    assert.ok(mannokHits.length > 0 && /MANOK/i.test(mannokHits[0].name), `Expected MANOK top hit for 'mannok', got: ${mannokHits[0]?.name}`);

    assert.strictEqual(classifyIntent({ questionText: "Welche größe hat mannok" }).intent, "product_qa");
    assert.strictEqual(classifyIntent({ questionText: "How are yo", turnCount: 3 }).intent, "smalltalk");
    assert.strictEqual(classifyIntent({ questionText: "Wie geht's dir?", turnCount: 2 }).intent, "smalltalk");

    const shortChat = "Mir geht es bestens, danke der Nachfrage! Hast du eine Frage zu einem HAINBUCH-Spannmittel?";
    const pv = postVerifyResponse(shortChat, {
      uiLang: "de",
      catalogHits: [{ name: "Stufenwendebacken, weich" }],
    });
    assert.strictEqual(pv.stats.photosInjected, 0, `Short conversational reply must not receive random fallback photos:\n${pv.text}`);
  });

  test("postVerifier skips rejected/excluded products for photo injection, prioritizes headings, and snaps MANDO Adapt photo", () => {
    const { postVerifyResponse } = require("../server/services/postVerifier.cjs");

    // 1. Exact regression for ±2 mm cast-iron ID clamping: MANDO/MAXXOS & Backenmodul are rejected, B-Top & InoFlex are recommended
    const q3Answer = [
      "Bei einer Durchmessertoleranz von ± 2 mm scheiden klassische Segmentspannbüchsen-Spanndorne (MANDO oder MAXXOS) in der Regel aus.",
      "",
      "### 1. 3-Backenfutter B-Top / B-Top3 (mit Krallenbacken)",
      "Ein Backenfutter überbrückt die ± 2 mm problemlos.",
      "",
      "*(Hinweis: Das 2-/3-Backenmodul ist ausschließlich für Außenspannung ausgelegt – für Innenspannung brauchst du B-Top.)*",
      "",
      "### 2. 4-Backenfutter InoFlex VT-S (bei unrunden Gussteilen)",
      "Das InoFlex VT-S spannt 2x2 ausgleichend und passt sich unrunden Gussbohrungen optimal an.",
    ].join("\n");
    const r1 = postVerifyResponse(q3Answer, { uiLang: "de" });
    assert.ok(r1.text.includes("![B-Top](/hero-img/"), `Expected B-Top photo, got:\n${r1.text}`);
    assert.ok(r1.text.includes("![InoFlex VD](/hero-img/"), `Expected InoFlex photo, got:\n${r1.text}`);
    assert.strictEqual(/!\[(?:MANDO|MAXXOS|Backenmodul|2-Backenmodul)/i.test(r1.text), false, `Rejected products must not get photos when recommended products exist:\n${r1.text}`);

    // 2. Pure-rejection single-product answer still falls back to showing the discussed product
    const magnetReject = "Nein, das Magnetmodul ist für austenitischen Edelstahl 1.4301 nicht geeignet, da der Werkstoff nicht ferromagnetisch ist.";
    const r2 = postVerifyResponse(magnetReject, { uiLang: "de" });
    assert.ok(r2.text.includes("![Magnetmodul](/hero-img/prod_magnetmodul.png)"), `Expected Magnetmodul fallback photo, got:\n${r2.text}`);

    // 3. MANDO Adapt heading with MANDO IQ hero_178.jpg snaps to MANDO Adapt hero_272.jpg
    const adaptDup = "#### Lösung 2: MANDO T212 / MANDO Adapt Größe 1\n\n![MANDO IQ (Intelligenter Sensor-Spanndorn)](/hero-img/hero_178.jpg)\n\nDirekt ins Basis-Spannfutter einwechselbar.";
    const r3 = postVerifyResponse(adaptDup, { uiLang: "de" });
    assert.ok(r3.text.includes("/hero-img/hero_272.jpg"), `Expected MANDO Adapt photo hero_272.jpg, got:\n${r3.text}`);
    assert.strictEqual(r3.stats.brokenImagesFixed, 1);
  });

  test("isTopicSwitch isolates brand-new unrelated questions from stale prior turns while preserving true follow-ups", () => {
    const { isTopicSwitch, buildPrefixCachedMessages } = require("../server/routes/chatRoute.cjs");

    const priorMagnet = "Wir wollen flache Ringe aus Edelstahl 1.4301 (Ø 160 mm, Höhe 18 mm) auf einem TOPlus Axfix Gr. 65 mit dem HAINBUCH Magnetmodul spannen und bei 3.000 min⁻¹ plandrehen.";
    const newHydraulik = "Wir spannen geschliffene, verchromte Hydraulikstangen (Ø 40 f7), auf denen absolut keine Druckstellen entstehen dürfen. Welche Beschichtungen empfiehlst du?";

    // Unrelated new workpiece -> MUST isolate!
    assert.strictEqual(isTopicSwitch(newHydraulik, priorMagnet, "engineering"), true);

    // Explicit follow-ups -> MUST preserve context!
    assert.strictEqual(isTopicSwitch("Welche Mat.-Nr. hat der Spannkopf dazu?", priorMagnet, "followup"), false);
    assert.strictEqual(isTopicSwitch("Und bei 4.000 min⁻¹ mit dem gleichen Ring?", priorMagnet, "engineering"), false);
    assert.strictEqual(isTopicSwitch("Geht das auch mit Axfix?", priorMagnet, "followup"), false);

    // When isolateCurrentTurn=true, prior messages containing 1.4301 / 3.000 min^-1 MUST NOT be sent to the LLM
    const history = [
      { role: "user", content: priorMagnet },
      { role: "assistant", content: "1.4301 ist nicht ferromagnetisch und 3.000 min⁻¹ ist zu hoch." },
      { role: "user", content: newHydraulik },
    ];
    const isolated = buildPrefixCachedMessages("STATIC_SYS", "DYN_CTX", history, true);
    assert.strictEqual(isolated.length, 2, "Isolated turn must only send [system, latest user]");
    assert.strictEqual(isolated[0].content, "STATIC_SYS");
    assert.ok(!isolated[1].content.includes("1.4301"), "Stale 1.4301 must not leak into new topic");
    assert.ok(isolated[1].content.includes("DYN_CTX") && isolated[1].content.includes("Hydraulikstangen"));
  });

  test("Admin dashboard endpoints strictly enforce ADMIN_EMAILS and daily summary computes Berlin bounds", () => {
    const { isAdminEmail, berlinDayBoundsUtc, buildDailySummary } = require("../server/services/dailySummaryService.cjs");

    assert.strictEqual(isAdminEmail("lorencndoj0@gmail.com"), true);
    assert.strictEqual(isAdminEmail("NDOJLORENC0@GMAIL.COM"), true);
    assert.strictEqual(isAdminEmail("edmund.glueck@hainbuch.de"), false);
    assert.strictEqual(isAdminEmail(""), false);

    // Winter (CET = UTC+1) -> 2026-12-15 00:00 Berlin == 2026-12-14T23:00:00Z
    const winter = berlinDayBoundsUtc("2026-12-15");
    assert.strictEqual(winter.startIso, "2026-12-14T23:00:00.000Z");
    assert.strictEqual(winter.endIso, "2026-12-15T23:00:00.000Z");

    // Summer (CEST = UTC+2) -> 2026-07-15 00:00 Berlin == 2026-07-14T22:00:00Z
    const summer = berlinDayBoundsUtc("2026-07-15");
    assert.strictEqual(summer.startIso, "2026-07-14T22:00:00.000Z");
    assert.strictEqual(summer.endIso, "2026-07-15T22:00:00.000Z");

    const summary = buildDailySummary("2026-12-15");
    assert.strictEqual(summary.date, "2026-12-15");
    assert.strictEqual(summary.timezone, "Europe/Berlin");
    assert.strictEqual(typeof summary.totals.usersTotal, "number");
    assert.strictEqual(typeof summary.totals.colleagueQuestionsToday, "number");
  });
});
