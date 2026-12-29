-- Additive cache only. Application server owns generation and lease writes.
create table public.real_life_context_cache (
  user_id uuid not null references auth.users(id) on delete cascade,
  card_id uuid not null references public.master_cards(id) on delete cascade,
  level text not null check (level in ('N5', 'N4', 'N3', 'N2', 'N1')),
  contexts jsonb not null default '[]'::jsonb check (
    jsonb_typeof(contexts) = 'array' and jsonb_array_length(contexts) <= 10
  ),
  revision bigint not null default 0 check (revision >= 0),
  lease_token uuid,
  lease_until timestamptz,
  check ((lease_token is null) = (lease_until is null)),
  primary key (user_id, card_id, level)
);
create index real_life_context_cache_card_idx on public.real_life_context_cache(card_id);
alter table public.real_life_context_cache enable row level security;
revoke all on public.real_life_context_cache from public, anon, authenticated;
grant select on public.real_life_context_cache to authenticated;
grant select, insert, update, delete on public.real_life_context_cache to service_role;
create policy real_life_context_cache_owner_read
  on public.real_life_context_cache for select to authenticated
  using ((select auth.uid()) = user_id);
