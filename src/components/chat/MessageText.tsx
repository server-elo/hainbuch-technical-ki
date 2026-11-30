import React, { useState } from 'react';
import { Copy, Check } from 'lucide-react';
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
    <div className="my-2.5 overflow-hidden rounded-xl bg-neutral-900 text-neutral-100 border border-neutral-800 shadow-sm -mx-1 sm:mx-0">
      <div className="flex items-center justify-between px-3 py-1.5 bg-neutral-800/80 border-b border-neutral-700/60 text-[10px] font-mono text-neutral-400">
        <span className="uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-neutral-300 hover:text-white transition-colors cursor-pointer px-1.5 py-0.5 rounded hover:bg-neutral-700/70"
        >
          {copied ? <Check size={11} className="text-green-400" /> : <Copy size={11} />}
          <span>{copied ? 'OK' : 'Copy'}</span>
        </button>
      </div>
      <div className="overflow-x-auto p-3 font-mono text-xs leading-relaxed scroll-thin">
        <pre className="whitespace-pre">{code}</pre>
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
    // Handle inline code (`...`), bold (**...**), and italic (*...*)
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

  const renderInline = (s: string): React.ReactNode[] => {
    const imgParts = s.split(/(!\[[^\]]*\]\([^)]+\))/g);
    const out: React.ReactNode[] = [];
    imgParts.forEach((chunk, ci) => {
      const img = chunk.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (img) {
        const rawSrc = img[2].trim();
        const imgSafe = /^(https?:\/\/|\/|data:image\/)/i.test(rawSrc);
        if (imgSafe) {
          const src = resolveImgUrl(rawSrc, img[1]);
          out.push(
            <img
              key={`i${ci}`}
              src={src}
              alt={img[1]}
              loading="lazy"
              onClick={onPreviewImage ? () => onPreviewImage(src, img[1]) : undefined}
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
              className={`block max-h-56 w-auto rounded-lg border border-neutral-200 bg-white my-1.5 shadow-sm ${onPreviewImage ? 'cursor-zoom-in hover:border-red-300 transition-colors' : ''}`}
            />
          );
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
      blocks.push(<hr key={`hr${i}`} className="my-3 border-neutral-200" />);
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
        i++; // skip closing fence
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
        <div key={`t${i}`} className="overflow-x-auto my-3 -mx-1 sm:mx-0 rounded-xl border border-neutral-200/90 shadow-sm bg-white scroll-thin">
          <table className="text-xs border-collapse w-full min-w-[460px]">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-100/80">
                {head.map((c, ci) => (
                  <th key={ci} className="px-3 py-2 text-left font-bold text-neutral-800 tracking-tight">
                    {renderInline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200/70">
              {rows.map((r, ri) => (
                <tr key={ri} className={ri % 2 === 1 ? 'bg-neutral-50/60 hover:bg-red-50/30 transition-colors' : 'hover:bg-red-50/30 transition-colors'}>
                  {r.map((c, ci) => (
                    <td key={ci} className="px-3 py-2 align-top text-neutral-700">
                      {renderInline(c)}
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
        ? 'font-black text-neutral-950 mt-3 text-base tracking-tight'
        : level === 2
          ? 'font-bold text-neutral-950 mt-3 text-[15px] tracking-tight border-b border-neutral-100 pb-1'
          : 'font-bold text-neutral-900 mt-2.5 text-sm tracking-tight';
      blocks.push(
        <p key={`h${i}`} className={cls}>
          {renderInline(hMatch[2])}
        </p>
      );
      i++;
      continue;
    }

    // Blockquotes (> ...)
    if (t.startsWith('> ')) {
      blocks.push(
        <blockquote key={`q${i}`} className="border-l-2 border-red-500 pl-3 py-0.5 my-1.5 text-neutral-600 bg-neutral-50/70 rounded-r">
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
