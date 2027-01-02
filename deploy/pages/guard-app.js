import { headerProbeCsv } from './guard-breakage-lab.js';
import { reportInsight, labInsight } from './assistant-insights.js';

const form = document.querySelector('#guard-form');
const status = document.querySelector('#guard-status');
const results = document.querySelector('#guard-results');
const run = document.querySelector('#run-check');
const cancel = document.querySelector('#cancel-check');
const download = document.querySelector('#download-report');
const reviewButton = document.querySelector('#review-contract');
const reviewSection = document.querySelector('#contract-review');
const reviewSummary = document.querySelector('#contract-review-summary');
const reviewFindings = document.querySelector('#contract-review-findings');
const fields = Object.fromEntries(['contract', 'csv'].map(key => [key, {
  file: document.querySelector('#' + key + '-file'),
  text: document.querySelector('#' + key + '-text'),
  note: document.querySelector('#' + key + '-file-status')
}]));
const validate = document.querySelector('#validate-contract');
const saveContract = document.querySelector('#download-contract');
const draft = document.querySelector('#draft-contract');
const draftDelimiter = document.querySelector('#draft-delimiter');
const fillRules = document.querySelector('#fill-rules');
const builder = document.querySelector('#builder-columns');
const builderDelimiter = document.querySelector('#builder-delimiter');
const rememberRules = document.querySelector('#remember-rules');
const forgetRules = document.querySelector('#forget-rules');
const savedRulesStatus = document.querySelector('#saved-rules-status');
const labRun = document.querySelector('#run-breakage-lab');
const labDownload = document.querySelector('#download-breakage-lab');
const labStatus = document.querySelector('#breakage-lab-status');
const labResults = document.querySelector('#breakage-lab-results');
const compareForm = document.querySelector('#compare-release-form');
const candidateFile = document.querySelector('#release-candidate-file');
const candidateText = document.querySelector('#release-candidate-text');
const compareRun = document.querySelector('#run-release-comparison');
const compareDownload = document.querySelector('#download-release-comparison');
const compareStatus = document.querySelector('#compare-release-status');
const compareResults = document.querySelector('#compare-release-results');
const reportInsightActions = document.querySelector('#report-insight-actions');
const reportAsk = document.querySelector('#ask-ai-about-report');
const labAsk = document.querySelector('#ask-ai-about-lab');
const rulesKey = 'cellar-guard-saved-rules';
let worker;
let report;
let forecast;
let comparison;
let labTask;
let revision = 0;

const input = key => fields[key].file.files[0] || fields[key].text.value;
const hasInput = key => Boolean(fields[key].file.files.length || fields[key].text.value.trim());
const delimiterValue = select => select.value === 'tab' ? '\t' : select.value;
const candidateInput = () => candidateFile.files[0] || (candidateText.value.trim() ? candidateText.value : null);

function stop() {
  worker?.terminate();
  worker = undefined;
  labTask = undefined;
  run.disabled = false;
  validate.disabled = false;
  reviewButton.disabled = false;
  draft.disabled = false;
  fillRules.disabled = false;
  labRun.disabled = !report;
  compareRun.disabled = !report || !candidateInput();
  compareForm.removeAttribute('aria-busy');
  cancel.hidden = true;
  form.removeAttribute('aria-busy');
}

function clearComparison() {
  comparison = undefined;
  compareDownload.disabled = true;
  compareResults.replaceChildren();
  compareResults.hidden = true;
  compareRun.disabled = Boolean(worker || !report || !candidateInput());
  compareStatus.textContent = report ? 'Choose a candidate CSV or paste its header.' :
    'Check the baseline export to enable comparison.';
}

function clearReport() {
  report = undefined;
  forecast = undefined;
  results.hidden = true;
  results.replaceChildren();
  download.disabled = true;
  reportAsk.disabled = true;
  reportInsightActions.hidden = true;
  labRun.disabled = true;
  labDownload.disabled = true;
  labAsk.disabled = true;
  labResults.replaceChildren();
  labResults.hidden = true;
  labStatus.textContent = 'Check an export to enable the lab.';
  clearComparison();
}

function clearContractReview() {
  reviewSection.hidden = true;
  reviewSummary.textContent = '';
  reviewFindings.replaceChildren();
}

function setFieldError(key, invalid) {
  fields[key].file.setAttribute('aria-invalid', String(invalid));
  fields[key].text.setAttribute('aria-invalid', String(invalid));
}

function changed(key) {
  revision++;
  stop();
  clearReport();
  if (key) {
    setFieldError(key, false);
    if (key === 'contract') {
      saveContract.disabled = true;
      clearContractReview();
    }
  }
}

for (const [key, { file, text, note }] of Object.entries(fields)) {
  file.addEventListener('change', () => {
    changed(key);
    const selected = file.files[0];
    if (!selected) {
      note.textContent = '';
      status.textContent = 'Choose a file or paste text to continue.';
      return;
    }
    note.textContent = 'Reading ' + selected.name + '…';
    if (key === 'contract' || hasInput('contract')) {
      startCheck(hasInput('csv') ? 'check' : 'validate', true);
    } else {
      note.textContent = 'Selected ' + selected.name + '.';
      status.textContent = 'CSV selected. Use your import rules or choose a JSON contract to run the check.';
    }
  });
  text.addEventListener('input', () => {
    changed(key);
    file.value = '';
    note.textContent = '';
    status.textContent = key === 'contract'
      ? 'Contract edited. Validate it or check it against a CSV.'
      : 'CSV edited. Select Check export to run the check.';
  });
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function showReport(report, focus) {
  const verdict = report.blocking ? 'Release blocked' : report.passed ? 'Ready to ship' : 'Ready with warnings';
  const banner = node('div', undefined, 'guard-verdict ' + (report.blocking ? 'guard-blocked' : report.passed ? 'guard-passed' : 'guard-warning'));
  const heading = node('h2', verdict);
  heading.tabIndex = -1;
  const scope = report.rowsChecked === null ? 'Headers checked' : report.rowsChecked.toLocaleString() + ' data records checked';
  banner.append(heading, node('p', scope + ' · ' + report.results.length +
    (report.results.length === 1 ? ' integration' : ' integrations')));
  results.replaceChildren(banner);
  for (const integration of report.results) {
    const panel = node('details', undefined, 'guard-result-card');
    panel.open = integration.issueCount > 0;
    const label = integration.issueCount ? (integration.severity === 'warning' ? 'WARN' : 'FAIL') : 'PASS';
    panel.append(node('summary', label + ' · ' + integration.integration + ' · ' + integration.issueCount + ' findings'),
      node('p', 'Owner: ' + integration.owner));
    const visibleFindings = integration.issues.slice(0, 12);
    if (visibleFindings.length) {
      const findings = node('ul');
      for (const issue of visibleFindings) {
        const item = node('li');
        const location = [issue.column, issue.record > 0 && 'record ' + issue.record].filter(Boolean).join(' · ');
        item.append(node('strong', issue.code), node('span', location), node('p', issue.message));
        findings.append(item);
      }
      panel.append(findings);
    }
    if (integration.issueCount > visibleFindings.length) {
      panel.append(node('p', 'Showing ' + visibleFindings.length + ' of ' + integration.issueCount +
        ' findings. Download the report for up to 200 per integration.'));
    }
    results.append(panel);
  }
  results.hidden = false;
  reportAsk.disabled = false;
  reportInsightActions.hidden = false;
  labRun.disabled = false;
  const saveRelayLink = document.querySelector('#save-to-relay');
  if (saveRelayLink) {
    // Share metadata-only verdict & counts to Cellar Relay (never CSV row values).
    const lines = [
      `# Cellar Guard Check: ${verdict}`,
      `Integrations checked: ${report.results.length}`,
      ...report.results.map(r => `- ${r.integration}: ${r.issueCount} finding(s)`),
      '',
      'Next steps:',
      '- ',
    ];
    const params = new URLSearchParams({
      title: `Guard Check: ${verdict}`,
      text: lines.join('\n'),
    });
    saveRelayLink.href = `./relay-app.html?${params.toString()}`;
  }
  labStatus.textContent = 'Ready to simulate header changes against ' + report.results.length +
    (report.results.length === 1 ? ' integration contract.' : ' integration contracts.');
  clearComparison();
  if (candidateInput()) compareStatus.textContent = 'Candidate ready to compare with the checked export.';
  if (focus) heading.focus();
  return verdict;
}

function showContractReview(review, focus) {
  const counts = review.coverage;
  reviewSummary.textContent = review.integrations + ' integration contracts reviewed · ' + review.findings.length +
    ' potential gaps · ' + counts.withAllowed + ' restrict extra columns · ' + counts.withOrder +
    ' restrict order · ' + counts.withOwners + ' have owners · ' + counts.withValueRules +
    ' have value or row-count rules. Row structure validation enabled: ' + (review.checkRows ? 'yes' : 'no') + '.';
  reviewFindings.replaceChildren();
  if (!review.findings.length) {
    reviewFindings.append(node('p', 'No common contract gaps found. Still test your actual receiving application before release.'));
  } else {
    for (const finding of review.findings.slice(0, 24)) {
      const card = node('article', undefined, 'guard-review-finding');
      card.append(node('span', finding.integration + ' · ' + finding.code, 'guard-review-code'),
        node('h3', finding.title), node('p', finding.detail), node('p', 'Suggested review: ' + finding.action));
      reviewFindings.append(card);
    }
    if (review.findings.length > 24) reviewFindings.append(node('p', 'Showing 24 of ' + review.findings.length +
      ' potential gaps. Review your integration contracts individually for the full list.'));
  }
  reviewSection.hidden = false;
  if (focus) document.querySelector('#contract-review-title').focus();
}

async function getSample(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('The sample could not load. Try again or choose your own files.');
  return response.text();
}

async function loadExample(csvPath) {
  changed('csv');
  const request = revision;
  status.textContent = 'Loading example…';
  try {
    const [contract, csv] = await Promise.all([
      hasInput('contract') ? null : getSample('./samples/contract.json'),
      getSample(csvPath)
    ]);
    if (request !== revision) return;
    if (contract !== null && !hasInput('contract')) fields.contract.text.value = contract;
    fields.csv.text.value = csv;
    fields.csv.file.value = '';
    fields.csv.note.textContent = 'Example CSV loaded.';
    startCheck('check', true);
  } catch {
    if (request === revision) status.textContent = 'The example could not load. Try again or choose your own files.';
  }
}

function saveFile(source, filename, contentType = 'application/json') {
  const url = URL.createObjectURL(new Blob([source], { type: contentType }));
  const link = node('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const saveJson = (source, filename) => saveFile(source, filename);

function showForecast(data) {
  const counts = data.summary;
  const summary = node('div', undefined, 'guard-lab-summary');
  for (const [label, value, className] of [
    ['Blocked', counts.blocked, 'guard-lab-blocked'],
    ['Warned', counts.warned, 'guard-lab-warned'],
    ['Unobserved', counts.unobserved, 'guard-lab-unobserved']
  ]) {
    const item = node('div', undefined, className);
    item.append(node('strong', String(value)), node('span', label));
    summary.append(item);
  }
  labResults.replaceChildren(summary);

  if (data.baselineSignals.length) {
    labResults.append(node('p', 'Your current header already triggers ' + data.baselineSignals.length +
      ' contract signal(s). The probes compare changes against that header.', 'guard-lab-warning'));
  }
  if (data.hotspots.length) {
    const hotspots = node('div', undefined, 'guard-lab-hotspots');
    hotspots.append(node('h3', 'Dependency hotspots'),
      node('p', 'Fields required by the most integrations. These are declared dependencies, not measured customer usage.'));
    const list = node('ul');
    for (const item of data.hotspots) {
      const entry = node('li');
      entry.append(node('code', item.column), node('span', item.consumers.length +
        ' consumer' + (item.consumers.length === 1 ? '' : 's') + ' · ' + item.blockingConsumers + ' blocking'));
      list.append(entry);
    }
    hotspots.append(list);
    labResults.append(hotspots);
  }

  const list = node('div', undefined, 'guard-lab-cases');
  for (const scenario of data.scenarios) {
    const item = node('article', undefined, 'guard-lab-case');
    const heading = node('div', undefined, 'guard-lab-case-heading');
    const title = node('h3', scenario.title);
    const label = scenario.outcome === 'blocked' ? 'BLOCKED' : scenario.outcome === 'warned' ? 'WARNED' : 'UNOBSERVED';
    heading.append(title, node('span', label, 'guard-lab-badge guard-lab-' + scenario.outcome));
    item.append(heading, node('p', scenario.description));
    if (scenario.parserRejected) {
      item.append(node('p', 'The CSV parser rejects duplicated header names before applying integration contracts.'));
    } else if (!scenario.signals.length) {
      item.append(node('p', 'No declared required, allowed, or order rule flags this change. Review whether that flexibility is intentional.'));
    } else {
      const signals = node('ul');
      for (const signal of scenario.signals) {
        const entry = node('li');
        entry.append(node('strong', signal.integration + ' (' + signal.severity + ')'),
          node('span', signal.signals.join(' · ')));
        signals.append(entry);
      }
      item.append(signals);
    }
    const probe = node('button', 'Download header-only probe CSV');
    probe.type = 'button';
    probe.addEventListener('click', () => saveFile(headerProbeCsv(scenario.header, data.delimiter),
      'cellar-probe-' + scenario.kind + '.csv', 'text/csv;charset=utf-8'));
    item.append(probe);
    list.append(item);
  }
  labResults.append(list);
  labResults.hidden = false;
}

reportAsk.addEventListener('click', () => {
  const insight = reportInsight(report);
  if (!insight) return;
  window.dispatchEvent(new CustomEvent('cellar:insight', { detail: {
    agent: 'report',
    question: 'Explain the issues in this diagnostic summary, prioritize safe fixes, and explain how I can verify the next check.',
    insight,
  } }));
});

labAsk.addEventListener('click', () => {
  const insight = labInsight(forecast);
  if (!insight) return;
  window.dispatchEvent(new CustomEvent('cellar:insight', { detail: {
    agent: 'lab',
    question: 'Review these synthetic header-probe outcomes, prioritize any unobserved changes, and recommend contract safeguards without assuming downstream software was tested.',
    insight,
  } }));
});

function showComparison(data) {
  const verdicts = { blocked: 'Blocked', warned: 'Warnings', unobserved: 'No findings' };
  const diff = node('div', undefined, 'guard-release-diff');
  diff.append(
    node('h3', 'Header rule results'),
    node('p', 'Baseline: ' + verdicts[data.before] + ' · Candidate: ' + verdicts[data.after]),
    node('p', 'Columns added: ' + (data.added.slice(0, 12).join(', ') || 'None') +
      (data.added.length > 12 ? ' and ' + (data.added.length - 12) + ' more' : '')),
    node('p', 'Columns removed: ' + (data.removed.slice(0, 12).join(', ') || 'None') +
      (data.removed.length > 12 ? ' and ' + (data.removed.length - 12) + ' more' : '')),
    node('p', 'Shared columns reordered: ' + (data.reordered ? 'Yes' : 'No'))
  );
  compareResults.replaceChildren(diff);

  for (const [title, integrations] of [
    ['New findings', data.introduced], ['Resolved findings', data.resolved], ['Still present', data.unchanged]
  ]) {
    const group = node('details', undefined, 'guard-release-findings');
    group.open = title === 'New findings' && integrations.length > 0;
    group.append(node('summary', title + ' · ' + integrations.length + ' ' +
      (integrations.length === 1 ? 'integration' : 'integrations')));
    const list = node('ul');
    for (const integration of integrations.slice(0, 12)) {
      const item = node('li');
      item.append(node('strong', integration.integration + ' · ' +
        (integration.severity === 'error' ? 'Blocking rule' : 'Warning rule')));
      for (const signal of integration.signals.slice(0, 6)) item.append(node('span', signal));
      if (integration.signals.length > 6) {
        item.append(node('span', (integration.signals.length - 6) + ' more findings in the download.'));
      }
      list.append(item);
    }
    group.append(integrations.length ? list : node('p', 'None.'));
    if (integrations.length > 12) group.append(node('p', 'Download the comparison for the full list.'));
    compareResults.append(group);
  }
  compareResults.hidden = false;
}

function startLab(task, candidate) {
  if (worker || !report) return;
  const comparing = task === 'compare-release';
  const labMessage = comparing ? compareStatus : labStatus;
  const label = comparing ? 'Release comparison' : 'Breakage Lab';
  if (comparing) {
    candidateFile.removeAttribute('aria-invalid');
    candidateText.removeAttribute('aria-invalid');
    clearComparison();
  } else {
    forecast = undefined;
    labDownload.disabled = true;
    labAsk.disabled = true;
    labResults.replaceChildren();
    labResults.hidden = true;
  }
  try {
    const active = new Worker(new URL('./guard-worker.js', import.meta.url), { type: 'module' });
    worker = active;
    labTask = task;
    labRun.disabled = true;
    compareRun.disabled = true;
    labMessage.textContent = comparing ? 'Comparing release headers locally…' : 'Running synthetic header probes locally…';
    form.setAttribute('aria-busy', 'true');
    if (comparing) compareForm.setAttribute('aria-busy', 'true');
    run.disabled = true;
    cancel.hidden = false;
    active.addEventListener('message', ({ data }) => {
      if (worker !== active) return;
      stop();
      if (data.error) {
        if (data.field === 'candidate') {
          (candidateFile.files.length ? candidateFile : candidateText).setAttribute('aria-invalid', 'true');
        }
        labMessage.textContent = label + ' could not run: ' + data.error;
        return;
      }
      if (comparing) {
        comparison = data.comparison;
        showComparison(comparison);
        compareDownload.disabled = false;
        compareStatus.textContent = 'Comparison ready. ' + comparison.introduced.length + ' ' +
          (comparison.introduced.length === 1 ? 'integration has' : 'integrations have') + ' new header findings.';
        return;
      }
      forecast = data.forecast;
      showForecast(forecast);
      labDownload.disabled = false;
      labAsk.disabled = false;
      labStatus.textContent = 'Forecast ready: ' + forecast.scenarios.length + ' synthetic header probes, no CSV rows copied.';
    }, { once: true });
    active.addEventListener('error', () => {
      if (worker !== active) return;
      stop();
      labMessage.textContent = label + ' could not start. Reload and try again.';
    }, { once: true });
    active.postMessage({ task, contract: input('contract'), header: report.header, csv: candidate });
  } catch {
    stop();
    labMessage.textContent = label + ' needs browser web worker support.';
  }
}

labRun.addEventListener('click', () => startLab('lab'));
const compareSection = document.querySelector('#compare-release');
function openLinkedComparison() {
  if (location.hash === '#compare-release') compareSection.open = true;
}
addEventListener('hashchange', openLinkedComparison);
openLinkedComparison();


function candidateChanged() {
  if (labTask === 'compare-release') stop();
  candidateFile.removeAttribute('aria-invalid');
  candidateText.removeAttribute('aria-invalid');
  clearComparison();
  if (report && candidateInput()) compareStatus.textContent = 'Candidate ready to compare with the checked export.';
}

candidateFile.addEventListener('change', () => {
  if (candidateFile.files.length) candidateText.value = '';
  candidateChanged();
});
candidateText.addEventListener('input', () => {
  candidateFile.value = '';
  candidateChanged();
});
compareForm.addEventListener('submit', event => {
  event.preventDefault();
  const candidate = candidateInput();
  if (candidate) startLab('compare-release', candidate);
});
compareDownload.addEventListener('click', () => {
  if (comparison) saveJson(JSON.stringify(comparison, null, 2) + '\n', 'cellar-release-header-comparison.json');
});

labDownload.addEventListener('click', () => {
  if (forecast) saveJson(JSON.stringify(forecast, null, 2) + '\n', 'cellar-breakage-forecast.json');
});

function startCheck(action, focus = false, rulesToRemember) {
  if (worker) return;
  revision++;
  const task = action === 'fill' ? 'draft' : action === 'check' && !hasInput('csv') ? 'validate' : action;
  if (task !== 'draft' && !hasInput('contract')) {
    status.textContent = 'Enter the required columns and select Use these rules, or import a JSON contract.';
    return;
  }
  if (task === 'draft' && !hasInput('csv')) {
    status.textContent = 'Choose a known-good CSV first, or paste its text.';
    return;
  }

  if (task !== 'draft' && task !== 'review') {
    clearReport();
  }
  if (task !== 'draft') setFieldError('contract', false);
  if (task !== 'validate' && task !== 'review') setFieldError('csv', false);

  try {
    const active = new Worker(new URL('./guard-worker.js', import.meta.url), { type: 'module' });
    worker = active;
    active.addEventListener('message', ({ data }) => {
      if (worker !== active) return;
      stop();
      if (data.details) {
        if (data.details.source !== null) fields.contract.text.value = data.details.source;
        const count = data.details.count;
        const filename = fields.contract.file.files[0]?.name;
        fields.contract.note.textContent = 'Contract valid · ' + count +
          (count === 1 ? ' integration' : ' integrations') + (filename ? ' · ' + filename : '.');
        saveContract.disabled = false;
        if (rulesToRemember && rememberRules.checked) {
          try {
            localStorage.setItem(rulesKey, JSON.stringify(rulesToRemember));
            forgetRules.hidden = false;
            savedRulesStatus.textContent = 'Rules saved on this device.';
          } catch {
            savedRulesStatus.textContent = 'The browser could not save these rules. You can still use them now.';
          }
        }
      }
      if (data.review) showContractReview(data.review, action === 'review' && focus);
      if (data.error) {
        if (data.field === 'contract') {
          clearContractReview();
          saveContract.disabled = true;
        }
        setFieldError(data.field, true);
        fields[data.field].note.textContent = data.error;
        status.textContent = (data.field === 'contract' ? 'Contract error. ' : 'CSV error. ') + data.error;
        return;
      }
      if (action === 'review') {
        status.textContent = 'Contract review ready. These are possible rule gaps, not verified downstream failures.';
        return;
      }
      if (data.draft) {
        if (action === 'fill') {
          const generated = JSON.parse(data.draft);
          builder.value = generated.integrations[0].required.join('\n');
          builderDelimiter.value = generated.delimiter === '\t' ? 'tab' : generated.delimiter;
          builder.removeAttribute('aria-invalid');
          status.textContent = 'Review the required columns and select Use these rules to apply them.';
          builder.focus();
          return;
        }
        saveJson(data.draft, 'cellar-guard-starter-contract.json');
        status.textContent = 'Starter contract downloaded. Review it, then choose it to run a check.';
        return;
      }
      if (data.report) {
        report = data.report;
        const filename = fields.csv.file.files[0]?.name;
        if (filename) fields.csv.note.textContent = 'Checked ' + filename + '.';
        download.disabled = false;
        status.textContent = showReport(report, focus) + '.';
        return;
      }
      status.textContent = hasInput('csv')
        ? 'Contract valid. Select Check export to check the CSV.'
        : 'Contract valid. Choose a CSV or load an example to run a check.';
    }, { once: true });
    active.addEventListener('error', () => {
      if (worker !== active) return;
      stop();
      status.textContent = 'The checker could not start. Reload the page and try again.';
    }, { once: true });
    status.textContent = task === 'draft' ? 'Creating starter contract…' :
      task === 'validate' ? 'Validating contract…' : task === 'review' ? 'Reviewing import rules locally…' : 'Checking export…';
    form.setAttribute('aria-busy', 'true');
    run.disabled = true;
    validate.disabled = true;
    reviewButton.disabled = true;
    draft.disabled = true;
    fillRules.disabled = true;
    cancel.hidden = false;
    compareRun.disabled = true;
    labRun.disabled = true;
    active.postMessage({ task, contract: input('contract'), csv: input('csv'), delimiter: delimiterValue(draftDelimiter) });
  } catch {
    stop();
    status.textContent = 'The checker needs a browser that supports web workers.';
  }
}

document.querySelector('#load-passing').addEventListener('click', () => loadExample('./samples/passing.csv'));
document.querySelector('#load-breaking').addEventListener('click', () => loadExample('./samples/breaking.csv'));
getSample('./samples/contract.json').then(text => {
  if (revision || hasInput('contract') || !forgetRules.hidden) return;
  fields.contract.text.value = text;
  fields.contract.note.textContent = 'Example contract loaded.';
}).catch(() => {
  if (!revision) status.textContent = 'Enter the required columns or import a JSON contract to begin.';
});

form.addEventListener('submit', event => {
  event.preventDefault();
  startCheck('check', true);
});
run.disabled = false;
validate.addEventListener('click', () => startCheck('validate'));
reviewButton.addEventListener('click', () => startCheck('review', true));
draft.addEventListener('click', () => startCheck('draft'));
fillRules.addEventListener('click', () => startCheck('fill'));

builder.addEventListener('input', () => builder.removeAttribute('aria-invalid'));
document.querySelector('#apply-rules').addEventListener('click', () => {
  const required = builder.value.split(/\r?\n/).filter(column => column.trim());
  if (!required.length) {
    builder.setAttribute('aria-invalid', 'true');
    status.textContent = 'Enter at least one required column.';
    builder.focus();
    return;
  }
  changed('contract');
  fields.contract.file.value = '';
  fields.contract.text.value = JSON.stringify({
    version: 2,
    delimiter: delimiterValue(builderDelimiter),
    validateRows: true,
    integrations: [{ id: 'customer-import', required }],
  }, null, 2);
  fields.contract.note.textContent = 'Validating your import rules…';
  const rulesToRemember = rememberRules.checked
    ? { columns: required.join('\n'), delimiter: builderDelimiter.value }
    : undefined;
  startCheck('check', true, rulesToRemember);
});

try {
  const saved = JSON.parse(localStorage.getItem(rulesKey));
  if (typeof saved?.columns === 'string' && saved.columns.trim() && [',', ';', 'tab'].includes(saved.delimiter)) {
    builder.value = saved.columns;
    builderDelimiter.value = saved.delimiter;
    rememberRules.checked = true;
    forgetRules.hidden = false;
    savedRulesStatus.textContent = 'Saved rules loaded. Tap Use these rules to apply them.';
  }
} catch {
  // A blocked or unavailable storage area does not prevent CSV checks.
}

forgetRules.addEventListener('click', () => {
  try {
    localStorage.removeItem(rulesKey);
    rememberRules.checked = false;
    forgetRules.hidden = true;
    savedRulesStatus.textContent = 'Saved rules removed from this device.';
  } catch {
    savedRulesStatus.textContent = 'The browser could not remove the saved rules.';
  }
});

cancel.addEventListener('click', () => {
  const task = labTask;
  stop();
  if (task === 'compare-release') compareStatus.textContent = 'Release comparison cancelled.';
  else if (task === 'lab') labStatus.textContent = 'Breakage Lab simulation cancelled.';
  else status.textContent = 'Check cancelled.';
  run.focus();
});

document.querySelector('#clear-inputs').addEventListener('click', () => {
  changed('contract');
  setFieldError('csv', false);
  for (const { text, file, note } of Object.values(fields)) {
    text.value = '';
    file.value = '';
    note.textContent = '';
  }
  candidateFile.value = '';
  candidateText.value = '';
  candidateChanged();
  builder.value = '';
  builderDelimiter.value = ',';
  builder.removeAttribute('aria-invalid');
  savedRulesStatus.textContent = forgetRules.hidden ? '' : 'Saved rules stay on this device. Reload to restore them.';
  status.textContent = 'Inputs cleared. Enter your import rules or load an example.';
});

saveContract.addEventListener('click', () => {
  saveJson(fields.contract.text.value, 'cellar-guard-contract.json');
});

download.addEventListener('click', () => {
  if (report) saveJson(JSON.stringify(report, null, 2) + '\n', 'cellar-guard-report.json');
});
