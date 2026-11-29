// Local, deterministic analysis of declared import rules. This is not an AI
// audit of downstream applications, and never sends contract contents anywhere.
export function reviewCompiledContract(compiled) {
  if (!compiled || !Array.isArray(compiled.integrations)) throw new Error('A valid contract is required.');
  const findings = [];
  let withAllowed = 0;
  let withOrder = 0;
  let withOwners = 0;
  let withValueRules = 0;

  for (const integration of compiled.integrations) {
    const name = integration.id;
    if (integration.allowed) withAllowed++;
    else findings.push({ integration: name, code: 'EXTRA_FIELDS',
      title: 'Additional columns are not restricted',
      detail: 'A new CSV column may pass this contract unnoticed.',
      action: 'If the receiver rejects unknown fields, declare an allowed list that includes the required fields.' });

    if (integration.order) withOrder++;
    else findings.push({ integration: name, code: 'COLUMN_POSITION',
      title: 'Column order is not restricted',
      detail: 'The same fields in a different order may pass this contract.',
      action: 'If the receiver reads by position, declare the expected column order.' });

    if (integration.owner && integration.owner !== 'Unassigned') withOwners++;
    else findings.push({ integration: name, code: 'NO_OWNER',
      title: 'No integration owner assigned',
      detail: 'The contract does not name the team responsible for a migration.',
      action: 'Set owner to a responsible team or role so changes have a reviewer.' });

    const activeFieldRules = integration.columns.some(rule => rule.type !== 'string' || rule.notEmpty ||
      rule.unique || rule.values !== null || rule.min !== null || rule.max !== null);
    if (activeFieldRules || integration.keys.length || integration.minRows !== null || integration.maxRows !== null) {
      withValueRules++;
    } else findings.push({ integration: name, code: 'NO_VALUE_RULES',
      title: 'No value or row-count constraints',
      detail: 'This integration declares only header compatibility rules.',
      action: 'If the receiver depends on formats, nonempty values, unique keys, or row counts, declare the relevant rules.' });

    if (integration.severity === 'warning') findings.push({ integration: name, code: 'NONBLOCKING',
      title: 'Failure is advisory',
      detail: 'Violations of this integration do not block a release.',
      action: 'Confirm with the owner that warning severity matches the release policy.' });
  }

  return {
    integrations: compiled.integrations.length,
    checkRows: compiled.checkRows,
    coverage: { withAllowed, withOrder, withOwners, withValueRules },
    findings: findings.slice(0, 500),
    scope: 'Declared contract rules only; unobserved changes may be intentional.',
  };
}
