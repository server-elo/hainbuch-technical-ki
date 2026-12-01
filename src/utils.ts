import { getApiBase } from './config';
import type { SetupSheetData } from './components/SetupSheetModal';
import type { ClampingDossier } from './types';

/**
 * Resolve product photo URLs reliably across deployments & tunnel rotations:
 * - Static `/hero-img/*` files are served directly from Firebase Hosting CDN (zero latency, never break)
 * - Stale `trycloudflare.com` or `localhost` URLs saved in older chats are rewritten automatically
 *   to static `/hero-img/*` or current `${getApiBase()}/shop-img/*`.
 */
export function resolveImgUrl(url: string, alt?: string): string {
  if (!url) return '/favicon.svg';

  // Rewrite any hero-img URL (including old trycloudflare.com or localhost URLs) to static hosting CDN
  const heroMatch = url.match(/\/hero-img\/((?:hero_\d+|prod_[a-z0-9_]+)\.[a-z]+)$/i) || url.match(/^((?:hero_\d+|prod_[a-z0-9_]+)\.[a-z]+)$/i);
  if (heroMatch) {
    return `/hero-img/${heroMatch[1]}`;
  }

  // Rewrite any shop-img URL (including stale trycloudflare.com or localhost) to current getApiBase()
  const shopMatch = url.match(/\/shop-img\/([^?#]+)$/i);
  if (shopMatch) {
    const p = `/shop-img/${shopMatch[1]}`;
    const apiBase = getApiBase();
    return apiBase ? `${apiBase}${p}` : p;
  }

  // Generic hainbuch.com link or non-image URL -> recover canonical static hero image from alt text
  if (url.startsWith('https://www.hainbuch.com') || url.startsWith('http://www.hainbuch.com') || !/\.(jpg|jpeg|png|webp|svg)(\?|$)/i.test(url)) {
    const a = (alt || '').toLowerCase();
    let hero: string | null = null;
    if (a.includes('inoflex vf')) hero = 'hero_262.jpg';
    else if (a.includes('inoflex')) hero = 'hero_136.jpg';
    else if (a.includes('b-tex')) hero = 'prod_btex.png';
    else if (a.includes('microspanndorn')) hero = 'prod_microspanndorn.png';
    else if (a.includes('docklock')) hero = 'prod_docklock_ac.png';
    else if (a.includes('toplus iq') || a.includes('mando iq')) hero = 'prod_toplus_iq.png';
    else if (a.includes('toplus ac') || a.includes('centrotex ac')) hero = 'prod_ac_line.png';
    else if (a.includes('centrotex s4')) hero = 'prod_centrotex_s4.png';
    else if (a.includes('mandotex')) hero = 'prod_mandotex.png';
    else if (a.includes('handling line')) hero = 'prod_handling_line.jpg';
    else if (a.includes('manok')) hero = 'hero_246.jpg';
    else if (a.includes('mando adapt')) hero = 'hero_272.jpg';
    else if (a.includes('mando')) hero = 'hero_178.jpg';
    else if (a.includes('maxxos')) hero = 'prod_maxxos_t212.png';
    else if (a.includes('toplus premium')) hero = 'hero_48.jpg';
    else if (a.includes('toplus mini')) hero = 'hero_28.jpg';
    else if (a.includes('toplus')) hero = 'hero_60.jpg';
    else if (a.includes('centrotex')) hero = 'prod_centrotex_s4.png';
    else if (a.includes('b-top')) hero = 'hero_146.jpg';
    else if (a.includes('spanntop mini')) hero = 'hero_74.jpg';
    else if (a.includes('spanntop')) hero = 'hero_94.jpg';
    else if (a.includes('hydrok')) hero = 'hero_254.jpg';
    else if (a.includes('torok')) hero = 'hero_124.jpg';
    else if (a.includes('monteq')) hero = 'hero_372.jpg';
    else if (a.includes('testit')) hero = 'hero_338.jpg';
    else if (a.includes('magnetmodul')) hero = 'prod_magnetmodul.png';
    else if (a.includes('spannkopf-adapter')) hero = 'prod_spannkopf_adapter.png';
    else if (a.includes('vario')) hero = 'prod_vario.png';
    if (!hero) return '/favicon.svg';
    return `/hero-img/${hero}`;
  }

  if (url.startsWith('http://localhost') || url.startsWith('http://127.0.0.1')) {
    const p = url.replace(/^https?:\/\/[^/]+/, '');
    const apiBase = getApiBase();
    return apiBase ? `${apiBase}${p}` : p;
  }
  return url;
}

/**
 * Parse a structured HAINBUCH Clamping Datasheet & BOM from an engineering Markdown answer.
 * Returns null for greetings, short replies, or clarification questions without a concrete solution.
 */
export function parseSetupSheetFromMarkdown(text: string): SetupSheetData | null {
  if (!text || text.length < 350) return null;
  const hasPlanSignal =
    /\b(OP\s*10|Spannmittel|SPANNTOP|TOPlus|InoFlex|MANDO|MAXXOS|MANOK|HYDROK|TOROK|B-teX|B-Top|Microspanndorn|centroteX|DockLock|monteq|Stückliste|Rüstzeit)\b/i.test(text);
  if (!hasPlanSignal) return null;

  // Extract Title
  const titleMatch = text.match(/^#{1,3}\s+(.+)$/m) || text.match(/Auslegung.*?:?\s*([^\n]+)/i);
  const title = titleMatch
    ? titleMatch[1].replace(/^[#*\s]+|[*\s]+$/g, '').trim().slice(0, 90)
    : 'HAINBUCH Spann-Datenblatt';

  // Extract Drawing No — never invent one.
  const dwgMatch = text.match(/(?:Zeichnungs-?Nr\.?|Drawing\s*No\.?)[:\s]+([A-Za-z0-9._/-]{3,32})/i);
  const drawingNo = dwgMatch ? dwgMatch[1].replace(/[.,;)]+$/, '') : undefined;

  // Extract Material — never invent one.
  const matMatch = text.match(/(?:Werkstoff|Material)[:\s*]+([^\n|;,]{2,48})/i);
  const material = matMatch ? matMatch[1].replace(/[*`]/g, '').trim() : undefined;

  // Extract Quantity — never invent one.
  const qtyMatch = text.match(/(?:Losgröße|Menge|Stückzahl|Batch\s*size)[:\s*]+([0-9][0-9.,]*)/i);
  const quantity = qtyMatch ? parseInt(qtyMatch[1].replace(/[.,]/g, ''), 10) : undefined;

  // Extract ISO fit (e.g. Ø 40 H7)
  const fitMatch = text.match(/[Øø]\s*(\d{1,3}(?:[.,]\d+)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])(?:\/[a-zA-Z]+\d)?)/);
  const isoFit = fitMatch ? `Ø ${fitMatch[1].trim()}` : undefined;

  // Extract Setup Mode (OP 10 / 1-Futter-Baukasten)
  const setupMode = /\bOP\s*10\b/i.test(text)
    ? 'OP 10 (Hauptspannung / 1-Aufspannungs-Ziel)'
    : /1-Futter|Baukasten/i.test(text)
      ? '1-Futter-Baukastenprinzip'
      : undefined;

  // Extract Clamping Info — neutral fallbacks, never invented specifics.
  let mainSystem = '—';
  if (/TOPlus\s+premium/i.test(text)) mainSystem = 'TOPlus premium';
  else if (/TOPlus\s+IQ/i.test(text)) mainSystem = 'TOPlus IQ';
  else if (/TOPlus\s+AC/i.test(text)) mainSystem = 'TOPlus AC';
  else if (/TOPlus\s+mini/i.test(text)) mainSystem = 'TOPlus mini';
  else if (/TOPlus/i.test(text)) mainSystem = 'TOPlus';
  else if (/SPANNTOP\s+mini/i.test(text)) mainSystem = 'SPANNTOP mini';
  else if (/SPANNTOP/i.test(text)) mainSystem = 'SPANNTOP nova Kombi';
  else if (/InoFlex\s+VF/i.test(text)) mainSystem = 'InoFlex VF';
  else if (/InoFlex/i.test(text)) mainSystem = 'InoFlex 4-Backenfutter';
  else if (/B-teX/i.test(text)) mainSystem = 'B-teX / Magnet-Adaption';
  else if (/B-Top/i.test(text)) mainSystem = 'B-Top 3';
  else if (/MANOK/i.test(text)) mainSystem = 'MANOK plus Stationärspanner';
  else if (/Microspanndorn/i.test(text)) mainSystem = 'Microspanndorn';
  else if (/MANDO\s+Adapt/i.test(text)) mainSystem = 'MANDO Adapt';
  else if (/MANDO/i.test(text)) mainSystem = 'MANDO Spanndorn';
  else if (/MAXXOS/i.test(text)) mainSystem = 'MAXXOS Spanndorn';
  else if (/HYDROK/i.test(text)) mainSystem = 'HYDROK';
  else if (/TOROK/i.test(text)) mainSystem = 'TOROK';

  let colletOrJaw = '—';
  const colletMatch = text.match(/(?:Spannkopf|Segmentspannbüchse|Aufsatzbacken|Backenmodul|Spannzange|Spannbolzen)[^\n,|]{0,48}/i);
  if (colletMatch) colletOrJaw = colletMatch[0].replace(/[*`]/g, '').trim();

  const pressMatch = text.match(/(\d{1,2}(?:[.,]\d)?\s*(?:–|-)?\s*\d{0,2}\s*bar)/i);
  const rpmMatch = text.match(/(?:n_?max|max\.?\s*Drehzahl)[^0-9\n]{0,15}(\d[\d.,]*\s*(?:1\/min|min⁻¹|U\/min|rpm))/i);
  const forceMatch = text.match(/(?:Spannkraft|F_?sp)[^0-9\n]{0,15}(\d+(?:[.,]\d+)?\s*kN)/i);
  const runoutMatch = text.match(/(?:Rundlauf(?:genauigkeit)?|Wiederholgenauigkeit)[^0-9<\n]{0,18}([≤<≈]?\s*0[.,]\d+\s*mm)/i);

  // Extract BOM Items (real HAINBUCH items or material numbers from bullets/lines)
  const bom: SetupSheetData['bom'] = [];
  const seenBom = new Set<string>();
  const bomLines = text.match(/(?:[-*•]\s*(?:1x\s*)?(?:HAINBUCH\s+)?([^\n|]+))/gi) || [];
  let posCounter = 1;
  for (const bl of bomLines) {
    const clean = bl.replace(/^[-*•\s]+(?:1x\s*)?/, '').replace(/[*`]/g, '').trim();
    if (clean.length < 8 || clean.startsWith('http') || /Quellen|Schnittdaten|http/i.test(clean)) continue;
    const isHainbuchItem = /SPANNTOP|TOPlus|MANOK|InoFlex|MANDO|MAXXOS|HYDROK|TOROK|B-teX|B-Top|Microspanndorn|centroteX|monteq|DockLock|TestIt|Magnetmodul|Spannkopf|Segmentspannbüchse|Backenmodul|Längsanschlag|Werkstückanschlag|Aufsatzbacken|Mat\.?-?Nr\.?\s*\d{5,}/i.test(clean);
    if (!isHainbuchItem) continue;

    const isCollet = /Spannkopf|Spannbüchse|Aufsatzbacken|Backenmodul/i.test(clean);
    const isChuck = /Futter|SPANNTOP|TOPlus|MANOK|InoFlex|MANDO|MAXXOS|HYDROK|TOROK|Microspanndorn/i.test(clean);
    const isStop = /Anschlag|vario/i.test(clean);
    const isChanger = /Wechsel|monteq|centroteX|DockLock/i.test(clean);
    const isAdapter = /Adapt|B-teX|Magnetmodul|Schnittstelle/i.test(clean);

    let category = 'Zubehör & Vorrichtung';
    if (isChuck) category = 'Hauptspannmittel';
    else if (isCollet) category = 'Spannelement';
    else if (isAdapter) category = '1-Futter-Baukasten';
    else if (isStop) category = 'Werkstückanschlag';
    else if (isChanger) category = 'Schnellwechselsystem';

    const matMatch = clean.match(/(?:Mat\.?-?Nr\.?:?\s*|\b)((?:100\d{5}|[6789]\d{4,7}))\b/i);
    const matNr = matMatch ? matMatch[1] : '';
    const itemName = clean.split('(')[0].replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim().slice(0, 80);
    const key = itemName.toLowerCase();
    if (seenBom.has(key)) continue;
    seenBom.add(key);

    bom.push({
      pos: posCounter++,
      matNr,
      name: itemName,
      category,
      qty: 1,
    });
    if (bom.length >= 10) break;
  }

  return {
    title,
    drawingNo,
    material,
    quantity,
    isoFit,
    setupMode,
    clamping: {
      system: mainSystem,
      colletOrJaw,
      pressureBar: pressMatch ? pressMatch[1] : '—',
      forceKn: forceMatch ? forceMatch[1] : '—',
      maxRpm: rpmMatch ? rpmMatch[1] : '—',
      runout: runoutMatch ? runoutMatch[1].trim() : undefined,
    },
    bom,
  };
}

/**
 * Prefer backend-verified ClampingDossier JSON when available; fall back to Markdown parsing for legacy chats.
 */
export function resolveSetupSheet(
  text: string,
  dossier?: ClampingDossier | null
): SetupSheetData | null {
  if (dossier && dossier.clamping) {
    return {
      title: dossier.title || 'HAINBUCH Spann-Datenblatt',
      drawingNo: dossier.drawingNo,
      material: dossier.material,
      quantity: dossier.quantity,
      isoFit: dossier.isoFit,
      setupMode: dossier.setupMode,
      clamping: {
        system: dossier.clamping.system || '—',
        size: dossier.clamping.size,
        spindle: dossier.clamping.spindle,
        colletOrJaw: dossier.clamping.colletOrJaw || '—',
        pressureBar: dossier.clamping.pressureBar || '—',
        forceKn: dossier.clamping.forceKn || '—',
        maxRpm: dossier.clamping.maxRpm || '—',
        runout: dossier.clamping.runout,
        image: dossier.clamping.image,
      },
      bom: (dossier.bom || []).map((b) => ({ ...b })),
    };
  }
  return parseSetupSheetFromMarkdown(text);
}

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export function convertFileToBase64(file: File): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_UPLOAD_BYTES) {
      reject(new Error('FILE_TOO_LARGE'));
      return;
    }
    const reader = new FileReader();
    // DXF/PDF: raw base64, no canvas processing (parsed server-side)
    if (file.type === 'application/pdf' || /\.(dxf|pdf)$/i.test(file.name)) {
      const mimeType = (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) ? 'application/pdf' : 'application/dxf';
      reader.onloadend = () =>
        resolve({ base64: (reader.result as string).split(',')[1], mimeType });
      reader.onerror = reject;
      reader.readAsDataURL(file);
      return;
    }
    reader.onloadend = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX = 2048;
        let { width, height } = img;
        if (width > height && width > MAX) {
          height *= MAX / width;
          width = MAX;
        } else if (height > MAX) {
          width *= MAX / height;
          width = MAX;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ base64: (reader.result as string).split(',')[1], mimeType: file.type });
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        resolve({ base64: dataUrl.split(',')[1], mimeType: 'image/jpeg' });
      };
      img.onerror = () => {
        // Browser can't decode (HEIC/AVIF...) -> send raw data
        resolve({ base64: (reader.result as string).split(',')[1], mimeType: file.type || 'image/png' });
      };
      img.src = reader.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
