import { API_BASE } from './config';
import type { SetupSheetData } from './components/SetupSheetModal';

/**
 * Resolve product photo URLs reliably across deployments & tunnel rotations:
 * - Static `/hero-img/*` files are served directly from Firebase Hosting CDN (zero latency, never break)
 * - Stale `trycloudflare.com` or `localhost` URLs saved in older chats are rewritten automatically
 *   to static `/hero-img/*` or current `${API_BASE}/shop-img/*`.
 */
export function resolveImgUrl(url: string, alt?: string): string {
  if (!url) return '/favicon.svg';

  // Rewrite any hero-img URL (including old trycloudflare.com or localhost URLs) to static hosting CDN
  const heroMatch = url.match(/\/hero-img\/((?:hero_\d+|prod_[a-z0-9_]+)\.[a-z]+)$/i) || url.match(/^((?:hero_\d+|prod_[a-z0-9_]+)\.[a-z]+)$/i);
  if (heroMatch) {
    return `/hero-img/${heroMatch[1]}`;
  }

  // Rewrite any shop-img URL (including stale trycloudflare.com or localhost) to current API_BASE
  const shopMatch = url.match(/\/shop-img\/([^?#]+)$/i);
  if (shopMatch) {
    const p = `/shop-img/${shopMatch[1]}`;
    return API_BASE ? `${API_BASE}${p}` : p;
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
    return API_BASE ? `${API_BASE}${p}` : p;
  }
  return url;
}

/**
 * Parse a structured workshop SetupSheet from an engineering Markdown answer.
 * Returns null for greetings, short replies, or clarification questions without an actual plan.
 */
export function parseSetupSheetFromMarkdown(text: string): SetupSheetData | null {
  if (!text || text.length < 350) return null;
  // Require at least one concrete engineering signal (OP/process plan, clamping system, or table)
  const hasPlanSignal =
    /\b(OP\s*10|OP\s*20|Arbeitsplan|Process\s*plan|Spannmittel|SPANNTOP|TOPlus|InoFlex|MANDO|MANOK|centroteX|Schnittdaten|Stückliste)\b/i.test(text);
  if (!hasPlanSignal) return null;

  // Extract Title
  const titleMatch = text.match(/^#{1,3}\s+(.+)$/m) || text.match(/Auslegung.*?:?\s*([^\n]+)/i);
  const title = titleMatch
    ? titleMatch[1].replace(/^[#*\s]+|[*\s]+$/g, '').trim().slice(0, 90)
    : 'HAINBUCH Werkstatt-Einrichteblatt';

  // Extract Drawing No — never invent one.
  const dwgMatch = text.match(/(?:Zeichnungs-?Nr\.?|Drawing\s*No\.?)[:\s]+([A-Za-z0-9._/-]{3,32})/i);
  const drawingNo = dwgMatch ? dwgMatch[1].replace(/[.,;)]+$/, '') : undefined;

  // Extract Material — never invent one.
  const matMatch = text.match(/(?:Werkstoff|Material)[:\s*]+([^\n|;,]{2,48})/i);
  const material = matMatch ? matMatch[1].replace(/[*`]/g, '').trim() : undefined;

  // Extract Quantity — never invent one.
  const qtyMatch = text.match(/(?:Losgröße|Menge|Stückzahl|Batch\s*size)[:\s*]+([0-9][0-9.,]*)/i);
  const quantity = qtyMatch ? parseInt(qtyMatch[1].replace(/[.,]/g, ''), 10) : undefined;

  // Extract Zero Points (only what is present or clearly OP 10 / OP 20)
  const zeroPoints: { id: string; desc: string; val: string }[] = [];
  if (/G54|OP\s*10/i.test(text)) {
    zeroPoints.push({ id: 'G54 (OP 10)', desc: 'Planfläche Stirnseite / WKS', val: 'Z0 = 0,0 mm / X0 = Mitte' });
  }
  if (/G55|OP\s*20/i.test(text)) {
    zeroPoints.push({ id: 'G55 (OP 20)', desc: 'Anschlagfläche / 2. Aufspannung', val: 'Z0 = Fertigmaß' });
  }

  // Extract Clamping Info — neutral fallbacks, never invented specifics.
  let mainSystem = '—';
  if (/SPANNTOP\s+mini/i.test(text)) mainSystem = 'SPANNTOP mini';
  else if (/SPANNTOP/i.test(text)) mainSystem = 'SPANNTOP nova Kombi';
  else if (/TOPlus\s+mini/i.test(text)) mainSystem = 'TOPlus mini';
  else if (/TOPlus/i.test(text)) mainSystem = 'TOPlus';
  else if (/InoFlex/i.test(text)) mainSystem = 'InoFlex 4-Backenfutter';
  else if (/MANOK/i.test(text)) mainSystem = 'MANOK plus Stationärspanner';
  else if (/MANDO/i.test(text)) mainSystem = 'MANDO Spanndorn';
  else if (/MAXXOS/i.test(text)) mainSystem = 'MAXXOS Spanndorn';
  else if (/HYDROK/i.test(text)) mainSystem = 'HYDROK';
  else if (/TOROK/i.test(text)) mainSystem = 'TOROK';

  let colletOrJaw = '—';
  const colletMatch = text.match(/(?:Spannkopf|Segmentspannbüchse|Aufsatzbacken|Spannzange)[^\n,|]{0,45}/i);
  if (colletMatch) colletOrJaw = colletMatch[0].replace(/[*`]/g, '').trim();

  const pressMatch = text.match(/(\d{1,2}(?:[.,]\d)?\s*(?:–|-)?\s*\d{0,2}\s*bar)/i);
  const rpmMatch = text.match(/(?:n_?max|max\.?\s*Drehzahl)[^0-9\n]{0,15}(\d[\d.,]*\s*(?:1\/min|min⁻¹|U\/min|rpm))/i);
  const forceMatch = text.match(/(?:Spannkraft|F_?sp)[^0-9\n]{0,15}(\d+(?:[.,]\d+)?\s*kN)/i);

  // Extract Tools & REAL cutting values from Markdown tables (no hardcoded fake vc/n/vf!)
  const tools: SetupSheetData['tools'] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && tools.length < 10; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('|') || /^\|[\s:|-]+\|?$/.test(line)) continue;
    const cells = line.replace(/^\||\|$/g, '').split('|').map(c => c.replace(/[*`]/g, '').trim());
    if (cells.length < 3) continue;
    const rowStr = cells.join(' ');
    // Skip table header rows
    if (/^(OP|Pos|Schritt|Step|Werkzeug|Tool|Merkmal)\b/i.test(cells[0]) && /(Werkzeug|Tool|Schnitt|Zeit|Time)/i.test(rowStr)) continue;
    // Detect operation/tool row if it contains cutting speed/feed/rpm or tool slot (T01)
    const vcM = rowStr.match(/v_?c\s*[=:]?\s*(\d+(?:[.,]\d+)?(?:\s*[–-]\s*\d+)?)/i);
    const nM = rowStr.match(/\bn\s*[=:]?\s*(\d[\d.,]*)/i);
    const fM = rowStr.match(/v_?f\s*[=:]?\s*(\d+(?:[.,]\d+)?)/i) || rowStr.match(/\bf\s*[=:]?\s*(\d+[.,]\d+)/i);
    const tSlotM = rowStr.match(/\b(T0?\d{1,2})\b/i);
    if (vcM || nM || tSlotM) {
      const slot = tSlotM ? tSlotM[1].toUpperCase() : `T${String(tools.length + 1).padStart(2, '0')}`;
      // Pick the most descriptive tool/operation cell
      const toolCell = cells.find(c => /(WSP|VHM|HM|CNMG|DNMG|VNMG|Bohr|Fräs|Dreh|Reib|Gewinde|Abstech|Schrupp|Schlicht|T0?\d)/i.test(c)) || cells[1] || cells[0];
      const insertM = rowStr.match(/\b((?:CNMG|DNMG|VNMG|WNMG|CCMT|DCMT|VCMT|VBMT|TNMG|SNMG|VHM|CBN|PKD|HSS)[A-Za-z0-9\s/-]{0,18})/i);
      tools.push({
        slot,
        type: toolCell.slice(0, 48),
        insert: insertM ? insertM[1].trim() : '—',
        vc: vcM ? vcM[1] : '—',
        n: nM ? nM[1] : '—',
        vf: fM ? fM[1] : '—',
      });
    }
  }

  // Extract BOM Items (only real HAINBUCH items or material numbers)
  const bom: SetupSheetData['bom'] = [];
  const seenBom = new Set<string>();
  const bomLines = text.match(/(?:[-*•]\s*(?:1x\s*)?(?:HAINBUCH\s+)?([^\n|]+))/gi) || [];
  let posCounter = 1;
  for (const bl of bomLines) {
    const clean = bl.replace(/^[-*•\s]+(?:1x\s*)?/, '').replace(/[*`]/g, '').trim();
    if (clean.length < 8 || clean.startsWith('http') || /Quellen|Schnittdaten|http/i.test(clean)) continue;
    const isHainbuchItem = /SPANNTOP|TOPlus|MANOK|InoFlex|MANDO|MAXXOS|HYDROK|TOROK|centroteX|monteq|DockLock|TestIt|Spannkopf|Segmentspannbüchse|Längsanschlag|Werkstückanschlag|Aufsatzbacken|Mat\.?-?Nr\.?\s*\d{5,}/i.test(clean);
    if (!isHainbuchItem) continue;

    const isCollet = /Spannkopf|Spannbüchse|Aufsatzbacken/i.test(clean);
    const isChuck = /Futter|SPANNTOP|TOPlus|MANOK|InoFlex|MANDO|MAXXOS|HYDROK|TOROK/i.test(clean);
    const isStop = /Anschlag|vario/i.test(clean);
    const isChanger = /Wechsel|monteq|centroteX|DockLock/i.test(clean);

    let category = 'Zubehör & Vorrichtung';
    if (isChuck) category = 'Hauptspannmittel';
    else if (isCollet) category = 'Spannelement';
    else if (isStop) category = 'Werkstückanschlag';
    else if (isChanger) category = 'Schnellwechselsystem';

    // Extract real HAINBUCH material numbers (5–8 digits) — never invent one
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
    if (bom.length >= 8) break;
  }

  return {
    title,
    drawingNo,
    material,
    quantity,
    zeroPoints,
    clamping: {
      system: mainSystem,
      colletOrJaw,
      pressureBar: pressMatch ? pressMatch[1] : '—',
      forceKn: forceMatch ? forceMatch[1] : '—',
      maxRpm: rpmMatch ? rpmMatch[1] : '—',
    },
    tools,
    bom,
  };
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
