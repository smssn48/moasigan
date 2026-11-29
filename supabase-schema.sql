-- Moasigan shared scheduling schema
-- Paste into the Supabase SQL Editor for a new project.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  owner_id uuid not null references auth.users (id) on delete cascade,
  invite_code text not null unique,
  start_date date not null,
  end_date date not null,
  start_hour smallint not null check (start_hour between 0 and 23),
  end_hour smallint not null check (end_hour between 1 and 24),
  duration_minutes smallint not null check (duration_minutes in (60, 120, 180, 240)),
  min_attendees smallint not null default 2 check (min_attendees >= 1),
  max_attendees smallint check (max_attendees is null or max_attendees >= 1),
  status text not null default 'open' check (status in ('open', 'closed')),
  confirmed_date date,
  confirmed_start_hour smallint check (confirmed_start_hour between 0 and 23),
  confirmed_attendee_names text[] not null default '{}',
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rooms_date_range_check check (end_date >= start_date and end_date <= start_date + 30),
  constraint rooms_hour_range_check check (end_hour > start_hour),
  constraint rooms_duration_in_range_check check (duration_minutes <= (end_hour - start_hour) * 60),
  constraint rooms_confirmation_consistency_check check (
    (confirmed_date is null and confirmed_start_hour is null and confirmed_at is null)
    or (confirmed_date is not null and confirmed_start_hour is not null and confirmed_at is not null)
  )
);

alter table public.rooms
  add column if not exists max_attendees smallint check (max_attendees is null or max_attendees >= 1);

create table if not exists public.room_members (
  room_id uuid not null references public.rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  is_required boolean not null default false,
  joined_at timestamptz not null default now(),
  responded_at timestamptz,
  primary key (room_id, user_id)
);

create table if not exists public.availability (
  room_id uuid not null,
  user_id uuid not null,
  meeting_date date not null,
  hour smallint not null check (hour between 0 and 23),
  primary key (room_id, user_id, meeting_date, hour),
  foreign key (room_id, user_id) references public.room_members (room_id, user_id) on delete cascade
);

create index if not exists room_members_user_id_idx on public.room_members (user_id);
create index if not exists rooms_owner_id_idx on public.rooms (owner_id);
create index if not exists availability_room_date_idx on public.availability (room_id, meeting_date);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists rooms_set_updated_at on public.rooms;
create trigger rooms_set_updated_at before update on public.rooms
for each row execute function public.set_updated_at();

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  chosen_name text;
begin
  chosen_name := coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), split_part(new.email, '@', 1), '모아시간 사용자');
  insert into public.profiles (id, display_name)
  values (new.id, left(chosen_name, 40))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_moasigan on auth.users;
create trigger on_auth_user_created_moasigan
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.is_room_member(target_room uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.room_members rm
    where rm.room_id = target_room and rm.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_room_owner(target_room uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.rooms r
    where r.id = target_room and r.owner_id = (select auth.uid())
  );
$$;

create or replace function public.generate_invite_code()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  candidate text;
  random_bytes bytea;
  i integer;
begin
  loop
    random_bytes := pg_catalog.uuid_send(pg_catalog.gen_random_uuid());
    candidate := '';
    for i in 0..5 loop
      candidate := candidate || pg_catalog.substr(alphabet, pg_catalog.get_byte(random_bytes, i) % 32 + 1, 1);
    end loop;
    if not exists (select 1 from public.rooms where invite_code = candidate) then
      return candidate;
    end if;
  end loop;
end;
$$;

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.availability enable row level security;

revoke all on public.profiles, public.rooms, public.room_members, public.availability from anon, authenticated;
grant select on public.profiles to authenticated;
grant select, update on public.rooms to authenticated;
grant select on public.room_members to authenticated;
grant select on public.availability to authenticated;

drop policy if exists profiles_read_self on public.profiles;
create policy profiles_read_self on public.profiles
for select to authenticated using (id = (select auth.uid()));

drop policy if exists rooms_read_member on public.rooms;
create policy rooms_read_member on public.rooms
for select to authenticated using (public.is_room_member(id));

drop policy if exists rooms_update_owner on public.rooms;
create policy rooms_update_owner on public.rooms
for update to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

drop policy if exists members_read_room_member on public.room_members;
create policy members_read_room_member on public.room_members
for select to authenticated using (public.is_room_member(room_id));

drop policy if exists availability_read_room_member on public.availability;
create policy availability_read_room_member on public.availability
for select to authenticated using (public.is_room_member(room_id));

create or replace function public.create_room(
  p_title text,
  p_start_date date,
  p_end_date date,
  p_start_hour smallint,
  p_end_hour smallint,
  p_duration_minutes smallint,
  p_min_attendees smallint default 2
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  room_id uuid;
  invite text;
  name_for_room text;
begin
  if caller_id is null then raise exception 'Sign in is required.'; end if;
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 80 then raise exception 'Room title must be 1 to 80 characters.'; end if;
  if p_end_date < p_start_date or p_end_date > p_start_date + 30 then raise exception 'Date range must be 1 to 31 days.'; end if;
  if p_start_hour < 0 or p_start_hour > 23 or p_end_hour < 1 or p_end_hour > 24 or p_end_hour <= p_start_hour then raise exception 'Invalid hour range.'; end if;
  if p_duration_minutes not in (60, 120, 180, 240) or p_duration_minutes > (p_end_hour - p_start_hour) * 60 then raise exception 'Invalid meeting duration.'; end if;
  if p_min_attendees < 1 then raise exception 'At least one attendee is required.'; end if;

  select display_name into name_for_room from public.profiles where id = caller_id;
  if name_for_room is null then raise exception 'Profile is missing.'; end if;
  loop
    invite := public.generate_invite_code();
    begin
      insert into public.rooms (title, owner_id, invite_code, start_date, end_date, start_hour, end_hour, duration_minutes, min_attendees)
      values (trim(p_title), caller_id, invite, p_start_date, p_end_date, p_start_hour, p_end_hour, p_duration_minutes, p_min_attendees)
      returning id into room_id;
      exit;
    exception when unique_violation then
      null;
    end;
  end loop;
  insert into public.room_members (room_id, user_id, display_name)
  values (room_id, caller_id, name_for_room);
  return room_id;
end;
$$;

create or replace function public.join_room_by_invite(p_invite_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  room_row public.rooms%rowtype;
  name_for_room text;
  member_count integer;
begin
  if caller_id is null then raise exception 'Sign in is required.'; end if;
  select r.* into room_row from public.rooms r
  where r.invite_code = upper(trim(p_invite_code)) and r.status = 'open'
  for update;
  if room_row.id is null then raise exception 'Invite code was not found or the room is closed.'; end if;
  if exists (select 1 from public.room_members m where m.room_id = room_row.id and m.user_id = caller_id) then
    return room_row.id;
  end if;
  select count(*) into member_count from public.room_members m where m.room_id = room_row.id;
  if room_row.max_attendees is not null and member_count >= room_row.max_attendees then
    raise exception 'This room has reached its maximum number of attendees.';
  end if;
  select display_name into name_for_room from public.profiles where id = caller_id;
  insert into public.room_members (room_id, user_id, display_name)
  values (room_row.id, caller_id, name_for_room)
  on conflict (room_id, user_id) do nothing;
  return room_row.id;
end;
$$;

create or replace function public.update_my_display_name(p_display_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare caller_id uuid := (select auth.uid());
begin
  if caller_id is null then raise exception 'Sign in is required.'; end if;
  if char_length(trim(coalesce(p_display_name, ''))) not between 1 and 40 then raise exception 'Name must be 1 to 40 characters.'; end if;
  update public.profiles set display_name = trim(p_display_name) where id = caller_id;
  update public.room_members set display_name = trim(p_display_name) where user_id = caller_id;
end;
$$;

create or replace function public.my_rooms_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then raise exception 'Sign in is required.'; end if;
  return coalesce((
    select jsonb_agg(room_data order by updated_at desc)
    from (
      select r.updated_at,
        jsonb_build_object(
          'id', r.id::text,
          'title', r.title,
          'startDate', r.start_date::text,
          'endDate', r.end_date::text,
          'startHour', r.start_hour,
          'endHour', r.end_hour,
          'duration', r.duration_minutes,
          'slotSizeMinutes', 60,
          'minPeople', r.min_attendees,
          'maxPeople', r.max_attendees,
          'owner', owner_member.display_name,
          'ownerId', r.owner_id::text,
          'inviteCode', r.invite_code,
          'closed', r.status = 'closed',
          'createdAt', r.created_at,
          'confirmed', case when r.confirmed_date is null then null else jsonb_build_object(
            'date', r.confirmed_date::text,
            'start', r.confirmed_start_hour,
            'attendeeNames', to_jsonb(r.confirmed_attendee_names),
            'confirmedAt', r.confirmed_at
          ) end,
          'members', (
            select coalesce(jsonb_agg(
              jsonb_build_object(
                'id', m.user_id::text,
                'name', m.display_name,
                'required', m.is_required,
                'respondedAt', m.responded_at,
                'availability', coalesce((
                  select jsonb_object_agg(day_slots.day_key, day_slots.hours)
                  from (
                    select a.meeting_date::text as day_key, jsonb_agg(a.hour order by a.hour) as hours
                    from public.availability a
                    where a.room_id = r.id and a.user_id = m.user_id
                    group by a.meeting_date
                  ) day_slots
                ), '{}'::jsonb)
              ) order by m.joined_at
            ), '[]'::jsonb)
            from public.room_members m where m.room_id = r.id
          )
        ) as room_data
      from public.rooms r
      left join public.room_members owner_member on owner_member.room_id = r.id and owner_member.user_id = r.owner_id
      where public.is_room_member(r.id)
    ) visible_rooms
  ), '[]'::jsonb);
end;
$$;

drop function if exists public.set_room_availability(uuid, date, integer[]);
create or replace function public.set_room_availability(p_room_id uuid, p_availability jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare room_row public.rooms%rowtype; caller_id uuid := (select auth.uid());
begin
  if caller_id is null then raise exception 'Sign in is required.'; end if;
  if not public.is_room_member(p_room_id) then raise exception 'You are not a member of this room.'; end if;
  select * into room_row from public.rooms where id = p_room_id;
  if room_row.status <> 'open' then raise exception 'This room is closed.'; end if;
  if coalesce(jsonb_typeof(p_availability), '') <> 'object' then raise exception 'Availability must be a date-to-hours object.'; end if;
  if exists (
    select 1 from jsonb_each(p_availability) day_entry
    where day_entry.key::date < room_row.start_date or day_entry.key::date > room_row.end_date
       or jsonb_typeof(day_entry.value) <> 'array'
       or exists (
         select 1 from jsonb_array_elements_text(day_entry.value) as hour_entry(value)
         where hour_entry.value::integer < room_row.start_hour or hour_entry.value::integer >= room_row.end_hour
       )
  ) then raise exception 'Availability contains a date or hour outside the room range.'; end if;

  delete from public.availability where room_id = p_room_id and user_id = caller_id
    and meeting_date between room_row.start_date and room_row.end_date;
  insert into public.availability (room_id, user_id, meeting_date, hour)
  select p_room_id, caller_id, day_entry.key::date, distinct_hours.hour_value
  from jsonb_each(p_availability) day_entry
  cross join lateral (
    select distinct hour_entry.value::integer as hour_value
    from jsonb_array_elements_text(day_entry.value) as hour_entry(value)
  ) distinct_hours;
  update public.room_members set responded_at = now() where room_id = p_room_id and user_id = caller_id;
end;
$$;

create or replace function public.set_room_required(p_room_id uuid, p_user_id uuid, p_is_required boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can change required attendees.'; end if;
  update public.room_members set is_required = p_is_required where room_id = p_room_id and user_id = p_user_id;
  if not found then raise exception 'Room member was not found.'; end if;
end;
$$;

create or replace function public.rename_room(p_room_id uuid, p_title text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can rename this room.'; end if;
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 80 then raise exception 'Room title must be 1 to 80 characters.'; end if;
  update public.rooms set title = trim(p_title) where id = p_room_id;
end;
$$;

create or replace function public.set_room_min_attendees(p_room_id uuid, p_min_attendees smallint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  room_row public.rooms%rowtype;
  clears_confirmation boolean;
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can change minimum attendees.'; end if;
  if p_min_attendees is null or p_min_attendees < 1 then raise exception 'Minimum attendees must be at least one.'; end if;
  select * into room_row from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Room was not found.'; end if;
  if room_row.status <> 'open' then raise exception 'This room is closed.'; end if;
  if room_row.max_attendees is not null and p_min_attendees > room_row.max_attendees then
    raise exception 'Minimum attendees cannot exceed the room maximum.';
  end if;

  clears_confirmation := room_row.confirmed_date is not null
    and cardinality(room_row.confirmed_attendee_names) < p_min_attendees;
  update public.rooms set
    min_attendees = p_min_attendees,
    confirmed_date = case when clears_confirmation then null else confirmed_date end,
    confirmed_start_hour = case when clears_confirmation then null else confirmed_start_hour end,
    confirmed_attendee_names = case when clears_confirmation then '{}'::text[] else confirmed_attendee_names end,
    confirmed_at = case when clears_confirmation then null else confirmed_at end
  where id = p_room_id;
  return clears_confirmation;
end;
$$;

create or replace function public.set_room_max_attendees(p_room_id uuid, p_max_attendees smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  room_row public.rooms%rowtype;
  member_count integer;
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can change maximum attendees.'; end if;
  select * into room_row from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Room was not found.'; end if;
  if room_row.status <> 'open' then raise exception 'This room is closed.'; end if;
  if p_max_attendees is not null and p_max_attendees < 1 then raise exception 'Maximum attendees must be at least one.'; end if;
  if p_max_attendees is not null and p_max_attendees < room_row.min_attendees then
    raise exception 'Maximum attendees cannot be below the minimum attendees.';
  end if;
  select count(*) into member_count from public.room_members where room_id = p_room_id;
  if p_max_attendees is not null and p_max_attendees < member_count then
    raise exception 'Maximum attendees cannot be below the current number of room members.';
  end if;
  update public.rooms set max_attendees = p_max_attendees where id = p_room_id;
end;
$$;

create or replace function public.leave_room(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare caller_id uuid := (select auth.uid());
begin
  if caller_id is null then raise exception 'Sign in is required.'; end if;
  if not public.is_room_member(p_room_id) then raise exception 'You are not a member of this room.'; end if;
  if public.is_room_owner(p_room_id) then raise exception 'The room owner cannot leave. Close the room instead.'; end if;
  update public.rooms set confirmed_date = null, confirmed_start_hour = null,
    confirmed_attendee_names = '{}', confirmed_at = null
  where id = p_room_id and confirmed_date is not null;
  delete from public.room_members where room_id = p_room_id and user_id = caller_id;
  if not found then raise exception 'You are not a member of this room.'; end if;
end;
$$;

create or replace function public.close_room(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can close this room.'; end if;
  update public.rooms set status = 'closed' where id = p_room_id;
end;
$$;

create or replace function public.confirm_room(p_room_id uuid, p_meeting_date date, p_start_hour smallint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  room_row public.rooms%rowtype;
  attendees text[];
  attendee_count integer;
  duration_hours integer;
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can confirm a time.'; end if;
  select * into room_row from public.rooms where id = p_room_id;
  if room_row.status <> 'open' then raise exception 'This room is closed.'; end if;
  duration_hours := ceil(room_row.duration_minutes / 60.0)::integer;
  if p_meeting_date < room_row.start_date or p_meeting_date > room_row.end_date
     or p_start_hour < room_row.start_hour or p_start_hour + duration_hours > room_row.end_hour then
    raise exception 'The selected time is outside the room range.';
  end if;

  select count(*), coalesce(array_agg(m.display_name order by m.joined_at), '{}'::text[])
  into attendee_count, attendees
  from public.room_members m
  where m.room_id = p_room_id and m.responded_at is not null
    and not exists (
      select 1 from generate_series(p_start_hour, p_start_hour + duration_hours - 1) h
      where not exists (
        select 1 from public.availability a
        where a.room_id = p_room_id and a.user_id = m.user_id and a.meeting_date = p_meeting_date and a.hour = h
      )
    );
  if attendee_count < room_row.min_attendees then raise exception 'The selected time has fewer than the minimum attendees.'; end if;

  update public.rooms set confirmed_date = p_meeting_date, confirmed_start_hour = p_start_hour,
    confirmed_attendee_names = attendees, confirmed_at = now()
  where id = p_room_id;
end;
$$;

create or replace function public.cancel_room_confirmation(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the room owner can cancel the confirmed time.'; end if;
  update public.rooms set confirmed_date = null, confirmed_start_hour = null,
    confirmed_attendee_names = '{}', confirmed_at = null where id = p_room_id;
end;
$$;

revoke execute on function public.is_room_member(uuid) from public, anon;
revoke execute on function public.is_room_owner(uuid) from public, anon;
revoke execute on function public.generate_invite_code() from public, anon, authenticated;
grant execute on function public.is_room_member(uuid) to authenticated;
grant execute on function public.is_room_owner(uuid) to authenticated;

revoke execute on function public.create_room(text, date, date, smallint, smallint, smallint, smallint) from public, anon;
revoke execute on function public.join_room_by_invite(text) from public, anon;
revoke execute on function public.update_my_display_name(text) from public, anon;
revoke execute on function public.my_rooms_state() from public, anon;
revoke execute on function public.set_room_availability(uuid, jsonb) from public, anon;
revoke execute on function public.set_room_required(uuid, uuid, boolean) from public, anon;
revoke execute on function public.rename_room(uuid, text) from public, anon;
revoke execute on function public.set_room_min_attendees(uuid, smallint) from public, anon;
revoke execute on function public.set_room_max_attendees(uuid, smallint) from public, anon;
revoke execute on function public.leave_room(uuid) from public, anon;
revoke execute on function public.close_room(uuid) from public, anon;
revoke execute on function public.confirm_room(uuid, date, smallint) from public, anon;
revoke execute on function public.cancel_room_confirmation(uuid) from public, anon;

grant execute on function public.create_room(text, date, date, smallint, smallint, smallint, smallint) to authenticated;
grant execute on function public.join_room_by_invite(text) to authenticated;
grant execute on function public.update_my_display_name(text) to authenticated;
grant execute on function public.my_rooms_state() to authenticated;
grant execute on function public.set_room_availability(uuid, jsonb) to authenticated;
grant execute on function public.set_room_required(uuid, uuid, boolean) to authenticated;
grant execute on function public.rename_room(uuid, text) to authenticated;
grant execute on function public.set_room_min_attendees(uuid, smallint) to authenticated;
grant execute on function public.set_room_max_attendees(uuid, smallint) to authenticated;
grant execute on function public.leave_room(uuid) to authenticated;
grant execute on function public.close_room(uuid) to authenticated;
grant execute on function public.confirm_room(uuid, date, smallint) to authenticated;
grant execute on function public.cancel_room_confirmation(uuid) to authenticated;
