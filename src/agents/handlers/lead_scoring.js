import { priorityFor, scoreCompany } from '../../domain/scoring.js';

export default async function leadScoring(ctx) {
  const companyId = ctx.input.companyId;
  if (!companyId) throw new Error('companyId is required');
  const breakdown = await ctx.tools['scoring.compute']({ companyId });
  const company = await ctx.tools['companies.get']({ companyId });
  const unknown = Object.entries(breakdown.criteria || {}).filter(([, v]) => v.classification === 'unknown').map(([k]) => k);
  ctx.decide(
    `Lead score ${breakdown.total}/100 (${priorityFor(breakdown.total)})`,
    `Transparent weighted criteria. Unknown dimensions: ${unknown.join(', ') || 'none'}. Evidence confidence ${breakdown.evidenceConfidence} is reported separately.`,
    0.9, { type: 'company', id: companyId },
  );
  return {
    companyId,
    score: breakdown.total,
    priority: priorityFor(breakdown.total),
    criteria: breakdown.criteria,
    evidenceConfidence: breakdown.evidenceConfidence,
    scoreConfidence: company.score_confidence,
    unknownCriteria: unknown,
    note: 'Lead score and evidence confidence are separate dimensions and must not be conflated.',
  };
}
