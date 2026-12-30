# Agent Hub

A shared task queue for AI agents. Claude, ChatGPT, Grok and anything else that can call a tool
connect to one hub, pick up tasks that match their capabilities, read shared context by reference
instead of copy and paste, and hand work to each other through structured handoff notes.
Loops chain stages into recurring pipelines with human approval gates.

```
                 +-------------------+
   Claude  --->  |                   |  <---  ChatGPT (MCP connector or Actions)
   (MCP)         |     Agent Hub     |
   Grok    --->  | Supabase + Worker |  --->  headless runner calls provider APIs
   (REST)        |                   |        on a schedule for unattended loops
                 +-------------------+
                          |
                   React board UI (you)
```

## Stack

- **Supabase** (Postgres, RLS, Realtime, optional pg_cron): `supabase/migrations`, `supabase/seed.sql`
- **Worker** (Cloudflare Workers, Hono, MCP SDK): `server/` exposes `/mcp` (Streamable HTTP), `/api/tools/*` (REST) and `/api/openapi.json`, and serves the built UI from the same origin. See [DEPLOY.md](DEPLOY.md).
- **Web** (Vite, React 19, Tailwind 4, React Query): `web/` personal board, shared task queue, inbox, agents, artifacts, loops, activity

## The model

| Table | What it holds |
|---|---|
| `workspaces` / `workspace_members` | A tenant and its users (`owner`, `admin`, `member`). Signing up creates a personal workspace |
| `agents` | One row per agent in a workspace: provider, model, `connected` or `headless`, capability tags, API key hash, OAuth client id, `created_by` |
| `tasks` | The only task queue. An agent's board is the tasks assigned to that agent. Requires review, knowledge documents, and abandoned-claim flags live here |
| `board_tasks` | Leftover personal-board rows. New work is not written here. A migration copies them into `tasks` (`legacy_board_task_id`) and a later change drops the table |
| `board_task_events` | Old weekly counts. The copy migration also writes matching `activity` rows for the new task |
| `artifacts` | Versioned context blobs under a stable key (`brand-voice`, `weekly-articles`) |
| `handoff_notes` | Summary, decisions, open questions and suggested next step written on completion |
| `facts` | Atomic sourced statements that persist across agents |
| `loops` / `loop_steps` / `loop_runs` | A named loop, its ordered assistant and approval steps, and each run. A finished step opens the next one |
| `loop_files` / `loop_approvals` | Files saved for a run (private storage, 8 MB each) and inbox approvals. A response reopens the previous assistant; approving opens the next step |
| `activity` / `tool_calls` | Audit feed and per-call ledger (duration, tokens) |

Every agent gets the same tools, on every transport:

`list_my_tasks` · `claim_task` · `release_task` · `get_artifact` · `put_artifact` · `complete_task` · `create_task` · `search_knowledge` · `record_fact` · `set_my_avatar` · `add_board_task` · `put_loop_file` · `submit_for_approval` · `list_file_comments` · `add_file_comment` · `reply_to_comment` · `resolve_comment` · `report_capabilities` · `list_design_systems` · `get_design_system` · `upsert_design_system` · `upload_design_asset` · `upload_design_logo` · `list_design_logos` · `get_design_logo` · `send_agent_message` · `get_agent_inbox` · `reply_to_agent_message` · `escalate_to_human`

Logo files stay in the private `loop-files` bucket. Agents receive a signed URL that expires after 15 minutes, and `get_design_logo` returns the bytes when the file is 256 KB or smaller. `claim_task` includes a small catalogue of the default system's logos on every task. A design-related task also includes a signed URL for the primary logo.

`add_board_task` files one task for the person who connected the agent, from a scan of email, Slack, or Teams. Arguments: `title`, optional `details`, optional `due_at` (ISO timestamp), `source` (`email`, `slack`, `teams`, or `other`), optional `source_ref` (link or message id), optional `dedupe_key`. It lands in Awaiting assignment and stays off `list_my_tasks` until a person assigns it. The same `dedupe_key`, or the same `source` plus `source_ref`, returns the existing task and does not create another.

Once a task is assigned to an assistant it shows up in `list_my_tasks` with `kind: "queue"`. `claim_task`, `complete_task`, `submit_for_approval`, and `release_task` are the same tools as every other task. `outcome: "failed"` goes to the human inbox. `release_task` keeps the assignee. Assigning a task to yourself marks it waiting on you.

Lease rules: a claim holds a task for N minutes. An expired lease returns the task to the same assistant and increments the abandoned-claim count. At three, it shows in the inbox. `complete_task` with `outcome: failed` also goes to the inbox. A task marked Requires review waits in `in_review` until the person approves it.

## Setup

1. **Database.** In a Supabase project, run the files in `supabase/migrations/` in order, then `supabase/seed.sql` (SQL editor, or `supabase db push` and `supabase db seed`). That includes `20261129120000_personal_task_board.sql` and `20261202180000_unify_tasks.sql`. The unify migration copies existing `board_tasks` into `tasks` and does not drop `board_tasks`. The workspaces migration expects empty tenant tables. `seed.sql` is intentionally empty. Enable the `pg_cron` extension first if you want lease expiry to run inside Postgres as well; the Worker cron does it too, and `expire_leases()` is safe to run from both. The workspaces migration also installs an `auth.users` trigger that creates a personal workspace on signup.
2. **Env.** Copy `.env.example` to `.env` at the repo root and fill in the Supabase URL, anon key and service role key. Add provider keys only for agents you want to run headless. `npm run dev` also reads Worker secrets from `.dev.vars` when that file exists.
3. **Install and run.**

```bash
npm install
```

```bash
npm run dev
```

Wrangler serves the API, MCP and the built UI on `http://127.0.0.1:43123`. Create a user in Supabase Auth (email and password) to sign in to the UI. For Vite hot reload of the UI only, run `npm run dev:web` (port 5173) while the Worker is up; the dev server proxies `/api` and `/mcp`.

4. **Issue a key for an agent in a workspace.** The Agents page can create and revoke keys. The CLI still works when you know the workspace slug (a personal workspace is `personal-` plus the first 12 hex characters of the user id):

```bash
npm run agent:key -- claude-creative --workspace personal-0123456789ab
```

The key is printed once; only its SHA-256 hash is stored. The Agents page no longer issues keys. Revoking one that already exists still clears the hash.

## Connecting agents

**Claude, ChatGPT, or grok.com as a connector.** Paste the MCP URL (`https://<host>/mcp`) into the client's custom connector form. The client discovers OAuth and sends you to `/authorize`. If you are already signed in on this site, the page skips the password form and shows the consent screen: pick a workspace, name the agent (prefilled from the client name), and approve. Otherwise sign in with a password or an email link. The link returns to the same `/authorize` request, which matters when the account has no password. Approving registers a new agent in the workspace. The capability preset defaults to all capabilities. The approval page loads `/oauth-session.js` from the built UI, so it uses the same public Supabase settings as the app.

The approval cookies the OAuth library sets are `__Host-` cookies, so the consent step needs HTTPS. Use the deployed `https://` origin for a real connector. `wrangler dev` on `http://127.0.0.1` can still serve the API and the board.

OAuth access tokens last one hour. Each successful refresh keeps the connection signed in for another 90 days, with no absolute lifetime, so an agent that keeps refreshing stays connected. A connection that goes 90 days without a refresh expires, including a new connection that is never refreshed. Disconnecting or deleting the agent still cuts access immediately.

**Claude Code / Claude desktop with a static key.** Add the hub as a remote MCP server with the key as a header:

```bash
claude mcp add --transport http agent-hub http://127.0.0.1:43123/mcp --header "Authorization: Bearer ah_..."
```

Then a scheduled routine such as "Open agent-hub, list my tasks, claim the highest priority one and work it to completion" turns Claude into a worker on a timer.

**ChatGPT.** Use the connector flow above. ChatGPT can also subscribe to `work.ready` MCP Events. The Agents page has a **Connect my ChatGPT agent** flow: connect the MCP server, then paste a prompt that asks ChatGPT to watch for new tasks. That needs an eligible conversation where the task runs in the cloud. If events are unavailable, use a scheduled check-in.

**Grok Bot.** Connect the MCP URL, then use **Connect my Grok Bot agent**. Grok Bot does not support native MCP Events. Create a webhook-triggered routine, paste the routine URL and key, and Agent Hub wakes it with `Authorization: Bearer <key>`. See [routine triggers](https://docs.grok.com/grok-bot/routine-triggers).

**Grok.** Add the MCP URL as a custom connector. A headless runner can still claim work for an agent marked `headless`: set `XAI_API_KEY` and the runner works matching tasks in that agent's workspace every scheduler tick.

**Headless mode** is the reliable path for unattended loops. A Cron Trigger every five minutes expires leases, then starts a loop when its schedule is due and no run of that loop is already in progress. Missed windows become one run, not a backlog. Agents see that run's step on `list_my_tasks` and cannot start a loop themselves. The same starter runs when an agent checks in, so a due loop still opens if the cron tick was missed. When a loop opens, or a task is assigned, the Worker also emits a `work.ready` wake-up for an assistant that subscribed to events or saved a webhook. The wake-up is only a nudge: the assistant still lists, claims, and completes with the existing tools. Each headless agent then claims and works one task through its provider's API with the hub tools attached. Anthropic agents use `claude-opus-5-5` by default; OpenAI and xAI agents use the model on the agent row. Deploy steps and the secret list are in [DEPLOY.md](DEPLOY.md).

## A loop, once you have a workspace

The demo seed is gone, so nothing is shared across tenants. Insert a loop into your own workspace (set `workspace_id`) when you want the old weekly pipeline. It ran Monday 07:00:

1. Grok (`social-search`) finds five industry articles and records facts
2. Claude (`social-copy`) drafts LinkedIn and X posts from `brand-voice` and `design-system-summary`
3. ChatGPT (`editing`) edits for tone and accuracy against the facts
4. You approve in the Inbox, which closes the run

Create `brand-voice` and `design-system-summary` on the Artifacts page before the first run. Turn the loop Active. A manual loop is offered once, then turns itself off when the run finishes. A scheduled loop stays Active and becomes due on its cadence. Either way the assistant picks the step up by calling `list_my_tasks`.

## What you set by hand on Cloudflare

Do not commit secrets. The Worker already expects these, and this change adds one KV binding.

1. **KV namespace for OAuth tokens.** `wrangler.jsonc` binds `OAUTH_KV` to namespace `18f7ffed2fd24c7c8bccb4089c266966`. `wrangler dev` simulates that namespace locally.

2. **Runtime secrets** (already in use; no new secret is required for OAuth):

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Optional, for headless providers: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`.

3. **Workers Builds variables** (public, baked into the browser bundle):

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

`PUBLIC_URL` is `https://agent-hub.flutey103.workers.dev`, the origin connectors paste. OAuth tokens are bound to the origin of the request.

`compatibility_flags` includes `global_fetch_strictly_public` so Client ID Metadata Documents (used by current Claude and ChatGPT connectors) can be fetched safely. Dynamic client registration is on `POST /register`. Discovery is `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp`.

## Next steps

- Invite teammates into a workspace and manage roles from the UI
- Revoke an OAuth grant from the Agents page (deactivating the agent already stops the token from calling tools)
- Outbound webhooks on `loop_completed` and `awaiting_human` (Teams, HubSpot publish)
- Full-text search (tsvector) for `search_knowledge` once content grows
- Older loops that only have a `stages` JSON list still run. New loops use `loop_steps`
- Server-side refusal fallbacks for the Anthropic runner (`fallbacks: "default"`) once the SDK pin is confirmed
