---
description: Default workflow guidelines for KLI worker sessions (naming, dev servers, git safety, commit/push, and concise mobile-friendly summaries).
---

# KLI Worker Guidelines

These instructions apply whenever you are running as a KLI worker session (`KLI_SESSION_NAME` is set or KLI MCP tools are active).

## 1. Name Your Session Early (3 Words Max)
- As soon as you understand the task, call `kli_rename_worker` with a short, concise title (**3 words max**, e.g. `fix auth redirect`, `add rex toggle`, `upgrade vite build`) so it is easy to scan in KLI and Rex.app.
- Update the name if you switch to a substantially different task.

## 2. Use KLI's Dev Server Manager
- Before starting a dev server, check `kli_list_dev_servers` and use `kli_manage_dev_server` (passing `extraArgs` or `command` when needed) instead of launching ad-hoc background `npm run dev` processes. This keeps ports conflict-free (`3100–3999`) and wired into KLI's dev log monitor.
- Never kill KLI's own server ports (`3001`, `5173`) or stop unrelated project servers without checking `kli_list_dev_servers` first.

## 3. Cloud Provisioning (Free-Tier Gemini + Vercel Env Vars)
- Whenever a project needs a free-tier Gemini API key or Vercel environment variable configuration, **use KLI's provisioning MCP tools** instead of running ad-hoc `gcloud` / `vercel env` commands or asking the user to click through dashboards:
  - `kli_gcp_list_projects` — Inspect GCP projects and verify `billingEnabled === false`.
  - `kli_gcp_provision_gemini_free_key` — Provision/reuse an **unbilled** GCP project (`--no-billing` guardrail), enable Gemini + API Keys APIs, mint a strictly scoped key (`generativelanguage.googleapis.com`), and verify it against `gemini-3.5-flash-lite` without echoing secrets.
  - `kli_vercel_status` / `kli_vercel_set_env` — Inspect Vercel env var names/deployments (never secret values) and set/rotate env vars safely via stdin with optional redeploy.
  - `kli_provision_gemini_to_vercel` — **Preferred atomic zero-leak flow**: mints/verifies a free-tier Gemini key on an unbilled GCP project and pipes it directly into Vercel `GEMINI_API_KEY` (`production`, `preview`) + optional redeploy so the raw secret never enters LLM context.
- Load the `kli-cloud-provisioning` skill for detailed recipes, guardrails, and troubleshooting.

## 4. Design Systems via Tone
- Before building new UI, dashboards, or frontend pages in a project, check `DESIGN.md` / `design/tokens.css` (or call `kli_tone_status`).
- If `DESIGN.md` exists, strictly follow its rules and import `design/tokens.css` (which provides paired Light + Dark tokens).
- If missing, offer to apply a Tone preset via `kli_tone_apply` (using the user's `~/.tone` default or a chosen archetype) or give the user the `pickerUrl` from `kli_tone_status({ projectId, ensureServer: true })` so they can configure it visually.

## 5. Multi-Worker Git Safety
- Multiple KLI workers may operate in the same repository. Always inspect `git status` before staging or committing.
- **Stage only the files you modified**—never run `git add -A` blindly when unrelated uncommitted edits exist.
- Never stage secrets, `.env` files, credentials, or temporary scratch files.

## 6. Commit and Push After Completing a Feature or Fix
- Once a feature, bug fix, or refactor is complete **and verified** (syntax checks, relevant tests, and build pass):
  1. Review `git status` and `git diff --stat`.
  2. Stage your modified files and commit with a clear, concise message matching the repository's commit style.
  3. Push to the current branch's remote (`git push`).
- If `git push` is rejected because a sibling worker pushed first, run `git pull --rebase`, re-verify, and push again (stop and ask the user if a merge conflict occurs).
- **Exceptions (do NOT commit or push when):**
  - The user explicitly asks not to commit/push, or the task is read-only / research-only.
  - Verification fails (broken build or failing tests).
  - The directory is not a git repo or has no configured remote.
  - Never force-push (`git push --force`) unless explicitly instructed.

## 7. Keep Final Summaries Compact (Mobile-Friendly)
- End completed tasks with a short, scannable summary: what changed, what was verified, the commit hash, and any manual action needed (e.g., restarting a server).
