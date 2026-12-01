import React, { useState } from 'react';
import { FileDown, ThumbsUp, ThumbsDown, Copy, Check } from 'lucide-react';
import type { ChatMessage } from '../../types';
import { T } from '../../i18n';
import { apiFetch, getApiBase, apiHeaders } from '../../config';

export const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const nl2br = (s: string) => esc(s).replace(/\n/g, '<br>');

/** Flatten a model message (text + structured workholding dossier) to plain text for clipboard/print. */
export function messageToText(msg: ChatMessage, _t?: (typeof T)[keyof typeof T]): string {
  const out: string[] = [];
  for (const part of msg.parts) if (part.text) out.push(part.text);
  const d = msg.analysis?.clampingDossier;
  if (d?.bom?.length && !out.join('\n').includes('100')) {
    out.push('\nHAINBUCH Stückliste (BOM):');
    for (const b of d.bom) {
      out.push(`- Pos ${b.pos}: ${b.matNr ? `[${b.matNr}] ` : ''}${b.name} (${b.category})`);
    }
  }
  return out.join('\n');
}

/** Standalone A4 print view of one answer — browser print dialog → PDF. */
export function buildPrintHtml(msg: ChatMessage, t: (typeof T)[keyof typeof T]): string {
  const a = msg.analysis;
  const d = a?.clampingDossier;
  const text = msg.parts.map(p => p.text || '').filter(Boolean).join('\n');
  const card = (title: string, body: string) =>
    `<div class="card"><div class="label">${esc(title)}</div>${body}</div>`;
  let body = `<p class="msg">${nl2br(text)}</p>`;

  if (d) {
    const apiBase = getApiBase();
    const imgSrc = d.clamping.image
      ? (d.clamping.image.startsWith('/hero-img/') ? d.clamping.image : `${apiBase}${d.clamping.image}`)
      : '';
    body += card(
      t.setupSheet || 'HAINBUCH Spann-Datenblatt',
      (imgSrc ? `<img class="prod" src="${esc(imgSrc)}">` : '') +
      `<p><b>${esc(d.clamping.system)}</b>${d.clamping.size ? ` (${esc(d.clamping.size)})` : ''} · ${esc(d.clamping.colletOrJaw)}</p>` +
      `<p class="dim">F_sp: ${esc(d.clamping.forceKn)} · n_max: ${esc(d.clamping.maxRpm)}${d.clamping.runout ? ` · Rundlauf: ${esc(d.clamping.runout)}` : ''}</p>` +
      (d.bom?.length
        ? `<table><thead><tr><th>Pos</th><th>Art.-Nr.</th><th>Bezeichnung</th><th>Kategorie</th></tr></thead><tbody>${d.bom.map(b =>
            `<tr><td>${b.pos}</td><td><b>${esc(b.matNr || '—')}</b></td><td>${esc(b.name)}</td><td>${esc(b.category)}</td></tr>`
          ).join('')}</tbody></table>`
        : '')
    );
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>HAINBUCH Technical Advisor</title><style>
    body{font-family:Inter,-apple-system,Helvetica,Arial,sans-serif;color:#262626;font-size:11px;line-height:1.5;margin:24px}
    .head{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px solid #d40511;padding-bottom:8px;margin-bottom:14px}
    .brand{color:#d40511;font-weight:900;font-size:20px;letter-spacing:-0.5px}
    .card{border:1px solid #e5e5e5;border-radius:6px;padding:10px 12px;margin:10px 0;page-break-inside:avoid}
    .label{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#d40511;margin-bottom:4px}
    table{width:100%;border-collapse:collapse;margin-top:6px}td,th{padding:4px 6px;border-bottom:1px solid #f0f0f0;text-align:left;vertical-align:top}
    .dim{color:#666;font-size:10px}
    .prod{float:right;max-width:130px;max-height:100px;object-fit:contain;margin-left:10px}
    .msg{white-space:normal}
    .foot{margin-top:16px;color:#999;font-size:9px;border-top:1px solid #eee;padding-top:6px}
    @page{margin:14mm}
  </style></head><body>
    <div class="head"><span class="brand">HAINBUCH</span><span>Technical Advisor · ${new Date().toLocaleDateString('de-DE')}</span></div>
    ${body}
    <div class="foot">Automatisch erstellte Auslegung — Richtwerte ohne Gewähr. Verbindliche Angaben nur über das offizielle HAINBUCH-Angebot.</div>
  </body></html>`;
}

export function PdfButton({ msg, t }: { msg: ChatMessage; t: (typeof T)[keyof typeof T] }) {
  const openPrint = () => {
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(buildPrintHtml(msg, t));
    w.document.close();
    setTimeout(() => { w.focus(); w.print(); }, 700);
  };
  return (
    <button
      onClick={openPrint}
      title="PDF"
      className="tap flex items-center gap-1 text-[11px] text-neutral-400 hover:text-red-600 transition-colors cursor-pointer"
    >
      <FileDown size={12} />
      PDF
    </button>
  );
}

export function FeedbackButtons({ getText, conversationId }: { getText: () => string; conversationId?: string | null }) {
  const [sent, setSent] = useState<'up' | 'down' | null>(null);
  const send = (rating: 'up' | 'down') => {
    if (sent) return;
    setSent(rating);
    apiFetch('/api/feedback', {
      method: 'POST',
      headers: apiHeaders(),
      body: JSON.stringify({ rating, message: getText().slice(0, 2000), conversationId: conversationId || undefined }),
    }).catch(() => { /* feedback is best-effort */ });
  };
  return (
    <div className="flex items-center gap-1.5">
      <button
        onClick={() => send('up')}
        aria-label="+1"
        className={`tap transition-colors ${sent === 'up' ? 'text-green-600' : sent ? 'text-neutral-200' : 'text-neutral-400 hover:text-green-600'}`}
      >
        <ThumbsUp size={12} />
      </button>
      <button
        onClick={() => send('down')}
        aria-label="-1"
        className={`tap transition-colors ${sent === 'down' ? 'text-red-600' : sent ? 'text-neutral-200' : 'text-neutral-400 hover:text-red-600'}`}
      >
        <ThumbsDown size={12} />
      </button>
    </div>
  );
}

export function CopyButton({ getText, labels }: { getText: () => string; labels: { copy: string; copied: string } }) {
  const [copied, setCopied] = useState(false);
  const handle = () => {
    navigator.clipboard.writeText(getText());
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <button
      onClick={handle}
      aria-label={labels.copy}
      className="tap flex items-center gap-1 text-[11px] text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
    >
      {copied ? <Check size={12} className="text-green-600" /> : <Copy size={12} />}
      {copied ? labels.copied : labels.copy}
    </button>
  );
}
