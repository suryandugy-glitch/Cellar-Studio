/**
 * Cellar Relay — Zero-Dependency Real CSV / JSON Data Importer & Contract Checker
 *
 * Parses local .csv (RFC 4180 quote-aware) and .json datasets entirely in the
 * browser or Node.js — zero uploads until the user explicitly submits rows.
 * Automatically flags sensitive column names (passwords, tokens, OTPs, cards)
 * and supports optional Cellar Guard JSON contract header validation.
 */

const SENSITIVE_COL_RE = /(?:^|[_.\s-])(pass(?:word|wd|code)?|secret|token|api[-_]?key|auth|bearer|otp|one[-_]?time|pin|cvv|cvc|ssn|tax[-_]?id|card[-_]?num|credit[-_]?card|iban|routing|private[-_]?key)(?:$|[_.\s-])/i;

function splitCamel(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

export function detectSensitiveColumns(headers = []) {
  return headers.filter(h => SENSITIVE_COL_RE.test(splitCamel(h)) || SENSITIVE_COL_RE.test(String(h || '')));
}

export function parseCsv(rawText, { maxRows = 200 } = {}) {
  const text = String(rawText ?? '').replace(/^\uFEFF/, '');
  if (!text.trim()) {
    return { headers: [], rows: [], totalRows: 0, truncated: false };
  }

  const parsedRows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some(cell => cell !== '')) parsedRows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some(cell => cell !== '')) parsedRows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(cell => cell !== '')) parsedRows.push(row);

  if (!parsedRows.length) {
    return { headers: [], rows: [], totalRows: 0, truncated: false };
  }

  const headers = parsedRows[0].map((h, idx) => h || `column_${idx + 1}`);
  const dataLines = parsedRows.slice(1);
  const limit = Math.max(1, Number(maxRows) || 200);
  const truncated = dataLines.length > limit;
  const rows = dataLines.slice(0, limit).map(cells => {
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = cells[i] ?? '';
    }
    return obj;
  });

  return {
    headers,
    rows,
    totalRows: dataLines.length,
    truncated,
  };
}

export function parseDataFile(filename = 'data.csv', rawText = '', { maxRows = 200 } = {}) {
  const lower = String(filename || '').toLowerCase();
  const isJson = lower.endsWith('.json') || /^\s*[\[{]/.test(String(rawText || ''));
  const limit = Math.max(1, Number(maxRows) || 200);

  if (isJson) {
    const parsed = JSON.parse(String(rawText || ''));
    let arr;
    if (Array.isArray(parsed)) arr = parsed;
    else if (Array.isArray(parsed?.rows)) arr = parsed.rows;
    else if (Array.isArray(parsed?.records)) arr = parsed.records;
    else if (Array.isArray(parsed?.items)) arr = parsed.items;
    else if (Array.isArray(parsed?.drafts)) arr = parsed.drafts;
    else if (parsed && typeof parsed === 'object') arr = [parsed];
    else throw new Error('JSON file must contain an object or array of objects.');

    const objects = arr.filter(x => x && typeof x === 'object' && !Array.isArray(x));
    const headerSet = new Set();
    for (const item of objects.slice(0, limit)) {
      for (const k of Object.keys(item)) headerSet.add(k);
    }
    const headers = [...headerSet];
    const truncated = objects.length > limit;
    const rows = objects.slice(0, limit).map(item => {
      const out = {};
      for (const h of headers) out[h] = item[h] === undefined || item[h] === null ? '' : (typeof item[h] === 'object' ? JSON.stringify(item[h]) : String(item[h]));
      return out;
    });
    const sensitiveColumns = detectSensitiveColumns(headers);
    return {
      kind: 'json',
      filename: String(filename),
      headers,
      rows,
      totalRows: objects.length,
      truncated,
      sensitiveColumns,
    };
  }

  const csv = parseCsv(rawText, { maxRows: limit });
  const sensitiveColumns = detectSensitiveColumns(csv.headers);
  return {
    kind: 'csv',
    filename: String(filename),
    ...csv,
    sensitiveColumns,
  };
}

/**
 * Lightweight browser-side validator for Cellar Guard style JSON contracts.
 * Supports { required: [...] }, { columns: [{ name, required, type }] },
 * or { headers: [...] } shapes without executing untrusted code.
 */
export function validateCsvAgainstContract(parsed, contract) {
  if (!parsed || !Array.isArray(parsed.headers)) {
    return { ok: false, issues: ['No parsed dataset headers available.'], checkedColumns: 0, rowCount: 0 };
  }
  if (!contract || typeof contract !== 'object') {
    return { ok: false, issues: ['Contract must be a valid JSON object.'], checkedColumns: 0, rowCount: 0 };
  }

  const actual = new Set(parsed.headers);
  const issues = [];
  const required = new Set();
  const typedRules = [];
  const fieldRules = [];
  let minRows = Number(contract.minRows) || 0;

  const addRequired = list => {
    if (!Array.isArray(list)) return;
    for (const col of list) if (typeof col === 'string' && col.trim()) required.add(col.trim());
  };

  addRequired(contract.required);
  addRequired(contract.headers);
  addRequired(contract.requiredColumns);

  // Support Cellar Studio / Cellar Guard v2 cellar.json schema: { integrations: [{ id, required, minRows, rules }] }
  if (Array.isArray(contract.integrations)) {
    for (const integ of contract.integrations) {
      if (!integ || typeof integ !== 'object') continue;
      const scope = integ.id ? `[${integ.id}] ` : '';
      addRequired(integ.required);
      if (Number(integ.minRows) > minRows) minRows = Number(integ.minRows);
      if (integ.rules && typeof integ.rules === 'object') {
        for (const [name, rule] of Object.entries(integ.rules)) {
          if (rule && typeof rule === 'object') fieldRules.push({ name, rule, scope });
        }
      }
    }
  }

  if (contract.rules && typeof contract.rules === 'object') {
    for (const [name, rule] of Object.entries(contract.rules)) {
      if (rule && typeof rule === 'object') fieldRules.push({ name, rule, scope: '' });
    }
  }

  if (Array.isArray(contract.columns)) {
    for (const col of contract.columns) {
      if (typeof col === 'string') required.add(col);
      else if (col && typeof col.name === 'string') {
        if (col.required !== false) required.add(col.name);
        if (col.type) typedRules.push({ name: col.name, type: String(col.type).toLowerCase() });
      }
    }
  } else if (contract.columns && typeof contract.columns === 'object') {
    for (const [name, rule] of Object.entries(contract.columns)) {
      if (rule && typeof rule === 'object') {
        if (rule.required !== false) required.add(name);
        if (rule.type) typedRules.push({ name, type: String(rule.type).toLowerCase() });
      }
    }
  }

  if (minRows > 0 && parsed.totalRows < minRows) {
    issues.push(`Expected at least ${minRows} row(s), got ${parsed.totalRows}`);
  }

  for (const col of required) {
    if (!actual.has(col)) issues.push(`Missing required column: "${col}"`);
  }

  if (Array.isArray(contract.forbidden)) {
    for (const col of contract.forbidden) {
      if (actual.has(col)) issues.push(`Forbidden column present: "${col}"`);
    }
  }

  const checkTyped = (name, type, scope = '') => {
    if (!actual.has(name)) return;
    const t = String(type).toLowerCase();
    for (let i = 0; i < Math.min(parsed.rows.length, 50); i++) {
      const val = String(parsed.rows[i]?.[name] ?? '').trim();
      if (!val) continue;
      if ((t === 'number' || t === 'integer' || t === 'decimal') && Number.isNaN(Number(val))) {
        issues.push(`${scope}Row ${i + 1}: "${name}" expected ${t}, got "${val.slice(0, 32)}"`);
        break;
      }
      if (t === 'integer' && !Number.isInteger(Number(val))) {
        issues.push(`${scope}Row ${i + 1}: "${name}" expected integer, got "${val.slice(0, 32)}"`);
        break;
      }
      if (t === 'boolean' && !/^(true|false|0|1|yes|no)$/i.test(val)) {
        issues.push(`${scope}Row ${i + 1}: "${name}" expected boolean, got "${val.slice(0, 32)}"`);
        break;
      }
    }
  };

  for (const rule of typedRules) checkTyped(rule.name, rule.type);

  for (const { name, rule, scope } of fieldRules) {
    if (!actual.has(name)) continue;
    const sampleRows = parsed.rows.slice(0, 200);
    if (rule.type) checkTyped(name, rule.type, scope);
    if (rule.notEmpty) {
      for (let i = 0; i < sampleRows.length; i++) {
        if (!String(sampleRows[i]?.[name] ?? '').trim()) {
          issues.push(`${scope}Row ${i + 1}: "${name}" must not be empty`);
          break;
        }
      }
    }
    if (rule.unique) {
      const seen = new Set();
      for (let i = 0; i < sampleRows.length; i++) {
        const val = String(sampleRows[i]?.[name] ?? '').trim();
        if (!val) continue;
        if (seen.has(val)) {
          issues.push(`${scope}Row ${i + 1}: duplicate value "${val.slice(0, 32)}" in unique column "${name}"`);
          break;
        }
        seen.add(val);
      }
    }
    if (rule.min !== undefined || rule.max !== undefined) {
      for (let i = 0; i < sampleRows.length; i++) {
        const raw = String(sampleRows[i]?.[name] ?? '').trim();
        if (!raw) continue;
        const num = Number(raw);
        if (Number.isNaN(num)) continue;
        if (rule.min !== undefined && num < Number(rule.min)) {
          issues.push(`${scope}Row ${i + 1}: "${name}" (${num}) is below min ${rule.min}`);
          break;
        }
        if (rule.max !== undefined && num > Number(rule.max)) {
          issues.push(`${scope}Row ${i + 1}: "${name}" (${num}) exceeds max ${rule.max}`);
          break;
        }
      }
    }
    if (Array.isArray(rule.enum) && rule.enum.length) {
      const allowed = new Set(rule.enum.map(String));
      for (let i = 0; i < sampleRows.length; i++) {
        const val = String(sampleRows[i]?.[name] ?? '').trim();
        if (val && !allowed.has(val)) {
          issues.push(`${scope}Row ${i + 1}: "${name}" value "${val.slice(0, 32)}" not in [${rule.enum.join(', ')}]`);
          break;
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    checkedColumns: required.size + typedRules.length + fieldRules.length,
    rowCount: parsed.rows.length,
  };
}

export function rowsToSafePayloads(parsed, { excludeSensitive = true, maxItems = 25 } = {}) {
  const blocked = new Set(excludeSensitive ? (parsed?.sensitiveColumns || []) : []);
  const rows = (parsed?.rows || []).slice(0, Math.max(1, Math.min(25, Number(maxItems) || 25)));
  return rows.map((row, idx) => {
    const clean = {};
    for (const [k, v] of Object.entries(row)) {
      if (blocked.has(k)) continue;
      clean[k] = v;
    }
    return { rowIndex: idx + 1, payload: clean, excludedColumns: [...blocked] };
  });
}
