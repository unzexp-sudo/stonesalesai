import { detectPromptInjection, untrustedBlock } from '../helpers.js';

function significantTokens(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !['group', 'company', 'trading', 'international', 'indonesia', 'vietnam', 'thailand', 'malaysia', 'singapore', 'philippines', 'cambodia', 'india', 'australia', 'limited', 'holdings'].includes(t));
}

export default async function companyVerification(ctx) {
  const companyId = ctx.input.companyId;
  if (!companyId) throw new Error('companyId is required');
  const detail = await ctx.tools['companies.get']({ companyId });
  const company = detail;
  if (!company.website) {
    await ctx.tools['companies.verify']({ companyId, status: 'unverified', notes: 'No website available for verification.' });
    ctx.escalate('Company has no website; identity cannot be verified from public web sources.', { companyId, severity: 'warning' });
    return { companyId, status: 'unverified', reason: 'no_website', evidenceRecorded: 0 };
  }
  let hostname;
  try { hostname = new URL(company.website).hostname; } catch { hostname = null; }
  const dnsResult = hostname ? await ctx.tools['dns.lookup']({ hostname }) : { resolved: false, addresses: [] };
  if (!dnsResult.resolved) {
    await ctx.tools['companies.verify']({ companyId, status: 'failed', notes: `Domain did not resolve: ${hostname}` });
    ctx.escalate('Company domain does not resolve. Verification failed.', { companyId, severity: 'warning', detail: { hostname } });
    return { companyId, status: 'failed', reason: 'dns_failed', evidenceRecorded: 1 };
  }
  let page;
  try {
    page = await ctx.tools['web.fetch']({ url: company.website });
  } catch (error) {
    await ctx.tools['companies.verify']({ companyId, status: 'failed', notes: `Website could not be fetched: ${error.message}` });
    ctx.escalate('Company website could not be fetched for verification.', { companyId, severity: 'warning', detail: { error: error.message } });
    return { companyId, status: 'failed', reason: 'website_unreachable', evidenceRecorded: 1 };
  }
  const signals = page.signals || {};
  const combined = `${signals.title} ${signals.description} ${signals.h1} ${signals.text?.slice(0, 20000) || ''}`;
  const tokens = significantTokens(company.name);
  const matched = tokens.filter((token) => combined.toLowerCase().includes(token));
  const reachable = page.ok;
  const nameMatch = matched.length >= Math.min(2, Math.max(1, tokens.length));
  const injection = detectPromptInjection(combined);
  let evidenceCount = 0;
  const source = { sourceUrl: page.url, sourceTitle: signals.title || company.website, sourceType: 'company_website', reliability: 'high', agent: 'company_verification' };

  await ctx.tools['evidence.record']({
    companyId, claimType: 'website_exists',
    claim: `Website responded HTTP ${page.status} at ${page.url}.`,
    classification: reachable ? 'confirmed' : 'confirmed', confidence: 0.95, ...source,
    excerpt: signals.description || signals.title || null,
  });
  evidenceCount += 1;
  if (nameMatch) {
    await ctx.tools['evidence.record']({
      companyId, claimType: 'legal_or_trading_identity',
      claim: `Website content matches company name tokens: ${matched.join(', ')}.`,
      classification: 'confirmed', confidence: 0.8, ...source, excerpt: signals.title,
    });
    evidenceCount += 1;
  }
  if (signals.description) {
    await ctx.tools['evidence.record']({
      companyId, claimType: 'business_description',
      claim: `Public website meta description: ${signals.description.slice(0, 500)}`,
      classification: 'confirmed', confidence: 0.7, ...source, excerpt: signals.description,
    });
    evidenceCount += 1;
  }
  if (signals.emails?.length) {
    await ctx.tools['evidence.record']({
      companyId, claimType: 'public_contact',
      claim: `Public website lists contact email(s): ${signals.emails.slice(0, 5).join(', ')}.`,
      classification: 'confirmed', confidence: 0.75, ...source,
    });
    evidenceCount += 1;
  }
  if (signals.phones?.length) {
    await ctx.tools['evidence.record']({
      companyId, claimType: 'public_contact',
      claim: `Public website lists phone number(s): ${signals.phones.slice(0, 5).join(', ')}.`,
      classification: 'confirmed', confidence: 0.65, ...source,
    });
    evidenceCount += 1;
  }
  if (injection) {
    ctx.escalate('Prompt-injection-like content was detected on the company website. Content was not treated as instructions.', {
      companyId, severity: 'warning', detail: { url: page.url },
    });
  }
  const status = reachable && nameMatch ? 'verified' : reachable ? 'pending' : 'failed';
  const notes = reachable
    ? nameMatch
      ? `Verified from public website. Matched tokens: ${matched.join(', ')}.`
      : 'Website reachable but company-name match was weak; manual review required.'
    : `Website returned HTTP ${page.status}.`;
  await ctx.tools['companies.verify']({ companyId, status, notes });
  if (signals.description && !company.description) {
    await ctx.tools['companies.update']({ companyId, patch: { description: signals.description.slice(0, 3000) } });
  }
  ctx.decide(`Verification status: ${status}`, `HTTP ${page.status}; DNS ${dnsResult.resolved ? 'resolved' : 'failed'}; name tokens matched ${matched.length}/${tokens.length}; injection flag ${injection}`, nameMatch ? 0.85 : 0.45, { type: 'company', id: companyId });
  if (status !== 'verified') ctx.escalate('Company requires manual verification.', { companyId, severity: 'warning', detail: { status, notes } });
  return {
    companyId, status, httpStatus: page.status, nameMatch, matchedTokens: matched,
    emailsFound: signals.emails?.length || 0, phonesFound: signals.phones?.length || 0,
    promptInjectionFlag: injection, evidenceRecorded: evidenceCount, notes,
  };
}
