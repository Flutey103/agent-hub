-- A short plain note for the inbox. The full result_summary stays for the
-- next step and the full output page. Existing rows stay null and keep
-- today's shortened summary. Additive. Not applied from here.

alter table public.tasks add column if not exists inbox_summary text;

comment on column public.tasks.inbox_summary is
  'Short plain summary the person reads in the inbox. Null means the inbox shortens result_summary.';

notify pgrst, 'reload schema';
