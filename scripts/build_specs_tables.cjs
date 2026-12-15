#!/usr/bin/env node
/**
 * Builds catalog/hainbuch_specs_tables.json directly from verified official HAINBUCH PDFs
 * in catalog/pdfs_full.json:
 *  1. Complete Kopfbohrungen SE (Hauptkatalog Kap. 10 S. 435 — TOP 40..100)
 *  2. Complete Kopfbohrungen RD (Hauptkatalog Kap. 10 S. 443 — SK 32..160)
 *  3. All ~100+ Betriebsanleitung "3.1 Allgemeine Angaben / Tabelle 1: Technische Daten" tables
 *     (normalized math italics -> clean ASCII/Unicode, excluding TOC/index pages).
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PDFS_PATH = path.join(ROOT, "catalog", "pdfs_full.json");
const OUT_PATH = path.join(ROOT, "catalog", "hainbuch_specs_tables.json");

function normalizeMathUnicode(str) {
  let out = "";
  for (const ch of String(str || "")) {
    const cp = ch.codePointAt(0);
    // Mathematical Bold / Italic / Bold Italic Latin & Digits (U+1D400..U+1D7FF)
    if (cp >= 0x1d400 && cp <= 0x1d419) out += String.fromCharCode(65 + (cp - 0x1d400));
    else if (cp >= 0x1d41a && cp <= 0x1d433) out += String.fromCharCode(97 + (cp - 0x1d41a));
    else if (cp >= 0x1d434 && cp <= 0x1d44d) out += String.fromCharCode(65 + (cp - 0x1d434));
    else if (cp >= 0x1d44e && cp <= 0x1d467) out += String.fromCharCode(97 + (cp - 0x1d44e));
    else if (cp >= 0x1d468 && cp <= 0x1d481) out += String.fromCharCode(65 + (cp - 0x1d468));
    else if (cp >= 0x1d482 && cp <= 0x1d49b) out += String.fromCharCode(97 + (cp - 0x1d482));
    else if (cp >= 0x1d5d4 && cp <= 0x1d5ed) out += String.fromCharCode(65 + (cp - 0x1d5d4));
    else if (cp >= 0x1d5ee && cp <= 0x1d607) out += String.fromCharCode(97 + (cp - 0x1d5ee));
    else if (cp >= 0x1d608 && cp <= 0x1d621) out += String.fromCharCode(65 + (cp - 0x1d608));
    else if (cp >= 0x1d622 && cp <= 0x1d63b) out += String.fromCharCode(97 + (cp - 0x1d622));
    else if (cp >= 0x1d7ce && cp <= 0x1d7d7) out += String.fromCharCode(48 + (cp - 0x1d7ce));
    else if (cp >= 0x1d7ec && cp <= 0x1d7f5) out += String.fromCharCode(48 + (cp - 0x1d7ec));
    else if (cp === 0x210e) out += "h";
    else out += ch;
  }
  return out
    .replace(/\u2212/g, "-")
    .replace(/min\s*-\s*1\b/gi, "min⁻¹")
    .replace(/F\s+ax\s+max\.?/gi, "F_ax max")
    .replace(/F\s+rad\s+max\.?/gi, "F_rad max")
    .replace(/m\s*m\b/g, "mm")
    .replace(/k\s*N\b/g, "kN")
    .replace(/k\s*g\b/g, "kg")
    .replace(/\s+/g, " ")
    .trim();
}

const raw = JSON.parse(fs.readFileSync(PDFS_PATH, "utf8"));
const docs = Array.isArray(raw) ? raw : (raw.documents || raw.pdfs || Object.values(raw));

// 1. Official Kopfbohrungen SE (Hauptkatalog Kap. 10 S. 435 — verbatim from pdfs_full.json)
const KOPFBOHRUNGEN_SE = {
  id: "kopfbohrungen-se",
  title: "Spannköpfe SE (TOPlus) — Zulässige Kopfbohrungen bei Neufertigungen und HSW-Spannköpfen",
  system: "SE",
  applicableSystems: ["TOPlus", "TOPlus mini", "TOPlus Kombi", "TOPlus premium", "TOPlus Modular", "TOROK SE", "MANOK SE", "HYDROK SE"],
  source: "HAINBUCH Hauptkatalog Kap. 10, S. 435 (und Dokument: Zulässige Kopfbohrungen Spannköpfe SE)",
  sourceUrl: "https://www.hainbuch.com/fileadmin/Mediendatenbank/Deutsch/Service/Downloads/Katalog-Broschueren/HAINBUCH-Produktkatalog.pdf#page=435",
  rows: [
    { size: "TOP 40 / TOP 40 HSW", durchlass_BQ_mm: 40, laenge_I_mm: 47, auskraglaenge_HG_mm: 3, var1_max_ausdreh_dia_BW_mm: 52, var1_max_ausdrehtiefe_BX_mm: 10, var1_min_ausdrehtiefe_JY_mm: 9, var1_min_einspanntiefe_HH_mm: 6, var2_max_ausdreh_dia_BW_mm: 42, var2_max_ausdrehtiefe_BX_mm: 22, var2_min_ausdrehtiefe_JY_mm: 9, var2_min_einspanntiefe_HH_mm: 6 },
    { size: "TOP 40 G", durchlass_BQ_mm: 40, laenge_I_mm: 44, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 52, var1_max_ausdrehtiefe_BX_mm: 7, var1_min_ausdrehtiefe_JY_mm: 6, var1_min_einspanntiefe_HH_mm: 6, var2_max_ausdreh_dia_BW_mm: 42, var2_max_ausdrehtiefe_BX_mm: 19, var2_min_ausdrehtiefe_JY_mm: 6, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "TOP 52 / TOP 52 G / TOP 52 HSW", durchlass_BQ_mm: 52, laenge_I_mm: 42, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 60, var1_max_ausdrehtiefe_BX_mm: 12, var1_min_ausdrehtiefe_JY_mm: 6.5, var1_min_einspanntiefe_HH_mm: 3, var2_max_ausdreh_dia_BW_mm: 53.7, var2_max_ausdrehtiefe_BX_mm: 14, var2_min_ausdrehtiefe_JY_mm: 6.5, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "TOP 65 / TOP 65 G / TOP 65 HSW", durchlass_BQ_mm: 65, laenge_I_mm: 49, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 78, var1_max_ausdrehtiefe_BX_mm: 10, var1_min_ausdrehtiefe_JY_mm: 6.5, var1_min_einspanntiefe_HH_mm: 3, var2_max_ausdreh_dia_BW_mm: 66, var2_max_ausdrehtiefe_BX_mm: 25, var2_min_ausdrehtiefe_JY_mm: 6.5, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "TOP 80 / TOP 80 G / TOP 80 HSW", durchlass_BQ_mm: 80, laenge_I_mm: 49, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 91, var1_max_ausdrehtiefe_BX_mm: 10, var1_min_ausdrehtiefe_JY_mm: 6.5, var1_min_einspanntiefe_HH_mm: 3, var2_max_ausdreh_dia_BW_mm: 81, var2_max_ausdrehtiefe_BX_mm: 25, var2_min_ausdrehtiefe_JY_mm: 6.5, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "TOP 100 / TOP 100 G", durchlass_BQ_mm: 101.6, laenge_I_mm: 59, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 120, var1_max_ausdrehtiefe_BX_mm: 20, var1_min_ausdrehtiefe_JY_mm: 9, var1_min_einspanntiefe_HH_mm: 3, var2_max_ausdreh_dia_BW_mm: 103, var2_max_ausdrehtiefe_BX_mm: 31, var2_min_ausdrehtiefe_JY_mm: 9, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "TOP 100 HSW", durchlass_BQ_mm: 101.6, laenge_I_mm: 59, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 120, var1_max_ausdrehtiefe_BX_mm: 20, var1_min_ausdrehtiefe_JY_mm: 16, var1_min_einspanntiefe_HH_mm: 16, var2_max_ausdreh_dia_BW_mm: 103, var2_max_ausdrehtiefe_BX_mm: 31, var2_min_ausdrehtiefe_JY_mm: 16, var2_min_einspanntiefe_HH_mm: 16 },
  ],
};

// 2. Official Kopfbohrungen RD (Hauptkatalog Kap. 10 S. 443 — verbatim from pdfs_full.json)
const KOPFBOHRUNGEN_RD = {
  id: "kopfbohrungen-rd",
  title: "Spannköpfe RD (SPANNTOP) — Max. zulässige Kopfbohrungen bei Neufertigungen und HSW-Spannköpfen",
  system: "RD",
  applicableSystems: ["SPANNTOP", "SPANNTOP nova", "SPANNTOP mini", "TOROK RD", "MANOK RD", "HYDROK RD"],
  source: "HAINBUCH Hauptkatalog Kap. 10, S. 443 (und Dokument: Zulässige Kopfbohrungen Spannköpfe RD)",
  sourceUrl: "https://www.hainbuch.com/fileadmin/Mediendatenbank/Deutsch/Service/Downloads/Katalog-Broschueren/HAINBUCH-Produktkatalog.pdf#page=443",
  rows: [
    { size: "SK 32 BZI", durchlass_BQ_mm: 32, laenge_I_mm: 47, auskraglaenge_HG_mm: 6, var1_max_ausdreh_dia_BW_mm: 40, var1_max_ausdrehtiefe_BX_mm: 14, var1_min_ausdrehtiefe_JY_mm: 13, var1_min_einspanntiefe_HH_mm: 9, var2_max_ausdreh_dia_BW_mm: 35.5, var2_max_ausdrehtiefe_BX_mm: 24, var2_min_ausdrehtiefe_JY_mm: 13, var2_min_einspanntiefe_HH_mm: 9 },
    { size: "SK 32 BZIG / SK 32 HSW", durchlass_BQ_mm: 32, laenge_I_mm: 44, auskraglaenge_HG_mm: 3, var1_max_ausdreh_dia_BW_mm: 40, var1_max_ausdrehtiefe_BX_mm: 11, var1_min_ausdrehtiefe_JY_mm: 10, var1_min_einspanntiefe_HH_mm: 6, var2_max_ausdreh_dia_BW_mm: 35.5, var2_max_ausdrehtiefe_BX_mm: 21, var2_min_ausdrehtiefe_JY_mm: 10, var2_min_einspanntiefe_HH_mm: 6 },
    { size: "SK 42 BZI", durchlass_BQ_mm: 42, laenge_I_mm: 47, auskraglaenge_HG_mm: 9, var1_max_ausdreh_dia_BW_mm: 62, var1_max_ausdrehtiefe_BX_mm: 17, var1_min_ausdrehtiefe_JY_mm: 15.5, var1_min_einspanntiefe_HH_mm: 12, var2_max_ausdreh_dia_BW_mm: 45, var2_max_ausdrehtiefe_BX_mm: 27, var2_min_ausdrehtiefe_JY_mm: 15.5, var2_min_einspanntiefe_HH_mm: 12 },
    { size: "SK 42 BZIG / SK 42 HSW", durchlass_BQ_mm: 42, laenge_I_mm: 42, auskraglaenge_HG_mm: 4, var1_max_ausdreh_dia_BW_mm: 62, var1_max_ausdrehtiefe_BX_mm: 12, var1_min_ausdrehtiefe_JY_mm: 10.5, var1_min_einspanntiefe_HH_mm: 7, var2_max_ausdreh_dia_BW_mm: 45, var2_max_ausdrehtiefe_BX_mm: 22, var2_min_ausdrehtiefe_JY_mm: 10.5, var2_min_einspanntiefe_HH_mm: 7 },
    { size: "SK 52 BZI / BZIG / HSW", durchlass_BQ_mm: 52, laenge_I_mm: 46, auskraglaenge_HG_mm: 4, var1_max_ausdreh_dia_BW_mm: 62, var1_max_ausdrehtiefe_BX_mm: 14, var1_min_ausdrehtiefe_JY_mm: 10.5, var1_min_einspanntiefe_HH_mm: 7, var2_max_ausdreh_dia_BW_mm: 53.6, var2_max_ausdrehtiefe_BX_mm: 18, var2_min_ausdrehtiefe_JY_mm: 10.5, var2_min_einspanntiefe_HH_mm: 7 },
    { size: "SK 65 BZI", durchlass_BQ_mm: 65, laenge_I_mm: 58, auskraglaenge_HG_mm: 9, var1_max_ausdreh_dia_BW_mm: 78, var1_max_ausdrehtiefe_BX_mm: 19, var1_min_ausdrehtiefe_JY_mm: 15.5, var1_min_einspanntiefe_HH_mm: 12, var2_max_ausdreh_dia_BW_mm: 66, var2_max_ausdrehtiefe_BX_mm: 34, var2_min_ausdrehtiefe_JY_mm: 15.5, var2_min_einspanntiefe_HH_mm: 12 },
    { size: "SK 65 BZIG / SK 65 HSW", durchlass_BQ_mm: 65, laenge_I_mm: 53, auskraglaenge_HG_mm: 4, var1_max_ausdreh_dia_BW_mm: 78, var1_max_ausdrehtiefe_BX_mm: 14, var1_min_ausdrehtiefe_JY_mm: 10.5, var1_min_einspanntiefe_HH_mm: 7, var2_max_ausdreh_dia_BW_mm: 66, var2_max_ausdrehtiefe_BX_mm: 29, var2_min_ausdrehtiefe_JY_mm: 10.5, var2_min_einspanntiefe_HH_mm: 7 },
    { size: "SK 80 BZI / BZIG / HSW", durchlass_BQ_mm: 80, laenge_I_mm: 53, auskraglaenge_HG_mm: 4, var1_max_ausdreh_dia_BW_mm: 91, var1_max_ausdrehtiefe_BX_mm: 14, var1_min_ausdrehtiefe_JY_mm: 10.5, var1_min_einspanntiefe_HH_mm: 7, var2_max_ausdreh_dia_BW_mm: 81, var2_max_ausdrehtiefe_BX_mm: 30, var2_min_ausdrehtiefe_JY_mm: 10.5, var2_min_einspanntiefe_HH_mm: 7 },
    { size: "SK 100 BZ / SK 100 BZG", durchlass_BQ_mm: 100, laenge_I_mm: 59, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 117, var1_max_ausdrehtiefe_BX_mm: 20, var1_min_ausdrehtiefe_JY_mm: 9, var1_min_einspanntiefe_HH_mm: 3, var2_max_ausdreh_dia_BW_mm: 103, var2_max_ausdrehtiefe_BX_mm: 31, var2_min_ausdrehtiefe_JY_mm: 9, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "SK 100 HSW", durchlass_BQ_mm: 100, laenge_I_mm: 59, auskraglaenge_HG_mm: 0, var1_max_ausdreh_dia_BW_mm: 117, var1_max_ausdrehtiefe_BX_mm: 20, var1_min_ausdrehtiefe_JY_mm: 16, var1_min_einspanntiefe_HH_mm: 10, var2_max_ausdreh_dia_BW_mm: 103, var2_max_ausdrehtiefe_BX_mm: 31, var2_min_ausdrehtiefe_JY_mm: 9, var2_min_einspanntiefe_HH_mm: 3 },
    { size: "SK 120 BZ", durchlass_BQ_mm: 120, laenge_I_mm: 61, auskraglaenge_HG_mm: 3, var1_max_ausdreh_dia_BW_mm: 152, var1_max_ausdrehtiefe_BX_mm: 18, var1_min_ausdrehtiefe_JY_mm: 9.5, var1_min_einspanntiefe_HH_mm: 6, var2_max_ausdreh_dia_BW_mm: 141, var2_max_ausdrehtiefe_BX_mm: 30, var2_min_ausdrehtiefe_JY_mm: 9.5, var2_min_einspanntiefe_HH_mm: 6 },
    { size: "SK 120 HSW", durchlass_BQ_mm: 120, laenge_I_mm: 61, auskraglaenge_HG_mm: 3, var1_max_ausdreh_dia_BW_mm: 152, var1_max_ausdrehtiefe_BX_mm: 18, var1_min_ausdrehtiefe_JY_mm: 13.5, var1_min_einspanntiefe_HH_mm: 10, var2_max_ausdreh_dia_BW_mm: 136, var2_max_ausdrehtiefe_BX_mm: 30, var2_min_ausdrehtiefe_JY_mm: 9.5, var2_min_einspanntiefe_HH_mm: 6 },
    { size: "SK 125 BZ / SK 125 BZG", durchlass_BQ_mm: 127, laenge_I_mm: 67, auskraglaenge_HG_mm: 4, var1_max_ausdreh_dia_BW_mm: 167, var1_max_ausdrehtiefe_BX_mm: 19, var1_min_ausdrehtiefe_JY_mm: 14, var1_min_einspanntiefe_HH_mm: 7, var2_max_ausdreh_dia_BW_mm: 151, var2_max_ausdrehtiefe_BX_mm: 36, var2_min_ausdrehtiefe_JY_mm: 14, var2_min_einspanntiefe_HH_mm: 7 },
    { size: "SK 125 HSW", durchlass_BQ_mm: 127, laenge_I_mm: 67, auskraglaenge_HG_mm: 4, var1_max_ausdreh_dia_BW_mm: 167, var1_max_ausdrehtiefe_BX_mm: 19, var1_min_ausdrehtiefe_JY_mm: 19, var1_min_einspanntiefe_HH_mm: 7, var2_max_ausdreh_dia_BW_mm: 151, var2_max_ausdrehtiefe_BX_mm: 36, var2_min_ausdrehtiefe_JY_mm: 19, var2_min_einspanntiefe_HH_mm: 12 },
    { size: "SK 140 BZ", durchlass_BQ_mm: 140, laenge_I_mm: 63, auskraglaenge_HG_mm: 5, var1_max_ausdreh_dia_BW_mm: 170, var1_max_ausdrehtiefe_BX_mm: 18, var1_min_ausdrehtiefe_JY_mm: 12, var1_min_einspanntiefe_HH_mm: 8, var2_max_ausdreh_dia_BW_mm: 144, var2_max_ausdrehtiefe_BX_mm: 36, var2_min_ausdrehtiefe_JY_mm: 12, var2_min_einspanntiefe_HH_mm: 8 },
    { size: "SK 140 HSW", durchlass_BQ_mm: 140, laenge_I_mm: 63, auskraglaenge_HG_mm: 5, var1_max_ausdreh_dia_BW_mm: 170, var1_max_ausdrehtiefe_BX_mm: 18, var1_min_ausdrehtiefe_JY_mm: 17, var1_min_einspanntiefe_HH_mm: 13, var2_max_ausdreh_dia_BW_mm: 144, var2_max_ausdrehtiefe_BX_mm: 36, var2_min_ausdrehtiefe_JY_mm: 17, var2_min_einspanntiefe_HH_mm: 13 },
    { size: "SK 160 BZ", durchlass_BQ_mm: 160, laenge_I_mm: 63, auskraglaenge_HG_mm: 5, var1_max_ausdreh_dia_BW_mm: 210, var1_max_ausdrehtiefe_BX_mm: 12, var1_min_ausdrehtiefe_JY_mm: 12, var1_min_einspanntiefe_HH_mm: 8, var2_max_ausdreh_dia_BW_mm: 188, var2_max_ausdrehtiefe_BX_mm: 32, var2_min_ausdrehtiefe_JY_mm: 12, var2_min_einspanntiefe_HH_mm: 8 },
    { size: "SK 160 HSW", durchlass_BQ_mm: 160, laenge_I_mm: 63, auskraglaenge_HG_mm: 5, var1_max_ausdreh_dia_BW_mm: 177, var1_max_ausdrehtiefe_BX_mm: 32, var1_min_ausdrehtiefe_JY_mm: 14, var1_min_einspanntiefe_HH_mm: 8, var2_max_ausdreh_dia_BW_mm: 187, var2_max_ausdrehtiefe_BX_mm: 32, var2_min_ausdrehtiefe_JY_mm: 17, var2_min_einspanntiefe_HH_mm: 13 },
  ],
};

// 3. Extract ALL Betriebsanleitung "3.1 Allgemeine Angaben / Tabelle 1: Technische Daten" tables
const technicalDataTables = [];
for (const d of docs) {
  const title = String(d.title || d.file || "").trim();
  const url = d.sourceUrl || d.pdfUrl || "https://www.hainbuch.com/service/downloads/";
  const pages = Array.isArray(d.pages) ? d.pages : [];
  if (!pages.length) continue;

  const matched = [];
  for (const pg of pages) {
    const pno = Number(pg.page || pg.num || 0);
    if (pno <= 10) continue; // skip cover, Inhaltsverzeichnis, Tabellenverzeichnis
    const rawTxt = String(pg.text || pg.content || "");
    if (/inhaltsverzeichnis|tabellenverzeichnis|abbildungsverzeichnis/i.test(rawTxt.slice(0, 300))) continue;
    const isSpecTable =
      /3\.1\s*allgemeine\s*angaben/i.test(rawTxt) ||
      /tabelle\s*1\s*:\s*technische\s*daten/i.test(rawTxt) ||
      (/technische\s*daten/i.test(rawTxt.slice(0, 260)) && /abmaße\s*\[|axialhub|maximaldrehzahl|spannkraft/i.test(rawTxt));
    if (isSpecTable) {
      const cleaned = normalizeMathUnicode(rawTxt);
      // Extract clean slice from "3 Technische Daten" / "3.1 Allgemeine Angaben" through "Tabelle 1" / "3.2"
      const startIdx = Math.max(0, cleaned.search(/3\.1\s*Allgemeine\s*Angaben|3\s*Technische\s*Daten/i));
      const endMatch = cleaned.slice(startIdx).search(/3\.2\s*Leistungswerte|3\.3\s*Wuchtgüte|3\.4\s*Drehzahl|HINWEIS\s+Sachschaden/i);
      const slice = endMatch > 80
        ? cleaned.slice(startIdx, startIdx + Math.min(endMatch, 1600)).trim()
        : cleaned.slice(startIdx, startIdx + 1400).trim();
      if (slice.length >= 60) {
        matched.push({ page: pno, text: slice });
      }
    }
  }

  if (matched.length) {
    // Also detect product header from first line of the table page (e.g. "B-teX", "MANDO T211", "TOPlus Kombi Axfix")
    const firstPageRaw = normalizeMathUnicode(String((pages.find((p) => Number(p.page || p.num) === matched[0].page) || {}).text || ""));
    const headerProduct = firstPageRaw.split(/Technische Daten|Bestell-Hotline/i)[0].trim().slice(0, 80);
    const dims = Array.from(
      new Set(
        matched
          .map((m) => m.text.match(/(?:ø|Ø)\s*\d{2,3}(?:[.,]\d+)?\s*[x×]\s*\d{2,3}(?:[.,]\d+)?/gi) || [])
          .flat()
      )
    );
    technicalDataTables.push({
      id: d.id || title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      title,
      product: headerProduct || title.replace(/^Betriebsanleitung[:\s-]*/i, "").trim(),
      pages: matched.map((m) => m.page),
      dimensions: dims,
      sourceUrl: url,
      summary: matched.map((m) => `[S. ${m.page}] ${m.text}`).join(" | ").slice(0, 2200),
    });
  }
}

const payload = {
  version: "1.0.0",
  generatedAt: new Date().toISOString(),
  source: "Extracted deterministically from catalog/pdfs_full.json (official HAINBUCH Hauptkatalog & Betriebsanleitungen)",
  kopfbohrungen: [KOPFBOHRUNGEN_SE, KOPFBOHRUNGEN_RD],
  technicalDataTables,
};

fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), "utf8");
console.log(
  `Wrote ${OUT_PATH}: ${payload.kopfbohrungen.length} Kopfbohrung tables (${KOPFBOHRUNGEN_SE.rows.length} SE + ${KOPFBOHRUNGEN_RD.rows.length} RD rows) + ${technicalDataTables.length} Betriebsanleitung Technical Data tables.`
);
