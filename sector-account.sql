begin;

alter table public.sector_members
  add column if not exists is_admin boolean not null default false,
  add column if not exists avatar text;

create or replace function public.monster_profile()
returns table (id uuid, name text, is_admin boolean, avatar text)
language sql stable security definer set search_path = ''
as $$
  select m.id, m.name, m.is_admin, m.avatar
  from public.sector_members m
  where m.id = auth.uid() and m.active;
$$;

create or replace function public.monster_set_avatar(image text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if image is null or length(image) > 90000
      or image !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'Foto inválida' using errcode = '22023';
  end if;
  update public.sector_members set avatar = image where id = auth.uid() and active;
  if not found then
    raise exception 'Conta sem acesso ao setor' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.monster_profile(), public.monster_set_avatar(text)
  from public, anon, authenticated;
grant execute on function public.monster_profile(), public.monster_set_avatar(text)
  to authenticated;
grant insert (id, name, active, is_admin), select (id) on public.sector_members to service_role;

commit;
