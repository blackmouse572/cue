import { readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import type { ResolvedCursor } from './overlay.ts';
import type { CursorOptions } from './schema.ts';

const MIME: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

/** Turn a file path into a data: URL so the page can load it regardless of origin/CSP. */
export function cursorDataUrl(src: string, baseDir = process.cwd()): string {
  if (/^(data|https?):/i.test(src)) return src;
  const file = resolve(baseDir, src);
  const mime = MIME[extname(file).toLowerCase()];
  if (!mime) throw new Error(`cursor.src: unsupported image type "${extname(file)}" (use .svg or .png)`);
  return `data:${mime};base64,${readFileSync(file).toString('base64')}`;
}

/** Fill defaults (size, hotspot per style) and load `src`. `false` = no cursor. */
export function resolveCursor(opt: boolean | CursorOptions | undefined, baseDir?: string): ResolvedCursor | false {
  if (opt === false) return false;
  const o: CursorOptions = opt === true || opt === undefined ? {} : opt;
  const style = o.style ?? (o.src ? 'custom' : 'macos');
  const size = o.size ?? (style === 'dot' ? 20 : 26);
  const hotspot: [number, number] =
    o.hotspot ?? (style === 'dot' ? [size / 2, size / 2] : style === 'custom' ? [0, 0] : [(3 / 28) * size, (2 / 28) * size]);
  if (style === 'custom' && !o.src) throw new Error('cursor: style custom needs src');
  return {
    style,
    src: o.src ? cursorDataUrl(o.src, baseDir) : undefined,
    size,
    hotspot,
    color: o.color ?? (style === 'dot' ? 'rgba(17,17,17,.55)' : '#111'),
    clickEffect: o.clickEffect ?? 'ripple',
  };
}
