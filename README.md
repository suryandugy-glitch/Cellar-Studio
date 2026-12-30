<p align="center"><img src="assets/logo.svg" alt="Cellar Studio" width="100"></p>

<h1 align="center">Cellar Studio</h1>

<p align="center"><strong>We build what comes next.</strong></p>
<p align="center">An independent software studio building useful developer tools. Our first product is Cellar Guard; more are coming soon.</p>

## Source repository

All Cellar Studio website pages, backend code, products, documentation, tests and release assets are maintained together in this [Cellar-Studio repository](https://github.com/suryandugy-glitch/Cellar-Studio).

<p align="center">
  <a href="https://cellar-csv.vercel.app/">Cellar Studio (Home)</a> ·
  <a href="https://cellar-csv.vercel.app/products.html">Products</a> ·
  <a href="https://cellar-csv.vercel.app/about.html">About</a> ·
  <a href="https://cellar-csv.vercel.app/contribute.html">Contribute</a> ·
  <a href="https://cellar-csv.vercel.app/guard.html">Cellar Guard</a> ·
  <a href="https://cellar-csv.vercel.app/guard-app.html">Browser checker</a> ·
  <a href="https://github.com/suryandugy-glitch/Cellar-Studio/releases/tag/guard-v3.2.0">Download Guard</a> ·
  <a href="https://cellar-csv.vercel.app/manual.html">Online manual</a> ·
  <a href="docs/CELLAR_GUARD_MANUAL.md">Technical manual</a> ·
  <a href="https://cellar-csv.vercel.app/walkthrough.html">Example reports</a>
</p>

## Cellar Studio

[Cellar Studio](https://cellar-csv.vercel.app/studio.html) is the public studio homepage. Products, team information, documentation and policy pages live beneath that identity. The studio works on practical software problems with careful engineering and reproducible evidence.

**Site appearance:** Select the compact sun/moon icon in the bottom-right corner of any page to open the **Appearance** dropdown and choose **System**, **Light**, **Dark**, or a saved **Custom** theme. [Theme Studio](https://cellar-csv.vercel.app/themes.html) includes **12 curated presets** in Minimalist, Brutalist and Studio styles, plus **30 mix-and-match palette swatches** and manual HEX input. Users can create up to 12 named themes, adjust eight colors, choose a visual style (flat minimalist surfaces or bold brutalist borders and shadows), select larger text/rounded corners/reduced motion, preview, and import/export theme JSON. Saving applies the choice to Studio, Guard, the browser checker, manuals, Products, About and policy pages. Preferences stay in that browser, not on an account or server. System follows the device's light/dark setting.

## Cellar Studio accounts

The public homepage is [Cellar Studio](https://cellar-csv.vercel.app/). [Sign in](https://cellar-csv.vercel.app/signin.html) is a separate, clearly branded account page and is never required for browsing. It uses an email-first flow (email → password), registration and email verification, Google OAuth, and an optional **Keep me signed in** setting. Microsoft sign-in is not offered. Supabase Auth securely stores user accounts and password hashes, while server-managed cookies remember valid sessions. See the [Supabase and Vercel setup guide](docs/ACCOUNTS.md).

## Products

| Product | Status | Details |
| --- | --- | --- |
| **Cellar Guard** | Working Java 21+ pilot | [Product page](https://cellar-csv.vercel.app/guard.html) and [manual](docs/CELLAR_GUARD_MANUAL.md) |
| **Cellar Relay** | Free / Beta (Web + SDK) | [Overview](https://cellar-csv.vercel.app/relay.html), [app](https://cellar-csv.vercel.app/relay-app.html), and [separate repo](https://github.com/suryandugy-glitch/Cellar-Relay) |
| **More products** | Coming soon | No additional names, releases or download dates have been announced |

### Cellar Guard

**Catch CSV export changes that would break a customer’s import, before you ship. Runs on every pull request.**

Cellar Guard is the only implemented product in this repository. It checks proposed CSV exports against consumer-defined contracts. For example, renaming `order_id` to `id` can break an import even when the new file looks valid in a spreadsheet.

```text
Consumer expects: order_id, sku, total_cents, currency
New export sends: id, sku, total_cents, currency

Cellar Guard: Required column "order_id" is missing.
Release gate: BLOCK (exit 1)
```

Use the browser checker for one-off checks on mobile or desktop. The Java 21+ app provides a local workspace, CLI and pull-request checks.

### Use Cellar Guard on mobile or desktop

1. Open the [CSV checker](https://cellar-csv.vercel.app/guard-app.html) on your phone or computer.
2. Try **Load breaking example**. The report identifies the missing `order_id` column. Try the passing example next.
3. Under **Import rules**, enter one required column per line, choose the delimiter, and tap **Use these rules**. Then select a CSV or paste its text. Open **Import or edit JSON** if you already have a contract or need advanced rules.
4. File selection validates the JSON immediately and runs the check when both inputs are ready. After pasting or editing text, select **Check export**. Use **Download report** to save the findings.

Use **Remember these rules on this device** to reuse required columns and the delimiter. Select **Get help** in the checker for quick answers or to contact Cellar Guard support.

Use **Validate contract** to check edited JSON without a CSV. To start from a known-good file, open **Create a starter contract from a known-good CSV** and download its header rules.

Select **Review import rules** to run the browser-only Contract Doctor. It reports potential blind spots (such as unrestricted extra columns or missing order constraints), missing owners, and nonblocking integration settings. It does not claim that an actual downstream importer will fail. After a check, **Report Copilot** can explain finding codes, and **Breakage Lab** can simulate synthetic header changes without CSV row values.

The browser reads UTF-8 CSV files up to 8 MiB and contracts up to 1 MiB. Your CSV and contract stay on your device. Use the Java workspace for revisions, history and side-by-side header comparisons, and the CLI for release gates.

### Ask the website assistant

Open [Ask Cellar](https://cellar-csv.vercel.app/studio.html?ask=1) on your phone or computer. Ask a general question, choose **Show me a CSV demo** for a worked Cellar Guard example, or ask about the page you’re on. The assistant can follow recent turns and links to relevant public pages when it uses them. Select **Expand** for a larger chat and **New chat** to clear the conversation on the page. When the model is unavailable, the site guide provides public help. The checker keeps CSVs and contracts on the device.

### Download and run

**Windows x64:** Double-click [Cellar-Guard-Windows-x64.exe](https://github.com/suryandugy-glitch/Cellar-Studio/releases/download/guard-v3.2.0/Cellar-Guard-Windows-x64.exe). The desktop app includes Java and opens without a browser. Click **Run breaking demo** and then **Apply demo fix & recheck**, or click **User manual**. Choose a CSV and create rules from scratch, load headers from a known-good export, or import JSON. Checks start when both inputs are ready. Use the results menu to see issues or inspect headers, then copy or save the full report.

**Java ZIP and CLI:** Download **Cellar-Guard-3.2.0.zip** from the [Cellar Guard release](https://github.com/suryandugy-glitch/Cellar-Studio/releases/tag/guard-v3.2.0) and extract it. With Java 21 or newer installed, open the browser workspace using `start-guard.bat` on Windows or `sh start-guard.sh` on macOS/Linux. See `START_HERE.md` in the ZIP for the sample CSVs, contract and command-line walkthrough.

### What it checks

- Required headers, column order, and optionally the shape of every CSV row.
- Empty values, types, allowed values, numeric ranges and row counts.
- Uniqueness of individual columns or column combinations.
- One export against multiple consumer integrations and their owners.
- Release decisions with text, Markdown or JSON results, plus optional local history.
- Exports generated by your app on a pull request, when connected to the provided CI workflow.

## Build from source (developers, Java 21+)

```sh
git clone https://github.com/suryandugy-glitch/Cellar-Studio.git
cd Cellar-Studio
java Build.java test
java Build.java package
java -jar dist/cellar.jar validate --config cellar.json
java -jar dist/cellar.jar check --config cellar.json --csv examples/sales.csv
```

The final command checks a **synthetic passing example**. Now try a breaking export:

```sh
java -jar dist/cellar.jar check --config cellar.json --csv examples/breaking-header.csv
```

Exit `1` blocks the release. Exit `0` allows it. Invalid input or a runtime error returns `2` and should also fail CI. See the [full manual](docs/CELLAR_GUARD_MANUAL.md#3-check-an-export) for report formats and the contract schema.

**How do I fix a failure?** If a report says `MISSING_COLUMN order_id`, check the CSV header and restore `order_id` in the application's export code. During an intentional rename, you can emit both `order_id` and `id` until the consumer updates. Don't change the contract merely to suppress a real compatibility problem. The [beginner guide](docs/GUARD_START_HERE.md#step-4--fix-the-breaking-export-yourself) walks through this with a safe CSV copy.

### Check duplicates across multiple columns

An order can contain several items. If the customer expects each order and item pair to appear once, save this contract as `order-lines.json`.

```json
{
  "version": 2,
  "validateRows": true,
  "integrations": [
    {
      "id": "order-lines-import",
      "required": ["order_id", "item_id"],
      "uniqueKeys": [["order_id", "item_id"]]
    }
  ]
}
```

Save this as `order-lines.csv`.

```csv
order_id,item_id
O-100,ITEM-1
O-100,ITEM-2
O-100,ITEM-1
```

```sh
java -jar dist/cellar.jar check --config order-lines.json --csv order-lines.csv
```

The last record causes `DUPLICATE_KEY` and exit `1`. The first two records pass because their item IDs differ. A blank part of the key causes `EMPTY_KEY`. From the release ZIP, substitute `cellar-guard.jar` for `dist/cellar.jar`.

Set `"validateRows": true` on a header-only contract to catch malformed quoting and records with the wrong number of fields. Contracts that already declare key, value, or row-count rules parse every row automatically. See the [contract reference](docs/CONTRACTS.md).

### Compare two exports in a pull request

```sh
java -jar dist/cellar.jar diff --config cellar.json \
  --baseline examples/sales.csv --csv examples/breaking-header.csv \
  --format markdown --summary
```

The report lists added and removed columns, newly affected integrations, and possible renames based on header names. `--summary` writes it to the GitHub Actions job summary. The local **Compare exports** screen shows the same rename suggestions. Run `check` separately for the release decision.

## Run on every pull request

The [Cellar Guard GitHub Actions workflow](.github/workflows/guard-pr.yml) triggers on every pull request targeting `main`, compiles and tests the checker, validates the contract, and runs a CSV check.

**Important setup:** It initially checks `examples/sales.csv` so the example runs safely in this repository. Replace that sample with a CSV **freshly generated from the PR's application code** to detect real customer-breaking changes. Then require the `Cellar Guard / csv-compatibility` check in your GitHub branch protection or ruleset.

Example command inside a CI step:

```sh
java -jar dist/cellar.jar check \
  --config cellar.json \
  --csv build/exports/customer-orders.csv \
  --format markdown --summary
```

Read [the PR integration walkthrough](docs/CELLAR_GUARD_MANUAL.md#5-run-on-every-pull-request) before turning it into a required merge gate. **A static sample alone cannot catch regressions in an application's new export code.**

## Local workspace

```sh
sh run.sh          # macOS / Linux
# run.bat          # Windows (run separately)
```

Open the URL printed by the Java process, normally `http://127.0.0.1:8080`. The workspace supports contract editing, checks and local reporting. No AI key is required. See [web security](docs/WEB_SECURITY.md) before hosting it for other users.

## About the team

| Team member | Role |
| --- | --- |
| **Suryandu Ganguly** | Founder & CTO |
| **Gunjan Roy** | Backend |
| **Disha Chakraborty** | CEO |
| **Debangana Debnath** | Operation Coordinator |

Additional contributors support engineering, design, testing, documentation and operations behind the scenes. The [About page](https://cellar-csv.vercel.app/about.html#people) introduces the team. These labels describe project roles, not independently verified legal appointments.

## Repository layout

| Location | Purpose |
| --- | --- |
| `src/main/java/io/cellar/` | Java CSV validator, CLI and local web server |
| `src/main/java/io/cellar/web/JavaCheckApi.java` | Optional stateless Java validation, check and diff endpoints (not connected to production Vercel) |
| `src/test/` | Java and browser tests |
| `cellar.json` and `examples/` | Synthetic consumer contracts and sample CSVs |
| `.github/workflows/guard-pr.yml` | Pull-request CSV compatibility gate |
| `docs/CELLAR_GUARD_MANUAL.md` | Installation, contracts, CI, troubleshooting and safety manual |
| `deploy/pages/` | Studio homepage, Guard presentation, manual and company/legal pages |
| `deploy/build-vercel.mjs` | Static Vercel site builder |

The primary website remains **[Cellar Studio](https://cellar-csv.vercel.app/)**. Its [Products page](https://cellar-csv.vercel.app/products.html) lists the implemented **[Cellar Guard](https://cellar-csv.vercel.app/guard.html)** and a coming-soon placeholder. Retired product catalogue pages and unrelated implementations remain absent from the current source tree; Git history retains previous revisions.

## Development and limitations

- Run `java Build.java test` for Java changes and `node deploy/build-vercel.mjs && node --test deploy/theme.test.mjs` for website changes.
- Reports avoid storing CSV cell values; treat customer data, headers, and contract metadata as sensitive nonetheless.
- Validation proves only that the **declared rules** passed, not that every downstream behavior is correct.
- The public checker validates files in a browser worker. The Java workspace and CLI handle saved history and CI runs.
- No commercial service, security certification, or production SLA is claimed.

Contributions are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md), [security guidance](SECURITY.md) and [the docs index](docs/README.md). The code is provided under the [MIT license](LICENSE).

New contributors can begin at the [public Contribute page](https://cellar-csv.vercel.app/contribute.html), which explains engineering, testing, design, documentation and feedback contributions and the pull-request workflow.


## Studio capabilities and product roadmap

Cellar Studio is the company workspace and public home for its engineering work. It is not a collection of unrelated demo products. **Cellar Guard is the only currently implemented product.** The capabilities below distinguish shipped functionality from planned work so users and contributors can see what is real today.

### Studio platform capabilities

| Capability | What it does | Availability |
| --- | --- | --- |
| Studio HQ | Introduces the studio, its team, engineering approach and product | Available |
| Product directory | Presents Cellar Guard and clearly labels future work | Available |
| Documentation centre | Connects the online manual, technical references, walkthroughs and release notes | Available |
| Theme Studio | Curated themes, custom palettes, saved local preferences and import/export | Available |
| Ask Cellar | Context-aware site help with public-page guidance and demo prompts | Available; model availability depends on configuration |
| Account experience | Email sign-in, registration, verification and Google OAuth | Configuration-dependent; see [account setup](docs/ACCOUNTS.md) |
| Contribution path | Explains how to contribute code, tests, design, docs and feedback | Available |

### Cellar Guard capability catalogue

| Capability | Definition | Where to use it |
| --- | --- | --- |
| Contract validation | Checks a CSV against consumer-declared required headers and rules | Browser checker, Java CLI and workspace |
| Structural checks | Detects missing/extra headers, ordering changes and malformed row shapes when enabled | Browser checker and Java engine |
| Value validation | Checks empty values, types, allowed values and numeric ranges | Contract-driven checks |
| Uniqueness checks | Enforces unique columns and compound keys | Contract-driven checks |
| Multi-consumer validation | Evaluates one export against multiple integration contracts and owners | Contract and Java workspace |
| Change comparison | Compares baseline and candidate headers, highlights additions/removals and possible renames | Java CLI and workspace |
| Release verdicts | Returns pass, block or invalid/error outcomes with stable exit codes | CLI and CI |
| Explainable reports | Produces readable text, Markdown or JSON findings with rule identifiers | CLI and reports |
| Browser-only checking | Validates local files or pasted CSV text without uploading the CSV to the Studio backend | Browser checker |
| Contract Doctor | Reviews contracts for potential blind spots and ownership gaps; advisory, not proof of importer failure | Browser checker |
| Report Copilot | Explains finding codes in plain language | Browser checker |
| Breakage Lab | Simulates synthetic header changes to demonstrate compatibility failures | Browser checker |
| Pull-request workflow | Runs checks in GitHub Actions; projects must replace the sample CSV with an export generated by their own PR code | GitHub Actions |
| Local history and revisions | Keeps workspace-side review history and contract revisions where configured | Local Java workspace |
| Desktop distribution | Provides a Windows x64 desktop package and Java ZIP/CLI release | GitHub Releases |

### Planned improvements

These are roadmap items, not claims of shipped functionality:

1. **Consumer impact graph** — show which downstream integrations depend on each changed column, including owner and severity.
2. **Contract drift timeline** — compare contract revisions and export fingerprints over time without retaining CSV cell values.
3. **Safe migration planner** — propose staged compatibility steps such as dual-writing old and new headers, with explicit human approval.
4. **Schema fingerprinting** — detect structural changes using deterministic header/type signatures and compare them across builds.
5. **CI annotations** — publish actionable line-level or job-summary annotations and stable machine-readable outputs.
6. **Policy profiles** — reusable strict, balanced and migration modes for different consumer risk levels.
7. **Fixture generator** — create synthetic passing and failing CSV fixtures from a contract for reproducible tests.
8. **Evidence bundle** — package the contract version, checker version, input fingerprint, findings and verdict for audit/reproduction, excluding row values.
9. **Plugin-ready integration boundary** — define a stable interface for future CI providers without coupling the core validator to a single platform.
10. **Accessibility and mobile polish** — keyboard-first workflows, clearer screen-reader announcements, responsive contract editing and downloadable reports.

Roadmap items should move to “Available” only after implementation, tests and documentation are merged.

## Engineering workstreams and repository ownership

Cellar Studio currently uses **one source-of-truth repository**. The previous separate Frontend, Backend and Products repositories were retired; do not create replacement repositories for the same code.

| Workstream | Primary responsibility | Scope |
| --- | --- | --- |
| Studio product direction & architecture | Suryandu Ganguly | Product priorities, architecture, release decisions, integration boundaries and final review |
| Backend & validation engine | Gunjan Roy | Java engine, CLI, API, contract processing, security-sensitive server logic and backend tests |
| Product strategy & quality | Disha Chakraborty | User requirements, acceptance criteria, product validation, release readiness and external coordination |
| Operations & documentation | Debangana Debnath | Documentation quality, contributor coordination, issue triage, release checklists and operational follow-through |
| Cross-functional contributors | Assigned per issue | UI implementation, accessibility, test fixtures, design, developer experience and bug fixes |

These are working assignments for project coordination, not a statement of GitHub permissions. Repository access must be granted separately by an administrator.

### Repository map by workstream

- **Studio frontend:** `deploy/pages/`, `deploy/build-vercel.mjs`, theme and site tests.
- **Java core/backend:** `src/main/java/`, `Build.java`, `server/`, `api/`.
- **Product contracts and examples:** `cellar.json`, `examples/`, `docs/CONTRACTS.md`.
- **Quality engineering:** `src/test/`, `deploy/*.test.mjs`, `.github/workflows/`.
- **Documentation and operations:** `docs/`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`.
- **Release engineering:** `release/`, `scripts/`, `.github/workflows/guard-release.yml`.

### Branch and pull-request workflow

1. Create a focused branch: `feat/<area>-<short-name>`, `fix/<area>-<short-name>`, or `docs/<short-name>`.
2. Keep pull requests limited to one workstream where practical.
3. Include problem statement, implementation summary, screenshots or sample output where relevant, tests run, risks and documentation changes.
4. Backend changes must run `java Build.java test`.
5. Website changes must run `npm run test:site`.
6. Contract or release changes must include passing and failing synthetic fixtures.
7. Require review from the relevant workstream owner before merging. Architecture, security boundaries and release-gate changes require Studio technical review.
8. Never commit API keys, OAuth secrets, production customer CSVs or private environment files.

### Current repository and deployment

- Main website: [Cellar Studio](https://cellar-csv.vercel.app/)
- Studio workspace: [Studio page](https://cellar-csv.vercel.app/studio.html)
- Primary product: [Cellar Guard](https://cellar-csv.vercel.app/guard.html)
- Source of truth: [Cellar-Studio on GitHub](https://github.com/suryandugy-glitch/Cellar-Studio)
- Releases: [GitHub Releases](https://github.com/suryandugy-glitch/Cellar-Studio/releases)

All active product code, website code, backend, tests, documentation and release assets remain in this repository. Split repositories only when a component has a stable independent release lifecycle, clear API boundary, separate deployment need and an explicitly assigned maintainer.
