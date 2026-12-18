begin;

create or replace function public.monster_admin_daily_entries(selected_day date, selected_member uuid)
returns table (id uuid, variant text, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.monster_profile() p where p.is_admin) then
    raise exception 'Somente administradores podem gerenciar registros' using errcode = '42501';
  end if;
  if selected_day is null or selected_day > (statement_timestamp() at time zone 'America/Sao_Paulo')::date then
    raise exception 'Data inválida' using errcode = '22023';
  end if;

  return query
    select r.id, r.variant, r.created_at
    from public.monster_records r
    where r.user_id = selected_member
      and r.created_at >= (selected_day::timestamp at time zone 'America/Sao_Paulo')
      and r.created_at < ((selected_day + 1)::timestamp at time zone 'America/Sao_Paulo')
    order by r.created_at, r.id;
end;
$$;

create or replace function public.monster_admin_change_record(target_id uuid, expected_variant text, replacement text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.monster_profile() p where p.is_admin) then
    raise exception 'Somente administradores podem gerenciar registros' using errcode = '42501';
  end if;

  if replacement is null then
    delete from public.monster_records r where r.id = target_id and r.variant = expected_variant;
  else
    update public.monster_records r set variant = replacement where r.id = target_id and r.variant = expected_variant;
  end if;
  if not found then
    raise exception 'O registro mudou ou já foi excluído' using errcode = '40001';
  end if;
end;
$$;

revoke all on function public.monster_admin_daily_entries(date, uuid), public.monster_admin_change_record(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.monster_admin_daily_entries(date, uuid), public.monster_admin_change_record(uuid, text, text)
  to authenticated;

notify pgrst, 'reload schema';

commit;
