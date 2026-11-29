/**
 * Contract mutation probes. Only the CSV header is used: customer rows never
 * enter the forecast, its JSON report, or its downloadable counterexamples.
 *
 * These are declared-contract signals, not a claim that a consumer is safe.
 */

import { diffHeaders, MAX_CSV_FIELD_LENGTH, readExportHeader } from './guard-engine.js';

function uniqueName(header, stem) {
  const used = new Set(header);
  for (let index = 0; index < 1001; index++) {
    const candidate = stem + (index ? '_' + index : '');
    if (!used.has(candidate)) return candidate;
  }
  throw new Error('Could not create a unique probe column.');
}

function inspectHeader(compiled, header) {
  const actual = new Set(header);
  return compiled.integrations.flatMap(integration => {
    const signals = [];
    for (const column of integration.required) {
      if (!actual.has(column)) signals.push('Missing required column: ' + column);
    }
    if (integration.allowed) {
      const allowed = new Set(integration.allowed);
      for (const column of header) {
        if (!allowed.has(column)) signals.push('Unexpected column: ' + column);
      }
    }
    if (integration.order &&
      (integration.order.length !== header.length || integration.order.some((column, index) => column !== header[index]))) {
      signals.push('Column order differs from the contract');
    }
    return signals.length ? [{ integration: integration.id, severity: integration.severity, signals }] : [];
  });
}

function classify(signals, parserRejected) {
  if (parserRejected || signals.some(item => item.severity === 'error')) return 'blocked';
  if (signals.length) return 'warned';
  return 'unobserved';
}

function additionalSignals(current, baseline) {
  const alreadyPresent = new Map(baseline.map(item => [item.integration, new Set(item.signals)]));
  return current.flatMap(item => {
    const added = item.signals.filter(signal => !alreadyPresent.get(item.integration)?.has(signal));
    return added.length ? [{ ...item, signals: added }] : [];
  });
}

export function compareReleaseHeaders(compiled, baseline, candidateCsv) {
  const candidate = readExportHeader(compiled, candidateCsv);
  const before = inspectHeader(compiled, baseline);
  const after = inspectHeader(compiled, candidate);
  const original = new Map(before.map(item => [item.integration, new Set(item.signals)]));
  const unchanged = after.flatMap(item => {
    const signals = item.signals.filter(signal => original.get(item.integration)?.has(signal));
    return signals.length ? [{ ...item, signals }] : [];
  });
  return {
    version: 1, kind: 'release-header-comparison',
    ...diffHeaders(baseline, candidate),
    before: classify(before, false),
    after: classify(after, false),
    introduced: additionalSignals(after, before),
    resolved: additionalSignals(before, after),
    unchanged,
  };
}

export function headerProbeCsv(header, delimiter) {
  if (!Array.isArray(header) || !header.length || ![',', ';', '\t'].includes(delimiter) ||
    !header.every(column => typeof column === 'string' && column && !/[\r\n\x00-\x1f\x7f]/.test(column))) {
    throw new Error('A valid CSV header and delimiter are required.');
  }
  return header.map((column, index) => {
    const quote = column.includes(delimiter) || column.includes('"') || (index === 0 && column.startsWith('\uFEFF'));
    return quote ? '"' + column.replaceAll('"', '""') + '"' : column;
  }).join(delimiter) + '\n';
}

export function forecastHeaderMutations(compiled, header) {
  if (!compiled?.integrations || !Array.isArray(header) || header.length < 1 || header.length > 1000 ||
    !header.every(column => typeof column === 'string' && column.trim()) || new Set(header).size !== header.length) {
    throw new Error('Run a CSV check to obtain a valid, unique header before testing breakage.');
  }

  const dependencies = new Map();
  for (const integration of compiled.integrations) {
    for (const column of integration.required) {
      const entry = dependencies.get(column) || { column, consumers: [], blockingConsumers: 0 };
      entry.consumers.push(integration.id);
      if (integration.severity === 'error') entry.blockingConsumers++;
      dependencies.set(column, entry);
    }
  }
  const hotspots = [...dependencies.values()].filter(item => header.includes(item.column)).sort((a, b) =>
    b.blockingConsumers - a.blockingConsumers || b.consumers.length - a.consumers.length || a.column.localeCompare(b.column)
  ).slice(0, 5);
  const target = hotspots[0]?.column || header[0];
  const targetIndex = header.indexOf(target);
  const baselineSignals = inspectHeader(compiled, header);
  const cases = [];
  const add = (kind, title, description, changed, parserRejected = false) => {
    const signals = parserRejected ? [] : additionalSignals(inspectHeader(compiled, changed), baselineSignals);
    cases.push({
      kind, title, description, header: changed, outcome: classify(signals, parserRejected),
      parserRejected, signals
    });
  };

  if (header.length > 1) {
    add('dropped', 'Dropped column', 'What if ' + target + ' disappears from the export?',
      header.filter((_, index) => index !== targetIndex));
  }
  const renamed = [...header];
  const rename = uniqueName(header, '__cellar_renamed');
  renamed[targetIndex] = rename;
  add('renamed', 'Renamed column', 'What if ' + target + ' is renamed without coordinating consumers?', renamed);

  if (header.length < 1000) {
    const extra = uniqueName(header, '__cellar_new_field');
    add('added', 'Unexpected addition', 'What if the producer adds a column?', [...header, extra]);
  }
  if (header.length > 1) {
    const reordered = [...header];
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    add('reordered', 'Reordered columns', 'What if the same fields arrive in a different order?', reordered);
  }
  const existing = new Set(header);
  let spacedName = target + ' ';
  while (spacedName.length <= MAX_CSV_FIELD_LENGTH && existing.has(spacedName)) spacedName += ' ';
  if (spacedName.length <= MAX_CSV_FIELD_LENGTH) {
    const spaced = [...header];
    spaced[targetIndex] = spacedName;
    add('whitespace', 'Invisible header drift', 'What if a header gains trailing whitespace?', spaced);
  }

  if (header.length < 1000) {
    add('duplicated', 'Duplicate header', 'What if the CSV repeats a header name?', [...header, target], true);
  }

  return {
    version: 1, kind: 'header-only-contract-probes', delimiter: compiled.delimiter,
    integrations: compiled.integrations.length,
    header: [...header], baselineSignals, hotspots,
    scenarios: cases,
    summary: {
      blocked: cases.filter(item => item.outcome === 'blocked').length,
      warned: cases.filter(item => item.outcome === 'warned').length,
      unobserved: cases.filter(item => item.outcome === 'unobserved').length
    }
  };
}
