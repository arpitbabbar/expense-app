-- Hisaab: database setup for Supabase.
-- Paste all of this into Supabase → SQL Editor → New query → Run. Safe to run again.
--
-- Who can see what:
--   • A group, its people and its expenses are visible to everyone who has joined that group, nobody else.
--   • Your Personal group only ever has you in it.
--   • Captured bank messages (inbox) are yours only, and are deleted from the server once your phone has picked them up.
-- Money amounts live inside entries.data (whole paise). The app does the maths; the server just stores and shares.

/* ------------------------------ Tables ------------------------------ */

create table if not exists public.groups (
  id         uuid primary key,
  kind       text not null default 'group' check (kind in ('group', 'direct', 'personal')),
  name       text not null default '' check (char_length(name) <= 40),
  emoji      text not null default '' check (char_length(emoji) <= 8),
  currency   text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  simplify   boolean not null default true,
  code       text unique default substr(md5(random()::text || clock_timestamp()::text), 1, 10),  -- invite link code
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default clock_timestamp(),
  deleted    boolean not null default false
);

create table if not exists public.members (
  id         uuid primary key,
  group_id   uuid not null references public.groups (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 30),
  user_id    uuid references auth.users (id) on delete set null,  -- null = added by name, hasn't joined (yet)
  upi        text not null default '' check (char_length(upi) <= 60),
  left_group boolean not null default false,
  deleted    boolean not null default false,
  updated_at timestamptz not null default clock_timestamp()
);
-- Invite by email: when someone signs in with this email, they become this person automatically
alter table public.members add column if not exists email text not null default '' check (char_length(email) <= 254);
create index if not exists members_invited_email on public.members (lower(email)) where email <> '' and user_id is null;
create unique index if not exists members_one_per_user on public.members (group_id, user_id) where user_id is not null;
create index if not exists members_user on public.members (user_id);
create index if not exists members_group_updated on public.members (group_id, updated_at);

create table if not exists public.entries (
  id         uuid primary key,
  group_id   uuid not null references public.groups (id) on delete cascade,
  data       jsonb not null check (pg_column_size(data) < 20000),
  deleted    boolean not null default false,
  edited_at  bigint not null default 0,   -- when it was changed on the phone (ms); the newer edit wins
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists entries_group_updated on public.entries (group_id, updated_at);

-- Bank SMS / UPI messages sent to your personal capture link, waiting for your phone to pick them up
create table if not exists public.inbox (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  text       text not null check (char_length(text) <= 2000),
  source     text not null default 'link' check (char_length(source) <= 20),
  created_at timestamptz not null default now()
);
create index if not exists inbox_user on public.inbox (user_id, created_at);

-- Personal capture links: only a fingerprint (sha256) of the secret is stored
create table if not exists public.capture_tokens (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now()
);

-- AI helper calls per person per day (the Edge Function enforces a daily cap)
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null default current_date,
  calls   integer not null default 0,
  primary key (user_id, day)
);

-- "You already have an account with that email": a one-time ticket to move this phone's guest account into it
create table if not exists public.merge_tickets (
  token_hash text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

/* ------------------------------ Helpers ------------------------------ */

-- Is the signed-in person in this group? (security definer so policies don't loop on members)
create or replace function public.is_member(gid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.members m
    where m.group_id = gid and m.user_id = auth.uid() and not m.deleted and not m.left_group
  );
$$;

create or replace function public.created_group(gid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.groups g where g.id = gid and g.created_by = auth.uid());
$$;

-- The signed-in person's verified email (lower case), or null for guests
create or replace function public.my_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u
  where u.id = auth.uid() and coalesce(u.email, '') <> '' and u.email_confirmed_at is not null and not coalesce(u.is_anonymous, false);
$$;

-- Server time on every change (the app fetches "everything changed since …")
create or replace function public.touch_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;

-- Entries: if two phones edit the same expense, the newer edit wins (by phone time)
create or replace function public.entries_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.edited_at < old.edited_at then return null; end if;  -- older edit: ignore
    if new.group_id <> old.group_id then new.group_id := old.group_id; end if;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := clock_timestamp();
  return new;
end $$;

-- Members: nobody can attach someone else's account to a name, or take over a claimed name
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

-- Groups: the kind and creator never change after creation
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

drop trigger if exists groups_guard on public.groups;
create trigger groups_guard before insert or update on public.groups for each row execute function public.groups_guard();
drop trigger if exists members_guard on public.members;
create trigger members_guard before insert or update on public.members for each row execute function public.members_guard();
drop trigger if exists entries_guard on public.entries;
create trigger entries_guard before insert or update on public.entries for each row execute function public.entries_guard();

/* ------------------------------ Row Level Security ------------------------------ */

alter table public.groups enable row level security;
alter table public.members enable row level security;
alter table public.entries enable row level security;
alter table public.inbox enable row level security;          -- no policies: only the functions below
alter table public.capture_tokens enable row level security; -- no policies
alter table public.ai_usage enable row level security;       -- no policies
alter table public.merge_tickets enable row level security;  -- no policies

drop policy if exists "Members see the group" on public.groups;
create policy "Members see the group" on public.groups for select to authenticated
  using (public.is_member(id) or created_by = (select auth.uid()));
drop policy if exists "Create your own groups" on public.groups;
create policy "Create your own groups" on public.groups for insert to authenticated
  with check (created_by = (select auth.uid()));
drop policy if exists "Members edit the group" on public.groups;
create policy "Members edit the group" on public.groups for update to authenticated
  using (public.is_member(id) or created_by = (select auth.uid()))
  with check (public.is_member(id) or created_by = (select auth.uid()));

drop policy if exists "Members see people" on public.members;
create policy "Members see people" on public.members for select to authenticated
  using (public.is_member(group_id) or public.created_group(group_id) or user_id = (select auth.uid()));
drop policy if exists "Members add people" on public.members;
create policy "Members add people" on public.members for insert to authenticated
  with check (
    (public.is_member(group_id) or public.created_group(group_id))
    and (select kind from public.groups where id = group_id) <> 'personal'
    or (public.created_group(group_id) and user_id = (select auth.uid()))
  );
drop policy if exists "Members edit people" on public.members;
create policy "Members edit people" on public.members for update to authenticated
  using (public.is_member(group_id) or public.created_group(group_id))
  with check (public.is_member(group_id) or public.created_group(group_id) or user_id = (select auth.uid()));  -- last part: you can leave

drop policy if exists "Members see expenses" on public.entries;
create policy "Members see expenses" on public.entries for select to authenticated
  using (public.is_member(group_id));
drop policy if exists "Members add expenses" on public.entries;
create policy "Members add expenses" on public.entries for insert to authenticated
  with check (public.is_member(group_id));
drop policy if exists "Members edit expenses" on public.entries;
create policy "Members edit expenses" on public.entries for update to authenticated
  using (public.is_member(group_id)) with check (public.is_member(group_id));
-- No delete policies: deleting is a flag (deleted = true) so it can be undone and shows in the activity log.

revoke all on public.groups, public.members, public.entries, public.inbox, public.capture_tokens, public.ai_usage, public.merge_tickets from anon;
grant select, insert, update on public.groups, public.members, public.entries to authenticated;

/* ------------------------------ Invites ------------------------------ */

-- What someone sees when they open an invite link (before joining): group name + the names in it.
-- "reserved" = invited with an email that isn't yours (only that person can take that name). Emails are never shown.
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

-- Join with an invite code: either claim a name that's already there ("I'm Rahul") or add yourself.
-- Never makes a second copy of a person: typing a name that's already there claims it (or explains why not).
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

-- Signed in with an email: become the person who was added to a group with that email (every group, automatically).
-- Returns how many groups you were added to.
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

-- New invite link (the old one stops working)
create or replace function public.reset_invite(gid uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare c text := substr(md5(random()::text || clock_timestamp()::text), 1, 10);
begin
  if not public.is_member(gid) then raise exception 'Not in this group'; end if;
  update public.groups set code = c where id = gid;
  return c;
end $$;

/* ------------------------------ Capture inbox ------------------------------ */

-- Make (or replace) your personal capture link secret. Shown once; only its fingerprint is stored.
create or replace function public.new_capture_token() returns text
language plpgsql security definer set search_path = '' as $$
declare t text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  insert into public.capture_tokens (user_id, token_hash) values (auth.uid(), encode(sha256(convert_to(t, 'UTF8')), 'hex'))
    on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = now();
  return t;
end $$;

create or replace function public.stop_capture() returns void
language sql security definer set search_path = '' as $$
  delete from public.capture_tokens where user_id = auth.uid();
$$;

-- Hand your waiting captured messages to the phone and remove them from the server
create or replace function public.take_inbox() returns setof public.inbox
language sql security definer set search_path = '' as $$
  delete from public.inbox where user_id = auth.uid() returning *;
$$;

/* ------------------------------ AI helper usage ------------------------------ */

-- Count one AI helper call for a person today and return the new total (used by the parse Edge Function only)
create or replace function public.ai_bump(uid uuid) returns integer
language sql security definer set search_path = '' as $$
  insert into public.ai_usage (user_id, day, calls) values (uid, current_date, 1)
  on conflict (user_id, day) do update set calls = public.ai_usage.calls + 1
  returning calls;
$$;
revoke execute on function public.ai_bump(uuid) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.ai_bump(uuid) to service_role;
  end if;
end $$;

/* ------------------------------ Account ------------------------------ */

-- Step 1 (as the guest account on this phone): get a one-time ticket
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

-- Step 2 (after signing in with the email): move the guest's groups, inbox and capture link here, then delete the guest.
-- Returns [{group_id, from, into}] for groups both accounts were in, so the app can merge the two names.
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

-- "Delete my account": removes the login, your inbox and capture link. In groups, your name stays
-- (so friends' balances stay right) but is no longer linked to any account.
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = auth.uid();
$$;

/* ------------------------------ Permissions ------------------------------ */

revoke execute on function public.is_member(uuid), public.created_group(uuid), public.my_email(), public.group_preview(text),
  public.join_group(text, uuid, text), public.claim_invites(), public.reset_invite(uuid), public.new_capture_token(), public.stop_capture(),
  public.take_inbox(), public.start_merge(), public.finish_merge(text), public.delete_my_account() from public, anon;
grant execute on function public.is_member(uuid), public.created_group(uuid), public.my_email(), public.group_preview(text),
  public.join_group(text, uuid, text), public.claim_invites(), public.reset_invite(uuid), public.new_capture_token(), public.stop_capture(),
  public.take_inbox(), public.start_merge(), public.finish_merge(text), public.delete_my_account() to authenticated;
