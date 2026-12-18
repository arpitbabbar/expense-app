-- 18 Dec 2026: removing people and leaving a group.
-- Paste into Supabase → SQL Editor → Run. Safe to run more than once. (Already included in schema.sql.)
--  1. People who were removed / left lose access to the group.
--  2. You can mark yourself as having left.
--  3. The invite link brings a removed / left person back as the same person.

create or replace function public.is_member(gid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.members m
    where m.group_id = gid and m.user_id = auth.uid() and not m.deleted and not m.left_group
  );
$$;

drop policy if exists "Members edit people" on public.members;
create policy "Members edit people" on public.members for update to authenticated
  using (public.is_member(group_id) or public.created_group(group_id))
  with check (public.is_member(group_id) or public.created_group(group_id) or user_id = (select auth.uid()));  -- last part: you can leave

create or replace function public.join_group(invite text, member uuid default null, display_name text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare g public.groups; me uuid := auth.uid(); mid uuid;
begin
  if me is null then raise exception 'Sign in first'; end if;
  select * into g from public.groups where code = invite and not deleted and kind <> 'personal';
  if g.id is null then raise exception 'This invite link is not valid any more'; end if;
  -- Already in it, or removed / left earlier: (re)activate that same row
  select id into mid from public.members where group_id = g.id and user_id = me order by deleted, left_group limit 1;
  if mid is not null then
    update public.members set left_group = false, deleted = false where id = mid and (left_group or deleted);
    if found then update public.groups set updated_at = clock_timestamp() where id = g.id; end if;
    return g.id;
  end if;
  if (select count(*) from public.members where group_id = g.id and not deleted) >= 50 then
    raise exception 'This group is full (50 people)';
  end if;
  if member is not null then
    update public.members set user_id = me, left_group = false
      where id = member and group_id = g.id and user_id is null and not deleted
      returning id into mid;
    if mid is null then raise exception 'Someone has already claimed that name'; end if;
  else
    if coalesce(trim(display_name), '') = '' then raise exception 'Enter your name'; end if;
    insert into public.members (id, group_id, name, user_id) values (gen_random_uuid(), g.id, left(trim(display_name), 30), me)
      returning id into mid;
  end if;
  update public.groups set updated_at = clock_timestamp() where id = g.id;
  return g.id;
end $$;
