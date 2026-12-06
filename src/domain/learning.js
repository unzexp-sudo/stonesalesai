import { id, now } from '../util/ids.js';

export function refreshLearning(db) {
  const channelStats = db.all(
    `SELECT m.channel,
       COUNT(*) AS sent,
       COUNT(DISTINCT CASE WHEN m.direction = 'inbound' THEN m.conversation_id END) AS replied_conversations,
       COUNT(DISTINCT CASE WHEN im.intent IN ('positive_interest','catalogue_request','price_enquiry','quote_request','sample_request','technical_question') THEN im.conversation_id END) AS positive_conversations
     FROM messages m
     LEFT JOIN conversation_insights im ON im.conversation_id = m.conversation_id
     WHERE m.direction = 'outbound' AND m.status IN ('sent','delivered','read')
     GROUP BY m.channel`,
  );
  const countryStats = db.all(
    `SELECT c.country_code, COUNT(*) AS companies,
       SUM(CASE WHEN c.qualification_status = 'qualified' THEN 1 ELSE 0 END) AS qualified,
       SUM(CASE WHEN c.verification_status = 'verified' THEN 1 ELSE 0 END) AS verified
     FROM companies c WHERE c.deleted_at IS NULL GROUP BY c.country_code`,
  );
  const quoteRequests = db.get("SELECT COUNT(*) AS c FROM conversation_insights WHERE intent = 'quote_request'").c;
  const quotes = db.get('SELECT COUNT(*) AS c FROM quotations').c;
  const created = [];
  const add = (area, title, detail, evidence, confidence) => {
    const exists = db.get("SELECT id FROM recommendations WHERE title = ? AND status = 'new'", title);
    if (exists) return;
    const recId = id('rec');
    db.insert('recommendations', {
      id: recId, area, title, detail, evidence_json: JSON.stringify(evidence), confidence,
      status: 'new', created_at: now(), updated_at: now(),
    });
    created.push(db.get('SELECT * FROM recommendations WHERE id = ?', recId));
  };
  for (const row of channelStats) {
    const sent = Number(row.sent) || 0;
    const replies = Number(row.replied_conversations) || 0;
    if (sent >= 10 && replies / sent < 0.05) {
      add('channel', `Review ${row.channel} messaging`, `Only ${replies} replied conversation(s) from ${sent} sent messages on ${row.channel}. Review targeting and message relevance before increasing volume.`, { channel: row.channel, sent, replies }, 0.65);
    }
    if (sent >= 5 && replies > 0) {
      add('channel', `Channel with demonstrated replies: ${row.channel}`, `${row.channel} has ${replies} replied conversation(s) from ${sent} sends. Compare message approach with lower-performing channels.`, { channel: row.channel, sent, replies }, 0.55);
    }
  }
  for (const row of countryStats) {
    const companies = Number(row.companies) || 0;
    if (companies >= 10 && Number(row.verified) / companies < 0.3) {
      add('qualification', `Verification gap in ${row.country_code}`, `${row.verified || 0} of ${companies} companies in ${row.country_code} are verified. Improve discovery source quality or verification coverage before scaling outreach.`, { countryCode: row.country_code, companies, verified: row.verified }, 0.6);
    }
    if (companies >= 10 && Number(row.qualified) / companies < 0.1) {
      add('qualification', `Low qualification rate in ${row.country_code}`, `${row.qualified || 0} of ${companies} companies in ${row.country_code} are qualified. Review the target buyer profile and catalogue relevance.`, { countryCode: row.country_code, companies, qualified: row.qualified }, 0.6);
    }
  }
  if (quoteRequests > 0 && quotes === 0) {
    add('commercial', 'Quotation requests without prepared quotations', `${quoteRequests} quote request(s) have been detected but no quotation has been prepared. Review the commercial workflow and approved price list coverage.`, { quoteRequests, quotes }, 0.7);
  }
  return { created, channelStats, countryStats };
}
