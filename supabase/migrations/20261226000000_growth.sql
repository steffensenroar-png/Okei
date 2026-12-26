-- Prøv uten konto, delt liste over trygge varer, og varer som brukerne har lest inn for alle.

-- 1) Prøv uten konto: enkel grense per nettverksadresse (lagres bare som hash) og totalt per døgn.
create table if not exists public.try_log (
  key text not null,
  at timestamptz not null default now()
);
create index if not exists try_log_key_at_idx on public.try_log (key, at desc);
alter table public.try_log enable row level security;
revoke all on public.try_log from anon, authenticated;

create or replace function public.use_try_scan(p_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_key is null or length(p_key) < 16 or length(p_key) > 80 then return false; end if;
  delete from public.try_log where at < now() - interval '2 days';
  if (select count(*) from public.try_log where key = p_key and at > now() - interval '1 day') >= 15 then return false; end if;
  if (select count(*) from public.try_log where at > now() - interval '1 day') >= 3000 then return false; end if;
  insert into public.try_log (key) values (p_key);
  return true;
end;
$$;
revoke all on function public.use_try_scan(text) from public;
grant execute on function public.use_try_scan(text) to anon, authenticated;

-- 2) Delt liste over trygge varer. Én lenke per bruker, kan trekkes tilbake.
create table if not exists public.safe_list_shares (
  token text primary key default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  owner_id uuid not null unique default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '180 days'
);
alter table public.safe_list_shares enable row level security;
drop policy if exists "egen listedeling" on public.safe_list_shares;
create policy "egen listedeling" on public.safe_list_shares
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());
grant select, insert, delete on public.safe_list_shares to authenticated;

create or replace function public.get_shared_safe_list(p_token text)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  s public.safe_list_shares;
begin
  select * into s from public.safe_list_shares where token = p_token and expires_at > now();
  if not found then return null; end if;
  return json_build_object(
    'names', coalesce((select json_agg(p.name order by p.created_at) from public.family_profiles p where p.owner_id = s.owner_id), '[]'::json),
    'items', coalesce((
      select json_agg(json_build_object('ean', sp.ean, 'name', sp.name, 'brand', sp.brand, 'image', sp.image) order by lower(coalesce(sp.name, sp.ean)))
      from public.safe_products sp where sp.owner_id = s.owner_id
    ), '[]'::json)
  );
end;
$$;
revoke all on function public.get_shared_safe_list(text) from public;
grant execute on function public.get_shared_safe_list(text) to anon, authenticated;

-- 3) Varer lest inn av brukerne. Ingen leser tabellen direkte.
create table if not exists public.community_contributions (
  id uuid primary key default gen_random_uuid(),
  ean text not null check (ean ~ '^[0-9]{8,14}$'),
  user_id uuid default auth.uid() references auth.users (id) on delete set null,
  name text check (char_length(name) <= 200),
  ingredients_text text not null check (char_length(ingredients_text) between 10 and 6000),
  traces_text text check (char_length(traces_text) <= 2000),
  ingredients_hash text not null,
  nutrition jsonb,
  net_quantity jsonb,
  created_at timestamptz not null default now(),
  unique (ean, user_id)
);
create index if not exists community_contributions_ean_idx on public.community_contributions (ean);
alter table public.community_contributions enable row level security;
revoke all on public.community_contributions from anon, authenticated;

create or replace function public.contribute_product(
  p_ean text, p_name text, p_ingredients text, p_traces text, p_hash text, p_nutrition jsonb, p_quantity jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  insert into public.community_contributions (ean, user_id, name, ingredients_text, traces_text, ingredients_hash, nutrition, net_quantity)
  values (p_ean, auth.uid(), nullif(left(trim(coalesce(p_name, '')), 200), ''), p_ingredients, nullif(p_traces, ''), p_hash, p_nutrition, p_quantity)
  on conflict (ean, user_id) do update set
    name = excluded.name, ingredients_text = excluded.ingredients_text, traces_text = excluded.traces_text,
    ingredients_hash = excluded.ingredients_hash, nutrition = excluded.nutrition, net_quantity = excluded.net_quantity,
    created_at = now();
end;
$$;
revoke all on function public.contribute_product(text, text, text, text, text, jsonb, jsonb) from public;
grant execute on function public.contribute_product(text, text, text, text, text, jsonb, jsonb) to authenticated;

-- Beste treff for en strekkode: versjonen flest ulike brukere har lest likt, nyeste først.
create or replace function public.community_product(p_ean text)
returns json
language sql
stable
security definer
set search_path = public
as $$
  with best as (
    select ingredients_hash, count(*) as n, max(created_at) as latest
    from public.community_contributions
    where ean = p_ean
    group by ingredients_hash
    order by n desc, latest desc
    limit 1
  )
  select json_build_object(
    'name', c.name, 'ingredients_text', c.ingredients_text, 'traces_text', c.traces_text,
    'nutrition', c.nutrition, 'net_quantity', c.net_quantity, 'confirmations', b.n, 'updated_at', b.latest
  )
  from best b
  join public.community_contributions c on c.ean = p_ean and c.ingredients_hash = b.ingredients_hash
  order by c.created_at desc
  limit 1;
$$;
revoke all on function public.community_product(text) from public;
grant execute on function public.community_product(text) to anon, authenticated;
