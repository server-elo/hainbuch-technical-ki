import React, { useState } from 'react';
import { Copy, Check, ExternalLink, Maximize2 } from 'lucide-react';
import { resolveImgUrl } from '../../utils';

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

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
          {lang || 'text'}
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
        <pre className="whitespace-pre leading-relaxed">{code}</pre>
      </div>
    </div>
  );
}

/** Interactive HAINBUCH Product Spotlight Card for inline Markdown product photos. */
function ProductSpotlightCard({
  src,
  alt,
  onPreviewImage,
  compact = false,
}: {
  src: string;
  alt: string;
  onPreviewImage?: (src: string, alt?: string) => void;
  compact?: boolean;
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const label = alt || 'HAINBUCH Spannmittel';
  const shopUrl = `https://shop.hainbuch.com/search?q=${encodeURIComponent(label.replace(/HAINBUCH\s*/i, '').trim())}`;

  return (
    <div
      className={
        compact
          ? 'flex flex-col justify-between gap-2.5 p-3 rounded-2xl border border-neutral-200/90 bg-gradient-to-br from-white to-neutral-50/80 shadow-xs hover:shadow-md hover:border-red-200 transition-all w-full h-full group'
          : 'my-3 inline-flex flex-col sm:flex-row items-stretch sm:items-center gap-3 p-2.5 sm:p-3 rounded-2xl border border-neutral-200/90 bg-gradient-to-br from-white to-neutral-50/80 shadow-xs hover:shadow-md hover:border-red-200 transition-all max-w-md group'
      }
    >
      <button
        type="button"
        onClick={() => onPreviewImage?.(src, label)}
        className={`relative rounded-xl bg-white border border-neutral-100 flex items-center justify-center p-2 shrink-0 overflow-hidden cursor-zoom-in ${
          compact ? 'w-full h-28' : 'w-full sm:w-32 h-28 sm:h-24'
        }`}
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
        const imgSafe =
          !rawSrc.startsWith('//') &&
          !/^data:image\/svg/i.test(rawSrc) &&
          /^(https?:\/\/|\/|data:image\/)/i.test(rawSrc);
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
          const safe = !href.startsWith('//') && /^(https?:\/\/|\/|#)/i.test(href);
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

  const isStandaloneImg = (line: string) => /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line.trim());

  const isRoiTrigger = (trimmed: string) =>
    /^#{2,4}\s+.*\b(Rüstzeit|Ersparnis|ROI|Wirtschaftlichkeit|Einsparung|Payback|Cost\s*saving)/i.test(trimmed) ||
    /^\*\*(?:Rüstzeit|ROI|Wirtschaftlichkeit|Ersparnis|Payback)/i.test(trimmed);

  const renderBlockRange = (slice: string[], keyPrefix: string, allowGrouping: boolean): React.ReactNode[] => {
    const blocks: React.ReactNode[] = [];
    let i = 0;
    while (i < slice.length) {
      const t = slice[i].trim();
      if (!t) {
        blocks.push(<div key={`${keyPrefix}-s${i}`} className="h-1" />);
        i++;
        continue;
      }

      // Horizontal rules (--- or ***)
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
        blocks.push(<hr key={`${keyPrefix}-hr${i}`} className="my-3.5 border-neutral-200/80" />);
        i++;
        continue;
      }

      // Fenced Code Blocks (e.g. ```text)
      if (t.startsWith('```')) {
        const lang = t.slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < slice.length && !slice[i].trim().startsWith('```')) {
          codeLines.push(slice[i]);
          i++;
        }
        if (i < slice.length && slice[i].trim().startsWith('```')) {
          i++;
        }
        blocks.push(<CodeBlock key={`${keyPrefix}-c${i}`} lang={lang} code={codeLines.join('\n')} />);
        continue;
      }

      // ROI / Ersparnis Emerald Callout Box
      if (allowGrouping && isRoiTrigger(t)) {
        const start = i;
        const roiHeaderMatch = t.match(/^#{2,4}\s+(.+)$/);
        const innerLines: string[] = [];
        let nonEmptyRoi = 0;
        if (roiHeaderMatch) {
          i++;
        }
        while (i < slice.length) {
          const cur = slice[i].trim();
          if (i > start && (/^#{1,4}\s+/.test(cur) || /^(-{3,}|\*{3,}|_{3,})$/.test(cur))) break;
          if (i > start && /^(?:\*\*)?(?:Quellen|📚)/i.test(cur)) break;
          innerLines.push(slice[i]);
          if (cur) nonEmptyRoi++;
          i++;
          if (nonEmptyRoi >= 12) break;
        }
        // Failsafe: guarantee forward progress so malformed lines can never infinite-loop
        if (i === start) {
          innerLines.push(slice[i]);
          i++;
        }
        const roiTitle = roiHeaderMatch ? roiHeaderMatch[1] : null;
        blocks.push(
          <div
            key={`${keyPrefix}-roi${start}`}
            className="my-3 rounded-2xl border border-emerald-200/90 bg-emerald-50/75 px-3.5 sm:px-4 py-3 text-neutral-800 shadow-2xs"
          >
            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-700 mb-1">
              <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
              <span>{roiTitle ? renderInline(roiTitle) : 'ROI & Rüstzeit-Check'}</span>
            </div>
            <div className="space-y-1">
              {renderBlockRange(innerLines, `${keyPrefix}-roib${start}`, false)}
            </div>
          </div>
        );
        continue;
      }

      // Group 2-3 consecutive ### solution sub-sections containing images into a clean multi-column grid
      if (allowGrouping && /^###\s+/.test(t)) {
        const groups: { title: string; body: string[]; nextIdx: number }[] = [];
        let cursor = i;
        while (cursor < slice.length && groups.length < 3) {
          while (
            cursor < slice.length &&
            (!slice[cursor].trim() || /^(-{3,}|\*{3,}|_{3,})$/.test(slice[cursor].trim()))
          ) {
            cursor++;
          }
          if (cursor >= slice.length) break;
          const hCur = slice[cursor].trim().match(/^###\s+(.+)$/);
          if (!hCur || isRoiTrigger(slice[cursor].trim())) break;
          const body: string[] = [];
          let nonEmpty = 0;
          let j = cursor + 1;
          while (j < slice.length) {
            const nt = slice[j].trim();
            if (/^#{1,3}\s+/.test(nt) || /^(-{3,}|\*{3,}|_{3,})$/.test(nt) || nt.startsWith('|')) break;
            body.push(slice[j]);
            if (nt) nonEmpty++;
            j++;
            if (nonEmpty > 14) break;
          }
          const hasImg = body.some((l) => Boolean(isStandaloneImg(l)));
          if (!hasImg || nonEmpty > 14) break;
          groups.push({ title: hCur[1], body, nextIdx: j });
          cursor = j;
        }
        if (groups.length >= 2) {
          blocks.push(
            <div
              key={`${keyPrefix}-sgrid${i}`}
              className={`grid grid-cols-1 md:grid-cols-2 ${
                groups.length === 3 ? 'xl:grid-cols-3' : ''
              } gap-3 my-3`}
            >
              {groups.map((g, gi) => (
                <div
                  key={`${keyPrefix}-scard${i}-${gi}`}
                  className="rounded-2xl border border-neutral-200/90 bg-white p-3.5 shadow-2xs flex flex-col gap-1.5"
                >
                  <p className="font-bold text-neutral-950 text-[13px] tracking-tight border-b border-neutral-100 pb-1.5">
                    {renderInline(g.title)}
                  </p>
                  <div className="space-y-1 flex-1">
                    {renderBlockRange(g.body, `${keyPrefix}-sg${i}-${gi}`, false)}
                  </div>
                </div>
              ))}
            </div>
          );
          i = cursor;
          continue;
        }
      }

      // Group consecutive standalone product images (e.g. comparison photos) into 2/3-col grid
      if (isStandaloneImg(t)) {
        const imgs: { src: string; alt: string }[] = [];
        let j = i;
        while (j < slice.length) {
          const jt = slice[j].trim();
          if (!jt) {
            j++;
            continue;
          }
          const im = isStandaloneImg(jt);
          if (!im) break;
          const rawSrc = im[2].trim();
          if (/^(https?:\/\/|\/|data:image\/)/i.test(rawSrc)) {
            imgs.push({ src: resolveImgUrl(rawSrc, im[1]), alt: im[1] });
          }
          j++;
        }
        if (imgs.length >= 2 && allowGrouping) {
          blocks.push(
            <div
              key={`${keyPrefix}-igrid${i}`}
              className={`grid grid-cols-1 sm:grid-cols-2 ${
                imgs.length >= 3 ? 'lg:grid-cols-3' : ''
              } gap-2.5 my-3`}
            >
              {imgs.map((im, ii) => (
                <ProductSpotlightCard
                  key={`${keyPrefix}-icard${i}-${ii}`}
                  src={im.src}
                  alt={im.alt}
                  onPreviewImage={onPreviewImage}
                  compact
                />
              ))}
            </div>
          );
          i = j;
          continue;
        }
        if (imgs.length === 1) {
          blocks.push(
            <div key={`${keyPrefix}-isingle${i}`} className="my-1">
              <ProductSpotlightCard
                src={imgs[0].src}
                alt={imgs[0].alt}
                onPreviewImage={onPreviewImage}
                compact={!allowGrouping}
              />
            </div>
          );
          i++;
          continue;
        }
      }

      // Markdown Tables with mobile-optimized horizontal scrolling
      if (t.startsWith('|') && i + 1 < slice.length && /^\|?[\s:|-]+\|[\s:|-]*$/.test(slice[i + 1].trim())) {
        const rows: string[][] = [];
        const head = splitTableRow(t);
        i += 2;
        while (i < slice.length && slice[i].trim().startsWith('|')) {
          rows.push(splitTableRow(slice[i]));
          i++;
        }
        blocks.push(
          <div key={`${keyPrefix}-t${i}`} className="overflow-x-auto my-3 -mx-1 sm:mx-0 rounded-xl border border-neutral-200/90 shadow-2xs bg-white scroll-thin">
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
          <p key={`${keyPrefix}-h${i}`} className={cls}>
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
          <blockquote key={`${keyPrefix}-q${i}`} className="border-l-2 border-red-500 pl-3 py-1 my-2 text-neutral-600 bg-neutral-50 rounded-r-lg">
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
          <p key={`${keyPrefix}-ol${i}`} className="pl-6 relative text-neutral-800">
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
          <p key={`${keyPrefix}-l${i}`} className="pl-4 relative text-neutral-800">
            <span className="absolute left-1 text-red-600 font-bold">•</span>
            {renderInline(t.replace(/^[-*•]\s+/, ''))}
          </p>
        );
        i++;
        continue;
      }

      blocks.push(<p key={`${keyPrefix}-p${i}`} className="text-neutral-800">{renderInline(slice[i])}</p>);
      i++;
    }
    return blocks;
  };

  const lines = text.split('\n');
  return <div className="text-sm leading-relaxed space-y-1.5">{renderBlockRange(lines, 'm', true)}</div>;
}

export default MessageText;
