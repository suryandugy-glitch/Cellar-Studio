# Cellar Breakage Lab (experimental)

## The bottleneck

A validator answers **“does this export pass the rules we already wrote?”** It
does not reveal whether those rules cover a producer change that could silently
hurt a downstream importer. In practice, contracts may intentionally allow extra
columns or arbitrary order; sometimes those are overlooked assumptions.

Breakage Lab reverses the question: **“if the next export changes, will this
contract even notice?”** The lab mutates only CSV column names and ordering,
evaluates each candidate against declared `required`, `allowed`, and `order`
rules, and identifies the integrations that would receive a blocking or warning
signal. It also highlights mutations that these rules leave unobserved.

## Try it in a browser

1. Open `guard-app.html` from the Cellar Studio website.
2. Load a passing example, or enter import rules and check your own CSV.
3. In **Cellar Breakage Lab**, select **Simulate breakage**.
4. Review the signal summary, the required-column dependency hotspots, and each
   synthetic change. Download a header-only CSV probe to explore a case, or
   download the JSON forecast for review.

No external AI call, account, or server is used for the lab. The worker receives
the contract and **header names only**, not the CSV's data rows. The generated
probe CSV contains a single header line and no customer values.

## What it checks

| Mutation | Signal considered |
| --- | --- |
| Drop a required-heavy column | `required`, `allowed`, and `order` rules |
| Rename that column | `required`, `allowed`, and `order` rules |
| Add an extra column | `allowed` and `order` rules |
| Reorder the first two columns | `order` rules |
| Add trailing header whitespace | `required`, `allowed`, and `order` rules |
| Duplicate a header name | Strict CSV parser rejection |

The dependency hotspot list counts how many declared integrations require each
present field, including how many use blocking severity. It is **not** a graph
of runtime consumer calls or a prediction of incidents.

## How to interpret the results

- **Blocked:** at least one error-severity integration has a header rule that
  detects the change, or the CSV parser rejects the header entirely.
- **Warned:** one or more warning-severity integrations detect it, but no
  error-severity rule blocks it.
- **Unobserved:** no declared header rule detects it. That does **not** mean
  a consumer is safe; validate the assumption with the consumer owner.

The lab is a *header-only contract probe*. It does not fuzz values, row counts,
application-specific parsing, encoding, or real downstream software. A header
that passes these probes is not guaranteed to be accepted by every consumer.

## Implementation

- Pure deterministic probe builder: `deploy/pages/guard-breakage-lab.js`
- Browser web worker: `deploy/pages/guard-worker.js`
- UI: `deploy/pages/guard-app.html`, `.js`, `.css`
- Checks: `deploy/guard-engine.test.mjs` and the Vercel packaging check in
  `deploy/theme.test.mjs`

Run `npm run test:site` to check the forecast against the same browser contract
engine that processes CSV exports.
