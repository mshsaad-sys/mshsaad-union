-- Yousser Union: single-admin cloud storage
-- Run in Supabase Dashboard > SQL Editor.

create table if not exists public.union_state (
  id integer primary key check (id = 1),
  state jsonb not null,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

alter table public.union_state enable row level security;
revoke all on public.union_state from anon;
grant select, insert, update on public.union_state to authenticated;

drop policy if exists "Admin can read union state" on public.union_state;
create policy "Admin can read union state"
on public.union_state for select to authenticated
using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'mshsaad@gmail.com');

drop policy if exists "Admin can insert union state" on public.union_state;
create policy "Admin can insert union state"
on public.union_state for insert to authenticated
with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'mshsaad@gmail.com');

drop policy if exists "Admin can update union state" on public.union_state;
create policy "Admin can update union state"
on public.union_state for update to authenticated
using (lower(coalesce(auth.jwt() ->> 'email', '')) = 'mshsaad@gmail.com')
with check (lower(coalesce(auth.jwt() ->> 'email', '')) = 'mshsaad@gmail.com');
