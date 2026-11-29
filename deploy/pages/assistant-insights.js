// A strict, values-free bridge between the local CSV checker and Ask Cellar.
// Never include CSV cells, column names, integration names, or free-form issue text.

const ISSUE_CODES = new Set([
  'MISSING_COLUMN', 'UNEXPECTED_COLUMN', 'COLUMN_ORDER', 'MIN_ROWS', 'MAX_ROWS',
  'EMPTY_VALUE', 'DUPLICATE_VALUE', 'INVALID_TYPE', 'ENUM_VALUE', 'BELOW_MIN',
  'ABOVE_MAX', 'EMPTY_KEY', 'DUPLICATE_KEY'
]);
const SCENARIOS = new Set(['dropped', 'renamed', 'added', 'reordered', 'whitespace', 'duplicated']);
const OUTCOMES = new Set(['blocked', 'warned', 'unobserved']);
const count = (value, maximum) => Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : 0;

export function reportInsight(report) {
  if (!report || !Array.isArray(report.results)) return null;
  const counts = new Map();
  for (const result of report.results.slice(0, 100)) {
    for (const issue of Array.isArray(result.issues) ? result.issues.slice(0, 200) : []) {
      if (ISSUE_CODES.has(issue?.code)) counts.set(issue.code, (counts.get(issue.code) || 0) + 1);
    }
  }
  return sanitizeInsight({
    kind: 'report', blocking: report.blocking === true, passed: report.passed === true,
    integrations: report.results.length, rowsChecked: report.rowsChecked,
    findings: [...counts].map(([code, amount]) => ({ code, count: amount }))
  });
}

export function labInsight(forecast) {
  if (!forecast || !Array.isArray(forecast.scenarios)) return null;
  return sanitizeInsight({
    kind: 'lab', integrations: forecast.integrations,
    baselineSignals: forecast.baselineSignals?.length || 0,
    scenarios: forecast.scenarios.map(({ kind, outcome }) => ({ kind, outcome }))
  });
}

export function sanitizeInsight(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.kind === 'report') {
    const findings = (Array.isArray(value.findings) ? value.findings : []).slice(0, ISSUE_CODES.size)
      .filter(item => ISSUE_CODES.has(item?.code))
      .map(item => ({ code: item.code, count: count(item.count, 20_000) }));
    return {
      kind: 'report', blocking: value.blocking === true, passed: value.passed === true,
      integrations: count(value.integrations, 100),
      rowsChecked: value.rowsChecked === null ? null : count(value.rowsChecked, 100_000),
      findings,
    };
  }
  if (value.kind === 'lab') {
    const scenarios = (Array.isArray(value.scenarios) ? value.scenarios : []).slice(0, 6)
      .filter(item => SCENARIOS.has(item?.kind) && OUTCOMES.has(item?.outcome))
      .map(({ kind, outcome }) => ({ kind, outcome }));
    return {
      kind: 'lab', integrations: count(value.integrations, 100),
      baselineSignals: count(value.baselineSignals, 100), scenarios,
    };
  }
  return null;
}

const ADVICE = Object.freeze({
  MISSING_COLUMN: 'Restore the required header or coordinate a versioned rename with its consumer.',
  UNEXPECTED_COLUMN: 'Check whether the receiving app allows new columns before expanding the allowed list.',
  COLUMN_ORDER: 'Preserve the declared column order, or verify that the receiver reads by name.',
  MIN_ROWS: 'Check that the exporter produced enough records; inspect the source system.',
  MAX_ROWS: 'Review batch limits and whether the export needs to be split.',
  EMPTY_VALUE: 'Check the producer rule for nonempty values; do not invent replacement data.',
  DUPLICATE_VALUE: 'Review the unique field and source records before retrying.',
  INVALID_TYPE: 'Confirm the agreed data type and exporter formatting.',
  ENUM_VALUE: 'Align allowed values with the consumer, using an explicit migration if needed.',
  BELOW_MIN: 'Check the defined numeric minimum and producer transformation.',
  ABOVE_MAX: 'Check the defined numeric maximum and producer transformation.',
  EMPTY_KEY: 'Fill every part of the combined key in the source data.',
  DUPLICATE_KEY: 'Investigate repeated composite key combinations in the source system.',
});

export function localInsightAdvice(value) {
  const insight = sanitizeInsight(value);
  if (!insight) return 'No safe diagnostic summary is available. Check your export and try again.';
  if (insight.kind === 'report') {
    const intro = insight.blocking ? 'The current report blocks release.' : insight.passed
      ? 'The current report passes its declared contracts.' : 'The report contains nonblocking warnings.';
    const advice = insight.findings.slice(0, 5).map(({ code, count: amount }, index) =>
      (index + 1) + '. ' + code + ' (' + amount + ' observed): ' + ADVICE[code]);
    if (!advice.length) advice.push('1. No listed findings. Keep the declared consumer contracts under review.');
    return [intro, 'Local fix checklist (from report codes only):', ...advice,
      'Do not ship a blocked export. Recheck with the updated producer output and consumer rules.',
      'This is a rules-based guide, not a model-generated answer.'].join('\n');
  }
  const unseen = insight.scenarios.filter(item => item.outcome === 'unobserved');
  const suggestions = [];
  if (unseen.some(item => item.kind === 'added')) suggestions.push('Review `allowed` fields if extra columns could confuse a receiver.');
  if (unseen.some(item => item.kind === 'reordered')) suggestions.push('Review `order` if a receiver relies on column positions.');
  if (unseen.some(item => ['dropped', 'renamed', 'whitespace'].includes(item.kind))) suggestions.push('Check that all essential fields appear in `required`.');
  if (!suggestions.length) suggestions.push('The tested changes triggered contract signals; still test with real consumers before release.');
  return ['Breakage Lab found ' + unseen.length + ' header scenarios without a declared contract signal.',
    'Local contract-review checklist:', ...suggestions.map((item, index) => (index + 1) + '. ' + item),
    'Unobserved does not mean safe. These probes never test actual downstream software.',
    'This is a rules-based guide, not a model-generated answer.'].join('\n');
}
