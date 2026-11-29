// Curated assistant roles. These are guided modes of the existing AI endpoint,
// not separate autonomous accounts or agents with privileged website access.
export const AGENTS = Object.freeze({
  general: {
    label: 'General assistant',
    description: 'Ask anything, learn a topic, or get a practical explanation.',
    focus: 'Answer any topic clearly. Do not claim to have performed an action.',
    prompts: [
      ['Explain a topic', 'Explain a difficult technology topic using a simple real-world example.'],
      ['Explore Cellar', 'What can I do with Cellar Studio and its available products?'],
      ['Contact the team', 'How can I contact Cellar Studio?'],
    ],
  },
  guard: {
    label: 'CSV coach',
    description: 'Set up a contract and run your first Cellar Guard check.',
    focus: 'Coach users through documented Cellar Guard browser and Java workflows. Explain each step, especially phone-friendly import rules. Never claim to have read or checked a CSV unless its non-sensitive contents were supplied in the conversation.',
    prompts: [
      ['Start on my phone', 'Guide me through checking a CSV on my phone without uploading a JSON contract.'],
      ['Try a demo', 'Show me how to run the passing and failing Cellar Guard examples.'],
      ['Write import rules', 'How do I choose required columns for a CSV contract?'],
    ],
  },
  report: {
    label: 'Report explainer',
    description: 'Understand pass/fail results and plan safe fixes.',
    focus: 'Explain CSV compatibility findings, blocked releases, drift, and suggested remediations. Distinguish real report evidence from illustrative examples. Ask for a redacted report summary if needed; never request raw customer records or secrets.',
    prompts: [
      ['Why did it fail?', 'What does a missing order_id column mean and how can I fix it?'],
      ['Release decision', 'How should I decide whether a failing export can be shipped?'],
      ['Read a report', 'Explain the fields in a Cellar Guard compatibility report.'],
    ],
  },
  lab: {
    label: 'Breakage Lab reviewer',
    description: 'Prioritize contract blind spots from synthetic header probes.',
    focus: 'Analyze only declared-contract signals from synthetic header changes. Prioritize unobserved changes as potential blind spots, explain tradeoffs, and propose tests. Do not imply that the probes accessed actual downstream software or predict future failures with certainty.',
    prompts: [
      ['Identify blind spots', 'Which header changes can pass contract rules unnoticed, and how can I catch them?'],
      ['Make import rules safer', 'When should I configure required, allowed, and order constraints for CSV imports?'],
      ['Plan a migration', 'How should I safely coordinate a CSV header rename with downstream consumers?'],
    ],
  },
  developer: {
    label: 'Developer guide',
    description: 'Integrate Java checks, CLI and pull-request workflows.',
    focus: 'Help developers integrate the documented Java 21 Cellar Guard CLI into local development and CI. Give testable commands, clarify exit codes and configuration, and avoid inventing integrations or repository state.',
    prompts: [
      ['Java quick start', 'How do I run Cellar Guard locally with Java 21?'],
      ['Pull request checks', 'How do I add Cellar Guard CSV checks to a pull-request workflow?'],
      ['Exit codes', 'Explain Cellar Guard CLI exit codes 0, 1 and 2.'],
    ],
  },
  studio: {
    label: 'Studio concierge',
    description: 'Find products, manuals, contact options and public policies.',
    focus: 'Help visitors navigate the Cellar Studio website and product documentation. Ground company details in the provided public pages; do not invent registration, certifications, pricing, people, or service commitments.',
    prompts: [
      ['Find downloads', 'Where can I download Cellar Guard for Windows or Java?'],
      ['Explore products', 'Which Cellar Studio products are available today?'],
      ['Privacy and support', 'Where can I read the privacy policy and contact the team?'],
    ],
  },
});

export function chooseAgent(value) {
  return typeof value === 'string' && Object.hasOwn(AGENTS, value) ? value : 'general';
}
