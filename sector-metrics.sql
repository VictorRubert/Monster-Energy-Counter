create or replace function public.monster_metrics(period date)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  today date := (statement_timestamp() at time zone 'America/Sao_Paulo')::date;
  current_month date := date_trunc('month', today)::date;
  previous_month date;
  stop_day date;
  previous_stop date;
begin
  if not exists (select 1 from public.sector_members m where m.id = auth.uid() and m.active) then
    raise exception 'Conta sem acesso ao setor' using errcode = '42501';
  end if;
  if period is null or period > current_month or extract(day from period) <> 1 then
    raise exception 'Período inválido' using errcode = '22023';
  end if;
  previous_month := (period - interval '1 month')::date;
  stop_day := least((period + interval '1 month')::date, today + 1);
  previous_stop := case when period = current_month
    then least(period, previous_month + (stop_day - period)) else period end;

  return (
    with records as (
      select r.user_id, r.variant, (r.created_at at time zone 'America/Sao_Paulo')::date as day
      from public.monster_records r
      where r.created_at >= (period::timestamp at time zone 'America/Sao_Paulo')
        and r.created_at < (stop_day::timestamp at time zone 'America/Sao_Paulo')
    ), days as (
      select day, count(*) as total from records group by day
    ), flavors as (
      select variant, count(*) as total from records group by variant
    )
    select jsonb_build_object(
      'total', (select count(*) from records),
      'people', (select count(distinct user_id) from records),
      'previous', (select count(*) from public.monster_records r
        where r.created_at >= (previous_month::timestamp at time zone 'America/Sao_Paulo')
          and r.created_at < (previous_stop::timestamp at time zone 'America/Sao_Paulo')),
      'days', coalesce((select jsonb_agg(to_jsonb(d) order by d.day) from days d), '[]'::jsonb),
      'flavors', coalesce((select jsonb_agg(to_jsonb(f) order by f.total desc, f.variant) from flavors f), '[]'::jsonb)
    )
  );
end;
$$;
revoke all on function public.monster_metrics(date) from public, anon, authenticated;
grant execute on function public.monster_metrics(date) to authenticated;
