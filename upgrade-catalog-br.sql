-- Rode apenas em um banco que já usa o schema anterior do Contador de Monster.
-- O novo catálogo é aplicado aos novos registros. Os registros antigos continuam no placar.
begin;
alter table public.monster_records drop constraint monster_records_variant_check;
alter table public.monster_records add constraint monster_records_variant_check
  check (variant in (
    'original', 'energy-269ml', 'zero-sugar', 'absolutely-zero', 'ultra-white',
    'ultra-violet', 'ultra-watermelon', 'ultra-peachy-keen', 'ultra-fiesta-mango',
    'ultra-strawberry-dreams', 'mango-loco', 'pipeline', 'pacific', 'rio-punch', 'khaotic'
  )) not valid;
commit;
