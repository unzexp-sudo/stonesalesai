import net from 'node:net';
import tls from 'node:tls';
import { AppError } from '../../util/validate.js';

class SmtpSession {
  constructor(socket, { timeoutMs = 20000 } = {}) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.lines = [];
    this.waiters = [];
    this.closed = false;
    this.onData = (chunk) => {
      this.buffer += chunk.toString('utf8');
      let index;
      while ((index = this.buffer.indexOf('\r\n')) >= 0) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 2);
        this.lines.push(line);
        const match = /^(\d{3}) /.exec(line);
        if (match) {
          const code = Number(match[1]);
          const responseLines = this.lines.slice();
          this.lines = [];
          const waiter = this.waiters.shift();
          if (waiter) waiter.resolve({ code, lines: responseLines });
        }
      }
    };
    this.onError = (error) => {
      this.closed = true;
      while (this.waiters.length) this.waiters.shift().reject(error);
    };
    this.onClose = () => {
      this.closed = true;
      while (this.waiters.length) this.waiters.shift().reject(new AppError(502, 'smtp_closed', 'SMTP connection closed unexpectedly'));
    };
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  attach(socket) {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    this.socket.removeListener('close', this.onClose);
    this.socket = socket;
    this.buffer = '';
    this.lines = [];
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  waitResponse() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((w) => w.resolve === resolve);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new AppError(504, 'smtp_timeout', 'SMTP server timed out'));
      }, this.timeoutMs);
      this.waiters.push({
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
    });
  }

  async command(line, expected) {
    this.socket.write(`${line}\r\n`);
    const response = await this.waitResponse();
    if (expected && !expected.includes(response.code)) {
      throw new AppError(502, 'smtp_rejected', `SMTP command failed (${response.code}): ${response.lines.join(' ').slice(0, 300)}`);
    }
    return response;
  }

  async close() {
    try { await this.command('QUIT', [221]); } catch { /* ignore */ }
    try { this.socket.end(); } catch { /* ignore */ }
  }
}

function connectSocket({ host, port, secure, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const socket = secure
      ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
      : net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new AppError(504, 'smtp_timeout', 'Could not connect to SMTP server'));
    }, timeoutMs);
    socket.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', (error) => { clearTimeout(timer); reject(new AppError(502, 'smtp_connect', `SMTP connection failed: ${error.message}`)); });
  });
}

function encodeHeader(value) {
  const clean = String(value || '').replace(/[\r\n]+/g, ' ').slice(0, 900);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function dotStuff(text) {
  return String(text).replace(/\r?\n/g, '\r\n').split('\r\n').map((line) => (line.startsWith('.') ? `.${line}` : line)).join('\r\n');
}

function buildMessage({ fromName, fromEmail, to, subject, text, unsubscribeUrl = null, replyTo = null, attachments = [] }) {
  const domain = fromEmail.split('@')[1] || 'localhost';
  const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2)}@${domain}>`;
  const headers = [
    `From: ${fromName ? `${encodeHeader(fromName)} <${fromEmail}>` : fromEmail}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject || 'Business enquiry')}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
  ];
  if (replyTo) headers.push(`Reply-To: ${replyTo}`);
  if (unsubscribeUrl) headers.push(`List-Unsubscribe: <${unsubscribeUrl}>`, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click');
  const encodedText = Buffer.from(String(text), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  if (!attachments.length) {
    headers.push('Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64');
    return `${headers.join('\r\n')}\r\n\r\n${encodedText}`;
  }
  const boundary = `stone_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodedText,
  ];
  for (const attachment of attachments) {
    const safeName = String(attachment.filename || 'attachment').replace(/[\r\n"\\/]/g, '_').slice(0, 180);
    parts.push(
      `--${boundary}`,
      `Content-Type: ${attachment.mime || 'application/octet-stream'}; name="${safeName}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${safeName}"`,
      '',
      Buffer.from(attachment.data).toString('base64').replace(/(.{76})/g, '$1\r\n'),
    );
  }
  parts.push(`--${boundary}--`, '');
  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`;
}

export async function verifySmtp(config, credentials) {
  const host = config.host;
  const port = Number(config.port) || (config.secure ? 465 : 587);
  if (!host) throw new AppError(400, 'smtp_config', 'SMTP host is required');
  const timeoutMs = Number(config.timeoutMs) || 15000;
  const socket = await connectSocket({ host, port, secure: Boolean(config.secure), timeoutMs });
  const session = new SmtpSession(socket, { timeoutMs });
  try {
    const greeting = await session.waitResponse();
    if (greeting.code !== 220) throw new AppError(502, 'smtp_greeting', 'SMTP server rejected the connection');
    let ehlo = await session.command(`EHLO ${config.ehloName || 'stone.local'}`, [250]);
    if (!config.secure && config.requireTLS !== false) {
      if (!ehlo.lines.some((l) => /STARTTLS/i.test(l))) throw new AppError(502, 'smtp_tls_required', 'SMTP server does not offer STARTTLS; refusing to send credentials or mail in clear text');
      await session.command('STARTTLS', [220]);
      const upgraded = await new Promise((resolve, reject) => {
        const tlsSocket = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => resolve(tlsSocket));
        tlsSocket.once('error', reject);
      });
      session.attach(upgraded);
      ehlo = await session.command(`EHLO ${config.ehloName || 'stone.local'}`, [250]);
    }
    if (credentials.username) {
      await session.command('AUTH LOGIN', [334]);
      await session.command(Buffer.from(credentials.username, 'utf8').toString('base64'), [334]);
      await session.command(Buffer.from(credentials.password || '', 'utf8').toString('base64'), [235]);
    }
    await session.close();
    return { ok: true, tls: Boolean(config.secure) || config.requireTLS !== false, host, port };
  } catch (error) {
    try { socket.destroy(); } catch { /* ignore */ }
    throw error;
  }
}

export async function sendSmtpEmail(config, credentials, { to, subject, text, unsubscribeUrl = null, replyTo = null, attachments = [] }) {
  const host = config.host;
  const port = Number(config.port) || (config.secure ? 465 : 587);
  if (!host) throw new AppError(503, 'smtp_not_configured', 'SMTP host is not configured');
  if (!credentials.username || !credentials.password) throw new AppError(503, 'smtp_not_configured', 'SMTP username/password are not configured');
  if (!config.fromEmail) throw new AppError(503, 'smtp_not_configured', 'SMTP From address is not configured');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new AppError(400, 'bad_recipient', 'Recipient email is invalid');
  const timeoutMs = Number(config.timeoutMs) || 25000;
  const socket = await connectSocket({ host, port, secure: Boolean(config.secure), timeoutMs });
  const session = new SmtpSession(socket, { timeoutMs });
  try {
    const greeting = await session.waitResponse();
    if (greeting.code !== 220) throw new AppError(502, 'smtp_greeting', 'SMTP server rejected the connection');
    let ehlo = await session.command(`EHLO ${config.ehloName || 'stone.local'}`, [250]);
    if (!config.secure && config.requireTLS !== false) {
      if (!ehlo.lines.some((l) => /STARTTLS/i.test(l))) throw new AppError(502, 'smtp_tls_required', 'SMTP server does not offer STARTTLS');
      await session.command('STARTTLS', [220]);
      const upgraded = await new Promise((resolve, reject) => {
        const tlsSocket = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => resolve(tlsSocket));
        tlsSocket.once('error', reject);
      });
      session.attach(upgraded);
      ehlo = await session.command(`EHLO ${config.ehloName || 'stone.local'}`, [250]);
    }
    await session.command('AUTH LOGIN', [334]);
    await session.command(Buffer.from(credentials.username, 'utf8').toString('base64'), [334]);
    await session.command(Buffer.from(credentials.password, 'utf8').toString('base64'), [235]);
    await session.command(`MAIL FROM:<${config.fromEmail}>`, [250]);
    await session.command(`RCPT TO:<${to}>`, [250, 251]);
    await session.command('DATA', [354]);
    const message = buildMessage({
      fromName: config.fromName, fromEmail: config.fromEmail, to, subject, text,
      unsubscribeUrl, replyTo: replyTo || config.replyTo || config.fromEmail, attachments,
    });
    socket.write(`${dotStuff(message)}\r\n.\r\n`);
    const accepted = await session.waitResponse();
    if (accepted.code !== 250) throw new AppError(502, 'smtp_rejected', `SMTP rejected message: ${accepted.lines.join(' ').slice(0, 300)}`);
    const messageIdMatch = /Message-ID:\s*(<[^>]+>)/i.exec(message);
    await session.close();
    return { externalId: messageIdMatch?.[1] || null, provider: 'smtp', accepted: true };
  } catch (error) {
    try { socket.destroy(); } catch { /* ignore */ }
    throw error;
  }
}
