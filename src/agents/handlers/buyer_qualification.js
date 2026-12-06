export default async function buyerQualification(ctx) {
  const companyId = ctx.input.companyId;
  if (!companyId) throw new Error('companyId is required');
  const company = await ctx.tools['companies.get']({ companyId });
  const knowledge = await ctx.tools['knowledge.status']();
  const offerings = ctx.tools['offerings.list'] ? await ctx.tools['offerings.list']() : [];
  const fit = ctx.tools['offerings.evaluate'] ? await ctx.tools['offerings.evaluate']({ companyId, persist: true }) : { configured: false, fitLevel: 'unknown', matched: [] };
  const imports = await ctx.tools['imports.list']({ companyId });
  const companyRecords = imports.filter((r) => r.scope === 'company');
  const evidence = await ctx.tools['evidence.list']({ companyId });
  const score = await ctx.tools['scoring.compute']({ companyId });
  const qualification = await ctx.tools['scoring.qualify']({ companyId });

  const strengths = [];
  const gaps = [];
  if (company.verification_status === 'verified') strengths.push('Company identity verified from a public website.');
  else gaps.push('Company identity is not verified.');
  if (companyRecords.length) strengths.push(`${companyRecords.length} company-specific import record(s) on file.`);
  else gaps.push('No company-level import or purchasing records.');
  if (knowledge.approvedProducts > 0) strengths.push(`${knowledge.approvedProducts} approved catalogue product(s) available for relevance assessment.`);
  if (offerings.length) {
    if (fit.matched?.length) strengths.push(`Target-offering fit: ${fit.fitLevel} — ${fit.matched.map((m) => m.name).join(', ')}.`);
    else gaps.push("No target-offering fit established yet; research the company's own product categories.");
  } else if (knowledge.approvedProducts === 0) gaps.push('No approved product catalogue or target offering scope; relevance cannot be established.');
  if (company.contacts?.some((c) => c.status === 'active' && c.role_type === 'procurement')) strengths.push('A named procurement contact is recorded.');
  else gaps.push('No verified procurement decision-maker recorded.');
  const confidence = Math.min(0.95, Math.max(0.1, (company.evidence_confidence || 0) * 0.6 + (companyRecords.length ? 0.25 : 0) + (company.verification_status === 'verified' ? 0.1 : 0)));
  ctx.decide(
    `Qualification result: ${qualification.status}`,
    `Score ${score.total}/100; company import records ${companyRecords.length}; approved products ${knowledge.approvedProducts}; evidence confidence ${company.evidence_confidence}. ${qualification.reason || ''}`,
    confidence, { type: 'company', id: companyId },
  );
  if (knowledge.approvedProducts === 0 && !offerings.length) {
    ctx.escalate('Qualification is paused pending an approved product catalogue or target offering scope. The platform will not invent product relevance.', { companyId, severity: 'warning' });
  } else if (offerings.length && !fit.matched?.length) {
    ctx.escalate('No target-offering fit is established. Qualification remains pending until the company\'s own product categories are evidenced.', { companyId, severity: 'warning' });
  }
  return {
    companyId,
    status: qualification.status,
    reason: qualification.reason || null,
    score: score.total,
    scoreBreakdown: score.criteria,
    evidenceConfidence: company.evidence_confidence,
    strengths,
    gaps,
    companyImportRecords: companyRecords.length,
    approvedProducts: knowledge.approvedProducts,
    offerings: offerings.map((o) => ({ key: o.key, name: o.name })),
    offeringFit: fit,
    note: 'National import statistics were not used as company evidence.',
  };
}
