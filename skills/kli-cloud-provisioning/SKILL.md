---
name: kli-cloud-provisioning
description: >-
  Safely provision free-tier Gemini API keys on strictly unbilled GCP projects
  and configure/rotate Vercel environment variables and redeployments using KLI's
  MCP tools without dashboard clicks or secret leaks.
---

# KLI Cloud Provisioning (GCP Free-Tier Gemini + Vercel)

Use KLI's built-in MCP provisioning tools whenever a project needs a free-tier
Gemini API key or Vercel environment variable setup/rotation. These tools use
the local authenticated `gcloud` and `vercel` CLIs, enforce strict billing and
scope guardrails, and ensure raw API keys never enter LLM context, stdout,
argv, or logs.

## Security & Cost Guardrails

1. **Strict `--no-billing` Guardrail**: `kli_gcp_provision_gemini_free_key` and
   `kli_provision_gemini_to_vercel` assert `billingEnabled === false` (and empty
   `billingAccountName`) via `gcloud billing projects describe`. They **hard
   refuse** to mint a "free" key on any billed or indeterminate GCP project.
2. **Strict API Scope**: Minted keys are restricted exclusively to
   `generativelanguage.googleapis.com` (`--api-target=service=generativelanguage.googleapis.com`).
3. **Zero Secret Leakage**:
   - Raw API key strings are never returned in MCP output, errors, or logs
     (only non-reversible `sha256:` fingerprints and key UIDs are returned).
   - `kli_vercel_status` strips all secret values and returns env var names and
     metadata only.
   - `kli_vercel_set_env` and `kli_provision_gemini_to_vercel` pipe secret
     values to `vercel env add` over **stdin** (never `--value` on argv).
   - Optional `writeEnvFile` refuses to write to any file tracked by `git`.
4. **Current Free-Tier Model**: Verification defaults to `gemini-3.5-flash-lite`
   (do not default to `gemini-2.5-flash`, which is deprecated for new projects).

## Available MCP Tools

| Tool | Purpose |
| :--- | :--- |
| `kli_gcp_list_projects` | List GCP projects with `billingEnabled` & `freeTierEligible`, or inspect one `projectId` (enabled APIs + redacted API key metadata). |
| `kli_gcp_provision_gemini_free_key` | Provision/reuse an unbilled GCP project, enable Gemini + API Keys APIs, create/reuse a Gemini-scoped key, verify live, optionally write to a gitignored `.env.local`. |
| `kli_vercel_status` | List Vercel projects (`listProjects: true`), or inspect env var **names** and recent deployments for a project (`project`, `projectPath`, or `kliProjectId`). |
| `kli_vercel_set_env` | Set/rotate a Vercel env var via stdin (from `value` or `valueFromEnvFile`) across `production`/`preview`/`development`, with optional `redeploy: true`. |
| `kli_provision_gemini_to_vercel` | **Preferred atomic bridge**: provision + verify free-tier Gemini key on an unbilled GCP project -> pipe directly to Vercel `GEMINI_API_KEY` -> optional redeploy. |

## Standard Workflows

### 1. Atomic Free-Tier Gemini -> Vercel Setup (Preferred)
1. Inspect existing unbilled GCP projects (optional):
   - Call `kli_gcp_list_projects` to see existing `freeTierEligible: true` projects.
2. Check target Vercel project name/link (optional):
   - Call `kli_vercel_status` with `projectPath` (or `kliProjectId`, or `listProjects: true`).
3. Run the atomic zero-leak provisioning + sync + redeploy:
   ```json
   {
     "projectId": "my-app-gemini-free",
     "createIfMissing": true,
     "projectDisplayName": "My App Gemini Free",
     "keyDisplayName": "My App Free Gemini Key",
     "vercelProject": "my-app",
     "envVarName": "GEMINI_API_KEY",
     "environments": ["production", "preview"],
     "redeploy": true
   }
   ```
   - Pass `reuseExistingKey: true` if you want to reuse an existing strictly
     Gemini-scoped key in that unbilled project instead of minting a new one.
   - Pass `writeEnvFile: "/abs/path/to/repo/.env.local"` if you also want the
     key written safely to a local gitignored `.env.local` for dev.

### 2. Rotate or Sync a Non-Gemini Vercel Env Var
- For secrets already in a local gitignored `.env.local`, use `valueFromEnvFile`
  so the secret never enters LLM context:
  ```json
  {
    "name": "RESEND_API_KEY",
    "valueFromEnvFile": "/abs/path/to/repo/.env.local",
    "project": "my-app",
    "environments": ["production", "preview"],
    "redeploy": true
  }
  ```
- For non-secret config vars, pass `value` with `sensitive: false`.

### 3. Local-Only Free-Tier Gemini Key
- Call `kli_gcp_provision_gemini_free_key` with `projectId`,
  `createIfMissing: true` (if new), and `writeEnvFile: "/abs/path/to/repo/.env.local"`.

## Notes & Troubleshooting
- **Vercel `development` + `sensitive`**: Vercel does not allow `--sensitive` on
  the `development` environment. `kli_vercel_set_env` automatically splits
  `production`/`preview` (`--sensitive`) and `development` (`--no-sensitive`)
  when all three are requested.
- **Billed project error**: If `GUARDRAIL BLOCKED (--no-billing)` is raised,
  choose an existing `freeTierEligible: true` project from `kli_gcp_list_projects`
  or create a dedicated new unbilled project with `createIfMissing: true`.
- **CLI auth**: Tools rely on already-authenticated `gcloud` and `vercel` CLIs.
  If auth expired, ask the user to run `gcloud auth login` or `vercel login`.
