import { escapeHtml } from '../util/ids.js';
import { verifyUnsubscribeToken } from '../util/crypto.js';
import { optOutContact } from '../domain/contacts.js';
import { publicQuote } from '../domain/pricing.js';

export async function renderUnsubscribePage(db, token, perform) {
  const data = verifyUnsubscribeToken(token);
  if (!data) return page('Invalid link', '<p>This unsubscribe link is invalid or has been altered.</p>');
  const contact = db.get('SELECT * FROM contacts WHERE id = ?', data.contactId);
  if (!contact) return page('Not found', '<p>This contact record no longer exists.</p>');
  if (perform) {
    optOutContact(db, contact.id, { channel: 'all', reason: 'public_unsubscribe_link', source: 'email_unsubscribe' });
    return page('Unsubscribed', `<p>${escapeHtml(contact.email || contact.name)} has been added to the suppression list. No further messages will be sent.</p>`);
  }
  return page('Unsubscribe', `
    <p>Stop all future business messages to <strong>${escapeHtml(contact.email || contact.name)}</strong>?</p>
    <form method="post" action="/u/${escapeHtml(token)}"><button type="submit">Unsubscribe</button></form>
    <p class="muted">You can also reply STOP to any message.</p>`);
}

export async function renderQuotePage(db, token) {
  let quote;
  try { quote = publicQuote(db, token); } catch { return null; }
  const items = quote.items.map((item) => `<tr><td>${escapeHtml(item.description)}</td><td class="num">${item.quantity}</td><td class="num">${(item.unit_price_cents / 100).toFixed(2)}</td><td class="num">${item.discount_pct || 0}%</td><td class="num">${(item.line_total_cents / 100).toFixed(2)}</td></tr>`).join('');
  return page(`Quotation ${quote.number}`, `
    <p class="muted">Prepared for ${escapeHtml(quote.company?.name || '')} · ${escapeHtml(quote.currency)}</p>
    <table><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit</th><th class="num">Discount</th><th class="num">Total</th></tr></thead>
    <tbody>${items}</tbody></table>
    <div class="totals"><div>Subtotal <span>${(quote.subtotal / 100).toFixed(2)}</span></div><div>Discount <span>${(quote.discount / 100).toFixed(2)}</span></div><div class="grand">Total <span>${(quote.total / 100).toFixed(2)} ${escapeHtml(quote.currency)}</span></div></div>
    ${quote.incoterm ? `<p><strong>Incoterm:</strong> ${escapeHtml(quote.incoterm)}</p>` : ''}
    ${quote.validityDate ? `<p><strong>Valid until:</strong> ${escapeHtml(quote.validityDate)}</p>` : ''}
    ${quote.terms ? `<h3>Terms</h3><p class="pre">${escapeHtml(quote.terms)}</p>` : ''}
    <p class="muted">This quotation is issued by the supplier named in the accompanying message. Figures are shown in ${escapeHtml(quote.currency)}.</p>`);
}

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} — Stone Intelligence</title>
  <style>
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0b1220;color:#e5e7eb;margin:0;padding:3rem 1rem;line-height:1.5}
  main{max-width:760px;margin:auto;background:#111a2e;border:1px solid #243048;border-radius:16px;padding:2rem}
  h1{font-size:1.5rem;margin-top:0} h3{margin-bottom:.25rem} a{color:#93c5fd} .muted{color:#94a3b8;font-size:.9rem}
  table{width:100%;border-collapse:collapse;margin:1.5rem 0} th,td{padding:.6rem;border-bottom:1px solid #243048;text-align:left} .num{text-align:right}
  .totals{margin-left:auto;max-width:320px}.totals div{display:flex;justify-content:space-between;padding:.3rem 0}.grand{font-weight:700;font-size:1.1rem;border-top:1px solid #243048;margin-top:.4rem;padding-top:.6rem}
  button{background:#2563eb;color:white;border:0;border-radius:8px;padding:.7rem 1.2rem;font-weight:600;cursor:pointer}.pre{white-space:pre-wrap}
  </style></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
}
