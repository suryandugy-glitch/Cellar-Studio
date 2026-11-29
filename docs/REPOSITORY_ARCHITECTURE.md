# Cellar Studio repository architecture

Updated 29 November 2026. Four substantial repositories, not one repository per product.

| Repository | Owns | Link |
| --- | --- | --- |
| Company HQ | Public company information, policies, governance, repository index | [Cellar-Studio](https://github.com/suryandugy-glitch/Cellar-Studio) |
| Frontend | Public HTML pages, theme system, browser UI, website build | [Cellar-Frontend](https://github.com/suryandugy-glitch/Cellar-Frontend) |
| Backend | Account API, authentication configuration, site assistant, API docs | [Cellar-Backend](https://github.com/suryandugy-glitch/Cellar-Backend) |
| Products | Java application, CSV rules, CLI, Windows packaging, tests, manuals, future product folders | [Cellar-Products](https://github.com/suryandugy-glitch/Cellar-Products) |

## Public entry points

- Company website: <https://cellar-csv.vercel.app/>
- Products: <https://cellar-csv.vercel.app/products.html>
- Cellar Guard: <https://cellar-csv.vercel.app/guard.html>
- Browser checker: <https://cellar-csv.vercel.app/guard-app.html>
- User manual: <https://cellar-csv.vercel.app/manual.html>
- Current v3.2.0 Windows/Java download page: <https://github.com/suryandugy-glitch/Cellar-Studio/releases/tag/guard-v3.2.0>

These are the **existing public URLs**, not new sites or deployments. The current website and binary downloads must remain accessible during migration.

## Migration state and ownership

The initial source copies are staged in the new repositories. This is **not a completed infrastructure cutover**. The original Cellar-Studio repo remains intact as production fallback and history. Both frontend and product repositories temporarily contain browser-checker assets; avoid independent edits to validation logic until one canonical source and a tested packaging sync are in place.

1. ✅ Create and verify all three new public repositories.
2. ✅ Import relevant existing source and documentation without deleting the original.
3. ✅ Confirm the frontend builds and passes static navigation/theme checks.
4. ✅ Confirm backend account tests and product Java checks pass.
5. ☐ Establish a reviewed same-origin route for backend endpoints, including account cookies and assistant index access; test real sign-in and assistant operations in preview.
6. ☐ Connect Vercel to the new frontend source and verify all pages, mobile interactions, cookies, downloads and API requests in a preview deployment.
7. ☐ Enable product packaging/release automation in Cellar-Products; produce and smoke-test Windows and Java artifacts before changing download links.
8. ☐ Complete the production cutover, monitor it, and only then remove redundant implementation files from the company headquarters repository in a separate reviewed change.

**Release history:** Existing `guard-v3.2.0` release assets remain attached to Cellar-Studio; source copies are not equivalent to migrated GitHub release artifacts or tags.

**Security:** Do not commit Supabase service-role keys, private credentials, customer CSV files or local environment files. Public API configuration placeholders are not credentials. Any auth-domain migration requires cookie and OAuth redirect verification.
