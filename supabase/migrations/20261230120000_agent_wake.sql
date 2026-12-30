-- Event-driven wake-ups for connected assistants.
-- The Worker uses the service role. Browser clients never read secrets.
-- This file is additive and is applied separately after merge.

create table if not exists public.agent_wake_settings (
  agent_id uuid primary key references public.agents (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  owner_user_id uuid not null,
  mode text not null check (mode in ('schedule', 'mcp_events', 'webhook')),
  webhook_kind text check (webhook_kind is null or webhook_kind in ('bearer', 'standard')),
  webhook_url text,
  webhook_secret_encrypted text,
  last_delivery_at timestamptz,
  last_delivery_status text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists agent_wake_settings_workspace_idx
  on public.agent_wake_settings (workspace_id, owner_user_id);

create table if not exists public.mcp_event_subscriptions (
  id text primary key,
  agent_id uuid not null references public.agents (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  event_name text not null,
  arguments jsonb not null default '{}'::jsonb,
  callback_url text not null,
  secret_encrypted text not null,
  previous_secret_encrypted text,
  previous_secret_until timestamptz,
  status text not null check (status in ('pending', 'active', 'stopped')),
  expires_at timestamptz,
  refresh_before timestamptz,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists mcp_event_subscriptions_agent_idx
  on public.mcp_event_subscriptions (agent_id, status);

create unique index if not exists mcp_event_subscriptions_identity_idx
  on public.mcp_event_subscriptions (agent_id, event_name, callback_url, arguments);

create table if not exists public.mcp_callback_verifications (
  agent_id uuid not null references public.agents (id) on delete cascade,
  callback_url text not null,
  verified_at timestamptz not null default now(),
  primary key (agent_id, callback_url)
);

create table if not exists public.agent_wake_jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  reason text not null,
  task_id uuid,
  event_id text not null,
  status text not null default 'pending' check (status in ('pending', 'delivering', 'delivered', 'failed', 'cancelled')),
  attempts integer not null default 0,
  notify_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists agent_wake_jobs_due_idx
  on public.agent_wake_jobs (status, next_attempt_at);

create index if not exists agent_wake_jobs_agent_idx
  on public.agent_wake_jobs (agent_id, status);

alter table public.agent_wake_settings enable row level security;
alter table public.mcp_event_subscriptions enable row level security;
alter table public.mcp_callback_verifications enable row level security;
alter table public.agent_wake_jobs enable row level security;

revoke all on table
  public.agent_wake_settings,
  public.mcp_event_subscriptions,
  public.mcp_callback_verifications,
  public.agent_wake_jobs
from public, anon, authenticated;

-- Owners may read status for their own assistant. Secrets stay off this grant.
grant select (
  agent_id,
  workspace_id,
  owner_user_id,
  mode,
  webhook_kind,
  webhook_url,
  last_delivery_at,
  last_delivery_status,
  last_error,
  created_at,
  updated_at
) on table public.agent_wake_settings to authenticated;

grant select (
  id,
  agent_id,
  workspace_id,
  event_name,
  arguments,
  callback_url,
  status,
  expires_at,
  refresh_before,
  verified_at,
  created_at,
  updated_at
) on table public.mcp_event_subscriptions to authenticated;

create policy agent_wake_settings_owner_select on public.agent_wake_settings
  for select to authenticated
  using (owner_user_id = (select auth.uid()) and private.owns_agent(agent_id));

create policy mcp_event_subscriptions_owner_select on public.mcp_event_subscriptions
  for select to authenticated
  using (private.owns_agent(agent_id));

comment on table public.agent_wake_settings is
  'How this assistant is woken. webhook_secret_encrypted is never granted to authenticated.';
comment on column public.agent_wake_settings.webhook_secret_encrypted is
  'AES-GCM ciphertext. The Worker never returns this value.';
comment on column public.mcp_event_subscriptions.secret_encrypted is
  'AES-GCM ciphertext for the ChatGPT callback signing secret.';
