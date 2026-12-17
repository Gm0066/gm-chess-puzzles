-- One table holds each person's saved progress. Run once in Supabase: SQL Editor > New query > Run.
create table if not exists public.progress (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.progress enable row level security;
drop policy if exists "Each person reads and writes only their own progress" on public.progress;
create policy "Each person reads and writes only their own progress" on public.progress
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
grant select, insert, update, delete on public.progress to authenticated;
