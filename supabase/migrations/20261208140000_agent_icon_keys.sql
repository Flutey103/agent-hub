-- Built-in client icons. Additive. Does not remove avatar bytes or the upload column.
-- Depends on agents.name, client_uri, oauth_client_id, connection_key, website_url, provider, avatar_source.

alter table public.agents
  add column icon_key text not null default 'generic';

alter table public.agents
  add constraint agents_icon_key_check
  check (icon_key in (
    'claude', 'chatgpt', 'grok', 'cursor', 'gemini', 'copilot', 'perplexity', 'mistral', 'deepseek', 'generic'
  ));

comment on column public.agents.icon_key is
  'Bundled default icon. Resolved from the client name, redirect, and MCP clientInfo.name. An uploaded avatar still wins.';

update public.agents as agent
set icon_key = case
  when lower(concat_ws(' ', agent.provider)) in ('anthropic')
    or lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url, agent.provider)) ~ '(claude|anthropic)'
    then 'claude'
  when lower(concat_ws(' ', agent.provider)) in ('openai')
    or lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url, agent.provider)) ~ '(chatgpt|chat gpt|openai)'
    then 'chatgpt'
  when lower(concat_ws(' ', agent.provider)) in ('xai')
    or lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url, agent.provider)) ~ '(grok|xai|x\.ai)'
    then 'grok'
  when lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url)) ~ 'cursor'
    then 'cursor'
  when lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url)) ~ 'gemini'
    then 'gemini'
  when lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url)) ~ 'copilot'
    then 'copilot'
  when lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url)) ~ 'perplexity'
    then 'perplexity'
  when lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url)) ~ '(mistral|le chat|lechat)'
    then 'mistral'
  when lower(concat_ws(' ', agent.name, agent.client_uri, agent.oauth_client_id, agent.connection_key, agent.website_url)) ~ '(deepseek|deep seek)'
    then 'deepseek'
  else 'generic'
end;

update public.agents
set avatar_url = '/agent-icons/' || icon_key || '.svg',
    avatar_source = null
where avatar_source is distinct from 'upload';

grant select (icon_key) on table public.agents to authenticated;

notify pgrst, 'reload schema';
