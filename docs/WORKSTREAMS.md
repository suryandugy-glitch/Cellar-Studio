# Cellar Studio — Engineering Workstreams

This document defines how work is divided while keeping one canonical source repository.

## Repository rule

**Canonical repository:** https://github.com/suryandugy-glitch/Cellar-Studio

Cellar-Frontend, Cellar-Backend and Cellar-Products were retired. Do not recreate them as parallel codebases. All active code, tests, documentation and releases are maintained in Cellar-Studio.

## Workstream ownership

| Person | Workstream | Responsibilities |
| --- | --- | --- |
| Suryandu Ganguly | Studio direction & technical architecture | Roadmap, architecture, cross-workstream integration, release decisions and final technical review |
| Gunjan Roy | Backend & validation engine | Java engine, CLI, API, contracts, server logic and backend tests |
| Disha Chakraborty | Product strategy & quality | Requirements, acceptance criteria, user validation, release readiness and coordination |
| Debangana Debnath | Operations & documentation | Documentation, issue triage, contributor coordination, release checklists and operations |

Additional contributors can be assigned to frontend, accessibility, QA, fixtures, design and developer experience on an issue-by-issue basis. These assignments describe working responsibility, not GitHub access permissions or legal titles.

## Code ownership map

| Area | Paths | Lead |
| --- | --- | --- |
| Website and Studio UI | `deploy/pages/`, `deploy/build-vercel.mjs` | Studio direction; frontend contributors |
| Java engine and backend | `src/main/java/`, `Build.java`, `server/`, `api/` | Gunjan |
| Contracts and sample data | `cellar.json`, `examples/`, `docs/CONTRACTS.md` | Gunjan; product review by Disha |
| Automated quality | `src/test/`, `deploy/*.test.mjs`, `.github/workflows/` | Relevant workstream owner |
| Documentation and operations | `docs/`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md` | Debangana |
| Architecture and releases | Repository-wide; `release/`, `scripts/` | Suryandu with relevant owner |

## How work moves

1. Open an issue with problem, expected outcome, acceptance criteria and affected area.
2. Assign one directly responsible owner and reviewers.
3. Create a focused branch using `feat/`, `fix/` or `docs/`.
4. Keep each pull request focused; include screenshots or sample output when useful.
5. Run `java Build.java test` for Java changes.
6. Run `npm run test:site` for website changes.
7. Add synthetic passing and failing fixtures for contract/release changes.
8. Update README or the relevant manual when user-facing behavior changes.
9. Obtain review from the workstream owner. Technical architecture, security and release-gate changes also need Studio technical review.

## Repository split criteria

A new repository is justified only when a component has an independent release lifecycle, stable API boundary, separate deployment or access requirements, and a named maintainer. Until then, one repository avoids duplicated issues, stale documentation and mismatched releases.

## Security rules

- Never commit API keys, OAuth secrets or production environment files.
- Use synthetic CSVs in tests and screenshots.
- Do not store customer CSV cell values in logs, reports or issue attachments.
- Treat headers, contracts and metadata as potentially sensitive.
