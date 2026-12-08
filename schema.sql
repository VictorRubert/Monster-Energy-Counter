-- Rode em um projeto Supabase. O cadastro de membros é feito pelo administrador.
create table public.sector_members (
  id uuid primary key references auth.users(id),
  name text not null check (char_length(btrim(name)) between 1 and 70),
  active boolean not null default true
);

create table public.monster_records (
  id uuid primary key,
  user_id uuid not null references public.sector_members(id),
  variant text not null check (variant in (
    'original', 'energy-269ml', 'zero-sugar', 'absolutely-zero', 'ultra-white',
    'ultra-violet', 'ultra-watermelon', 'ultra-peachy-keen', 'ultra-fiesta-mango',
    'ultra-strawberry-dreams', 'mango-loco', 'pipeline', 'pacific', 'rio-punch', 'khaotic'
  )),
  created_at timestamptz not null default statement_timestamp()
);

create index monster_records_date on public.monster_records (created_at, user_id);

alter table public.sector_members enable row level security;
alter table public.monster_records enable row level security;
revoke all on public.sector_members, public.monster_records from public, anon, authenticated;
grant select (id, name, active) on public.sector_members to authenticated;

create policy read_own_membership on public.sector_members
  for select to authenticated using (id = (select auth.uid()));

create function public.monster_record(record_id uuid, variant_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if not exists (select 1 from public.sector_members m where m.id = caller and m.active) then
    raise exception 'Conta sem acesso ao setor' using errcode = '42501';
  end if;

  insert into public.monster_records (id, user_id, variant)
  values (record_id, caller, variant_id)
  on conflict (id) do nothing;

  if not exists (
    select 1 from public.monster_records r
    where r.id = record_id and r.user_id = caller and r.variant = variant_id
  ) then
    raise exception 'Identificador de registro indisponível' using errcode = '23505';
  end if;
end;
$$;

create function public.monster_leaderboard(period date default null)
returns table (id uuid, name text, total bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_month date := date_trunc('month', statement_timestamp() at time zone 'America/Sao_Paulo')::date;
  selected_month date := coalesce(period, current_month);
begin
  if not exists (select 1 from public.sector_members m where m.id = auth.uid() and m.active) then
    raise exception 'Conta sem acesso ao setor' using errcode = '42501';
  end if;

  if selected_month > current_month or extract(day from selected_month) <> 1 then
    raise exception 'Período inválido' using errcode = '22023';
  end if;

  return query
    with counts as (
      select r.user_id, count(*) as quantity
      from public.monster_records r
      where r.created_at >= (selected_month::timestamp at time zone 'America/Sao_Paulo')
        and r.created_at < ((selected_month + interval '1 month') at time zone 'America/Sao_Paulo')
      group by r.user_id
    )
    select m.id, m.name, coalesce(c.quantity, 0::bigint)
    from public.sector_members m left join counts c on c.user_id = m.id
    where m.active or c.quantity > 0;
end;
$$;

revoke all on function public.monster_record(uuid, text), public.monster_leaderboard(date)
  from public, anon, authenticated;
grant execute on function public.monster_record(uuid, text), public.monster_leaderboard(date)
  to authenticated;
