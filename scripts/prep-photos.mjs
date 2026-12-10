#!/usr/bin/env node
// Prepare a post's photos for committing to this (public) repo.
//
//   npm run photos -- <slug-or-folder> [--max 2400] [--quality 82] [--dry-run]
//
// `<slug-or-folder>` is a folder under src/assets/img/ (e.g. `life-in-new-york`)
// or any path. Every JPEG/PNG/WebP in it is rewritten in place:
//
// - resized so its longest edge is at most --max px. 2400 matches the largest
//   size the lightbox ever serves (MAX_LIGHTBOX_WIDTH in src/lib/images.ts),
//   so nothing visible is lost.
// - EXIF orientation baked into the pixels.
// - all metadata dropped (GPS location, camera, lens, etc.), except the
//   capture date (DateTimeOriginal), which is handy for grouping photos by
//   day, and the colour profile, so Display P3 iPhone photos keep their colour.
//
// Files already within --max and carrying no GPS are skipped, so running it
// twice does not recompress anything a second time.
import { readdir, rename, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const target = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const maxEdge = Number(flag('max', 2400));
const quality = Number(flag('quality', 82));
const dryRun = args.includes('--dry-run');

if (!target) {
  console.error('Usage: npm run photos -- <slug-or-folder> [--max 2400] [--quality 82] [--dry-run]');
  process.exit(1);
}

const dir = existsSync(target) ? target : path.join('src/assets/img', target);
if (!existsSync(dir)) {
  console.error(`No folder at ${target} or ${dir}`);
  process.exit(1);
}

// --- Minimal EXIF reader: just enough to find DateTimeOriginal and GPS. ---
// sharp hands back the raw EXIF block ("Exif\0\0" + a TIFF structure).
function readExif(buf) {
  const out = { dateTimeOriginal: undefined, hasGps: false };
  if (!buf || buf.length < 14) return out;
  const tiff = buf.subarray(buf.toString('latin1', 0, 4) === 'Exif' ? 6 : 0);
  const le = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const entries = (ifd) => {
    if (!ifd || ifd + 2 > tiff.length) return [];
    const n = u16(ifd);
    return Array.from({ length: n }, (_, i) => ifd + 2 + i * 12).filter((e) => e + 12 <= tiff.length);
  };
  try {
    let exifIfd = 0;
    for (const e of entries(u32(4))) {
      const tag = u16(e);
      if (tag === 0x8825 && u32(e + 8)) out.hasGps = true;
      if (tag === 0x8769) exifIfd = u32(e + 8);
    }
    for (const e of entries(exifIfd)) {
      if (u16(e) === 0x9003) {
        const len = u32(e + 4);
        const off = len > 4 ? u32(e + 8) : e + 8;
        out.dateTimeOriginal = tiff.toString('latin1', off, off + len).replace(/\0+$/, '');
      }
    }
  } catch {
    // Malformed EXIF: treat as unknown, and strip it anyway.
    out.hasGps = true;
  }
  return out;
}

const kb = (n) => `${Math.round(n / 1024)} KB`;
const files = (await readdir(dir)).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
const skippedHeic = (await readdir(dir)).filter((f) => /\.hei[cf]$/i.test(f));

let before = 0;
let after = 0;
let done = 0;

for (const name of files) {
  const file = path.join(dir, name);
  const size = (await stat(file)).size;
  const meta = await sharp(file).metadata();
  const exif = readExif(meta.exif);
  // Orientation 5–8 swaps width and height.
  const longest = Math.max(meta.width, meta.height);
  const needsResize = longest > maxEdge;
  const hasExtraMeta = exif.hasGps || (meta.orientation && meta.orientation !== 1);

  if (!needsResize && !hasExtraMeta) {
    before += size;
    after += size;
    continue;
  }

  let pipeline = sharp(file)
    .rotate()
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .keepIccProfile();
  if (exif.dateTimeOriginal) {
    pipeline = pipeline.withExif({ IFD2: { DateTimeOriginal: exif.dateTimeOriginal } });
  }
  const ext = path.extname(name).toLowerCase();
  if (ext === '.png') pipeline = pipeline.png({ compressionLevel: 9 });
  else if (ext === '.webp') pipeline = pipeline.webp({ quality });
  else pipeline = pipeline.jpeg({ quality, mozjpeg: true });

  const reasons = [needsResize && `${longest}px → ${maxEdge}px`, exif.hasGps && 'GPS removed']
    .filter(Boolean)
    .join(', ') || 'metadata stripped';

  if (dryRun) {
    console.log(`would fix  ${name}  (${reasons})`);
    continue;
  }

  const tmp = `${file}.tmp`;
  const info = await pipeline.toFile(tmp);
  await rename(tmp, file);
  before += size;
  after += info.size;
  done += 1;
  console.log(`fixed  ${name}  ${kb(size)} → ${kb(info.size)}  (${reasons})`);
}

for (const name of skippedHeic) {
  console.warn(`skipped ${name}: HEIC is not supported, export it as JPEG instead`);
}

if (!dryRun) {
  console.log(`\n${done} of ${files.length} photos rewritten in ${dir}; ${kb(before)} → ${kb(after)} total.`);
}
