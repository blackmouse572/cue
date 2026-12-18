// Pass/fail check of a delivered video: exists, > 3 s, and OCR (tesseract) of frames at 2 fps finds every expected caption.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Check {
  videoExists: boolean;
  durationS: number;
  found: string[];
  missing: string[];
  forbiddenFound: string[];
  pass: boolean;
  reason: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9@.]+/g, ' ').replace(/\s+/g, ' ').trim();

async function sh(cmd: string[]): Promise<string> {
  const p = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(p.stdout).text();
  await p.exited;
  return out;
}

export async function checkVideo(video: string, expect: { must: string[]; mustNot?: string[] }, keep: string): Promise<Check> {
  const fail = (reason: string, durationS = 0): Check => ({
    videoExists: existsSync(video),
    durationS,
    found: [],
    missing: expect.must,
    forbiddenFound: [],
    pass: false,
    reason,
  });
  if (!existsSync(video)) return fail('no demo.mp4');
  const durationS = Number(await sh(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video])) || 0;
  if (durationS <= 3) return fail(`too short (${durationS.toFixed(1)} s)`, durationS);

  const frames = join(keep, 'frames');
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames, { recursive: true });
  // Upscaled grayscale frames, plus copies keeping only near-white pixels (as black) so light-on-dark captions/toasts are read too
  const variants = ['scale=iw*2:-1,format=gray', "scale=iw*2:-1,format=gray,lut=y='if(gt(val,230),0,255)'", "scale=iw*3:-1,format=gray,lut=y='if(gt(val,210),0,255)'"];
  await Promise.all(variants.map((vf, v) => sh(['ffmpeg', '-v', 'error', '-i', video, '-vf', `fps=2,${vf}`, join(frames, `%04d-${v}.png`)])));
  const texts: string[] = [];
  for (const f of readdirSync(frames).filter((f) => f.endsWith('-0.png')).sort()) {
    const ocr = await Promise.all(variants.map((_, v) => sh(['tesseract', join(frames, f.replace('-0.png', `-${v}.png`)), '-', '--psm', '3'])));
    texts.push(norm(ocr.join(' ')));
  }
  writeFileSync(join(keep, 'ocr.txt'), texts.map((t, i) => `[${(i / 2).toFixed(1)}s] ${t}`).join('\n'));
  // Contact sheet for manual review (zoom / highlight quality isn't machine-checked)
  await sh(['ffmpeg', '-v', 'error', '-y', '-i', video, '-vf', `fps=${(16 / durationS).toFixed(4)},scale=480:-1,tile=4x4`, '-frames:v', '1', join(keep, 'contact.jpg')]);
  rmSync(frames, { recursive: true, force: true });

  const seen = (s: string) => texts.some((t) => t.includes(norm(s)));
  const found = expect.must.filter(seen);
  const missing = expect.must.filter((s) => !seen(s));
  const forbiddenFound = (expect.mustNot ?? []).filter(seen);
  const pass = missing.length === 0 && forbiddenFound.length === 0;
  const reason = pass ? 'ok' : [missing.length && `missing: ${missing.join(' | ')}`, forbiddenFound.length && `forbidden: ${forbiddenFound.join(' | ')}`].filter(Boolean).join('; ');
  return { videoExists: true, durationS: Math.round(durationS * 10) / 10, found, missing, forbiddenFound, pass, reason };
}
