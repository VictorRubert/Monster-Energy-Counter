begin;

create or replace function public.monster_daily_records(selected_day date)
returns table (member_id uuid, name text, variant text, total bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.sector_members m where m.id = auth.uid() and m.active) then
    raise exception 'Conta sem acesso ao setor' using errcode = '42501';
  end if;
  if selected_day is null or selected_day > (statement_timestamp() at time zone 'America/Sao_Paulo')::date then
    raise exception 'Data inválida' using errcode = '22023';
  end if;

  return query
    select m.id, m.name, r.variant, count(*)
    from public.monster_records r
    join public.sector_members m on m.id = r.user_id
    where r.created_at >= (selected_day::timestamp at time zone 'America/Sao_Paulo')
      and r.created_at < ((selected_day + 1)::timestamp at time zone 'America/Sao_Paulo')
    group by m.id, m.name, r.variant;
end;
$$;

revoke all on function public.monster_daily_records(date) from public, anon, authenticated;
grant execute on function public.monster_daily_records(date) to authenticated;

notify pgrst, 'reload schema';

commit;
