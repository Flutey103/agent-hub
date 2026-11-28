-- Who supplied the current avatar. 'upload' is a person's image and must not be
-- replaced by a favicon refresh or backfill. 'fetch' is the icon resolved from
-- the agent's site. Null means there is no cached image.

alter table public.agents
  add column avatar_source text;

alter table public.agents
  add constraint agents_avatar_source_check
  check (avatar_source is null or avatar_source in ('fetch', 'upload'));

comment on column public.agents.avatar_source is 'fetch: icon resolved from the client site. upload: a person uploaded an image; refresh and backfill must not replace it.';

grant select (avatar_source) on table public.agents to authenticated;
