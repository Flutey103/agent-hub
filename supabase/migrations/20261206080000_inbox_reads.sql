-- Who has opened an inbox item. Additive. Does not update existing rows.
-- Inbox items live on several tables, so the read mark is its own row, scoped to one person.
-- Depends on workspaces and auth.users, which already exist.

create table if not exists public.inbox_reads (
  user_id       uuid not null references auth.users (id) on delete cascade,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  item_key      text not null check (char_length(item_key) between 1 and 200),
  read_at       timestamptz not null default now(),
  primary key (user_id, workspace_id, item_key)
);

comment on table public.inbox_reads is
  'When a member opened an inbox item. One row per person, so a colleague can still have it unread.';

create index if not exists inbox_reads_workspace_idx on public.inbox_reads (workspace_id, user_id);

alter table public.inbox_reads enable row level security;
alter table public.inbox_reads force row level security;

drop policy if exists inbox_reads_select on public.inbox_reads;
create policy inbox_reads_select on public.inbox_reads
  for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member(workspace_id)));

drop policy if exists inbox_reads_insert on public.inbox_reads;
create policy inbox_reads_insert on public.inbox_reads
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_member(workspace_id)));

drop policy if exists inbox_reads_update on public.inbox_reads;
create policy inbox_reads_update on public.inbox_reads
  for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member(workspace_id)))
  with check (user_id = (select auth.uid()) and (select private.is_member(workspace_id)));

revoke all on public.inbox_reads from public, anon, authenticated;
grant select, insert, update on public.inbox_reads to authenticated;
grant select, insert, update, delete on public.inbox_reads to service_role;

notify pgrst, 'reload schema';
