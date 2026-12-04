-- Dos organizaciones de mesas independientes:
--   'all'       -> todos los invitados considerados (usa guest_members.table_id)
--   'confirmed' -> solo invitados confirmados   (usa guest_members.confirmed_table_id)
alter table public.wedding_tables
  add column if not exists list_type text not null default 'all';

alter table public.wedding_tables drop constraint if exists wedding_tables_list_type_check;
alter table public.wedding_tables
  add constraint wedding_tables_list_type_check check (list_type in ('all', 'confirmed'));

alter table public.guest_members
  add column if not exists confirmed_table_id bigint references public.wedding_tables(id) on delete set null;

create index if not exists guest_members_confirmed_table_id_idx on public.guest_members (confirmed_table_id);

-- Puestos que ocupa un registro: la invitación "principal" ocupa los pases restantes, cada persona individual ocupa 1.
create or replace function public.guest_member_seats(p_member_id bigint, p_guest_id bigint, p_name text)
returns integer
language sql
stable
as $$
  select case
    when lower(trim(p_name)) = lower(trim(g.name)) then greatest(
      (case when g.confirmation = 'confirmed' then g.used_passes_confirmed else g.passes_number end) - (
        select count(*)
          from public.guest_members individual
         where individual.guest_id = p_guest_id
           and individual.id is distinct from p_member_id
           and lower(trim(individual.name)) <> lower(trim(g.name))
      ), 0)
    else 1
  end::integer
  from public.guests g
  where g.id = p_guest_id;
$$;

-- Valida que cada columna apunte a una mesa de su lista y que haya cupo en la lista confirmada.
create or replace function public.validate_guest_member_confirmed_table()
returns trigger
language plpgsql
as $$
declare
  occupied_seats integer;
begin
  if new.table_id is not null
     and exists (select 1 from public.wedding_tables t where t.id = new.table_id and t.list_type <> 'all') then
    raise exception 'La mesa no pertenece a la lista de todos los invitados';
  end if;

  if new.confirmed_table_id is null then
    return new;
  end if;

  if not exists (
    select 1 from public.wedding_tables t
     where t.id = new.confirmed_table_id and t.list_type = 'confirmed' and t.wedding_id = new.wedding_id
  ) then
    raise exception 'La mesa no pertenece a la lista de confirmados';
  end if;

  if not exists (select 1 from public.guests g where g.id = new.guest_id and g.confirmation = 'confirmed') then
    raise exception 'Solo invitados confirmados pueden ubicarse en esta lista';
  end if;

  select coalesce(sum(public.guest_member_seats(gm.id, gm.guest_id, gm.name)), 0)::integer
    into occupied_seats
    from public.guest_members gm
   where gm.confirmed_table_id = new.confirmed_table_id
     and gm.id <> new.id;

  if occupied_seats + coalesce(public.guest_member_seats(new.id, new.guest_id, new.name), 0) > 10 then
    raise exception 'No hay suficientes puestos en esta mesa';
  end if;

  return new;
end;
$$;

drop trigger if exists guest_members_confirmed_table_trigger on public.guest_members;
create trigger guest_members_confirmed_table_trigger
before insert or update of table_id, confirmed_table_id on public.guest_members
for each row execute function public.validate_guest_member_confirmed_table();
