import path from 'node:path';
import { errors } from '../util/validate.js';

export function parseMultipart(buffer, contentType, { maxFiles = 10, maxFieldSize = 1_000_000 } = {}) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
  if (!match) throw errors.badRequest('Missing multipart boundary');
  const boundary = `--${match[1] || match[2]}`;
  const parts = [];
  const bufferString = buffer;
  let start = bufferString.indexOf(boundary);
  if (start < 0) throw errors.badRequest('Malformed multipart body');

  while (true) {
    start += Buffer.byteLength(boundary);
    if (bufferString.subarray(start, start + 2).toString() === '--') break;
    if (bufferString.subarray(start, start + 2).toString() === '\r\n') start += 2;
    const headerEnd = bufferString.indexOf('\r\n\r\n', start);
    if (headerEnd < 0) throw errors.badRequest('Malformed multipart headers');
    const rawHeaders = bufferString.subarray(start, headerEnd).toString('utf8');
    const nextBoundary = bufferString.indexOf(`\r\n${boundary}`, headerEnd + 4);
    if (nextBoundary < 0) throw errors.badRequest('Malformed multipart body');
    const content = bufferString.subarray(headerEnd + 4, nextBoundary);

    const headers = {};
    for (const line of rawHeaders.split('\r\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    const disposition = headers['content-disposition'] || '';
    const nameMatch = /(?:^|;)\s*name="([^"]*)"/i.exec(disposition);
    const filenameMatch = /(?:^|;)\s*filename="([^"]*)"/i.exec(disposition);
    if (nameMatch) {
      if (filenameMatch) {
        const safeName = path.basename(filenameMatch[1].replaceAll('\\', '/')).replace(/[^\w.\- ()\[\]]+/g, '_').slice(0, 180);
        parts.push({
          type: 'file', name: nameMatch[1], filename: safeName,
          contentType: headers['content-type'] || 'application/octet-stream',
          data: content,
        });
      } else {
        if (content.length > maxFieldSize) throw errors.badRequest(`Multipart field ${nameMatch[1]} is too large`);
        parts.push({ type: 'field', name: nameMatch[1], value: content.toString('utf8') });
      }
    }
    if (parts.filter((p) => p.type === 'file').length > maxFiles) throw errors.badRequest('Too many files');
    start = nextBoundary + 2;
  }

  const fields = {};
  const files = [];
  for (const part of parts) {
    if (part.type === 'field') fields[part.name] = part.value;
    else files.push(part);
  }
  return { fields, files };
}

export function looksLikeAllowedUpload(file) {
  const ext = path.extname(file.filename).toLowerCase();
  const allowed = new Set(['.pdf', '.docx', '.xlsx', '.csv', '.txt', '.md', '.json', '.html', '.htm', '.pptx', '.png', '.jpg', '.jpeg', '.webp']);
  if (!allowed.has(ext)) return { ok: false, reason: `Unsupported file type: ${ext || 'none'}` };
  if (file.data.length === 0) return { ok: false, reason: 'Empty file' };
  return { ok: true, ext };
}
