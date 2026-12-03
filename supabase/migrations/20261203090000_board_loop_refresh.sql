-- Loop steps already live in tasks. Claim and complete updates have to
-- reach the board subscription, which filters on workspace_id. The default
-- replica identity is only the primary key, so those updates were dropped.
-- Runs and approvals are what the badge and the review column read.

alter table public.tasks replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'loop_runs'
  ) then
    alter publication supabase_realtime add table public.loop_runs;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'loop_approvals'
  ) then
    alter publication supabase_realtime add table public.loop_approvals;
  end if;
end $$;
