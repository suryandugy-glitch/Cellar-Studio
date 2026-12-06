import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkExport, draftHeaderContract } from './pages/guard-engine.js';
import { compareReleaseHeaders, forecastHeaderMutations, headerProbeCsv } from './pages/guard-breakage-lab.js';
import { compileContract, readExportHeader } from './pages/guard-engine.js';
import { reviewCompiledContract } from './pages/guard-contract-review.js';

const contract = readFileSync(new URL('../cellar.json', import.meta.url), 'utf8');
const fixture = name => readFileSync(new URL('./pages/samples/' + name, import.meta.url), 'utf8');
const findings = report => report.results.flatMap(result => result.issues.map(({ code, record }) => [code, record]));

test('Contract Doctor flags undeclared assumptions without reading customer rows', () => {
  const source = JSON.stringify({ integrations: [{ id: 'customer-import', required: ['secret_customer_field'] }] });
  const review = reviewCompiledContract(compileContract(source));
  assert.equal(review.integrations, 1);
  assert.equal(review.checkRows, false);
  assert.deepEqual(review.findings.map(item => item.code),
    ['EXTRA_FIELDS', 'COLUMN_POSITION', 'NO_OWNER', 'NO_VALUE_RULES']);
  assert.equal(JSON.stringify(review).includes('secret_customer_field'), false);
  assert.match(review.scope, /Declared contract rules only/);
});

test('Contract Doctor distinguishes declared safeguards from real-world guarantees', () => {
  const source = JSON.stringify({ validateRows: true, integrations: [{ id: 'orders', owner: 'Orders team',
    required: ['id'], allowed: ['id'], order: ['id'], rules: { id: { type: 'integer', notEmpty: true } } }] });
  const review = reviewCompiledContract(compileContract(source));
  assert.deepEqual(review.coverage, { withAllowed: 1, withOrder: 1, withOwners: 1, withValueRules: 1 });
  assert.equal(review.findings.length, 0);
  assert.equal(review.checkRows, true);
  const defaultOnly = compileContract(JSON.stringify({ integrations: [{ id: 'defaults', required: ['id'], rules: { id: {} } }] }));
  assert.ok(reviewCompiledContract(defaultOnly).findings.some(item => item.code === 'NO_VALUE_RULES'));
  const advisory = compileContract(JSON.stringify({ integrations: [{ id: 'warn', severity: 'warning', required: ['id'] }] }));
  assert.ok(reviewCompiledContract(advisory).findings.some(item => item.code === 'NONBLOCKING'));
});

test('browser and Java sample reports agree on verdicts and findings', () => {
  for (const name of ['passing', 'breaking', 'fixed']) {
    const browser = checkExport(contract, fixture(name + '.csv'));
    const java = JSON.parse(fixture(name + '.json'));
    assert.equal(browser.passed, java.passed);
    assert.equal(browser.blocking, java.blocking);
    assert.equal(browser.rowsChecked, java.rowsChecked);
    assert.deepEqual(findings(browser), findings(java));
  }
});

test('combined keys and exact decimal bounds detect findings without including cell values', () => {
  const custom = '{"integrations":[{"id":"Orders","required":["order","sku","amount"],' +
    '"uniqueKeys":[["order","sku"]],"rules":{"amount":{"type":"decimal","min":9007199254740993}}}]}';
  const csv = 'order,sku,amount\r\nPRIVATE-KEY,"item,1",9007199254740993\r\nPRIVATE-KEY,"item,1",9007199254740992\r\nA,,9007199254740993';
  const report = checkExport(custom, csv);
  assert.equal(report.blocking, true);
  assert.deepEqual(findings(report), [['BELOW_MIN', 3], ['DUPLICATE_KEY', 3], ['EMPTY_KEY', 4]]);
  assert.ok(!JSON.stringify(report).includes('PRIVATE-KEY'));
});

test('structure checking catches truncated rows and malformed CSV quoting', () => {
  const headerOnly = '{"integrations":[{"id":"a","required":["id","name"]}]}';
  const strict = headerOnly.replace('{', '{"validateRows":true,');
  assert.equal(checkExport(headerOnly, 'id,name\n1').rowsChecked, null);
  assert.throws(() => checkExport(strict, 'id,name\n1'), /record 2/);
  assert.throws(() => checkExport(strict, 'id,name\n1,"open'), /Unclosed quote/);
  assert.throws(() => checkExport(strict, 'id,id\n1,2'), /duplicate header/);
  assert.equal(checkExport(strict, 'id,name\n1,"two\nlines"').rowsChecked, 1);
});


test('contracts reject duplicate names instead of silently normalizing them', () => {
  const duplicateRequired = '{"integrations":[{"id":"orders","required":["id","id"]}]}';
  const duplicateAllowed = '{"integrations":[{"id":"orders","required":["id"],"allowed":["id","id"]}]}';
  const duplicateOrder = '{"integrations":[{"id":"orders","required":["id"],"order":["id","id"]}]}';
  const duplicateEnum = '{"integrations":[{"id":"orders","required":["status"],"rules":{"status":{"enum":["open","open"]}}}]}';
  const duplicateKeyColumns = '{"integrations":[{"id":"orders","required":["id","sku"],"uniqueKeys":[["id","id"]]}]}';

  assert.throws(() => compileContract(duplicateRequired), /required must not contain duplicate names/);
  assert.throws(() => compileContract(duplicateAllowed), /allowed must not contain duplicate names/);
  assert.throws(() => compileContract(duplicateOrder), /order must not contain duplicate names/);
  assert.throws(() => compileContract(duplicateEnum), /enum must not contain duplicate names/);
  assert.throws(() => compileContract(duplicateKeyColumns), /Each uniqueKeys group must not contain duplicate names/);
  assert.equal(checkExport('{"integrations":[{"id":"orders","required":["id","sku"]}]}', 'id,sku\\n1,A').passed, true);
});

test('invalid bounds and duplicate JSON keys fail closed', () => {
  assert.throws(() => checkExport('{"validateRows":true,"validateRows":false,"integrations":[]}', 'a'), /duplicate property/);
  const fakeBound = '{"integrations":[{"id":"a","required":["x"],"rules":{"x":{"type":"integer","min":{"source":"0"}}}}]}';
  assert.throws(() => checkExport(fakeBound, 'x\n1'), /JSON number/);
});

test('starter contracts keep headers and enforce row structure without collecting values', () => {
  const source = draftHeaderContract('id;"item;name"\n1;private-data', ';');
  const draft = JSON.parse(source);
  assert.equal(draft.delimiter, ';');
  assert.deepEqual(draft.integrations[0].required, ['id', 'item;name']);
  assert.equal(draft.validateRows, true);
  assert.ok(!source.includes('private-data'));
  assert.equal(checkExport(source, 'id;"item;name"\n2;next').passed, true);
  assert.throws(() => draftHeaderContract('id;item\n1', ';'), /column count/);
});

test('browser date-time verdict matches Java for a signed four-digit year', () => {
  const rule = '{"integrations":[{"id":"calendar","required":["date"],"rules":{"date":{"type":"datetime"}}}]}';
  assert.equal(checkExport(rule, 'date\n+2026-05-01T12:00Z\n').blocking, true);
  assert.equal(checkExport(rule, 'date\n2026-05-01T12:00Z\n').passed, true);
});

test('Breakage Lab predicts declared consumer signals for synthetic header mutations', () => {
  const contractSource = JSON.stringify({
    integrations: [
      { id: 'orders', required: ['order_id', 'sku'] },
      { id: 'finance', severity: 'warning', required: ['sku'], allowed: ['order_id', 'sku'], order: ['order_id', 'sku'] }
    ]
  });
  const compiled = compileContract(contractSource);
  const forecast = forecastHeaderMutations(compiled, ['order_id', 'sku']);
  assert.equal(forecast.kind, 'header-only-contract-probes');
  assert.equal(forecast.scenarios.length, 6);
  assert.equal(forecast.hotspots[0].column, 'sku');
  assert.deepEqual(forecast.hotspots[0].consumers, ['orders', 'finance']);
  assert.equal(forecast.scenarios.find(item => item.kind === 'added').outcome, 'warned');
  assert.equal(forecast.scenarios.find(item => item.kind === 'duplicated').outcome, 'blocked');
  assert.equal(forecast.scenarios.find(item => item.kind === 'dropped').outcome, 'blocked');

  for (const scenario of forecast.scenarios) {
    const csv = headerProbeCsv(scenario.header, forecast.delimiter);
    if (scenario.parserRejected) {
      assert.throws(() => checkExport(contractSource, csv), /duplicate header/);
      continue;
    }
    const actual = checkExport(contractSource, csv);
    const predicted = scenario.signals.map(signal => signal.integration).sort();
    assert.deepEqual(actual.results.filter(item => item.issueCount > 0).map(item => item.integration).sort(), predicted);
    assert.equal(actual.blocking, scenario.outcome === 'blocked');
  }
});

test('Breakage Lab exposes undeclared assumptions without claiming they are safe', () => {
  const compiled = compileContract('{"integrations":[{"id":"consumer","required":["id","name"]}]}');
  const forecast = forecastHeaderMutations(compiled, ['id', 'name']);
  assert.equal(forecast.scenarios.find(item => item.kind === 'added').outcome, 'unobserved');
  assert.equal(forecast.scenarios.find(item => item.kind === 'reordered').outcome, 'unobserved');
  assert.equal(forecast.scenarios.find(item => item.kind === 'renamed').outcome, 'blocked');
  assert.equal(forecast.summary.unobserved, 2);
  assert.ok(!JSON.stringify(forecast).includes('CUSTOMER-ROW-SECRET'));
});

test('Breakage Lab does not count pre-existing contract failures as newly detected mutations', () => {
  const compiled = compileContract('{"integrations":[{"id":"consumer","required":["id","name","missing"]}]}');
  const forecast = forecastHeaderMutations(compiled, ['id', 'name']);
  assert.equal(forecast.baselineSignals.length, 1);
  assert.equal(forecast.scenarios.find(item => item.kind === 'added').outcome, 'unobserved');
  assert.deepEqual(forecast.scenarios.find(item => item.kind === 'added').signals, []);
  assert.equal(forecast.scenarios.find(item => item.kind === 'renamed').outcome, 'blocked');
  assert.equal(forecast.scenarios.find(item => item.kind === 'renamed').signals[0].signals.length, 1);
});

test('whitespace probes only add spaces and preserve leading characters on download', () => {
  const compiled = compileContract('{"integrations":[{"id":"demo","required":["id"]}]}');
  const forecast = forecastHeaderMutations(compiled, ['id', 'id ', 'id  ']);
  const whitespace = forecast.scenarios.find(item => item.kind === 'whitespace');
  assert.deepEqual(whitespace.header, ['id   ', 'id ', 'id  ']);
  assert.deepEqual(readExportHeader(compiled, headerProbeCsv(whitespace.header, ',')), whitespace.header);

  const header = ['\uFEFFid', 'sku'];
  assert.deepEqual(readExportHeader(compiled, headerProbeCsv(header, ',')), header);
  const fullWidth = 'x'.repeat(65_536);
  assert.ok(!forecastHeaderMutations(compiled, [fullWidth]).scenarios.some(item => item.kind === 'whitespace'));
});

test('Breakage Lab downloads only a quoted, header-only probe', () => {
  assert.equal(headerProbeCsv(['order,id', 'say "yes"'], ','), '"order,id","say ""yes"""\n');
  assert.equal(headerProbeCsv(['one', 'two'], '\t'), 'one\ttwo\n');
  assert.throws(() => headerProbeCsv(['x\nprivate'], ','), /valid CSV header/);
  const longHeader = 'x'.repeat(256);
  const forecast = forecastHeaderMutations(compileContract('{"integrations":[{"id":"c","required":["id"]}]}'), [longHeader]);
  assert.equal(forecast.scenarios.some(item => item.kind === 'dropped'), false);
  assert.equal(forecast.scenarios.find(item => item.kind === 'renamed').header.length, 1);
});


test('release comparison splits new, resolved and continuing contract signals without reading rows', () => {
  const compiled = compileContract(JSON.stringify({
    delimiter: ';',
    integrations: [
      { id: 'inventory', required: ['order_id', 'sku'] },
      { id: 'legacy', required: ['legacy_id'] },
      { id: 'finance', severity: 'warning', required: ['restored'] }
    ]
  }));
  const result = compareReleaseHeaders(compiled, ['order_id', 'sku', 'currency'],
    'currency;sku;"id;v2";restored\nSYNTHETIC-ROW;"ignored');
  assert.deepEqual(result.added, ['id;v2', 'restored']);
  assert.deepEqual(result.removed, ['order_id']);
  assert.equal(result.reordered, true);
  assert.equal(result.before, 'blocked');
  assert.equal(result.after, 'blocked');
  assert.deepEqual(result.introduced.map(item => item.integration), ['inventory']);
  assert.deepEqual(result.resolved.map(item => item.integration), ['finance']);
  assert.deepEqual(result.unchanged.map(item => item.integration), ['legacy']);
  assert.ok(!JSON.stringify(result).includes('SYNTHETIC-ROW'));
  assert.throws(() => compareReleaseHeaders(compiled, ['sku'], 'sku;sku'), /duplicate header/);

  const fixed = compareReleaseHeaders(compiled, ['order_id', 'sku', 'currency'],
    'order_id;sku;currency;legacy_id;restored');
  assert.equal(fixed.after, 'unobserved');
  assert.equal(fixed.introduced.length, 0);
  assert.equal(fixed.resolved.length, 2);
});
