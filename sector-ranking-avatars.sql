begin;

create or replace function public.monster_leaderboard_with_avatars(period date default null)
returns table (id uuid, name text, total bigint, avatar text)
language sql security definer set search_path = ''
as $$
  select ranking.id, ranking.name, ranking.total, member.avatar
  from public.monster_leaderboard(period) as ranking
  left join public.sector_members as member on member.id = ranking.id and member.active;
$$;

revoke all on function public.monster_leaderboard_with_avatars(date)
  from public, anon, authenticated;
grant execute on function public.monster_leaderboard_with_avatars(date) to authenticated;

commit;
