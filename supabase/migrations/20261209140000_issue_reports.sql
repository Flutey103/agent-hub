-- Reports people send from the signed-in app. A daily brief reads rows
-- that have not been briefed yet. Additive.
-- Depends on workspaces and auth.users, which already exist.

create table public.issue_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  reporter_user_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  description text not null check (char_length(description) between 1 and 8000),
  type text not null check (type in ('bug', 'feature', 'question', 'other')),
  severity text not null check (severity in ('low', 'medium', 'high', 'blocker')),
  page_url text not null check (char_length(page_url) between 1 and 2000),
  context jsonb not null default '{}'::jsonb,
  screenshot_path text,
  status text not null default 'new' check (status in ('new', 'triaged', 'fix_requested', 'in_progress', 'fixed', 'wont_fix', 'duplicate')),
  triage_note text,
  triaged_at timestamptz,
  briefed_at timestamptz
);

comment on table public.issue_reports is
  'A problem or request from a signed-in person. briefed_at is set when the daily brief has included it.';

comment on column public.issue_reports.screenshot_path is
  'Path in the private loop-files bucket. Null when no image was attached.';

create index issue_reports_status_idx on public.issue_reports (status, created_at desc);
create index issue_reports_briefed_idx on public.issue_reports (briefed_at);

alter table public.issue_reports enable row level security;
alter table public.issue_reports force row level security;

create policy issue_reports_select on public.issue_reports
  for select to authenticated
  using (reporter_user_id = (select auth.uid()));

create policy issue_reports_insert on public.issue_reports
  for insert to authenticated
  with check (
    reporter_user_id = (select auth.uid())
    and (select private.is_member(workspace_id))
  );

revoke all on public.issue_reports from public, anon, authenticated;
grant select, insert on public.issue_reports to authenticated;
grant select, insert, update, delete on public.issue_reports to service_role;

notify pgrst, 'reload schema';
