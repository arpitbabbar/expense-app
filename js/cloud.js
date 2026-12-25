// Account + sharing (Supabase). The phone always saves first and works offline;
// when signed in, changes are sent to the group and friends' changes come back.
// One row per group / person / expense. If two phones edit the same expense, the newer edit wins.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as S from './store.js';

const db = SUPABASE_URL && SUPABASE_KEY && typeof window !== 'undefined' && window.supabase
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'hisaab-auth' },
  })
  : null;

let user = null;
let status = 'idle';     // idle | syncing | offline | error
let errorMsg = '';
let running = false, again = false, debounce = null;
const OVERLAP = 120000;  // re-read the last 2 minutes each time (rows committed late are never missed)
const PAGE = 1000;
const changeFns = new Set();
const emit = () => changeFns.forEach(f => f());

export const cloud = {
  configured: () => !!db,
  user: () => user,
  isAnon: () => !!user?.is_anonymous,
  email: () => user?.email || '',
  status: () => status,
  error: () => errorMsg,
  onChange: fn => changeFns.add(fn),
  init, sendCode, verifyCode, addEmail, verifyAddEmail, startMerge, finishMerge, signOut, deleteAccount,
  sync, idle, queue, invoke, preview, join, claimInvites, resetInvite, newCaptureToken, stopCapture, inviteCode,
};

async function init() {
  if (!db) return;
  const { data } = await db.auth.getSession();
  setUser(data.session?.user || null);
  db.auth.onAuthStateChange((_e, session) => setUser(session?.user || null));
  addEventListener('online', () => sync());
  addEventListener('offline', () => { status = 'offline'; emit(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 60000);
  S.subscribe(() => { if (Object.keys(S.state.dirty).length) queue(); });  // only when something is waiting to be sent
  sync();
}

function setUser(u) {
  const before = user?.id;
  user = u;
  if (u && S.state.cloud?.userId !== u.id) {
    if (S.state.cloud?.userId) {
      // Another account signed in on this phone: its data isn't ours to mix in
      const { profile, settings } = S.state;
      S.replaceState({ profile, settings });
    }
    S.state.cloud = { userId: u.id, cursor: null };
    // Everything made on this phone before signing in becomes yours
    for (const mid of Object.values(S.state.me)) {
      const m = S.state.members[mid];
      if (m && m.userId !== u.id) S.updateMember(mid, { userId: u.id });
    }
    S.save();
  }
  emit();  // also when the same account changes (e.g. an email was added)
  if (u && before !== u.id) sync();
}

/* ------------------------------ Sign in ------------------------------ */

async function sendCode(email, { create = true } = {}) {
  const { error } = await db.auth.signInWithOtp({ email, options: { shouldCreateUser: create } });
  if (error) throw new Error(friendly(error));
}
async function verifyCode(email, code) {
  const { error } = await db.auth.verifyOtp({ email, token: String(code).trim(), type: 'email' });
  if (error) throw new Error(friendly(error));
}
/** Guest account (joined without email in an older version): attach an email to keep it.
 *  Throws an error with code 'exists' when that email already has its own account (then use startMerge). */
async function addEmail(email) {
  const { error } = await db.auth.updateUser({ email });
  if (!error) return;
  if (error.code === 'email_exists' || /already (been )?(registered|exists)|already in use/i.test(error.message)) {
    throw Object.assign(new Error('You already have an account with this email'), { code: 'exists' });
  }
  throw new Error(friendly(error));
}
async function verifyAddEmail(email, code) {
  const { error } = await db.auth.verifyOtp({ email, token: String(code).trim(), type: 'email_change' });
  if (error) throw new Error(friendly(error));
  await db.auth.refreshSession().catch(() => {});
  sync();
}
/** The email already has an account: sign in to it and bring this phone's guest account along.
 *  Step 1: send everything up, get a one-time ticket, email a sign-in code. */
async function startMerge(email) {
  await sync();
  const { data, error } = await db.rpc('start_merge');
  if (error) throw new Error(friendly(error));
  S.state.settings.mergeTicket = data;
  S.save();
  await sendCode(email, { create: false });
}
/** Step 2 (after the code was entered): move the guest's groups into this account, then merge
 *  the two names in groups both accounts were in. Returns how many names were merged. */
async function finishMerge() {
  const ticket = S.state.settings.mergeTicket;
  if (!ticket || !user || user.is_anonymous) return 0;
  const { data, error } = await db.rpc('finish_merge', { ticket });
  delete S.state.settings.mergeTicket;
  S.save();
  if (error) throw new Error(friendly(error));
  while (running) await new Promise(r => setTimeout(r, 150));
  S.state.cloud.cursor = null;
  await sync();
  let n = 0;
  for (const p of data || []) if (S.state.members[p.from] && S.state.members[p.into] && S.mergeMember(p.from, p.into).ok) n++;
  return n;
}
async function signOut() {
  await sync();
  await db.auth.signOut();
  const { settings } = S.state;
  S.replaceState({ settings });  // the data stays safe in the account
}
async function deleteAccount() {
  const { error } = await db.rpc('delete_my_account');
  if (error) throw new Error(friendly(error));
  await db.auth.signOut();
  S.replaceState({});
}
function friendly(error) {
  const m = error?.message || String(error);
  if (/rate limit|too many/i.test(m)) return 'Too many tries. Wait a minute and try again.';
  if (/expired|invalid/i.test(m) && /otp|token|code/i.test(m)) return 'That code is wrong or has expired.';
  if (/fetch|network/i.test(m)) return 'No internet connection.';
  if (['42703', '42883', 'PGRST202', 'PGRST204'].includes(error?.code) || /schema cache|column .* does not exist/i.test(m))
    return 'The server needs the latest database update (run supabase/schema.sql in Supabase → SQL Editor). Your data is safe on this phone.';
  return m;
}

/* ------------------------------ Groups: invites ------------------------------ */

async function inviteCode(gid) {
  const { data, error } = await db.from('groups').select('code').eq('id', gid).maybeSingle();
  if (error) throw new Error(friendly(error));
  return data?.code || null;
}
async function preview(code) {
  const { data, error } = await db.rpc('group_preview', { invite: code });
  if (error) throw new Error(friendly(error));
  return data;
}
/** Signed in with an email someone added you with: you're put in those groups. Returns how many. */
async function claimInvites() {
  if (!db || !user || user.is_anonymous) return 0;
  const { data, error } = await db.rpc('claim_invites');
  if (error) { console.warn('claim_invites', error.message); return 0; }  // e.g. database not updated yet
  if (data > 0) S.state.cloud.cursor = null;  // fetch those groups in full
  return data || 0;
}
async function join(code, memberId, name) {
  const { data, error } = await db.rpc('join_group', { invite: code, member: memberId || null, display_name: name || null });
  if (error) throw new Error(friendly(error));
  S.state.cloud.cursor = null;  // fetch the whole group
  await sync();
  return data;
}
async function resetInvite(gid) {
  const { data, error } = await db.rpc('reset_invite', { gid });
  if (error) throw new Error(friendly(error));
  return data;
}
async function newCaptureToken() {
  const { data, error } = await db.rpc('new_capture_token');
  if (error) throw new Error(friendly(error));
  return data;
}
async function stopCapture() {
  const { error } = await db.rpc('stop_capture');
  if (error) throw new Error(friendly(error));
}
async function invoke(name, body) {
  if (!db || !user) throw new Error('Sign in to use this');
  const { data, error } = await db.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch (e) { /* not JSON */ }
    throw new Error(msg);
  }
  return data;
}

/* ------------------------------ Sync ------------------------------ */

function queue() {
  if (!db || !user) return;
  clearTimeout(debounce);
  debounce = setTimeout(sync, 1500);
}

/** Resolves once no sync is running (and none is queued right after). */
async function idle() {
  await new Promise(r => setTimeout(r, 50));
  while (running || again) await new Promise(r => setTimeout(r, 150));
}

async function sync() {
  if (!db || !user) return;
  if (running) { again = true; return; }
  if (!navigator.onLine) { status = 'offline'; emit(); return; }
  if (!S.state.cloud) S.state.cloud = { userId: user.id, cursor: null };
  running = true; status = 'syncing'; emit();
  try {
    await push();
    await claimInvites();
    const changed = await pull();
    await takeInbox();
    status = 'idle'; errorMsg = '';
    S.state.cloud.lastSync = Date.now();
    S.save();
    if (changed) emit();
  } catch (e) {
    status = navigator.onLine ? 'error' : 'offline';
    errorMsg = friendly(e);
    console.warn('sync', e);
  } finally {
    running = false;
    emit();
    if (again) { again = false; setTimeout(sync, 300); }
  }
}

const rowOf = {
  group: g => ({ id: g.id, kind: g.kind, name: g.name, emoji: g.emoji || '', currency: g.currency, simplify: g.simplify !== false, deleted: !!g.deleted, created_by: user.id }),
  member: m => ({ id: m.id, group_id: m.groupId, name: m.name, user_id: m.userId || null, upi: m.upi || '', email: m.email || '', left_group: !!m.left, deleted: !!m.deleted }),
  entry: e => { const { log, ...rest } = e; return { id: e.id, group_id: e.groupId, data: { ...rest, log: (log || []).slice(-S.LOG_MAX) }, deleted: !!e.deleted, edited_at: e.updatedAt }; },
};
const TABLE = { group: 'groups', member: 'members', entry: 'entries' };
const SOURCE = { group: 'groups', member: 'members', entry: 'entries' };

/** You in groups made on this phone must be linked to your account, or the server won't take their expenses.
 *  (Older versions forgot this for groups made while signed in.) Fix it and send those expenses again. */
function linkMe() {
  for (const [gid, mid] of Object.entries(S.state.me)) {
    const m = S.state.members[mid];
    if (!m || m.userId || m.deleted) continue;
    m.userId = user.id;
    S.markDirty('member', mid);
    for (const e of Object.values(S.state.entries)) if (e.groupId === gid) S.markDirty('entry', e.id);
  }
}

async function push() {
  linkMe();
  const started = Date.now();
  const dirty = { ...S.state.dirty };
  for (const kind of ['group', 'member', 'entry']) {           // order matters: a group before its people and expenses
    const keys = Object.keys(dirty).filter(k => k.startsWith(kind + '|'));
    if (!keys.length) continue;
    const rows = keys.map(k => S.state[SOURCE[kind]][k.slice(kind.length + 1)]).filter(Boolean).map(rowOf[kind]);
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200);
      const { error } = await db.from(TABLE[kind]).upsert(batch, { onConflict: 'id' });
      if (error) {
        // One bad row (e.g. you were removed from that group) mustn't block everything else
        for (const row of batch) {
          const { error: e1 } = await db.from(TABLE[kind]).upsert(row, { onConflict: 'id' });
          if (e1 && e1.code !== '42501') throw e1;
          if (e1) console.warn('skipped', kind, row.id, e1.message);
          done(kind, row.id, dirty, started);
        }
      } else batch.forEach(r => done(kind, r.id, dirty, started));
    }
  }
}
function done(kind, id, dirty, started) {
  const k = `${kind}|${id}`;
  if (S.state.dirty[k] === dirty[k] || S.state.dirty[k] <= started) delete S.state.dirty[k];  // not edited again meanwhile
}

async function pull() {
  const since = S.state.cloud.cursor ? new Date(Date.parse(S.state.cloud.cursor) - OVERLAP).toISOString() : '1970-01-01T00:00:00Z';
  let newest = S.state.cloud.cursor;
  let changed = false;
  for (const table of ['groups', 'members', 'entries']) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db.from(table).select('*').gt('updated_at', since).order('updated_at').range(from, from + PAGE - 1);
      if (error) throw error;
      for (const r of data) {
        if (!newest || r.updated_at > newest) newest = r.updated_at;
        if (apply(table, r)) changed = true;
      }
      if (data.length < PAGE) break;
    }
  }
  S.state.cloud.cursor = newest;
  return changed;
}

function apply(table, r) {
  if (table === 'groups') {
    if (S.state.dirty[`group|${r.id}`]) return false;
    const g = { id: r.id, kind: r.kind, name: r.name, emoji: r.emoji, currency: r.currency, simplify: r.simplify, deleted: r.deleted,
      createdAt: Date.parse(r.created_at), updatedAt: Date.parse(r.updated_at) };
    const old = S.state.groups[r.id];
    if (old && old.name === g.name && old.emoji === g.emoji && old.currency === g.currency && old.simplify === g.simplify && old.deleted === g.deleted) return false;
    S.state.groups[r.id] = { ...(old || {}), ...g };
    return true;
  }
  if (table === 'members') {
    if (r.user_id === user.id && !r.deleted) S.state.me[r.group_id] = r.id;
    if (S.state.dirty[`member|${r.id}`]) return false;
    const m = { id: r.id, groupId: r.group_id, name: r.name, email: r.email || '', userId: r.user_id, upi: r.upi, left: r.left_group, deleted: r.deleted, updatedAt: Date.parse(r.updated_at) };
    const old = S.state.members[r.id];
    if (old && old.name === m.name && (old.email || '') === m.email && old.userId === m.userId && old.upi === m.upi && old.left === m.left && !!old.deleted === m.deleted) return false;
    S.state.members[r.id] = m;
    return true;
  }
  const k = `entry|${r.id}`;
  const local = S.state.entries[r.id];
  if (S.state.dirty[k] && local && local.updatedAt > r.edited_at) return false;  // ours is newer; it'll be sent
  if (local && local.updatedAt === r.edited_at && !!local.deleted === r.deleted) { delete S.state.dirty[k]; return false; }
  S.state.entries[r.id] = S.fillChanges(local, { ...r.data, id: r.id, groupId: r.group_id, deleted: r.deleted, updatedAt: r.edited_at });
  delete S.state.dirty[k];
  return true;
}

async function takeInbox() {
  const { data, error } = await db.rpc('take_inbox');
  if (error) throw error;
  for (const r of data || []) S.addToInbox(r.text, r.source, Date.parse(r.created_at));
}
