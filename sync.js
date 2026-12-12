// Optional cloud sync: sign in with an emailed code, then progress is merged and kept in step across devices.
// Local storage stays the main copy so the app works offline; the cloud copy is a merge target.
import { SUPABASE_URL, SUPABASE_KEY } from './sync-config.js';

export const syncConfigured = !!(SUPABASE_URL && SUPABASE_KEY);

// ---------- merging two saved states ----------
const START_RATING = 600, STEP = 15; // keep in step with app.js
const histKey = (h) => (h.ts ? `t${h.ts}|${h.id}` : `${h.id}|${h.date}|${h.secs}|${h.correct ? 1 : 0}|${h.r}`);
const uniq = (a) => [...new Set(a)];

function streakFrom(dates, end) {
  // count consecutive days ending at `end` that appear in `dates`
  const set = new Set(dates); let n = 0; const d = new Date(end + 'T12:00:00');
  while (set.has(d.toLocaleDateString('en-CA'))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

export function mergeStates(a, b) {
  if (!b) return a; if (!a) return b;
  // a reset or import on one device throws away anything older from the other
  if ((a.resetAt || 0) > (b.updatedAt || 0)) return a;
  if ((b.resetAt || 0) > (a.updatedAt || 0)) return b;
  // the more recently changed copy wins on single values (settings, rating base, repeat schedule)
  const [base, other] = (a.updatedAt || 0) >= (b.updatedAt || 0) ? [a, b] : [b, a];
  const out = JSON.parse(JSON.stringify(base));
  const seen = new Set((base.history || []).map(histKey));
  const extra = [];
  let ratingAdj = 0;
  for (const h of other.history || []) {
    // each puzzle moves the rating by a fixed step, so replay the other device's puzzles on top of this rating
    if (!seen.has(histKey(h))) { extra.push(h); seen.add(histKey(h)); ratingAdj += h.correct ? STEP : -STEP; }
  }
  if (extra.length) {
    out.history = [...(base.history || []), ...extra].map((h, i) => [h, i])
      .sort((x, y) => (x[0].date < y[0].date ? -1 : x[0].date > y[0].date ? 1 : ((x[0].ts || 0) - (y[0].ts || 0)) || x[1] - y[1]))
      .map((x) => x[0]);
    out.rating = Math.max(100, (base.rating || START_RATING) + ratingAdj);
  }
  out.solved = uniq([...(base.solved || []), ...(other.solved || [])]);
  out.repeats = { ...(other.repeats || {}), ...(base.repeats || {}) };
  out.notes = { ...(other.notes || {}), ...(base.notes || {}) };
  const sk = (s) => `${s.date}|${s.solved}|${s.tried}`;
  const sp = new Set((base.speed || []).map(sk));
  out.speed = [...(base.speed || []), ...(other.speed || []).filter((s) => !sp.has(sk(s)))].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const bm = base.mg || {}, om = other.mg || {};
  out.mg = { ...bm, learned: uniq([...(bm.learned || []), ...(om.learned || [])]), lastDate: [bm.lastDate, om.lastDate].filter(Boolean).sort().pop() || null };
  // streak: rebuild from both devices' play days
  const last = [base.lastSession, other.lastSession].filter(Boolean).sort().pop() || null;
  if (last) {
    const days = [...(out.history || []).map((h) => h.date), base.lastSession, other.lastSession].filter(Boolean);
    const cand = [streakFrom(days, last)];
    if (base.lastSession === last) cand.push(base.streak || 0);
    if (other.lastSession === last) cand.push(other.streak || 0);
    out.streak = Math.max(...cand);
  }
  out.lastSession = last;
  out.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
  const ra = Math.max(a.resetAt || 0, b.resetAt || 0); if (ra) out.resetAt = ra;
  return out;
}

// ---------- cloud ----------
let client = null, user = null, hooks = null, timer = null, running = null, pendingAgain = false;
let status = { state: 'off', at: null, msg: '' };
const setStatus = (s) => { status = { ...status, ...s }; hooks && hooks.onStatus(status, user); };
export const getStatus = () => ({ ...status, email: user && user.email });

function loadSdk() {
  if (window.supabase) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor-supabase.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}

export async function initSync(h) {
  hooks = h;
  if (!syncConfigured) { setStatus({ state: 'unconfigured' }); return; }
  try { await loadSdk(); } catch (e) { setStatus({ state: 'error', msg: 'Could not load sync (offline?)' }); return; }
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'gmPuzzles.auth' },
  });
  client.auth.onAuthStateChange((_ev, session) => {
    const was = user && user.id; user = session ? session.user : null;
    if (!user) setStatus({ state: 'signedOut' });
    else if (was !== user.id) { setStatus({ state: 'signedIn' }); syncNow(); }
  });
  const { data } = await client.auth.getSession();
  user = data.session ? data.session.user : null;
  setStatus({ state: user ? 'signedIn' : 'signedOut' });
  if (user) syncNow();
}

export async function sendCode(email) {
  const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw error;
}
export async function verifyCode(email, token) {
  const { error } = await client.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
}
export async function signOut() { if (client) await client.auth.signOut(); user = null; setStatus({ state: 'signedOut', at: null }); }

// push soon after a local change
export function scheduleSync(ms = 2500) { if (!user) return; clearTimeout(timer); timer = setTimeout(() => syncNow(), ms); }

export function syncNow() {
  if (!client || !user) return Promise.resolve(false);
  if (running) { pendingAgain = true; return running; }
  running = (async () => {
    if (hooks.isBusy()) { setStatus({ state: 'signedIn', msg: 'Will sync after this session' }); return false; }
    setStatus({ msg: 'Syncing…' });
    try {
      const { data: row, error } = await client.from('progress').select('data').eq('user_id', user.id).maybeSingle();
      if (error) throw error;
      if (hooks.isBusy()) return false;
      const local = hooks.getState(), cloud = row && row.data;
      const merged = cloud ? mergeStates(local, cloud) : local;
      if (JSON.stringify(merged) !== JSON.stringify(local)) hooks.setState(merged);
      if (!cloud || JSON.stringify(merged) !== JSON.stringify(cloud)) {
        const { error: e2 } = await client.from('progress').upsert({ user_id: user.id, data: merged, updated_at: new Date().toISOString() });
        if (e2) throw e2;
      }
      setStatus({ state: 'signedIn', at: Date.now(), msg: '' });
      return true;
    } catch (e) {
      console.warn('sync failed', e);
      setStatus({ state: 'signedIn', msg: navigator.onLine === false ? 'Offline. Will sync when you are back online.' : 'Sync failed. Will try again later.' });
      return false;
    }
  })().finally(() => { running = null; if (pendingAgain) { pendingAgain = false; scheduleSync(500); } });
  return running;
}
