# Cellar Studio Java backend migration

## Deployment decision

Keep Vercel's existing static build, JavaScript browser code, Supabase account API, and site-assistant API unchanged. Java owns the CSV checking engine and optional standalone stateless HTTP service. No production switch to Vercel Services, container runtime, or a new database is authorized by this migration. The Services JSON below is a preview-only proposal, not active configuration.

## Current safe boundary

The site remains HTML/CSS/JavaScript on Vercel. Its public authentication and assistant routes remain on the existing API handlers. The Cellar Guard Java engine, CLI, and local stateful workspace remain unchanged.

The new `io.cellar.web.JavaCheckApi` is a **stateless Java 21 HTTP service** for `GET /api/java/health` and `POST /api/java/check`. The latter accepts `{"contract":"<JSON string>","csv":"<CSV string>","advisory":false}` and returns the Java checker result. Request sizes are bounded; customer CSV data is neither stored nor logged. The Java service is **not yet part of the production deployment**.

## Deployment preparation

1. Build locally with `java Build.java test` and `java Build.java package`.
2. Build a container using `docker build -f Dockerfile.java-api -t cellar-java-api .`. The server listens on `$PORT` (default 8080).
3. On a separate Vercel preview project/branch, review `deploy/vercel.java-services.json` as a proposed Services configuration. It uses a container service alongside the existing static/frontend service. Vercel Services and container Functions are beta; verify same-root service behavior and compatibility with current API routes before replacing the production `vercel.json`.
4. Test `GET /api/java/health` and compare `POST /api/java/check` against browser and CLI reports using identical contract/CSV fixtures. Test malformed contracts, large bodies, mobile latency, and concurrency. Keep browser-only checking until parity is proven.
5. After passing preview and security checks, explicitly enable the Java verification path for the browser UI, with graceful local-worker fallback. Do not send uploaded customer CSVs to a server unexpectedly: update privacy disclosures and obtain clear UI consent before enabling remote processing.
6. Preserve the existing `/api/account` and `/api/site-assistant` paths until a fully tested Java implementation reproduces Supabase OAuth/PKCE, CSRF and cookie policies, authorization, and assistant behavior.

## Stateful workspace limitation

Do **not** deploy the existing `io.cellar.web.WebServer` with its encrypted vault, audit log, workspace lock, and inbox watcher on a scale-to-zero Vercel Function. Its local filesystem is not a durable shared volume. Persistent workspace migration requires an explicitly selected data store, key-management design, access model, and verified backup/restore. Avoid adding secrets or keys to the frontend bundle.

## Rollback

The current root `vercel.json` remains authoritative. Leave it unchanged until the staged Java API is verified on a non-production URL. Rolling back a preview consists of removing its service route; the public UI continues to use its existing JavaScript checker and API functions.
