import { composePlainMessage, composePortfolioMessage } from '../helpers.js';

export default async function followupIntelligence(ctx) {
  const limit = Math.min(Number(ctx.input.limit) || 10, 25);
  const candidates = await ctx.tools['outreach.followupCandidates']({ limit });
  const products = await ctx.tools['knowledge.products']({ limit: 20 });
  const offerings = ctx.tools['offerings.list'] ? await ctx.tools['offerings.list']() : [];
  if (!products.length && !offerings.length) {
    ctx.escalate('Follow-up generation blocked: no approved product catalogue or target offering scope is available.', { severity: 'warning' });
    return { generated: 0, reason: 'approved_catalogue_or_target_scope_required', candidates: candidates.length };
  }
  const generated = [];
  const skipped = [];
  for (const candidate of candidates) {
    const company = await ctx.tools['companies.get']({ companyId: candidate.company_id });
    const strategy = await ctx.tools['strategy.get']({ companyId: candidate.company_id });
    if (!strategy) { skipped.push({ companyId: candidate.company_id, reason: 'strategy_missing' }); continue; }
    const contact = (company.contacts || []).find((c) => c.id === candidate.contact_id);
    if (!contact) { skipped.push({ companyId: candidate.company_id, reason: 'contact_missing' }); continue; }
    const fit = ctx.tools['offerings.evaluate'] ? await ctx.tools['offerings.evaluate']({ companyId: candidate.company_id, persist: true }) : { configured: false, fitLevel: 'unknown', matched: [], all: [] };
    const body = fit.configured
      ? composePortfolioMessage({ contact, company, fit, products: products.slice(0, 3), language: contact.language || strategy.language || 'en', isFollowUp: true })
      : composePlainMessage({
        contact, company, products: products.slice(0, 3), language: contact.language || strategy.language || 'en',
        isFollowUp: true, step: candidate.sequenceStep, catalogueAvailable: true,
      });
    const result = await ctx.tools['outreach.draft']({
      companyId: candidate.company_id, contactId: candidate.contact_id, channel: candidate.channel,
      body, subject: candidate.channel === 'email' ? `Following up — ${company.name}` : null,
      strategyId: strategy.id, language: contact.language || strategy.language || 'en', isFollowUp: true,
      sequenceStep: candidate.sequenceStep,
      idempotencyKey: `followup:${candidate.id}:step:${candidate.sequenceStep}`,
    });
    generated.push({
      companyId: candidate.company_id, outreachId: result.outreach?.id, step: candidate.sequenceStep,
      channel: candidate.channel, blocked: Boolean(result.blocked), approvalRequired: Boolean(result.approvalRequired),
      humanAssisted: Boolean(result.humanAssisted), dueDay: candidate.dueDay,
    });
    ctx.decide(`Follow-up ${candidate.sequenceStep} prepared for ${company.name}`, `Scheduled cadence day ${candidate.dueDay}; policy ${result.decision?.outcome || 'unknown'}. No external send occurred.`, 0.6, { type: 'company', id: candidate.company_id });
  }
  const performance = await ctx.tools['analytics.performance']();
  const suggestion = performance.byChannel?.length
    ? 'Review reply rate by channel and pause channels with sustained low positive-reply performance.'
    : 'Insufficient outcome data to recommend changes yet.';
  return {
    generated: generated.length,
    candidates: candidates.length,
    items: generated,
    skipped,
    recommendation: suggestion,
    note: 'Follow-ups are drafts awaiting policy evaluation and human approval. Cadence stops on reply, opt-out or disqualification.',
  };
}
