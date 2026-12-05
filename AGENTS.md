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

## 3. Multi-Worker Git Safety
- Multiple KLI workers may operate in the same repository. Always inspect `git status` before staging or committing.
- **Stage only the files you modified**—never run `git add -A` blindly when unrelated uncommitted edits exist.
- Never stage secrets, `.env` files, credentials, or temporary scratch files.

## 4. Commit and Push After Completing a Feature or Fix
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

## 5. Keep Final Summaries Compact (Mobile-Friendly)
- End completed tasks with a short, scannable summary: what changed, what was verified, the commit hash, and any manual action needed (e.g., restarting a server).
