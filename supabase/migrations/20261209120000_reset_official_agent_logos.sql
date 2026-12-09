-- Point the three existing assistants at their official logos.
-- ChatGPT may still have an uploaded picture. That address is kept in
-- avatar_url_backup so the reset can be reversed. A later upload still wins:
-- it writes avatar_source = 'upload' and a new avatar_url.
-- Depends on icon_key from 20261208140000_agent_icon_keys.sql.
-- Depends on agents.avatar_url and agents.avatar_source.

alter table public.agents
  add column avatar_url_backup text;

alter table public.agents
  add constraint agents_avatar_url_backup_len
  check (avatar_url_backup is null or char_length(avatar_url_backup) <= 120000);

comment on column public.agents.avatar_url_backup is
  'avatar_url before the official-logo reset for ChatGPT, Claude, and Grok. Null on every other row. To reverse: set avatar_url back to this value and, when it is an /api/agents path, set avatar_source to upload.';

update public.agents
set
  avatar_url_backup = avatar_url,
  avatar_url = '/agent-icons/' || icon_key || '.svg',
  avatar_source = null
where icon_key in ('chatgpt', 'claude', 'grok');

grant select (avatar_url_backup) on table public.agents to authenticated;

notify pgrst, 'reload schema';
