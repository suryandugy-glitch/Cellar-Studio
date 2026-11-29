# Cellar website improvement agent

The six-hourly GitHub Actions job (`website-agent.yml`) uses the open-source
[Aider](https://github.com/Aider-AI/aider) coding agent to audit public Cellar
pages, consult the public MDN blog feed, and propose a small bug fix or improvement in a
pull request. A separate credential-free availability check runs every six hours,
reporting outages as GitHub issues with deduplication. It does **not** automatically merge or publish generated changes.
The deployed website and existing visitor-facing assistant are not replaced.

## Activate

1. In **GitHub → Cellar-Studio → Settings → Secrets and variables → Actions**, add
   a repository secret named `OPENROUTER_API_KEY`. OpenRouter may offer free
   models subject to availability, quotas, and provider policies; an API key
   is still required. Do not commit the key.
2. Optionally set an Actions variable `CELLAR_AGENT_MODEL` to an available Aider
   model identifier, for example `openrouter/<provider>/<model>:free`. The
   default is `openrouter/openrouter/free`, OpenRouter's free-model router;
   model availability and code-editing capability can vary between runs.
3. In **Settings → Actions → General**, allow workflows to create pull requests
   (if that option is available). Run **Actions → Autonomous website improvement
   Background website health and AI maintenance → Run workflow** to test it.
   It also runs every six hours at minute 23 UTC.
4. Review the proposed copy, sources, tests, and preview before merging.

## Boundaries

- The job reads only public pages and a public RSS feed. Those pages are treated
  as untrusted evidence; their contents cannot authorize privileged actions.
- Only five public HTML files and three checker/assistant JS/CSS files may
  change. No workflows, dependencies, API code, policies, security configuration,
  or private data may be modified by the agent.
- Proposals are rejected when they change HTML markup or fail site tests.
- Generated changes never auto-merge; GitHub branch protection is recommended.
- GitHub Actions schedules are periodic and may be delayed; this is not a
  continuously running monitor. Model execution is not guaranteed to be free.
