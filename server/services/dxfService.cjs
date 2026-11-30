// Pure-JS DXF (ASCII CAD) parser: extracts geometry, diameters, bounding box & annotations
// so DXF drawings uploaded by users are analyzed accurately instead of silently dropped.

function cleanMtext(raw) {
  return String(raw || "")
    .replace(/\\P/g, " ")
    .replace(/\\[A-Za-z][^;]*;/g, "")
    .replace(/[{}]/g, "")
    .replace(/%%c/gi, "Ø")
    .replace(/%%d/gi, "°")
    .replace(/%%p/gi, "±")
    .replace(/\s+/g, " ")
    .trim();
}

function parseDxfText(dxfContent) {
  const raw = String(dxfContent || "");
  if (!raw || raw.length < 20) return null;
  const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");

  const entities = [];
  let inEntities = false;
  let current = null;

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();

    if (code === "2" && val.toUpperCase() === "ENTITIES") {
      inEntities = true;
      continue;
    }
    if (inEntities && code === "0" && val.toUpperCase() === "ENDSEC") {
      if (current) entities.push(current);
      current = null;
      inEntities = false;
      break;
    }
    if (!inEntities) continue;

    if (code === "0") {
      if (current) entities.push(current);
      current = { type: val.toUpperCase(), groups: {} };
      continue;
    }
    if (current) {
      if (!current.groups[code]) current.groups[code] = [];
      current.groups[code].push(val);
    }
  }
  if (current) entities.push(current);

  if (entities.length === 0) return null;

  const num = (g, code) => {
    const v = g[code]?.[0];
    if (v === undefined) return null;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  };

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const trackPt = (x, y) => {
    if (x !== null) { if (x < minX) minX = x; if (x > maxX) maxX = x; }
    if (y !== null) { if (y < minY) minY = y; if (y > maxY) maxY = y; }
  };

  const circles = new Map(); // diameter rounded to 0.01 -> count
  const arcs = new Map();
  const texts = [];
  const layers = new Set();
  const typeCounts = new Map();

  for (const ent of entities) {
    typeCounts.set(ent.type, (typeCounts.get(ent.type) || 0) + 1);
    const g = ent.groups;
    const layer = g["8"]?.[0];
    if (layer) layers.add(layer);

    if (ent.type === "CIRCLE" || ent.type === "ARC") {
      const cx = num(g, "10"), cy = num(g, "20"), r = num(g, "40");
      if (r !== null && r > 0) {
        const d = +(r * 2).toFixed(2);
        const map = ent.type === "CIRCLE" ? circles : arcs;
        map.set(d, (map.get(d) || 0) + 1);
        if (cx !== null && cy !== null) {
          trackPt(cx - r, cy - r);
          trackPt(cx + r, cy + r);
        }
      }
    } else if (ent.type === "LINE") {
      trackPt(num(g, "10"), num(g, "20"));
      trackPt(num(g, "11"), num(g, "21"));
    } else if (ent.type === "LWPOLYLINE") {
      const xs = (g["10"] || []).map(parseFloat).filter(Number.isFinite);
      const ys = (g["20"] || []).map(parseFloat).filter(Number.isFinite);
      for (let k = 0; k < Math.min(xs.length, ys.length); k++) trackPt(xs[k], ys[k]);
    } else if (ent.type === "TEXT" || ent.type === "MTEXT" || ent.type === "DIMENSION") {
      const rawTxt = [
        ...(g["3"] || []),
        ...(g["1"] || []),
      ].join("");
      const cleaned = cleanMtext(rawTxt);
      if (cleaned && cleaned !== "<>" && cleaned.length >= 2) {
        texts.push(cleaned);
      }
      if (ent.type === "DIMENSION") {
        const meas = num(g, "42");
        if (meas !== null && meas > 0) {
          texts.push(`Maß: ${+meas.toFixed(3)} mm${cleaned && cleaned !== "<>" ? ` (${cleaned})` : ""}`);
        }
      }
    }
  }

  const bbox = Number.isFinite(minX) && Number.isFinite(minY)
    ? { width: +(maxX - minX).toFixed(2), height: +(maxY - minY).toFixed(2) }
    : null;

  const uniqueTexts = [...new Set(texts)].slice(0, 60);
  const circleList = [...circles.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, 25)
    .map(([d, c]) => (c > 1 ? `Ø ${d} mm (${c}×)` : `Ø ${d} mm`));
  const arcList = [...arcs.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, 15)
    .map(([d, c]) => (c > 1 ? `R ${(d / 2).toFixed(2)} / Ø ${d} mm (${c}×)` : `R ${(d / 2).toFixed(2)} / Ø ${d} mm`));

  const linesOut = [
    `DXF-CAD-DATEI ANALYSIERT (${entities.length} CAD-Elemente, Layer: ${[...layers].slice(0, 12).join(", ") || "Standard"}):`,
  ];
  if (bbox) {
    linesOut.push(`- Außen-Hüllmaß (Bounding Box): ${bbox.width} × ${bbox.height} mm`);
  }
  if (circleList.length) {
    linesOut.push(`- Erkannte Kreise / Bohrungen / Durchmesser: ${circleList.join(", ")}`);
  }
  if (arcList.length) {
    linesOut.push(`- Erkannte Radien / Bögen: ${arcList.join(", ")}`);
  }
  if (uniqueTexts.length) {
    linesOut.push(`- Beschriftungen, Maße & Toleranzen aus DXF:\n  ${uniqueTexts.join("\n  ")}`);
  }

  return {
    entityCount: entities.length,
    bbox,
    circles: [...circles.entries()].map(([diameterMm, count]) => ({ diameterMm, count })),
    texts: uniqueTexts,
    summary: linesOut.join("\n"),
  };
}

function parseDxfBase64(base64) {
  try {
    const buf = Buffer.from(String(base64 || ""), "base64");
    // Try UTF-8 first, fallback latin1 (older AutoCAD DXF files use CP1252/latin1)
    let txt = buf.toString("utf8");
    if (txt.includes("\uFFFD")) txt = buf.toString("latin1");
    return parseDxfText(txt);
  } catch {
    return null;
  }
}

module.exports = {
  parseDxfText,
  parseDxfBase64,
};
