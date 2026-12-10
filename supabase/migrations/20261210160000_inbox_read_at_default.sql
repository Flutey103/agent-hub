-- Unread mail is a null read_at. The column still defaulted to now(), so an
-- upsert that omits read_at (to keep a member's mark) stored new rows as read.
-- Dropping the default makes an omitted read_at null. Existing timestamps stay.
-- Not applied from here.

alter table public.inbox_reads alter column read_at drop default;

notify pgrst, 'reload schema';
