-- 18 Dec 2026: invite people by email, no duplicate people, "you already have an account".
-- Paste into Supabase → SQL Editor → Run. Safe to run more than once. (Already included in schema.sql.)
--  1. People can be added with an email: signing in with that email puts you in that group as that person.
--  2. Joining from a link never makes a second copy of someone (typing a name that's there claims it).
--  3. A guest account (joined without email) can be moved into your existing email account.

-- Invite by email: when someone signs in with this email, they become this person automatically
alter table public.members add column if not exists email text not null default '' check (char_length(email) <= 254);
create index if not exists members_invited_email on public.members (lower(email)) where email <> '' and user_id is null;

-- "You already have an account with that email": a one-time ticket to move this phone's guest account into it
create table if not exists public.merge_tickets (
  token_hash text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.merge_tickets enable row level security;
revoke all on public.merge_tickets from anon;

create or replace function public.my_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u
  where u.id = auth.uid() and coalesce(u.email, '') <> '' and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false);
$$;

create or replace function public.members_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_setting('hisaab.moving', true) = 'on' and current_user <> 'authenticated' then  -- finish_merge only
    new.updated_at := clock_timestamp();
    return new;
  end if;
  new.email := lower(trim(new.email));
  if tg_op = 'INSERT' then
    if new.user_id is not null and new.user_id is distinct from auth.uid() and auth.uid() is not null then
      new.user_id := null;
    end if;
  else
    if new.user_id is distinct from old.user_id
       and not (old.user_id is null and new.user_id = auth.uid())
       and not (old.user_id = auth.uid() and new.user_id is null) then
      new.user_id := old.user_id;
    end if;
    new.group_id := old.group_id;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;

create or replace function public.groups_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.kind := old.kind;
    if not (current_setting('hisaab.moving', true) = 'on' and current_user <> 'authenticated') then
      new.created_by := old.created_by;
    end if;
    new.code := coalesce(new.code, old.code);
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;

create or replace function public.group_preview(invite text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', g.id, 'name', g.name, 'emoji', g.emoji, 'kind', g.kind, 'currency', g.currency,
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'claimed', m.user_id is not null,
                                  'reserved', m.email <> '' and m.email is distinct from public.my_email()) order by m.name)
                         from public.members m where m.group_id = g.id and not m.deleted and not m.left_group), '[]'::jsonb),
    'joined', public.is_member(g.id))
  from public.groups g
  where g.code = invite and not g.deleted and g.kind <> 'personal';
$$;

create or replace function public.join_group(invite text, member uuid default null, display_name text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare g public.groups; me uuid := auth.uid(); mine text := public.my_email(); mid uuid; m public.members;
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
  if member is null then
    if coalesce(trim(display_name), '') = '' then raise exception 'Enter your name'; end if;
    -- The same name is already in the group: that's you (or someone else, who has already joined)
    select * into m from public.members x
      where x.group_id = g.id and not x.deleted and not x.left_group and lower(trim(x.name)) = lower(trim(display_name))
      order by (x.user_id is null) desc limit 1;
    if m.id is not null and m.user_id is not null then
      raise exception '% has already joined this group. If that''s you, sign in with the email you used then.', m.name;
    end if;
    member := m.id;
  end if;
  if member is not null then
    select * into m from public.members where id = member and group_id = g.id and not deleted;
    if m.id is null then raise exception 'That name is not in this group any more'; end if;
    if m.user_id is not null then raise exception 'Someone has already claimed that name'; end if;
    if m.email <> '' and m.email is distinct from mine then
      raise exception '% was invited with a different email. Sign in with that email, or ask the group to fix it.', m.name;
    end if;
    update public.members set user_id = me, left_group = false where id = m.id and user_id is null returning id into mid;
    if mid is null then raise exception 'Someone has already claimed that name'; end if;
  else
    if (select count(*) from public.members where group_id = g.id and not deleted) >= 50 then
      raise exception 'This group is full (50 people)';
    end if;
    insert into public.members (id, group_id, name, user_id, email) values (gen_random_uuid(), g.id, left(trim(display_name), 30), me, coalesce(mine, ''))
      returning id into mid;
  end if;
  update public.groups set updated_at = clock_timestamp() where id = g.id;
  return g.id;
end $$;

create or replace function public.claim_invites() returns integer
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); mine text := public.my_email(); r record; n integer := 0;
begin
  if me is null or mine is null then return 0; end if;
  for r in select m.id, m.group_id from public.members m
           where lower(m.email) = mine and m.user_id is null and not m.deleted and not m.left_group order by m.group_id, m.id loop
    if not exists (select 1 from public.members x where x.group_id = r.group_id and x.user_id = me) then
      update public.members set user_id = me where id = r.id and user_id is null;
      update public.groups set updated_at = clock_timestamp() where id = r.group_id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

create or replace function public.start_merge() returns text
language plpgsql security definer set search_path = '' as $$
declare t text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not coalesce((select u.is_anonymous from auth.users u where u.id = auth.uid()), false) then
    raise exception 'Only a guest account can be moved';
  end if;
  delete from public.merge_tickets where user_id = auth.uid() or created_at < now() - interval '1 day';
  insert into public.merge_tickets (token_hash, user_id) values (encode(sha256(convert_to(t, 'UTF8')), 'hex'), auth.uid());
  return t;
end $$;

create or replace function public.finish_merge(ticket text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); src uuid; r record; other uuid; pairs jsonb := '[]'::jsonb;
begin
  if me is null then raise exception 'Sign in first'; end if;
  delete from public.merge_tickets where token_hash = encode(sha256(convert_to(coalesce(ticket, ''), 'UTF8')), 'hex')
    and created_at > now() - interval '1 day' returning user_id into src;
  if src is null or src = me then return pairs; end if;
  if not coalesce((select u.is_anonymous from auth.users u where u.id = src), false) then return pairs; end if;
  perform set_config('hisaab.moving', 'on', true);
  for r in select id, group_id from public.members where user_id = src loop
    select id into other from public.members where group_id = r.group_id and user_id = me limit 1;
    if other is null then
      update public.members set user_id = me where id = r.id;
    else
      update public.members set user_id = null where id = r.id;   -- both were in it: the app merges the two names
      pairs := pairs || jsonb_build_object('group_id', r.group_id, 'from', r.id, 'into', other);
    end if;
    update public.groups set updated_at = clock_timestamp() where id = r.group_id;
  end loop;
  update public.groups set created_by = me where created_by = src;
  update public.inbox set user_id = me where user_id = src;
  update public.capture_tokens set user_id = me where user_id = src and not exists (select 1 from public.capture_tokens c where c.user_id = me);
  perform set_config('hisaab.moving', '', true);
  delete from auth.users where id = src;
  return pairs;
end $$;

revoke execute on function public.my_email(), public.claim_invites(), public.start_merge(), public.finish_merge(text) from public, anon;
grant execute on function public.my_email(), public.claim_invites(), public.start_merge(), public.finish_merge(text) to authenticated;
