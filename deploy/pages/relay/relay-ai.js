/**
 * Cellar Relay — On-Device Intelligence Engine (100% Local & Offline)
 *
 * Provides zero-upload, privacy-first AI assistance directly in the browser
 * or Node.js: extractive summarization, auto-titling, smart tags, urgency
 * priority prediction, secret/PII leak scanning, action-item extraction,
 * readability analysis, and submission failure triage.
 *
 * Draft text NEVER leaves the device when using these functions.
 */

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'at', 'by', 'for', 'with',
  'about', 'against', 'between', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'to', 'from', 'up', 'down', 'in', 'out', 'on', 'off', 'over', 'under', 'again', 'further', 'once',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'should', 'could', 'may', 'might', 'must', 'can', 'this', 'that', 'these', 'those',
  'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'our',
  'their', 'not', 'no', 'so', 'too', 'very', 'just', 'also', 'here', 'there', 'of', 'as', 'while',
]);

const TAG_RULES = [
  { tag: 'ops', terms: ['outage', 'incident', 'server', 'deploy', 'tower', 'downtime', 'uptime', 'network', 'latency', 'offline'] },
  { tag: 'bug', terms: ['bug', 'error', 'crash', 'broken', 'fail', 'failed', 'timeout', 'exception', 'regression', 'fix'] },
  { tag: 'urgent', terms: ['urgent', 'asap', 'critical', 'blocker', 'emergency', 'immediately', 'p0', 'p1', 'deadline'] },
  { tag: 'support', terms: ['ticket', 'customer', 'client', 'help', 'issue', 'request', 'refund', 'account'] },
  { tag: 'study', terms: ['essay', 'exam', 'lecture', 'notes', 'research', 'chapter', 'assignment', 'thesis', 'study'] },
  { tag: 'meeting', terms: ['meeting', 'standup', 'agenda', 'sync', 'minutes', 'yesterday', 'tomorrow', 'team'] },
  { tag: 'security', terms: ['security', 'password', 'token', 'breach', 'vulnerability', 'auth', 'permission', 'key'] },
  { tag: 'field', terms: ['field', 'site', 'inspection', 'location', 'sector', 'survey', 'warehouse', 'visit'] },
];

const URGENCY_HIGH = ['urgent', 'asap', 'critical', 'outage', 'down', 'emergency', 'blocker', 'immediately', 'security breach', 'p0', 'p1', 'production down'];
const URGENCY_LOW = ['fyi', 'whenever', 'no rush', 'low priority', 'idea', 'brainstorm', 'draft note', 'later', 'optional'];

const FILLER_WORDS = ['actually', 'basically', 'literally', 'really', 'just', 'very', 'sort of', 'kind of', 'in order to'];

function splitSentences(text) {
  return String(text || '')
    .replace(/\r/g, '\n')
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map(s => s.replace(/^#+\s*/, '').trim())
    .filter(s => s.length >= 12);
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
}

export function summarizeDraft(text, maxBullets = 3) {
  const sentences = splitSentences(text);
  if (!sentences.length) return [];
  if (sentences.length <= maxBullets) return sentences;

  const freq = new Map();
  for (const word of tokenize(text)) {
    freq.set(word, (freq.get(word) || 0) + 1);
  }

  const scored = sentences.map((sentence, idx) => {
    const words = tokenize(sentence);
    let score = words.reduce((sum, w) => sum + (freq.get(w) || 0), 0) / Math.max(1, Math.sqrt(words.length));
    if (idx === 0) score *= 1.35;
    if (/\d/.test(sentence)) score *= 1.12;
    if (URGENCY_HIGH.some(k => sentence.toLowerCase().includes(k))) score *= 1.25;
    return { sentence, idx, score };
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxBullets)
    .sort((a, b) => a.idx - b.idx)
    .map(s => s.sentence);
}

export function suggestTitle(text, fallback = 'Untitled draft') {
  const clean = String(text || '').trim();
  if (!clean) return fallback;
  const headingMatch = clean.match(/^#{1,3}\s+(.+)$/m);
  if (headingMatch?.[1]) return headingMatch[1].trim().slice(0, 68);
  const firstSentence = splitSentences(clean)[0] || clean.split('\n')[0];
  const compact = firstSentence.replace(/\s+/g, ' ').trim();
  return compact.length > 64 ? compact.slice(0, 61).trimEnd() + '…' : compact;
}

export function suggestTags(text, maxTags = 4) {
  const lower = String(text || '').toLowerCase();
  const matches = [];
  for (const rule of TAG_RULES) {
    const hits = rule.terms.reduce((count, term) => count + (lower.includes(term) ? 1 : 0), 0);
    if (hits > 0) matches.push({ tag: rule.tag, hits });
  }
  return matches
    .sort((a, b) => b.hits - a.hits)
    .slice(0, maxTags)
    .map(m => m.tag);
}

export function classifyPriority(text) {
  const lower = String(text || '').toLowerCase();
  const highHits = URGENCY_HIGH.filter(term => lower.includes(term));
  if (highHits.length > 0) {
    return {
      priority: 'high',
      confidence: Math.min(0.95, 0.65 + highHits.length * 0.1),
      reasons: highHits.slice(0, 4),
    };
  }
  const lowHits = URGENCY_LOW.filter(term => lower.includes(term));
  if (lowHits.length > 0) {
    return {
      priority: 'low',
      confidence: Math.min(0.9, 0.6 + lowHits.length * 0.1),
      reasons: lowHits.slice(0, 3),
    };
  }
  return {
    priority: 'normal',
    confidence: 0.72,
    reasons: ['No urgent or low-priority markers detected'],
  };
}

export function extractActionItems(text, maxItems = 6) {
  const lines = String(text || '').split('\n');
  const items = [];
  const actionPattern = /\b(please|need to|needs to|must|should|todo|follow up|action:|deadline|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|eod|end of day)|verify|check|send|fix|deploy|review)\b/i;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.length < 8) continue;
    const isTaskBullet = /^[-*]\s*\[\s?\]/.test(line);
    if (isTaskBullet || actionPattern.test(line)) {
      const cleaned = line.replace(/^[-*]\s*(\[\s?\]\s*)?/, '').trim();
      if (cleaned && !items.includes(cleaned)) items.push(cleaned.slice(0, 140));
    }
    if (items.length >= maxItems) break;
  }
  return items;
}

/**
 * Linear-time Luhn checksum validator for candidate payment card numbers.
 */
function passesLuhn(raw) {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (doubleDigit) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

const CARD_CANDIDATE_REGEX = /\b\d(?:[ -]?\d){12,18}\b/g;

/**
 * Local secret & PII leak detector.
 * Returns ONLY category labels & counts — NEVER the matched secret value!
 */
export function scanSensitiveLeaks(text) {
  const value = String(text || '');
  const checks = [
    { kind: 'api-key', label: 'Possible API key (sk-/ghp_/AIza/AKIA)', regex: /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g },
    { kind: 'private-key', label: 'Possible private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
    { kind: 'bearer-token', label: 'Possible Bearer / JWT token', regex: /\bBearer\s+[A-Za-z0-9._-]{16,}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { kind: 'card-number', label: 'Possible payment card number (Luhn-valid 13–19 digits)', regex: CARD_CANDIDATE_REGEX, validate: passesLuhn },
    { kind: 'password-inline', label: 'Possible inline password/secret assignment', regex: /\b(password|passwd|pwd|secret|api_key)\s*[:=]\s*\S{4,}/gi },
    { kind: 'email', label: 'Email address detected', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
    { kind: 'phone', label: 'Possible phone number detected', regex: /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g },
  ];

  const findings = [];
  for (const check of checks) {
    const rawMatches = value.match(check.regex);
    const matches = check.validate && rawMatches ? rawMatches.filter(check.validate) : rawMatches;
    if (matches?.length) {
      findings.push({
        kind: check.kind,
        severity: ['api-key', 'private-key', 'bearer-token', 'card-number', 'password-inline'].includes(check.kind) ? 'high' : 'info',
        label: check.label,
        count: matches.length,
      });
    }
  }
  return {
    safe: !findings.some(f => f.severity === 'high'),
    findings,
  };
}

export function analyzeReadability(text) {
  const clean = String(text || '').trim();
  if (!clean) {
    return { words: 0, sentences: 0, avgSentenceWords: 0, score: 0, readingMinutes: 0, tips: ['Add text to analyze readability.'] };
  }
  const words = clean.split(/\s+/).filter(Boolean);
  const sentences = Math.max(1, splitSentences(clean).length);
  const avgSentenceWords = Math.round((words.length / sentences) * 10) / 10;
  const lower = clean.toLowerCase();
  const fillerHits = FILLER_WORDS.filter(f => lower.includes(f));
  const tips = [];

  let score = 92;
  if (avgSentenceWords > 24) {
    score -= 18;
    tips.push(`Average sentence is ${avgSentenceWords} words — consider splitting long sentences for faster reading.`);
  }
  if (fillerHits.length > 0) {
    score -= Math.min(18, fillerHits.length * 5);
    tips.push(`Tighten filler phrasing (${fillerHits.slice(0, 3).join(', ')}) for clearer communication.`);
  }
  if (clean.length > 600 && !clean.includes('\n')) {
    score -= 10;
    tips.push('Break long walls of text into short paragraphs or bullet points.');
  }
  if (!tips.length) {
    tips.push('Clear, concise structure — ready to save or submit safely.');
  }

  return {
    words: words.length,
    sentences,
    avgSentenceWords,
    score: Math.max(25, Math.min(100, score)),
    readingMinutes: Math.max(1, Math.ceil(words.length / 200)),
    tips,
  };
}

export function analyzeDraft(text) {
  return {
    mode: 'local',
    suggestedTitle: suggestTitle(text),
    summary: summarizeDraft(text, 3),
    tags: suggestTags(text, 4),
    priority: classifyPriority(text),
    actionItems: extractActionItems(text, 6),
    leaks: scanSensitiveLeaks(text),
    readability: analyzeReadability(text),
  };
}

export function triageSubmissionFailure(item) {
  if (!item) return { headline: 'No record selected', cause: 'Choose a submission to triage.', steps: [] };
  const status = item.status;
  const err = String(item.lastError || '').toLowerCase();

  if (status === 'STATUS_UNKNOWN') {
    return {
      headline: 'Submission left device — confirmation timed out',
      cause: 'The server may already have processed and committed this request before the response dropped.',
      steps: [
        'Click "Verify status" first to query /api/relay/status using the same Idempotency-Key.',
        'If found on the server, Relay marks it DELIVERED automatically — zero duplicate created.',
        'Only click "Retry" after verification if the endpoint enforces Idempotency-Key uniqueness.',
      ],
    };
  }
  if (err.includes('409') || err.includes('conflict')) {
    return {
      headline: 'Idempotency key payload conflict (HTTP 409)',
      cause: 'This Idempotency-Key was previously used with a different JSON payload.',
      steps: [
        'Inspect the diff in Network Simulator to verify whether the edit was intentional.',
        'If intentional, submit as a brand-new logical operation (new key).',
        'If accidental double-submit, keep the original receipt and cancel this duplicate.',
      ],
    };
  }
  if (err.includes('401') || err.includes('403')) {
    return {
      headline: 'Authentication or permission required',
      cause: 'Relay deliberately refuses to auto-replay expired credentials or unauthorized requests.',
      steps: [
        'Re-authenticate in your application session.',
        'Confirm your draft/payload is intact, then trigger a manual retry.',
      ],
    };
  }
  if (err.includes('429') || err.includes('rate limit')) {
    return {
      headline: 'Server rate limit reached (HTTP 429)',
      cause: 'Too many requests arrived within the server window.',
      steps: [
        'Wait for the Retry-After cooldown window before flushing again.',
        'Enable Bad-Network Mode if sending over a flapping connection to reduce probe traffic.',
      ],
    };
  }
  if (err.includes('503') || err.includes('502') || err.includes('504') || err.includes('500')) {
    return {
      headline: 'Temporary server outage (5xx)',
      cause: 'Transient upstream error. Safe to retry with the same Idempotency-Key once healthy.',
      steps: [
        'Wait for the exponential backoff window or probe /api/relay/health.',
        item.safeToRetry
          ? 'Automatic retry is armed — leave Relay open or flush manually once green.'
          : 'Auto-retry is disabled for this destination; retry manually when the server recovers.',
      ],
    };
  }
  if (status === 'QUEUED' || status === 'RETRY_WAIT') {
    return {
      headline: 'Safely queued locally',
      cause: 'Waiting for connectivity recovery or the backoff window.',
      steps: [
        'Your payload is persisted in IndexedDB — refreshing the tab will not lose it.',
        'Use "Flush safe queue" once the status indicator turns green.',
      ],
    };
  }
  return {
    headline: `Status: ${status}`,
    cause: item.lastError || 'Review payload details and destination rules before retrying.',
    steps: [
      'Check network health using the top status pill.',
      'Download a receipt or copy the cURL replay command to test from your terminal.',
    ],
  };
}

export function answerLocalQuestion(question, context = {}) {
  const q = String(question || '').toLowerCase();
  const lines = [];

  if (q.includes('duplicate') || q.includes('idempoten') || q.includes('409')) {
    lines.push('Every logical submission receives a unique `Idempotency-Key` and canonical SHA-256 payload hash.');
    lines.push('• Same key + same payload → HTTP `200` with `idempotentReplay: true` (original receipt returned, no duplicate write).');
    lines.push('• Same key + different payload → HTTP `409 Conflict` (`IDEMPOTENCY_CONFLICT`).');
  } else if (q.includes('unknown') || q.includes('timeout')) {
    lines.push('When a request times out after leaving your device, Relay sets `STATUS_UNKNOWN` instead of blindly resending.');
    lines.push('Use **Verify status** in Queue or Recovery Center to query `GET /api/relay/status?key=<key>` safely.');
  } else if (q.includes('encrypt') || q.includes('vault') || q.includes('secret') || q.includes('privacy')) {
    lines.push('Drafts live locally in IndexedDB and are never sent to AI models or analytics by default.');
    lines.push('Use **Settings → Client-Side Encryption Vault** to encrypt sensitive text with AES-GCM-256 + PBKDF2 (120,000 iterations).');
    lines.push('Standard unencrypted drafts are **not** encrypted at rest — avoid storing passwords or OTPs.');
  } else if (q.includes('offline') || q.includes('bad network') || q.includes('queue')) {
    lines.push('Enable **Bad-Network Mode** in Overview or Settings to suppress optional animations, reduce probe cadence, and save drafts aggressively.');
    lines.push('Supported submissions (`safeToRetry: true`) queue in IndexedDB and flush by priority (`high` → `normal` → `low`) when connectivity returns.');
  } else if (q.includes('retry') || q.includes('backoff') || q.includes('429') || q.includes('503')) {
    lines.push('Relay retries only transient failures (`408`, `425`, `429`, `500`, `502`, `503`, `504`) using exponential backoff with equal jitter and respects `Retry-After`.');
    lines.push('Auth (`401`/`403`), validation (`400`/`422`), and conflict (`409`) errors always require manual review.');
  } else if (q.includes('cli') || q.includes('openapi') || q.includes('sdk')) {
    lines.push('Import `CellarRelay` from `./relay/relay-client.js` (full types in `relay-client.d.ts`), explore `docs/openapi.yaml`, or run `npm run cli -- key|hash|health|submit|status`.');
  } else {
    lines.push('I am **Relay Intelligence** (running locally offline with zero data upload). I can help with:');
    lines.push('• Draft summarization, auto-tags, action items & secret leak scanning');
    lines.push('• `STATUS_UNKNOWN`, `409` idempotency conflicts & retry backoff explanations');
    lines.push('• AES-GCM encryption vault, Bad-Network Mode, SDK, CLI & OpenAPI setup');
    if (context.queueCount !== undefined) {
      lines.push(`\nCurrent workspace snapshot: **${context.draftCount ?? 0}** draft(s), **${context.queueCount}** queue record(s), network **${context.networkStatus || 'unknown'}**.`);
    }
  }

  return {
    mode: 'local',
    reply: lines.join('\n'),
  };
}

/**
 * Local zero-upload secret redactor: replaces detected API keys, private key
 * blocks, Bearer/JWT tokens, payment card numbers, and inline passwords with
 * typed placeholders like [REDACTED:api-key].
 */
export function redactSensitiveText(text) {
  let out = String(text ?? '');
  let redactions = 0;
  const rules = [
    { kind: 'private-key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
    { kind: 'api-key', regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g },
    { kind: 'bearer-token', regex: /\bBearer\s+[A-Za-z0-9._-]{16,}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { kind: 'card-number', regex: CARD_CANDIDATE_REGEX, validate: passesLuhn },
    { kind: 'password-inline', regex: /\b((?:password|passwd|pwd|secret|api_key)\s*[:=]\s*)\S{4,}/gi, keepPrefix: true },
  ];
  for (const rule of rules) {
    out = out.replace(rule.regex, (...args) => {
      if (rule.validate && !rule.validate(args[0])) return args[0];
      redactions++;
      return rule.keepPrefix ? `${args[1]}[REDACTED:${rule.kind}]` : `[REDACTED:${rule.kind}]`;
    });
  }
  return { text: out, redactions };
}
