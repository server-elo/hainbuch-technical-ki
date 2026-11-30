import React, { useState } from 'react';
import { Copy, Check, ExternalLink, Maximize2 } from 'lucide-react';
import { resolveImgUrl } from '../../utils';

/** Lightweight CNC / G-Code syntax highlighting for Sinumerik, Fanuc & Heidenhain blocks. */
function highlightGcodeLine(line: string, key: number): React.ReactNode {
  // Split comment (;... or (...)) from code portion
  const commentIdx = line.search(/;|\(/);
  const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
  const commentPart = commentIdx >= 0 ? line.slice(commentIdx) : '';

  const tokens = codePart.split(/(\b(?:G\d{1,3}(?:\.\d)?|M\d{1,3}|CYCLE\d+|N\d+|[XYZIJKRFSUTD][+-]?\d*(?:\.\d+)?)\b)/g);

  return (
    <div key={key} className="leading-relaxed">
      {tokens.map((tok, i) => {
        if (!tok) return null;
        if (/^(?:G\d|CYCLE\d)/i.test(tok)) {
          return <span key={i} className="text-amber-300 font-semibold">{tok}</span>;
        }
        if (/^M\d/i.test(tok)) {
          return <span key={i} className="text-rose-400 font-semibold">{tok}</span>;
        }
        if (/^N\d/i.test(tok)) {
          return <span key={i} className="text-neutral-500">{tok}</span>;
        }
        if (/^[XYZIJKRFSUTD][+-]?\d/i.test(tok)) {
          return <span key={i} className="text-sky-300">{tok}</span>;
        }
        return <span key={i}>{tok}</span>;
      })}
      {commentPart && <span className="text-emerald-400/80 italic">{commentPart}</span>}
    </div>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const isCnc = /^(gcode|nc|cnc|iso|sinumerik|heidenhain|fanuc)$/i.test(lang)
    || /\b(G0[0123]|G7[016]|G9[067]|M0[3458]|CYCLE\d+)\b/.test(code);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl bg-neutral-950 text-neutral-100 border border-neutral-800 shadow-sm -mx-1 sm:mx-0">
      <div className="flex items-center justify-between px-3 py-1.5 bg-neutral-900 border-b border-neutral-800 text-[10px] font-mono text-neutral-400">
        <span className="uppercase tracking-wider flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
          {lang || (isCnc ? 'CNC / G-Code' : 'code')}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-neutral-300 hover:text-white transition-colors cursor-pointer px-2 py-0.5 rounded hover:bg-neutral-800"
        >
          {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
          <span>{copied ? 'Kopiert' : 'Copy'}</span>
        </button>
      </div>
      <div className="overflow-x-auto p-3 font-mono text-xs scroll-thin">
        {isCnc ? (
          <pre className="whitespace-pre">{code.split('\n').map(highlightGcodeLine)}</pre>
        ) : (
          <pre className="whitespace-pre leading-relaxed">{code}</pre>
        )}
      </div>
    </div>
  );
}

/** Interactive HAINBUCH Product Spotlight Card for inline Markdown product photos. */
function ProductSpotlightCard({
  src,
  alt,
  onPreviewImage,
}: {
  src: string;
  alt: string;
  onPreviewImage?: (src: string, alt?: string) => void;
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const label = alt || 'HAINBUCH Spannmittel';
  const shopUrl = `https://shop.hainbuch.com/search?q=${encodeURIComponent(label.replace(/HAINBUCH\s*/i, '').trim())}`;

  return (
    <div className="my-3 inline-flex flex-col sm:flex-row items-stretch sm:items-center gap-3 p-2.5 sm:p-3 rounded-2xl border border-neutral-200/90 bg-gradient-to-br from-white to-neutral-50/80 shadow-xs hover:shadow-md hover:border-red-200 transition-all max-w-md group">
      <button
        type="button"
        onClick={() => onPreviewImage?.(src, label)}
        className="relative w-full sm:w-32 h-28 sm:h-24 rounded-xl bg-white border border-neutral-100 flex items-center justify-center p-2 shrink-0 overflow-hidden cursor-zoom-in"
      >
        <img
          src={src}
          alt={label}
          loading="lazy"
          onError={() => setHidden(true)}
          className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform duration-300"
        />
        <span className="absolute bottom-1.5 right-1.5 p-1 rounded-md bg-neutral-900/70 text-white opacity-0 group-hover:opacity-100 transition-opacity">
          <Maximize2 size={10} />
        </span>
      </button>
      <div className="min-w-0 flex-1 flex flex-col justify-between gap-2 px-1">
        <div>
          <span className="text-[9px] font-black uppercase tracking-widest text-red-600 block">
            HAINBUCH ORIGINAL
          </span>
          <span className="text-xs font-bold text-neutral-900 leading-snug line-clamp-2 block mt-0.5">
            {label}
          </span>
        </div>
        <div className="flex items-center gap-2 no-print">
          <a
            href={shopUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold transition-colors shadow-2xs"
          >
            <span>Shop</span>
            <ExternalLink size={10} />
          </a>
          {onPreviewImage && (
            <button
              type="button"
              onClick={() => onPreviewImage(src, label)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-neutral-200 hover:border-neutral-400 text-neutral-600 text-[11px] font-medium transition-colors cursor-pointer"
            >
              Zoom
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map(c => c.trim());
}

export function MessageText({
  text,
  onPreviewImage,
}: {
  text: string;
  onPreviewImage?: (src: string, alt?: string) => void;
}) {
  const renderStyledText = (plain: string, keyPrefix: string): React.ReactNode[] => {
    const tokens = plain.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g);
    return tokens.map((tok, ti) => {
      if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
        return (
          <code
            key={`${keyPrefix}-c${ti}`}
            className="px-1.5 py-0.5 mx-0.5 rounded bg-neutral-100 border border-neutral-200/80 font-mono text-[12px] text-neutral-800"
          >
            {tok.slice(1, -1)}
          </code>
        );
      }
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        return (
          <strong key={`${keyPrefix}-b${ti}`} className="font-semibold text-neutral-900">
            {tok.slice(2, -2)}
          </strong>
        );
      }
      if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2 && !tok.startsWith('**')) {
        return (
          <em key={`${keyPrefix}-e${ti}`} className="italic text-neutral-700">
            {tok.slice(1, -1)}
          </em>
        );
      }
      return tok;
    });
  };

  const renderInline = (s: string, insideTable = false): React.ReactNode[] => {
    const imgParts = s.split(/(!\[[^\]]*\]\([^)]+\))/g);
    const out: React.ReactNode[] = [];
    imgParts.forEach((chunk, ci) => {
      const img = chunk.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (img) {
        const rawSrc = img[2].trim();
        const imgSafe = /^(https?:\/\/|\/|data:image\/)/i.test(rawSrc);
        if (imgSafe) {
          const src = resolveImgUrl(rawSrc, img[1]);
          if (insideTable) {
            out.push(
              <img
                key={`i${ci}`}
                src={src}
                alt={img[1]}
                loading="lazy"
                onClick={onPreviewImage ? () => onPreviewImage(src, img[1]) : undefined}
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                className="block max-h-20 w-auto rounded border border-neutral-200 bg-white my-0.5 cursor-zoom-in"
              />
            );
          } else {
            out.push(
              <ProductSpotlightCard
                key={`i${ci}`}
                src={src}
                alt={img[1]}
                onPreviewImage={onPreviewImage}
              />
            );
          }
        } else {
          out.push(<span key={`i${ci}`}>{img[1]}</span>);
        }
        return;
      }
      chunk.split(/(\[[^\]]+\]\([^)]+\))/g).forEach((part, i) => {
        const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (link) {
          const href = link[2].trim();
          const safe = /^(https?:\/\/|\/|#)/i.test(href);
          out.push(
            safe ? (
              <a
                key={`a${ci}-${i}`}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-red-600 underline underline-offset-2 hover:text-red-700"
              >
                {link[1]}
              </a>
            ) : (
              <span key={`a${ci}-${i}`}>{link[1]}</span>
            )
          );
        } else {
          out.push(...renderStyledText(part, `t${ci}-${i}`));
        }
      });
    });
    return out;
  };

  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (!t) {
      blocks.push(<div key={`s${i}`} className="h-1" />);
      i++;
      continue;
    }

    // Horizontal rules (--- or ***)
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      blocks.push(<hr key={`hr${i}`} className="my-3.5 border-neutral-200/80" />);
      i++;
      continue;
    }

    // Fenced Code Blocks (e.g. ```gcode, ```nc, ```text)
    if (t.startsWith('```')) {
      const lang = t.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].trim().startsWith('```')) {
        i++;
      }
      blocks.push(<CodeBlock key={`c${i}`} lang={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // Markdown Tables with mobile-optimized horizontal scrolling
    if (t.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())) {
      const rows: string[][] = [];
      const head = splitTableRow(t);
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`t${i}`} className="overflow-x-auto my-3 -mx-1 sm:mx-0 rounded-xl border border-neutral-200/90 shadow-2xs bg-white scroll-thin">
          <table className="text-xs border-collapse w-full min-w-[460px]">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50">
                {head.map((c, ci) => (
                  <th key={ci} className="px-3 py-2 text-left font-bold text-neutral-800 tracking-tight">
                    {renderInline(c, true)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200/60">
              {rows.map((r, ri) => (
                <tr key={ri} className={ri % 2 === 1 ? 'bg-neutral-50/50 hover:bg-red-50/25 transition-colors' : 'hover:bg-red-50/25 transition-colors'}>
                  {r.map((c, ci) => (
                    <td key={ci} className="px-3 py-2 align-top text-neutral-700">
                      {renderInline(c, true)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings: H1 (#), H2 (##), H3 (###)
    const hMatch = t.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const cls = level === 1
        ? 'font-black text-neutral-950 mt-3.5 text-base sm:text-[17px] tracking-tight'
        : level === 2
          ? 'font-bold text-neutral-950 mt-4 text-[15px] tracking-tight border-b border-neutral-100 pb-1.5 flex items-center gap-2'
          : 'font-bold text-neutral-900 mt-3 text-sm tracking-tight';
      blocks.push(
        <p key={`h${i}`} className={cls}>
          {level === 2 && <span className="w-1 h-4 rounded-full bg-red-600 shrink-0" />}
          <span>{renderInline(hMatch[2])}</span>
        </p>
      );
      i++;
      continue;
    }

    // Blockquotes (> ...)
    if (t.startsWith('> ')) {
      blocks.push(
        <blockquote key={`q${i}`} className="border-l-2 border-red-500 pl-3 py-1 my-2 text-neutral-600 bg-neutral-50 rounded-r-lg">
          {renderInline(t.slice(2))}
        </blockquote>
      );
      i++;
      continue;
    }

    // Ordered lists (1. ..., 2. ...)
    const olMatch = t.match(/^(\d{1,2})\.\s+(.+)$/);
    if (olMatch) {
      blocks.push(
        <p key={`ol${i}`} className="pl-6 relative text-neutral-800">
          <span className="absolute left-0.5 text-red-600 font-mono font-semibold text-xs top-[1px]">{olMatch[1]}.</span>
          {renderInline(olMatch[2])}
        </p>
      );
      i++;
      continue;
    }

    // Unordered lists (- ..., * ..., • ...)
    if (/^[-*•]\s+/.test(t)) {
      blocks.push(
        <p key={`l${i}`} className="pl-4 relative text-neutral-800">
          <span className="absolute left-1 text-red-600 font-bold">•</span>
          {renderInline(t.replace(/^[-*•]\s+/, ''))}
        </p>
      );
      i++;
      continue;
    }

    blocks.push(<p key={`p${i}`} className="text-neutral-800">{renderInline(lines[i])}</p>);
    i++;
  }

  return <div className="text-sm leading-relaxed space-y-1.5">{blocks}</div>;
}

export default MessageText;
