-- The Agents page reads connection_key to tell which setup card an assistant
-- belongs on. Column grants do not cover columns added later.

grant select (connection_key) on table public.agents to authenticated;
