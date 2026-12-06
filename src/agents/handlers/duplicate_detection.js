export default async function duplicateDetection(ctx) {
  const companyId = ctx.input.companyId;
  if (!companyId) throw new Error('companyId is required');
  const company = await ctx.tools['companies.get']({ companyId });
  const duplicates = await ctx.tools['companies.duplicates']({ companyId });
  const strong = duplicates.filter((d) => d.matchScore >= 0.9);
  const possible = duplicates.filter((d) => d.matchScore < 0.9);
  const contactDuplicates = [];
  for (const contact of company.contacts || []) {
    if (!contact.email && !contact.phone) continue;
    const rows = company.contacts.filter((other) => other.id !== contact.id
      && ((contact.email && other.email && contact.email.toLowerCase() === other.email.toLowerCase())
        || (contact.phone && other.phone && contact.phone === other.phone)));
    if (rows.length) contactDuplicates.push({ contactId: contact.id, name: contact.name, duplicates: rows.map((r) => ({ id: r.id, name: r.name })) });
  }
  for (const duplicate of strong.slice(0, 3)) {
    await ctx.tools['approvals.request']({
      type: 'company_merge', entityType: 'company', entityId: companyId, agent: 'duplicate_detection',
      reason: `Possible duplicate: ${duplicate.name} (${Math.round(duplicate.matchScore * 100)}% match; ${duplicate.reasons.join(', ')})`,
      payload: { targetId: companyId, sourceId: duplicate.id, matchScore: duplicate.matchScore, reasons: duplicate.reasons },
    });
  }
  if (strong.length || contactDuplicates.length) {
    ctx.escalate('Potential duplicates require human review. No records were merged automatically.', {
      companyId, severity: 'warning', detail: { strong: strong.length, contactDuplicates: contactDuplicates.length },
    });
  }
  ctx.decide(`Duplicate review: ${strong.length} strong, ${possible.length} possible`, 'Matching uses domain, normalized name, country and contact routes; merges always require human approval.', 0.9, { type: 'company', id: companyId });
  return { companyId, strongMatches: strong, possibleMatches: possible, contactDuplicates, autoMerged: false };
}
