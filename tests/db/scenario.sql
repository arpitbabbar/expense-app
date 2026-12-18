-- Arpit makes a trip, Rahul joins from the invite link, a stranger tries to snoop.
\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set B '''bbbbbbbb-0000-0000-0000-000000000002'''
\set C '''cccccccc-0000-0000-0000-000000000003'''
insert into auth.users (id) values (:A), (:B), (:C);

create or replace function pg_temp.act(u uuid) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', coalesce(u::text, ''), false); end $$;
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if; raise notice 'ok: %', what; end $$;

set role authenticated;

-- Arpit creates "Goa" with himself + Rahul + Amit (not joined yet) and adds an expense
select pg_temp.act(:A);
insert into public.groups (id, kind, name, created_by) values ('11111111-0000-0000-0000-000000000000', 'group', 'Goa', :A);
insert into public.members (id, group_id, name, user_id) values
  ('a0000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000000', 'Arpit', :A),
  ('a0000000-0000-0000-0000-000000000002', '11111111-0000-0000-0000-000000000000', 'Rahul', null),
  ('a0000000-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000000', 'Amit', null);
insert into public.entries (id, group_id, data, edited_at) values
  ('e0000000-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000000', '{"desc":"Hotel","amount":300000}', 1000);
select pg_temp.check((select count(*) from public.entries) = 1, 'Arpit sees his expense');
-- Arpit's personal group
insert into public.groups (id, kind, name, created_by) values ('22222222-0000-0000-0000-000000000000', 'personal', 'Personal', :A);
insert into public.members (id, group_id, name, user_id) values ('a0000000-0000-0000-0000-000000000009', '22222222-0000-0000-0000-000000000000', 'Arpit', :A);
insert into public.entries (id, group_id, data, edited_at) values ('e0000000-0000-0000-0000-000000000009', '22222222-0000-0000-0000-000000000000', '{"desc":"Chai"}', 1);

-- Stranger sees nothing and can't write
select pg_temp.act(:C);
select pg_temp.check((select count(*) from public.groups) = 0, 'stranger sees no groups');
select pg_temp.check((select count(*) from public.entries) = 0, 'stranger sees no expenses');
select pg_temp.check((select count(*) from public.members) = 0, 'stranger sees no people');
do $$ begin
  insert into public.entries (id, group_id, data) values (gen_random_uuid(), '11111111-0000-0000-0000-000000000000', '{}');
  raise exception 'FAILED: stranger added an expense';
exception when insufficient_privilege then raise notice 'ok: stranger cannot add expenses';
end $$;
update public.entries set data = '{"hacked":true}' where true;
select pg_temp.check(true, 'stranger update is a no-op');

-- Invite preview + join by claiming "Rahul"
reset role;
select code as goa_code from public.groups where name = 'Goa' \gset
set role authenticated;
select pg_temp.act(:B);
select pg_temp.check(jsonb_array_length(public.group_preview(:'goa_code') -> 'members') = 3, 'preview shows 3 names');
select pg_temp.check(public.group_preview('nope') is null, 'bad code shows nothing');
select pg_temp.check(public.join_group(:'goa_code', 'a0000000-0000-0000-0000-000000000002') = '11111111-0000-0000-0000-000000000000', 'Rahul joins by claiming his name');
select pg_temp.check((select count(*) from public.entries) = 1, 'Rahul now sees the Goa expense (not the personal one)');
select pg_temp.check((select data->>'hacked' from public.entries where id = 'e0000000-0000-0000-0000-000000000001') is null, 'stranger did not change anything');

-- Newer edit wins, older edit is ignored
update public.entries set data = '{"desc":"Old edit"}', edited_at = 500 where id = 'e0000000-0000-0000-0000-000000000001';
select pg_temp.check((select data->>'desc' from public.entries where id = 'e0000000-0000-0000-0000-000000000001') = 'Hotel', 'older edit ignored');
update public.entries set data = '{"desc":"Hotel (2 nights)"}', edited_at = 2000 where id = 'e0000000-0000-0000-0000-000000000001';
select pg_temp.check((select data->>'desc' from public.entries where id = 'e0000000-0000-0000-0000-000000000001') = 'Hotel (2 nights)', 'newer edit applied');
select pg_temp.check((select updated_by from public.entries where id = 'e0000000-0000-0000-0000-000000000001') = :B, 'server records who edited');

-- Rahul can't attach the stranger to "Amit", can't move an expense to another group, can't add people to Arpit's personal group
update public.members set user_id = :C where id = 'a0000000-0000-0000-0000-000000000003';
reset role;
select pg_temp.check((select user_id from public.members where id = 'a0000000-0000-0000-0000-000000000003') is null, 'cannot attach another account to a name');
set role authenticated;
select pg_temp.act(:B);
do $$ begin
  insert into public.members (id, group_id, name) values (gen_random_uuid(), '22222222-0000-0000-0000-000000000000', 'Sneaky');
  raise exception 'FAILED: joined a personal group';
exception when insufficient_privilege then raise notice 'ok: personal group stays private';
end $$;
select pg_temp.check(public.group_preview((select code from public.groups where id = '22222222-0000-0000-0000-000000000000')) is null, 'personal group has no invite');

-- Stranger tries to claim Rahul's (already claimed) name, then joins as a new person
select pg_temp.act(:C);
do $$ begin
  perform public.join_group((select code from public.groups limit 0), null, null);
exception when others then raise notice 'ok: bad join rejected (%)', sqlerrm;
end $$;
do $$ declare c text; begin
  reset role; select code into c from public.groups where name = 'Goa'; set role authenticated;
  perform public.join_group(c, 'a0000000-0000-0000-0000-000000000002');
  raise exception 'FAILED: claimed a taken name';
exception when raise_exception then
  if sqlerrm like 'FAILED%' then raise; end if;
  raise notice 'ok: taken name refused (%)', sqlerrm;
end $$;
select public.join_group(:'goa_code', null, 'Chetan');
select pg_temp.check((select count(*) from public.members where group_id = '11111111-0000-0000-0000-000000000000') = 4, 'new person added by name');
select pg_temp.check(public.join_group(:'goa_code', null, 'Again') is not null and (select count(*) from public.members where group_id = '11111111-0000-0000-0000-000000000000') = 4, 'joining twice is harmless');

-- Capture link + inbox
select pg_temp.act(:A);
select public.new_capture_token() as tok \gset
reset role;
select pg_temp.check((select token_hash from public.capture_tokens where user_id = :A) = encode(sha256(convert_to(:'tok', 'UTF8')), 'hex'), 'only the fingerprint is stored');
insert into public.inbox (user_id, text, source) values (:A, 'Sent Rs.500 to SWIGGY', 'sms');
set role authenticated;
select pg_temp.act(:B);
select pg_temp.check((select count(*) from public.take_inbox()) = 0, 'Rahul cannot take Arpit''s inbox');
select pg_temp.act(:A);
select pg_temp.check((select count(*) from public.take_inbox()) = 1, 'Arpit picks up his message');
select pg_temp.check((select count(*) from public.take_inbox()) = 0, '…and it is gone from the server');
do $$ begin
  perform * from public.inbox;
  raise exception 'FAILED: inbox readable directly';
exception when insufficient_privilege then raise notice 'ok: inbox table locked';
end $$;

-- Removing people, leaving, and coming back
select pg_temp.act(:A);
update public.members set left_group = true where id = 'a0000000-0000-0000-0000-000000000002';
select pg_temp.act(:B);
select pg_temp.check(not public.is_member('11111111-0000-0000-0000-000000000000'), 'removed Rahul is out');
select pg_temp.check((select count(*) from public.entries where group_id = '11111111-0000-0000-0000-000000000000') = 0, 'removed Rahul no longer sees expenses');
select pg_temp.check((select left_group from public.members where id = 'a0000000-0000-0000-0000-000000000002'), 'removed Rahul can see that he was removed');
do $$ begin
  insert into public.entries (id, group_id, data) values (gen_random_uuid(), '11111111-0000-0000-0000-000000000000', '{}');
  raise exception 'FAILED: removed member added an expense';
exception when insufficient_privilege then raise notice 'ok: removed member cannot add expenses';
end $$;
update public.members set left_group = false where id = 'a0000000-0000-0000-0000-000000000002';
select pg_temp.check(not public.is_member('11111111-0000-0000-0000-000000000000'), 'removed Rahul cannot undo it himself');
select pg_temp.check(public.join_group(:'goa_code') = '11111111-0000-0000-0000-000000000000', 'invite link brings Rahul back');
select pg_temp.check(public.is_member('11111111-0000-0000-0000-000000000000')
  and (select count(*) from public.members where group_id = '11111111-0000-0000-0000-000000000000' and user_id = :B) = 1, '…as the same person, not a duplicate');
update public.members set left_group = true where user_id = :B and group_id = '11111111-0000-0000-0000-000000000000';
select pg_temp.check(not public.is_member('11111111-0000-0000-0000-000000000000'), 'Rahul can leave by himself');
select public.join_group(:'goa_code');
select pg_temp.check(public.is_member('11111111-0000-0000-0000-000000000000'), 'and rejoin');
select pg_temp.act(:A);

-- Invite reset
select pg_temp.check(public.reset_invite('11111111-0000-0000-0000-000000000000') <> :'goa_code', 'new invite code');
select pg_temp.check(public.group_preview(:'goa_code') is null, 'old invite stops working');

-- Rahul deletes his account: his name stays in the trip, unlinked
select pg_temp.act(:B);
select public.delete_my_account();
reset role;
select pg_temp.check((select user_id from public.members where id = 'a0000000-0000-0000-0000-000000000002') is null, 'deleted account: name kept, unlinked');
select pg_temp.check((select count(*) from public.entries where group_id = '11111111-0000-0000-0000-000000000000') = 1, 'expenses kept for the others');

-- The app syncs with upserts (insert … on conflict do update): new group, then edits, as the phone does it
set role authenticated;
select pg_temp.act(:A);
insert into public.groups (id, kind, name, created_by) values ('33333333-0000-0000-0000-000000000000', 'group', 'Flat', :A)
  on conflict (id) do update set name = excluded.name;
insert into public.members (id, group_id, name, user_id) values
  ('b0000000-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000000', 'Arpit', :A),
  ('b0000000-0000-0000-0000-000000000002', '33333333-0000-0000-0000-000000000000', 'Karan', null)
  on conflict (id) do update set name = excluded.name;
insert into public.groups (id, kind, name, created_by) values ('33333333-0000-0000-0000-000000000000', 'group', 'Flat 302', :A)
  on conflict (id) do update set name = excluded.name;
insert into public.entries (id, group_id, data, edited_at) values ('e0000000-0000-0000-0000-000000000033', '33333333-0000-0000-0000-000000000000', '{"desc":"Wifi"}', 10)
  on conflict (id) do update set data = excluded.data, edited_at = excluded.edited_at;
insert into public.entries (id, group_id, data, edited_at) values ('e0000000-0000-0000-0000-000000000033', '33333333-0000-0000-0000-000000000000', '{"desc":"Wifi Dec"}', 20)
  on conflict (id) do update set data = excluded.data, edited_at = excluded.edited_at;
select pg_temp.check((select name from public.groups where id = '33333333-0000-0000-0000-000000000000') = 'Flat 302', 'upsert: group renamed');
select pg_temp.check((select data->>'desc' from public.entries where id = 'e0000000-0000-0000-0000-000000000033') = 'Wifi Dec', 'upsert: expense edited');
select pg_temp.act(:C);
do $$ begin
  insert into public.groups (id, kind, name, created_by) values ('33333333-0000-0000-0000-000000000000', 'group', 'Pwned', 'cccccccc-0000-0000-0000-000000000003')
    on conflict (id) do update set name = excluded.name;
  raise exception 'FAILED: stranger renamed a group by upsert';
exception when insufficient_privilege or unique_violation then raise notice 'ok: stranger upsert refused (%)', sqlerrm;
end $$;
do $$ begin
  insert into public.entries (id, group_id, data, edited_at) values ('e0000000-0000-0000-0000-000000000033', '33333333-0000-0000-0000-000000000000', '{"desc":"x"}', 99)
    on conflict (id) do update set data = excluded.data;
  raise exception 'FAILED: stranger edited an expense by upsert';
exception when insufficient_privilege then raise notice 'ok: stranger expense upsert refused';
end $$;
reset role;
select pg_temp.check((select name from public.groups where id = '33333333-0000-0000-0000-000000000000') = 'Flat 302', 'group unchanged by stranger');

-- Invite by email, no duplicate people, moving a guest account into an email account
reset role;
insert into auth.users (id, email, email_confirmed_at, is_anonymous) values
  ('dddddddd-0000-0000-0000-000000000004', 'Avesh@Example.com', now(), false),
  ('ffffffff-0000-0000-0000-000000000006', 'frank@example.com', now(), false),
  ('eeeeeeee-0000-0000-0000-000000000005', null, null, true),
  ('99999999-0000-0000-0000-000000000009', 'nobody@example.com', null, false);
update auth.users set email = 'arpit@example.com', email_confirmed_at = now() where id = :A;
select code as flat_code from public.groups where id = '33333333-0000-0000-0000-000000000000' \gset
set role authenticated;
select pg_temp.act(:A);
insert into public.members (id, group_id, name, email) values ('b0000000-0000-0000-0000-000000000003', '33333333-0000-0000-0000-000000000000', 'Avesh', ' Avesh@Example.COM ');
select pg_temp.check((select email from public.members where id = 'b0000000-0000-0000-0000-000000000003') = 'avesh@example.com', 'emails are stored lower case');
select pg_temp.act('ffffffff-0000-0000-0000-000000000006');
select pg_temp.check((select bool_and((m->>'reserved')::boolean) from jsonb_array_elements(public.group_preview(:'flat_code') -> 'members') m where m->>'name' = 'Avesh'), 'preview: Avesh is kept for his email');
select pg_temp.check(public.group_preview(:'flat_code')::text not like '%example.com%', 'preview never shows emails');
do $$ declare c text; begin
  reset role; select code into c from public.groups where id = '33333333-0000-0000-0000-000000000000'; set role authenticated;
  perform public.join_group(c, 'b0000000-0000-0000-0000-000000000003');
  raise exception 'FAILED: took a name invited for another email';
exception when raise_exception then if sqlerrm like 'FAILED%' then raise; end if; raise notice 'ok: invited name kept (%)', sqlerrm;
end $$;
do $$ declare c text; begin
  reset role; select code into c from public.groups where id = '33333333-0000-0000-0000-000000000000'; set role authenticated;
  perform public.join_group(c, null, 'avesh');
  raise exception 'FAILED: typed an invited name';
exception when raise_exception then if sqlerrm like 'FAILED%' then raise; end if; raise notice 'ok: typing an invited name refused (%)', sqlerrm;
end $$;
select public.join_group(:'flat_code', null, ' karan ');
select pg_temp.check((select user_id from public.members where id = 'b0000000-0000-0000-0000-000000000002') = 'ffffffff-0000-0000-0000-000000000006'
  and (select count(*) from public.members where group_id = '33333333-0000-0000-0000-000000000000') = 3, 'typing a name that is there claims it, no duplicate');
select pg_temp.act('99999999-0000-0000-0000-000000000009');
do $$ declare c text; begin
  reset role; select code into c from public.groups where id = '33333333-0000-0000-0000-000000000000'; set role authenticated;
  perform public.join_group(c, null, 'Karan');
  raise exception 'FAILED: second Karan';
exception when raise_exception then if sqlerrm like 'FAILED%' then raise; end if; raise notice 'ok: name of someone who joined refused (%)', sqlerrm;
end $$;
select pg_temp.check(public.claim_invites() = 0, 'unverified email claims nothing');
select pg_temp.act('dddddddd-0000-0000-0000-000000000004');
select pg_temp.check(not public.is_member('33333333-0000-0000-0000-000000000000'), 'Avesh not in yet');
select pg_temp.check(public.claim_invites() = 1, 'Avesh signs in: added to the group he was invited to');
select pg_temp.check(public.is_member('33333333-0000-0000-0000-000000000000')
  and (select user_id from public.members where id = 'b0000000-0000-0000-0000-000000000003') = 'dddddddd-0000-0000-0000-000000000004', '…as the Avesh that was added');
select pg_temp.check(public.claim_invites() = 0, 'claiming again does nothing');
select pg_temp.check((select count(*) from public.members where group_id = '33333333-0000-0000-0000-000000000000') = 3, 'still no duplicates');

-- A guest (joined without email) on Arpit's phone, in Flat 302 and in a trip of its own
select pg_temp.act('eeeeeeee-0000-0000-0000-000000000005');
select public.join_group(:'flat_code', null, 'Arpit (phone 2)');
insert into public.groups (id, kind, name, created_by) values ('44444444-0000-0000-0000-000000000000', 'group', 'Manali', 'eeeeeeee-0000-0000-0000-000000000005');
insert into public.members (id, group_id, name, user_id) values ('c0000000-0000-0000-0000-000000000001', '44444444-0000-0000-0000-000000000000', 'Arpit', 'eeeeeeee-0000-0000-0000-000000000005');
select public.start_merge() as ticket \gset
select pg_temp.act(:A);
do $$ begin
  perform public.start_merge();
  raise exception 'FAILED: email account handed out a ticket';
exception when raise_exception then if sqlerrm like 'FAILED%' then raise; end if; raise notice 'ok: only guests can be moved';
end $$;
select pg_temp.check(public.finish_merge('wrong') = '[]'::jsonb, 'wrong ticket does nothing');
select public.finish_merge(:'ticket') as pairs \gset
select pg_temp.check(jsonb_array_length(:'pairs'::jsonb) = 1 and (:'pairs'::jsonb -> 0 ->> 'into') = 'b0000000-0000-0000-0000-000000000001', 'both were in Flat 302: app is told to merge the two names');
select pg_temp.check(public.is_member('44444444-0000-0000-0000-000000000000') and public.created_group('44444444-0000-0000-0000-000000000000'), 'guest''s own trip moved to Arpit');
select pg_temp.check(public.finish_merge(:'ticket') = '[]'::jsonb, 'ticket works once');
reset role;
select pg_temp.check(not exists (select 1 from auth.users where id = 'eeeeeeee-0000-0000-0000-000000000005'), 'guest account deleted');
select pg_temp.check((select user_id from public.members where name = 'Arpit (phone 2)') is null, 'guest''s copy in Flat 302 unlinked');
select pg_temp.check((select count(*) from public.members where group_id = '33333333-0000-0000-0000-000000000000' and user_id = :A) = 1, 'Arpit is in Flat 302 once');
set role authenticated;
select pg_temp.act(:A);
update public.groups set created_by = 'ffffffff-0000-0000-0000-000000000006' where id = '44444444-0000-0000-0000-000000000000';
update public.members set user_id = 'ffffffff-0000-0000-0000-000000000006' where id = 'c0000000-0000-0000-0000-000000000001';
reset role;
select pg_temp.check((select created_by from public.groups where id = '44444444-0000-0000-0000-000000000000') = :A
  and (select user_id from public.members where id = 'c0000000-0000-0000-0000-000000000001') = :A, 'app users still cannot move groups or people between accounts');

-- AI usage counter: only the server (service role) may call it
set role authenticated;
select pg_temp.act(:A);
do $$ begin
  perform public.ai_bump('aaaaaaaa-0000-0000-0000-000000000001');
  raise exception 'FAILED: app users can bump AI usage';
exception when insufficient_privilege then raise notice 'ok: ai_bump is server-only';
end $$;
reset role;
set role service_role;
select pg_temp.check(public.ai_bump('aaaaaaaa-0000-0000-0000-000000000001') = 1, 'first AI call counted');
select pg_temp.check(public.ai_bump('aaaaaaaa-0000-0000-0000-000000000001') = 2, 'second AI call counted');
reset role;
