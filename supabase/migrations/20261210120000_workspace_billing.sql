-- Per-workspace Stripe billing. Not applied from here.
-- Members can read the row. Checkout and the portal are owner/admin in the
-- worker. The webhook uses the service role, which bypasses RLS.
-- No foreign key to auth.users.

create table if not exists public.workspace_billing (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  stripe_customer_id text,
  stripe_subscription_id text,
  plan text not null default 'free' check (plan in ('free', 'pro')),
  status text not null default 'none' check (char_length(status) between 1 and 40),
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  updated_at timestamptz not null default now()
);

comment on table public.workspace_billing is
  'Stripe subscription for one workspace. plan stays free until a tagged Agent Hub subscription is active.';

create index if not exists workspace_billing_subscription_idx
  on public.workspace_billing (stripe_subscription_id)
  where stripe_subscription_id is not null;

alter table public.workspace_billing enable row level security;
alter table public.workspace_billing force row level security;

drop policy if exists workspace_billing_select on public.workspace_billing;
create policy workspace_billing_select on public.workspace_billing
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.workspace_billing from public, anon, authenticated;
grant select on public.workspace_billing to authenticated;
grant select, insert, update, delete on public.workspace_billing to service_role;

create table if not exists public.stripe_events (
  event_id text primary key check (char_length(event_id) between 1 and 255),
  processed_at timestamptz not null default now()
);

comment on table public.stripe_events is
  'Stripe webhook ids already applied. A repeat delivery does not change billing again.';

alter table public.stripe_events enable row level security;
alter table public.stripe_events force row level security;

revoke all on public.stripe_events from public, anon, authenticated;
grant select, insert, update, delete on public.stripe_events to service_role;

notify pgrst, 'reload schema';
