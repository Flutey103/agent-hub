-- Per-person inbox, kept like mail. Extends inbox_reads.
-- Not applied from here.
-- read_at, deleted_at and starred_at belong to the member.
-- Deleting a row only hides that person's copy. It does not decide an approval.
-- user_id already references auth.users ON DELETE CASCADE, so account
-- deletion is not blocked. No new foreign key to auth.users is added.
-- Items left in Trash for 30 days are removed the next time the inbox is listed.
-- Live read_at is timestamptz NOT NULL. Unread mail is stored with read_at null.
-- Dropping NOT NULL does not rewrite existing rows, so marks already saved stay read.

alter table public.inbox_reads alter column read_at drop not null;

alter table public.inbox_reads
  add column if not exists created_at timestamptz not null default now(),
  add column if not exists subject text not null default '',
  add column if not exists snippet text not null default '',
  add column if not exists body text not null default '',
  add column if not exists sender_name text not null default '',
  add column if not exists item_type text not null default 'message',
  add column if not exists needs_action boolean not null default false,
  add column if not exists outcome text,
  add column if not exists agent_id uuid,
  add column if not exists loop_id uuid,
  add column if not exists loop_name text,
  add column if not exists starred_at timestamptz,
  add column if not exists deleted_at timestamptz;

alter table public.inbox_reads drop constraint if exists inbox_reads_item_type_check;
alter table public.inbox_reads
  add constraint inbox_reads_item_type_check
  check (item_type in ('loop_result', 'approval', 'task', 'contacts', 'knowledge', 'message'));

create index if not exists inbox_reads_user_created_idx
  on public.inbox_reads (user_id, workspace_id, created_at desc);

create index if not exists inbox_reads_user_deleted_idx
  on public.inbox_reads (user_id, workspace_id, deleted_at);

drop policy if exists inbox_reads_delete on public.inbox_reads;
create policy inbox_reads_delete on public.inbox_reads
  for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member(workspace_id)));

grant delete on public.inbox_reads to authenticated;

comment on column public.inbox_reads.deleted_at is
  'Soft delete into Trash for this person only. The underlying approval is not declined.';

notify pgrst, 'reload schema';
