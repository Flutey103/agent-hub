-- Ranked votes for list steps set to Vote. Each assigned reviewer stores one
-- ranking. The winner is written onto the existing item rows only after every
-- reviewer has voted and the top score is unique, or after a tie-break.
-- Additive. Does not rewrite existing picks. Not applied from here.
-- Existing steps keep pick multiple because a missing output_spec.pick stays multi.

create table if not exists public.loop_vote_ballots (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  approval_id   uuid not null references public.loop_approvals (id) on delete cascade,
  task_id       uuid not null references public.tasks (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  ranking       jsonb not null default '[]'::jsonb,
  tie_choice    text,
  tie_round     int not null default 0 check (tie_round >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (approval_id, user_id)
);

create index if not exists loop_vote_ballots_approval_idx
  on public.loop_vote_ballots (approval_id);

create index if not exists loop_vote_ballots_task_idx
  on public.loop_vote_ballots (task_id);

comment on table public.loop_vote_ballots is
  'One ranking per assigned reviewer on a Vote list step. ranking is item ids from first choice to last. tie_choice is used only when the top Borda score is tied.';

create table if not exists public.loop_vote_results (
  approval_id   uuid primary key references public.loop_approvals (id) on delete cascade,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  task_id       uuid not null references public.tasks (id) on delete cascade,
  phase         text not null check (phase in ('rank', 'tie', 'decided')),
  winner_id     text,
  scores        jsonb not null default '[]'::jsonb,
  tied_ids      jsonb not null default '[]'::jsonb,
  tie_round     int not null default 0 check (tie_round >= 0),
  updated_at    timestamptz not null default now()
);

comment on table public.loop_vote_results is
  'The current vote state for one approval. Scores stay hidden from reviewers until every assigned reviewer has ranked. A tie stays open until reviewers choose among the tied items.';

drop trigger if exists loop_vote_ballots_updated_at on public.loop_vote_ballots;
create trigger loop_vote_ballots_updated_at
  before update on public.loop_vote_ballots
  for each row execute function public.set_updated_at();

alter table public.loop_vote_ballots enable row level security;
alter table public.loop_vote_ballots force row level security;
alter table public.loop_vote_results enable row level security;
alter table public.loop_vote_results force row level security;

drop policy if exists loop_vote_ballots_select on public.loop_vote_ballots;
create policy loop_vote_ballots_select on public.loop_vote_ballots
  for select to authenticated
  using ((select private.is_member(workspace_id)));

drop policy if exists loop_vote_results_select on public.loop_vote_results;
create policy loop_vote_results_select on public.loop_vote_results
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_vote_ballots from public, anon, authenticated;
revoke all on public.loop_vote_results from public, anon, authenticated;
grant select on public.loop_vote_ballots to authenticated;
grant select on public.loop_vote_results to authenticated;
grant select, insert, update, delete on public.loop_vote_ballots to service_role;
grant select, insert, update, delete on public.loop_vote_results to service_role;

notify pgrst, 'reload schema';
