import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const MAX_UNCOMPRESSED = 64 * 1024 * 1024;

export function decodeXmlEntities(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number.parseInt(num, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function stripHtml(html) {
  return decodeXmlEntities(String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function unzipEntry(file, entry) {
  try {
    const out = execFileSync('/usr/bin/unzip', ['-p', file, entry], { maxBuffer: MAX_UNCOMPRESSED, timeout: 30_000 });
    return out.toString('utf8');
  } catch {
    return '';
  }
}

function listZipEntries(file) {
  try {
    return execFileSync('/usr/bin/unzip', ['-Z1', file], { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 })
      .toString('utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

export function extractDocx(file) {
  const xml = unzipEntry(file, 'word/document.xml');
  if (!xml) return { text: '', confidence: 0.1, meta: { error: 'word/document.xml not found' } };
  const paragraphs = xml.split(/<\/w:p>/).map((p) => {
    const text = [...p.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => decodeXmlEntities(m[1])).join('');
    return text.trim();
  }).filter(Boolean);
  const tableRows = [...xml.matchAll(/<w:tr[\s\S]*?<\/w:tr>/g)].length;
  return { text: paragraphs.join('\n'), confidence: paragraphs.length ? 0.92 : 0.2, meta: { paragraphs: paragraphs.length, tableRows } };
}

export function extractPptx(file) {
  const entries = listZipEntries(file).filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e)).sort();
  const slides = [];
  for (const entry of entries) {
    const xml = unzipEntry(file, entry);
    const texts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXmlEntities(m[1])).filter(Boolean);
    if (texts.length) slides.push(texts.join(' '));
  }
  return { text: slides.map((s, i) => `[Slide ${i + 1}] ${s}`).join('\n\n'), confidence: slides.length ? 0.88 : 0.2, meta: { slides: slides.length } };
}

export function extractXlsx(file) {
  const entries = listZipEntries(file);
  if (!entries.length) return { text: '', confidence: 0.1, meta: { error: 'invalid xlsx archive' } };
  const shared = unzipEntry(file, 'xl/sharedStrings.xml');
  const strings = shared ? [...shared.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => decodeXmlEntities(x[1])).join('')) : [];
  const sheetEntries = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e)).sort();
  const sheets = [];
  for (const entry of sheetEntries) {
    const xml = unzipEntry(file, entry);
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cellMatch of rowMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2];
        const type = /t="([^"]+)"/.exec(attrs)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (type === 's' && v !== undefined) cells.push(strings[Number(v)] ?? '');
        else if (type === 'inlineStr') cells.push([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1])).join(''));
        else if (v !== undefined) cells.push(decodeXmlEntities(v));
      }
      if (cells.some((c) => String(c).trim())) rows.push(cells.join('\t'));
    }
    if (rows.length) sheets.push(`[Sheet: ${path.basename(entry)}]\n${rows.join('\n')}`);
  }
  return { text: sheets.join('\n\n'), confidence: sheets.length ? 0.86 : 0.2, meta: { sheets: sheets.length, strings: strings.length } };
}

function decodePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (/[0-7]/.test(next)) {
      let oct = next;
      for (let j = 0; j < 2 && /[0-7]/.test(raw[i + 1]); j += 1) oct += raw[++i];
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else if (next === '\n') { /* line continuation */ }
    else out += next;
  }
  return out;
}

function decodePdfHex(raw) {
  const clean = raw.replace(/[^0-9a-f]/gi, '');
  if (!clean) return '';
  const bytes = Buffer.from(clean.length % 2 ? `${clean}0` : clean, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  return bytes.toString('latin1');
}

function pdfStringsFromContent(content) {
  const parts = [];
  for (const block of content.matchAll(/BT([\s\S]*?)ET/g)) {
    const b = block[1];
    for (const match of b.matchAll(/(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>)\s*(Tj|TJ|'|")/g)) {
      const token = match[1];
      let text = token.startsWith('(') ? decodePdfLiteral(token.slice(1, -1)) : decodePdfHex(token.slice(1, -1));
      if (text) parts.push(text);
    }
  }
  return parts.join(' ')
    .replace(/\s+/g, ' ')
    .replace(/([.!?])\s+/g, '$1\n')
    .trim();
}

export function extractPdf(buffer) {
  const streams = [];
  const raw = buffer.toString('latin1');
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  let inflated = 0;
  let totalInflated = 0;
  while ((match = streamRegex.exec(raw)) !== null) {
    const chunk = Buffer.from(match[1], 'latin1');
    if (chunk.length > 32 * 1024 * 1024) continue;
    let data = chunk;
    try {
      data = zlib.inflateSync(chunk);
      inflated += 1;
    } catch {
      try { data = zlib.inflateRawSync(chunk); inflated += 1; } catch { data = chunk; }
    }
    if (data.length > MAX_UNCOMPRESSED) continue;
    totalInflated += data.length;
    if (totalInflated > 96 * 1024 * 1024) break;
    const text = data.toString('latin1');
    if (text.includes('BT') || text.includes('Tj') || text.includes('TJ')) streams.push(text);
  }
  const text = streams.map(pdfStringsFromContent).filter(Boolean).join('\n\n').trim();
  const confidence = text.length > 500 ? 0.72 : text.length > 80 ? 0.55 : 0.15;
  return {
    text,
    confidence,
    meta: {
      streams: streams.length, inflated,
      ocrRequired: text.length < 80,
      note: text.length < 80 ? 'Little or no embedded PDF text found. Scanned/image PDFs require OCR, which is not configured.' : 'Embedded PDF text extracted heuristically; verify formatting-sensitive content.',
    },
  };
}

export function extractImageMeta(file, buffer, mime) {
  const info = { mime, bytes: buffer.length };
  if (mime === 'image/png' && buffer.length > 24) {
    info.width = buffer.readUInt32BE(16);
    info.height = buffer.readUInt32BE(20);
  } else if (mime === 'image/jpeg') {
    const soi = buffer.indexOf(Buffer.from([0xff, 0xd8]));
    if (soi === 0) {
      let i = 2;
      while (i < buffer.length - 9) {
        if (buffer[i] !== 0xff) { i += 1; continue; }
        const marker = buffer[i + 1];
        if ([0xc0, 0xc1, 0xc2].includes(marker)) {
          info.height = buffer.readUInt16BE(i + 5);
          info.width = buffer.readUInt16BE(i + 7);
          break;
        }
        const len = buffer.readUInt16BE(i + 2);
        i += 2 + len;
      }
    }
  }
  return { text: `[Image asset: ${path.basename(file)}${info.width ? `, ${info.width}x${info.height}` : ''}. OCR is not configured; visual content requires human review.]`, confidence: 0.35, meta: { ...info, ocrRequired: true } };
}

export function extractTextFromBuffer(buffer, mime, filename) {
  const ext = path.extname(filename || '').toLowerCase();
  if (['.txt', '.md', '.csv', '.json', '.html', '.htm'].includes(ext) || /^text\//.test(mime) || mime === 'application/json') {
    const text = buffer.toString('utf8').replace(/\u0000/g, '').trim();
    if (ext === '.html' || ext === '.htm' || mime === 'text/html') {
      return { text: stripHtml(text), confidence: 0.9, meta: { format: 'html' } };
    }
    return { text, confidence: text.length ? 0.95 : 0.1, meta: { format: ext.slice(1) || 'text' } };
  }
  if (ext === '.pdf' || mime === 'application/pdf') {
    const result = extractPdf(buffer);
    return { ...result, meta: { format: 'pdf', ...result.meta } };
  }
  if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return { ...extractDocxFromBuffer(buffer), meta: { format: 'docx' } };
  }
  if (ext === '.xlsx' || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return { ...extractXlsxFromBuffer(buffer), meta: { format: 'xlsx' } };
  }
  if (ext === '.pptx' || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
    return { ...extractPptxFromBuffer(buffer), meta: { format: 'pptx' } };
  }
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || /^image\//.test(mime)) {
    return extractImageMeta(filename, buffer, mime);
  }
  return { text: '', confidence: 0, meta: { error: 'Unsupported file format', requiresReview: true } };
}

// Buffer-based wrappers write a temporary file only where the standard `unzip`
// binary is needed. The canonical stored file is used in production.
function withTemp(buffer, fn) {
  const tmp = path.join('/tmp', `stone-extract-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(tmp, buffer, { mode: 0o600 });
  try { return fn(tmp); } finally { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
}

function extractDocxFromBuffer(buffer) { return withTemp(buffer, extractDocx); }
function extractPptxFromBuffer(buffer) { return withTemp(buffer, extractPptx); }
function extractXlsxFromBuffer(buffer) { return withTemp(buffer, extractXlsx); }

export function validateMagic(buffer, ext) {
  const first = buffer.subarray(0, 8);
  if (ext === '.pdf') return first.subarray(0, 4).toString() === '%PDF';
  if (['.docx', '.xlsx', '.pptx'].includes(ext)) return first[0] === 0x50 && first[1] === 0x4b;
  if (ext === '.png') return first.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === '.jpg' || ext === '.jpeg') return first[0] === 0xff && first[1] === 0xd8;
  if (ext === '.webp') return first.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  if (['.txt', '.md', '.csv', '.json', '.html', '.htm'].includes(ext)) return !buffer.subarray(0, 4096).includes(0);
  return false;
}
