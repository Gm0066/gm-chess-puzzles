import { Chess } from './chess.js';
import { syncConfigured, initSync, signInOrUp, setPassword, signOut, scheduleSync, syncNow, getStatus, linkErrorInUrl } from './sync.js';

const VERSION = '2026-12-23.1';

// ---------- constants from the spec ----------
const SESSION_SECS = 600, WARM_END = 60, PUZZLE_END = 480, MAX_PUZZLES = 10;
const SPEED_SECS = 180, HINT_AFTER = 60, TARGET_SECS = 45;
const START_RATING = 600, STEP = 15, OPENING_SHARE = 0.2;
const MY_OPENINGS = ['London_System', 'Caro-Kann', 'Slav', 'Englund'];
const REPEAT_DAYS = [1, 3, 7];
const TAG_ORDER = ['hangingPiece', 'capturingDefender', 'fork', 'mateIn1', 'mateIn2', 'mateIn3', 'exposedKing',
  'pin', 'discoveredAttack', 'discoveredCheck', 'defensiveMove', 'intermezzo', 'trappedPiece', 'endgame', 'queenEndgame', 'crushing', 'recapture'];
const CATS = [
  { key: 'hanging', name: 'Hanging and undefended pieces', tags: ['hangingPiece', 'capturingDefender', 'recapture'], share: .25 },
  { key: 'fork', name: 'Forks', tags: ['fork'], share: .20 },
  { key: 'mate', name: 'Checks and mates', tags: ['mateIn1', 'mateIn2', 'mateIn3', 'exposedKing'], share: .20 },
  { key: 'pin', name: 'Pins and discovered attacks', tags: ['pin', 'discoveredAttack', 'discoveredCheck'], share: .15 },
  { key: 'capture', name: 'Counting and picking the right capture', tags: ['defensiveMove', 'intermezzo'], share: .10 },
  { key: 'trapped', name: 'Trapped pieces', tags: ['trappedPiece'], share: .05 },
  { key: 'endgame', name: 'Converting won endgames', tags: ['endgame', 'queenEndgame', 'crushing'], share: .05 },
];
const R_HANG = 'What does my move leave undefended? Is anything of theirs undefended?';
const R_MATE = 'Checks first, every move. If their f-pawn has moved, look at Qh5+.';
const R_DISC = "Never move the one piece blocking a line to my king. Never block my own defender's line.";
const R_COUNT = "Count attackers and defenders before any capture or knight jump. When blocking a check, keep my king's escape square free.";
const R_END = 'When winning, simplify, and make sure they still have a legal move.';
const RULES = {
  hangingPiece: R_HANG, capturingDefender: R_HANG,
  recapture: 'When they take, my first thought is: can I take back?',
  fork: 'Two pieces one square apart are a fork target, mine or theirs.',
  pin: "Attack the pinned piece again; it can't move.",
  discoveredAttack: R_DISC, discoveredCheck: R_DISC,
  mateIn1: R_MATE, mateIn2: R_MATE, mateIn3: R_MATE, exposedKing: R_MATE,
  trappedPiece: 'Can that queen get out? Does my bishop have an escape square?',
  defensiveMove: R_COUNT, intermezzo: R_COUNT,
  endgame: R_END, queenEndgame: R_END, crushing: R_END,
};
const TAG_NAMES = {
  hangingPiece: 'Hanging piece', capturingDefender: 'Capture the defender', fork: 'Fork', mateIn1: 'Mate in 1',
  mateIn2: 'Mate in 2', mateIn3: 'Mate in 3', exposedKing: 'Exposed king', pin: 'Pin', discoveredAttack: 'Discovered attack',
  discoveredCheck: 'Discovered check', defensiveMove: 'Defensive move', intermezzo: 'In-between move',
  trappedPiece: 'Trapped piece', recapture: 'Recapture', endgame: 'Endgame', queenEndgame: 'Queen endgame', crushing: 'Crushing',
};
const GLYPH = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const today = (d = new Date()) => d.toLocaleDateString('en-CA');
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return today(d); };
const fmt = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const uciOf = (m) => m.from + m.to + (m.promotion || '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toast(msg, ms = 1800) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms); }

// ---------- saved progress ----------
const KEY = 'gmPuzzles.v1';
function freshState() {
  return { showTimer: false, rating: START_RATING, history: [], repeats: {}, solved: [], streak: 0, lastSession: null,
    mg: { next: 0, run: {}, learned: [], lastDate: null }, notes: {}, speed: [] };
}
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && typeof s.rating === 'number') return { ...freshState(), ...s }; } catch (e) { /* ignore */ }
  return freshState();
}
let S = load();
function save(touch = true) {
  if (touch) S.updatedAt = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Could not save progress'); }
  if (touch) scheduleSync();
}

// ---------- puzzles ----------
let POOL = [], MG = [], CW = [], BYID = {};
function primaryTag(themes) { return TAG_ORDER.find((t) => themes.includes(t)) || themes[0] || 'tactic'; }
function catOf(themes) { const c = CATS.find((c) => c.tags.some((t) => themes.includes(t))); return c ? c.key : 'other'; }
function normLichess(p) {
  const color = p.fen.split(' ')[1] === 'w' ? 'b' : 'w';
  return { id: p.id, src: 'lichess', fen: p.fen, pre: p.moves[0], line: p.moves.slice(1), rating: p.rating,
    themes: p.themes, tag: primaryTag(p.themes), cat: catOf(p.themes), color,
    mine: MY_OPENINGS.some((o) => (p.opening || '').includes(o)), url: p.url };
}
function normMG(p) {
  const color = p.fen.split(' ')[1];
  return { id: p.id, src: 'mine', fen: p.fen, pre: null, line: p.solution, rating: null, themes: [p.theme],
    tag: p.theme, cat: catOf([p.theme]), color, mine: true, auto: p.id.startsWith('AG-'), date: p.date || '', link: p.link };
}
const isMate = (p) => p.themes.some((t) => /^mateIn\d$/.test(t)) || (p.src === 'mine' && /^mateIn/.test(p.tag));
const ruleFor = (p) => RULES[p.tag] || 'Checks, captures and threats first.';
const catName = (k) => (CATS.find((c) => c.key === k) || { name: 'Other' }).name;

function pickPuzzles(n) {
  const out = [], seen = new Set(), t = today();
  // 1. repeats that are due
  Object.entries(S.repeats).filter(([, r]) => r.due <= t).sort((a, b) => a[1].due.localeCompare(b[1].due))
    .forEach(([id]) => { if (BYID[id] && out.length < n - 1) { out.push(BYID[id]); seen.add(id); } });
  // 2. today's puzzle from my games: the newest auto-made one not yet learned, else rotation until learned
  const fresh = MG.filter((p) => p.auto && !S.mg.learned.includes(p.id) && !S.repeats[p.id] && !seen.has(p.id) && !(S.mg.run[p.id] > 0))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (fresh) { out.splice(0, 0, fresh); seen.add(fresh.id); }
  else for (let i = 0; i < MG.length; i++) {
    const p = MG[(S.mg.next + i) % MG.length];
    if (!S.mg.learned.includes(p.id) && !seen.has(p.id)) { out.splice(0, 0, p); seen.add(p.id); S.mg.next = (MG.indexOf(p) + 1) % MG.length; break; }
  }
  // 3. weighted by theme share within 100 of rating
  const solved = new Set(S.solved);
  const ok = (p) => !seen.has(p.id) && !solved.has(p.id) && !S.repeats[p.id];
  let guard = 0;
  while (out.length < n && guard++ < 200) {
    let cand = [];
    for (const span of [100, 200, 400, 2000]) {
      const near = (p) => Math.abs(p.rating - S.rating) <= span && ok(p);
      if (Math.random() < OPENING_SHARE) cand = POOL.filter((p) => p.mine && near(p));
      if (!cand.length) {
        let r = Math.random(), cat = CATS[0];
        for (const c of CATS) { if ((r -= c.share) <= 0) { cat = c; break; } }
        cand = POOL.filter((p) => p.cat === cat.key && near(p));
      }
      if (!cand.length) cand = POOL.filter(near);
      if (cand.length) break;
    }
    if (!cand.length) break;
    const p = cand[Math.floor(Math.random() * cand.length)];
    out.push(p); seen.add(p.id);
  }
  return out;
}

// ---------- mate search (for "any move that still mates in N") ----------
function mateSearch(g, n, budget) {
  // side to move is the defender; true if every reply allows mate within n attacker moves
  const replies = g.moves({ verbose: true });
  if (!replies.length) return g.isCheckmate();
  for (const r of replies) {
    if (--budget.n < 0) return false;
    g.move(r);
    let found = false;
    for (const m of g.moves({ verbose: true })) {
      g.move(m);
      if (g.isCheckmate() || (n > 1 && mateSearch(g, n - 1, budget))) found = true;
      g.undo();
      if (found || budget.n < 0) break;
    }
    g.undo();
    if (!found) return false;
  }
  return true;
}
function findMatingMove(g, n) {
  for (const m of g.moves({ verbose: true })) {
    g.move(m);
    const ok = g.isCheckmate() || (n > 1 && mateSearch(g, n - 1, { n: 60000 }));
    g.undo();
    if (ok) return uciOf(m);
  }
  return null;
}

// ---------- board ----------
class Board {
  constructor(el, opts = {}) {
    this.el = el; this.opts = opts; this.flip = false; this.game = null; this.sel = null; this.marks = {};
    this.interactive = false; this.last = null; this.drag = null;
    if (!opts.mini) this.bindPointer();
  }
  sqName(i) { const f = i % 8, r = Math.floor(i / 8); return this.flip ? 'hgfedcba'[f] + (r + 1) : 'abcdefgh'[f] + (8 - r); }
  render(anim) {
    const g = this.game, el = this.el; el.innerHTML = '';
    const legal = this.sel ? g.moves({ square: this.sel, verbose: true }) : [];
    const inCheck = g.inCheck() ? this.kingSquare(g.turn()) : null;
    for (let i = 0; i < 64; i++) {
      const sq = this.sqName(i), f = sq.charCodeAt(0) - 97, r = +sq[1];
      const d = document.createElement('div');
      d.className = 'sq ' + ((f + r) % 2 ? 'l' : 'd'); d.dataset.sq = sq;
      if (this.last && (this.last.from === sq || this.last.to === sq)) d.classList.add('last');
      if (this.sel === sq) d.classList.add('sel');
      if (inCheck === sq) d.classList.add('check');
      if (this.marks[sq]) d.classList.add(this.marks[sq]);
      const col = i % 8, row = Math.floor(i / 8);
      if (!this.opts.mini) {
        if (row === 7) d.insertAdjacentHTML('beforeend', `<span class="coord f">${sq[0]}</span>`);
        if (col === 0) d.insertAdjacentHTML('beforeend', `<span class="coord r">${sq[1]}</span>`);
      }
      const p = g.get(sq);
      if (p) { const s = document.createElement('span'); s.className = 'pc ' + p.color; s.textContent = GLYPH[p.type] + '︎'; d.appendChild(s); }
      const lm = legal.find((m) => m.to === sq);
      if (lm) { const dot = document.createElement('i'); dot.className = 'dot' + (p ? ' cap' : ''); d.appendChild(dot); }
      el.appendChild(d);
    }
    if (anim) {
      const from = el.querySelector(`[data-sq="${anim.from}"]`), to = el.querySelector(`[data-sq="${anim.to}"]`);
      const pc = to && to.querySelector('.pc');
      if (from && pc) {
        const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
        pc.style.transition = 'none'; pc.style.transform = `translate(${a.left - b.left}px,${a.top - b.top}px)`;
        pc.getBoundingClientRect(); pc.style.transition = ''; pc.style.transform = '';
      }
    }
  }
  kingSquare(color) { for (const row of this.game.board()) for (const p of row) if (p && p.type === 'k' && p.color === color) return p.square; return null; }
  play(uci, animate = true) {
    const m = this.game.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || 'q' });
    this.last = m; this.sel = null; this.render(animate ? m : null); return m;
  }
  bindPointer() {
    const el = this.el;
    const sqAt = (x, y) => { const t = document.elementFromPoint(x, y); const s = t && t.closest('.sq'); return s && el.contains(s) ? s.dataset.sq : null; };
    el.addEventListener('pointerdown', (e) => {
      if (!this.interactive) return;
      const sq = sqAt(e.clientX, e.clientY); if (!sq) return;
      if (this.opts.onTap) { this.opts.onTap(sq); return; }
      const p = this.game.get(sq);
      if (this.sel && this.sel !== sq && this.isTarget(sq)) { this.tryMove(this.sel, sq); return; }
      if (p && p.color === this.game.turn() && (this.myColor === 'any' || p.color === this.myColor)) {
        this.sel = sq; this.render();
        const pc = el.querySelector(`[data-sq="${sq}"] .pc`);
        const ghost = document.createElement('span'); ghost.className = 'pc ghost ' + p.color; ghost.textContent = pc.textContent;
        ghost.style.left = e.clientX + 'px'; ghost.style.top = e.clientY + 'px';
        this.drag = { from: sq, ghost, pc, moved: false, x: e.clientX, y: e.clientY };
        el.setPointerCapture(e.pointerId);
      } else { this.sel = null; this.render(); }
    });
    el.addEventListener('pointermove', (e) => {
      const d = this.drag; if (!d) return;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) { d.moved = true; document.body.appendChild(d.ghost); d.pc.classList.add('drag'); }
      if (d.moved) { d.ghost.style.left = e.clientX + 'px'; d.ghost.style.top = e.clientY + 'px'; }
    });
    const end = (e) => {
      const d = this.drag; if (!d) return; this.drag = null; d.ghost.remove(); d.pc.classList.remove('drag');
      if (!d.moved) return;
      const to = sqAt(e.clientX, e.clientY);
      if (to && to !== d.from && this.isTarget(to)) this.tryMove(d.from, to); else this.render();
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
  isTarget(sq) { return this.game.moves({ square: this.sel, verbose: true }).some((m) => m.to === sq); }
  async tryMove(from, to) {
    const ms = this.game.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!ms.length) return;
    let promo = '';
    if (ms[0].promotion) promo = await choosePromotion(this.game.turn());
    this.sel = null;
    this.opts.onMove && this.opts.onMove(from + to + promo);
  }
}
function choosePromotion(color) {
  return new Promise((res) => {
    const box = $('promo'); box.innerHTML = ''; box.classList.remove('hidden');
    for (const t of ['q', 'r', 'b', 'n']) {
      const b = document.createElement('button'); b.innerHTML = `<span class="pc ${color}">${GLYPH[t]}︎</span>`;
      b.onclick = () => { box.classList.add('hidden'); res(t); }; box.appendChild(b);
    }
  });
}

// ---------- screens ----------
// keep the whole session (board + buttons) on one screen without scrolling
const STANDALONE = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
function fitBoard() {
  const sess = $('session'), wrap = $('board-wrap'); if (sess.classList.contains('hidden')) return;
  wrap.style.width = '100%';
  const res = $('s-result');
  const others = sess.scrollHeight - wrap.offsetHeight - (res.classList.contains('hidden') ? 0 : res.offsetHeight + 8);
  const safety = STANDALONE ? 16 : 90; // room for Safari's floating toolbar
  const avail = window.innerHeight - others - safety - 24;
  wrap.style.width = Math.max(220, Math.min(sess.clientWidth, avail)) + 'px';
}
addEventListener('resize', fitBoard);
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('hidden', s.id !== id);
  document.body.classList.toggle('in-session', id === 'session' || id === 'review');
  for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('active', b.dataset.go === id);
  if (id === 'home') renderHome(); if (id === 'stats') renderStats(); if (id === 'settings') { $('chk-timer').checked = !!S.showTimer; renderSync(); }
  requestAnimationFrame(fitBoard);
  window.scrollTo(0, 0);
}
function currentStreak() { return S.lastSession && S.lastSession >= addDays(today(), -1) ? S.streak : 0; }
function speedDue() { const last = S.speed.length ? S.speed[S.speed.length - 1].date : null; return !last || last <= addDays(today(), -7) ? 0 : 7 - Math.round((new Date(today()) - new Date(last)) / 864e5); }
function renderHome() {
  $('h-streak').textContent = currentStreak(); $('h-rating').textContent = S.rating;
  const done = S.lastSession === today();
  $('h-today').textContent = done ? "Today's session is done. You can go again if you like." : 'Warm-up, puzzles, then review. About 10 minutes.';
  $('btn-start').textContent = done ? 'Play another 10 minutes' : "Start today's 10 minutes";
  const due = speedDue();
  $('btn-speed').textContent = due ? `Speed round (next one due in ${due} day${due > 1 ? 's' : ''})` : 'Weekly speed round is ready: 3 minutes';
  $('btn-speed').className = due ? 'secondary' : 'primary';
  const dueRep = Object.values(S.repeats).filter((r) => r.due <= today()).length;
  $('h-mg').textContent = `Own-game puzzles learned: ${S.mg.learned.length}/${MG.length}` + (dueRep ? ` · ${dueRep} repeat${dueRep > 1 ? 's' : ''} due today` : '');
}

// ---------- session ----------
let sess = null;
const board = new Board($('board'), { onMove: (u) => { if (!sess || !sess.cur) return; if (sess.cur.state === 'analysis') board.play(u); else onUserMoveImpl(u); }, onTap: null });

function startClock(total, onTick) {
  const t0 = performance.now();
  const id = setInterval(() => onTick((performance.now() - t0) / 1000), 250);
  return { stop: () => clearInterval(id), elapsed: () => (performance.now() - t0) / 1000 };
}

async function startSession(speed = false) {
  const total = speed ? SPEED_SECS : SESSION_SECS;
  sess = { speed, total, results: [], idx: 0, queue: speed ? [] : pickPuzzles(MAX_PUZZLES), phase: speed ? 'puzzles' : 'warm', ended: false };
  save(); // stores MG rotation
  show('session'); $('s-result').classList.add('hidden');
  sess.clock = startClock(total, (el) => {
    const left = total - el; $('s-clock').textContent = fmt(left); $('r-clock').textContent = fmt(left);
    $('s-clock').classList.toggle('low', left < 60);
    if (sess.phase === 'warm' && el >= WARM_END) endWarmup();
    if (sess.phase === 'puzzles' && sess.cur) {
      const ps = (performance.now() - sess.cur.t0) / 1000;
      if (sess.cur.state === 'play' && (S.showTimer || sess.speed)) { $('s-ptimer').textContent = fmt(ps); $('s-ptimer').classList.toggle('slow', ps > TARGET_SECS); }
      if (!speed && ps >= HINT_AFTER && sess.cur.state === 'play') { const h = $('btn-hint'); h.disabled = false; h.textContent = 'Hint'; }
    }
    if (left <= 0) {
      if (speed && sess.phase === 'puzzles') endSpeed();
      if (!speed) $('r-clock').textContent = "Time's up";
    }
  });
  $('btn-hint').classList.toggle('hidden', speed);
  if (speed) { $('s-phase').textContent = 'Speed round'; sess.speedPool = shuffle(POOL.filter((p) => (p.themes.includes('mateIn1') || p.themes.includes('hangingPiece')) && p.rating <= S.rating + 200)); nextPuzzle(); }
  else startWarmup();
  requestAnimationFrame(fitBoard);
}

function startWarmup() {
  $('s-phase').textContent = 'Warm-up'; $('s-warm').classList.remove('hidden');
  $('btn-warm-done').classList.remove('hidden');
  $('btn-hint').classList.add('hidden'); $('s-counter').textContent = ''; $('s-ptimer').textContent = '';
  if (CW.length) startCount(); else startThreat();
}
function startCount() {
  const q = CW[(S.cwNext || 0) % CW.length]; sess.cw = q;
  board.game = new Chess(q.fen); board.flip = q.fen.split(' ')[1] === 'b'; board.myColor = null; board.last = null; board.sel = null;
  board.marks = { [q.move.slice(0, 2)]: 'mark', [q.move.slice(2, 4)]: 'mark' }; board.interactive = false; board.render();
  $('s-turn').textContent = `Count before you move · ${board.flip ? 'Black' : 'White'} to play`;
  $('w-prompt').textContent = q.question;
  for (const id of ['btn-yes', 'btn-no']) $(id).classList.remove('hidden');
  $('btn-warm-nothing').classList.add('hidden'); $('btn-warm-threat').classList.add('hidden');
  requestAnimationFrame(fitBoard);
}
function answerCount(yes) {
  const q = sess.cw, right = (yes ? 'yes' : 'no') === q.answer;
  if (right) S.cwNext = (S.cwNext || 0) + 1; save(); // a wrong answer brings the same position back next time
  board.marks = { [q.move.slice(0, 2)]: 'bad', [q.move.slice(2, 4)]: 'bad', [q.better.slice(0, 2)]: 'good', [q.better.slice(2, 4)]: 'good' }; board.render();
  $('w-prompt').textContent = (right ? 'Right! ' : 'Not quite. ') + q.explanation;
  for (const id of ['btn-yes', 'btn-no']) $(id).classList.add('hidden');
  $('btn-warm-threat').classList.remove('hidden');
  requestAnimationFrame(fitBoard);
}
function startThreat() {
  $('btn-warm-threat').classList.add('hidden'); $('btn-warm-nothing').classList.remove('hidden');
  // find a position where the opponent's last move attacks one of my pieces
  let pick = null;
  for (const p of shuffle(POOL.slice()).slice(0, 60)) {
    const g = new Chess(p.fen); const m = g.move({ from: p.pre.slice(0, 2), to: p.pre.slice(2, 4), promotion: p.pre[4] });
    const mine = g.turn(), opp = mine === 'w' ? 'b' : 'w', targets = [];
    for (const row of g.board()) for (const q of row) if (q && q.color === mine && q.type !== 'k' && g.attackers(q.square, opp).includes(m.to)) targets.push(q.square);
    if (targets.length && targets.length <= 2) { pick = { p, targets }; break; }
  }
  sess.warm = pick;
  if (!pick) { $('w-prompt').textContent = 'Read the three questions, then start.'; return; }
  board.flip = pick.p.color === 'b'; board.myColor = null; board.marks = {}; board.last = null;
  board.game = new Chess(pick.p.fen); board.render();
  $('s-turn').textContent = `You are ${pick.p.color === 'w' ? 'White' : 'Black'}`;
  $('w-prompt').textContent = "What's the threat? Tap the piece your opponent's last move attacks.";
  setTimeout(() => { if (sess && sess.phase === 'warm') board.play(pick.p.pre); }, 500);
  board.opts.onTap = (sq) => revealWarm(sq); board.interactive = true;
}
function revealWarm(sq) {
  requestAnimationFrame(fitBoard);
  const w = sess.warm; board.interactive = false; board.opts.onTap = null;
  const right = sq && w.targets.includes(sq);
  board.marks = {}; for (const t of w.targets) board.marks[t] = 'good'; if (sq && !right) board.marks[sq] = 'bad';
  board.render();
  $('w-prompt').textContent = right ? 'Yes! That piece is under attack.' : 'The highlighted piece was the one under attack.';
  $('btn-warm-nothing').classList.add('hidden');
}
function endWarmup() {
  if (sess.phase !== 'warm') return;
  sess.phase = 'puzzles'; board.opts.onTap = null; board.marks = {};
  $('s-warm').classList.add('hidden'); for (const id of ['btn-warm-done', 'btn-warm-nothing', 'btn-yes', 'btn-no', 'btn-warm-threat']) $(id).classList.add('hidden');
  $('btn-hint').classList.remove('hidden'); $('s-phase').textContent = 'Puzzles';
  nextPuzzle();
}

function nextPuzzle() {
  window.scrollTo(0, 0); requestAnimationFrame(fitBoard);
  $('s-result').classList.add('hidden'); $('btn-next').classList.add('hidden');
  const el = sess.clock.elapsed();
  if (!sess.speed && (el >= PUZZLE_END || sess.idx >= sess.queue.length)) return endPuzzles();
  if (sess.speed && el >= SPEED_SECS) return endSpeed();
  const p = sess.speed ? sess.speedPool[sess.idx % sess.speedPool.length] : sess.queue[sess.idx];
  sess.idx++;
  $('s-counter').textContent = sess.speed ? `Solved ${sess.results.filter((r) => r.correct).length}` : `${sess.idx}/${sess.queue.length}`;
  const h = $('btn-hint'); h.disabled = true; h.textContent = 'Hint (60s)';
  runPuzzle(p);
}

function runPuzzle(p) {
  const cur = sess.cur = { p, ply: 0, free: false, state: 'intro', t0: performance.now(), hinted: false };
  board.game = new Chess(p.fen); board.flip = p.color === 'b'; board.myColor = p.color; board.marks = {}; board.last = null; board.sel = null;
  board.interactive = false; board.render();
  $('s-turn').textContent = `${p.color === 'w' ? 'White' : 'Black'} to play` + (p.src === 'mine' ? ' · from your games' : '');
  $('s-ptimer').textContent = (S.showTimer || sess.speed) ? '0:00' : ''; $('s-ptimer').classList.remove('slow');
  const go = () => { if (!sess || sess.cur !== cur) return; cur.state = 'play'; cur.t0 = performance.now(); board.interactive = true; };
  if (p.pre) setTimeout(() => { if (!sess || sess.cur !== cur) return; board.play(p.pre); setTimeout(go, 250); }, 550);
  else go();
}

function movesLeft(cur) { return Math.ceil((cur.p.line.length - cur.ply) / 2); }

async function onUserMoveImpl(uci) {
  const cur = sess.cur; if (!cur || cur.state !== 'play') return;
  const g = board.game, p = cur.p, expected = p.line[cur.ply];
  board.interactive = false; board.marks = {};
  const m = board.play(uci);
  if (g.isStalemate()) return fail('Stalemate! That\'s a draw.', m.to);
  let ok = false, reply = null;
  const exact = !!expected && (uci === expected || uciOf(m) === expected);
  if (g.isCheckmate()) return succeed();
  if (isMate(p)) {
    const n = movesLeft(cur) - 1; // my remaining moves after this one
    if (exact && !cur.free) { ok = true; reply = p.line[cur.ply + 1]; }
    else if (n >= 1 && mateSearch(g, n, { n: 120000 })) { ok = true; cur.free = true; }
  } else if (exact) { ok = true; reply = p.line[cur.ply + 1]; }
  if (!ok) return fail(null, m.to, uci);
  cur.ply += 2;
  if (!cur.free && cur.ply >= p.line.length) return succeed();
  if (cur.free) { // any defence loses; prefer one that does not allow mate in 1 so the line lasts
    const n = movesLeft(cur), reps = g.moves({ verbose: true });
    reply = uciOf(reps[0]);
    if (n > 1) for (const r of reps) { g.move(r); const q = findMatingMove(g, 1); g.undo(); if (!q) { reply = uciOf(r); break; } }
  }
  await sleep(380); if (!sess || sess.cur !== cur) return;
  board.play(reply);
  if (g.isGameOver()) return succeed();
  cur.state = 'play'; board.interactive = true;
}
function expectedHint(cur) {
  if (!cur.free) return cur.p.line[cur.ply];
  return findMatingMove(board.game, movesLeft(cur));
}
async function fail(msg, sq, uci) {
  const cur = sess.cur; cur.state = 'done';
  board.marks = { [sq]: 'bad' }; board.render(); $('board').classList.add('shake');
  await sleep(450); $('board').classList.remove('shake');
  if (!sess || sess.cur !== cur) return;
  board.game.undo(); board.last = null; board.marks = {}; board.render();
  if (!sess.speed) { // show the solution from here
    const rest = cur.free ? [] : cur.p.line.slice(cur.ply);
    for (const u of rest) { await sleep(650); if (!sess || sess.cur !== cur) return; board.play(u); }
  }
  finish(false, msg);
}
function succeed() { const cur = sess.cur; cur.state = 'done'; finish(true); }

function finish(correct, msg) {
  const cur = sess.cur, p = cur.p, secs = Math.round((performance.now() - cur.t0) / 1000), t = today();
  board.interactive = false;
  const res = { id: p.id, correct, secs, cat: p.cat, tag: p.tag, msg };
  sess.results.push(res);
  if (!sess.speed) {
    S.rating = Math.max(100, S.rating + (correct ? STEP : -STEP));
    S.history.push({ id: p.id, date: t, correct, secs, cat: p.cat, r: S.rating, ts: Date.now() });
    if (correct && p.src === 'lichess' && !S.solved.includes(p.id)) S.solved.push(p.id);
    const rep = S.repeats[p.id];
    if (!correct) S.repeats[p.id] = { due: addDays(t, REPEAT_DAYS[0]), step: 0, run: 0 };
    else if (rep) {
      rep.run++; if (rep.run >= 2) delete S.repeats[p.id];
      else { rep.step = Math.min(rep.step + 1, REPEAT_DAYS.length - 1); rep.due = addDays(t, REPEAT_DAYS[rep.step]); }
    }
    if (p.src === 'mine') {
      S.mg.run[p.id] = correct ? (S.mg.run[p.id] || 0) + 1 : 0;
      if (S.mg.run[p.id] >= 2 && !S.mg.learned.includes(p.id)) S.mg.learned.push(p.id);
    }
    save();
  }
  if (sess.speed) { toast(correct ? 'Solved!' : 'Missed', 700); setTimeout(() => sess && sess.cur === cur && nextPuzzle(), correct ? 450 : 900); return; }
  const san = (() => { const g = new Chess(p.fen); if (p.pre) g.move({ from: p.pre.slice(0, 2), to: p.pre.slice(2, 4), promotion: p.pre[4] }); try { return p.line.map((u) => g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san).join(' '); } catch (e) { return ''; } })();
  const r = $('s-result');
  r.innerHTML = `<div class="result-title ${correct ? 'ok' : 'bad'}">${correct ? 'Solved' : esc(msg || 'Not quite')} <span class="muted small">${secs}s · rating ${S.rating} (${correct ? '+' : '−'}${STEP})</span></div>
    <span class="tag">${esc(TAG_NAMES[p.tag] || p.tag)}</span><span class="tag">${esc(catName(p.cat))}</span>
    <div class="rule">${esc(ruleFor(p))}</div><div class="muted small">Solution: ${esc(san)}</div>
    <div class="stepper"><button class="secondary" data-step="first" aria-label="Start">⏮</button><button class="secondary" data-step="prev" aria-label="Back">◀</button><button class="secondary" data-step="next" aria-label="Forward">▶</button><button class="secondary" data-step="last" aria-label="End">⏭</button></div>
    <div class="muted small center">Step through the answer, or move any piece to try your own ideas.</div>`;
  r.classList.remove('hidden');
  startAnalysis(p); $('btn-next').classList.remove('hidden');
  $('btn-hint').disabled = true;
  requestAnimationFrame(() => $('btn-next').scrollIntoView({ block: 'end', behavior: 'smooth' }));
}

function startAnalysis(p) {
  const cur = sess.cur, start = new Chess(p.fen);
  if (p.pre) start.move({ from: p.pre.slice(0, 2), to: p.pre.slice(2, 4), promotion: p.pre[4] });
  const fen0 = start.fen(); let step = p.line.length;
  const draw = () => {
    board.game = new Chess(fen0); board.last = null; board.marks = {}; board.sel = null;
    for (let i = 0; i < step; i++) { const u = p.line[i]; board.last = board.game.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); }
    board.render();
  };
  cur.state = 'analysis'; board.myColor = 'any'; board.interactive = true; draw();
  for (const b of $('s-result').querySelectorAll('[data-step]')) b.onclick = () => {
    const k = b.dataset.step;
    step = k === 'first' ? 0 : k === 'last' ? p.line.length : k === 'prev' ? Math.max(0, step - 1) : Math.min(p.line.length, step + 1);
    draw();
  };
}

function endPuzzles() {
  if (sess.phase !== 'puzzles') return; sess.phase = 'review'; sess.cur = null;
  const t = today();
  if (S.lastSession !== t) { S.streak = S.lastSession === addDays(t, -1) ? S.streak + 1 : 1; S.lastSession = t; }
  save(); renderReview(); show('review');
}
function endSpeed() {
  if (sess.phase !== 'puzzles') return; sess.phase = 'done'; sess.cur = null; sess.clock.stop(); board.interactive = false;
  const solved = sess.results.filter((r) => r.correct).length;
  const best = Math.max(0, ...S.speed.map((s) => s.solved));
  S.speed.push({ date: today(), solved, tried: sess.results.length }); save();
  const r = $('s-result');
  r.innerHTML = `<div class="result-title ok">Speed round: ${solved} solved</div><div class="muted">${sess.results.length} tried · best before: ${best}</div>`;
  r.classList.remove('hidden'); $('btn-next').textContent = 'Done'; $('btn-next').classList.remove('hidden'); $('btn-hint').classList.add('hidden');
}

function renderReview() {
  const res = sess.results, miss = res.filter((r) => !r.correct);
  const avg = res.length ? Math.round(res.reduce((a, r) => a + r.secs, 0) / res.length) : 0;
  $('r-summary').textContent = `${res.length - miss.length}/${res.length} solved · ${avg}s average · rating ${S.rating}`;
  const body = $('r-body'); body.innerHTML = '';
  if (!miss.length) body.innerHTML = '<div class="panel center">No misses today. Nice work!</div>';
  for (const r of miss) {
    const p = BYID[r.id]; const item = document.createElement('div'); item.className = 'review-item';
    item.innerHTML = `<div><span class="tag">${esc(TAG_NAMES[p.tag] || p.tag)}</span><span class="tag">${esc(catName(p.cat))}</span>${p.src === 'mine' ? '<span class="tag">your game</span>' : ''}</div>
      ${r.msg ? `<div class="muted small">${esc(r.msg)}</div>` : ''}
      <div class="mini board"></div><div class="muted small step-label"></div>
      <div class="stepper"><button class="secondary b-prev">◀ Back</button><button class="secondary b-next">Next ▶</button></div>
      <div class="rule">${esc(ruleFor(p))}</div>
      <textarea placeholder="Why did I miss it? (optional)">${esc(S.notes[p.id] || '')}</textarea>`;
    body.appendChild(item);
    const b = new Board(item.querySelector('.mini'), { mini: true }); b.flip = p.color === 'b';
    const start = new Chess(p.fen); if (p.pre) start.move({ from: p.pre.slice(0, 2), to: p.pre.slice(2, 4), promotion: p.pre[4] });
    const sans = []; { const g = new Chess(start.fen()); for (const u of p.line) sans.push(g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); }
    let step = 0;
    const draw = () => {
      b.game = new Chess(start.fen()); b.last = null;
      for (let i = 0; i < step; i++) { const u = p.line[i]; b.last = b.game.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); }
      b.render();
      item.querySelector('.step-label').textContent = step === 0 ? `Start: ${p.color === 'w' ? 'White' : 'Black'} to play. Tap Next to see the answer.` : `${sans.slice(0, step).join(' ')}${step === sans.length ? ' (end)' : ''}`;
    };
    item.querySelector('.b-prev').onclick = () => { step = Math.max(0, step - 1); draw(); };
    item.querySelector('.b-next').onclick = () => { step = Math.min(p.line.length, step + 1); draw(); };
    item.querySelector('textarea').onchange = (e) => { S.notes[p.id] = e.target.value; save(); };
    draw();
  }
}

// ---------- stats ----------
function renderStats() {
  const h = S.history, el = $('st-body');
  if (!h.length) { el.innerHTML = '<div class="panel center muted">Finish a session to see your stats.</div>'; return; }
  const avg = Math.round(h.reduce((a, x) => a + x.secs, 0) / h.length);
  const acc = Math.round(100 * h.filter((x) => x.correct).length / h.length);
  let bars = '';
  for (const c of [...CATS, { key: 'other', name: 'Other' }]) {
    const xs = h.filter((x) => x.cat === c.key); if (!xs.length) continue;
    const a = Math.round(100 * xs.filter((x) => x.correct).length / xs.length);
    bars += `<div class="row"><div>${esc(c.name)} <span class="muted small">(${xs.length})</span><div class="bar"><i style="width:${a}%"></i></div></div><div>${a}%</div></div>`;
  }
  const pts = [START_RATING, ...h.map((x) => x.r)].slice(-200);
  const lo = Math.min(...pts) - 20, hi = Math.max(...pts) + 20, W = 500, H = 160;
  const poly = pts.map((v, i) => `${(i / Math.max(1, pts.length - 1)) * W},${H - ((v - lo) / (hi - lo)) * H}`).join(' ');
  const speedBest = S.speed.length ? Math.max(...S.speed.map((s) => s.solved)) : '–';
  el.innerHTML = `<div class="cards"><div class="stat"><span class="big">${S.rating}</span><span>rating</span></div><div class="stat"><span class="big">${currentStreak()}</span><span>day streak</span></div></div>
    <div class="cards"><div class="stat"><span class="big">${acc}%</span><span>accuracy</span></div><div class="stat"><span class="big">${avg}s</span><span>avg per puzzle</span></div></div>
    <div class="panel"><h3>Puzzle rating over time</h3><svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline fill="none" stroke="#3fb37f" stroke-width="3" vector-effect="non-scaling-stroke" points="${poly}"/></svg>
      <div class="muted small">${lo + 20} to ${hi - 20} over ${h.length} puzzles</div></div>
    <div class="panel bars"><h3>Accuracy by theme</h3>${bars}</div>
    <div class="panel"><h3>More</h3><div class="muted">Own-game puzzles learned: ${S.mg.learned.length}/${MG.length}<br>Puzzles waiting to repeat: ${Object.keys(S.repeats).length}<br>Best speed round: ${speedBest}</div></div>`;
}

// ---------- sync across devices ----------
let syncEmail = localStorage.getItem('gmPuzzles.email') || '';
function screenNow() { const s = [...document.querySelectorAll('.screen')].find((x) => !x.classList.contains('hidden')); return s && s.id; }
function renderSync() {
  const st = getStatus(), on = st.state === 'signedIn';
  $('sync-off').classList.toggle('hidden', st.state !== 'unconfigured');
  $('sync-out').classList.toggle('hidden', !(st.state === 'signedOut' || st.state === 'error'));
  $('sync-in').classList.toggle('hidden', !on);
  if (!$('inp-email').value) $('inp-email').value = syncEmail;
  if (st.state === 'error') $('sync-out-msg').textContent = st.msg;
  if (on) {
    $('sync-who').textContent = st.email || '';
    $('sync-when').textContent = st.msg || (st.at ? `Last synced ${new Date(st.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Syncing…');
  }
  const h = $('h-sync');
  h.textContent = on ? (st.msg && !st.at ? st.msg : st.at ? 'Progress synced' : 'Syncing…') : '';
  h.classList.toggle('hidden', !on);
}
function bindSync() {
  $('btn-sign-in').onclick = async () => {
    const email = $('inp-email').value.trim().toLowerCase(), pass = $('inp-pass').value;
    if (!/^\S+@\S+\.\S+$/.test(email)) { toast('Enter your email address'); return; }
    if (pass.length < 6) { toast('Use a password of at least 6 characters'); return; }
    const b = $('btn-sign-in'); b.disabled = true; b.textContent = 'Signing in…'; $('sync-out-msg').textContent = '';
    try {
      const r = await signInOrUp(email, pass);
      syncEmail = email; localStorage.setItem('gmPuzzles.email', email);
      if (r === 'confirm') $('sync-out-msg').textContent = 'Almost done: we sent you a confirmation email. Tap the link in it once (on any device), then come back here and tap Sign in again.';
      else { $('inp-pass').value = ''; toast(r === 'created' ? 'Account created. Your progress will now sync.' : 'Signed in. Your progress will now sync.', 3000); }
    } catch (e) {
      const m = e.message || '';
      $('sync-out-msg').textContent = m === 'wrong-password' ? "That password doesn't match this email. Check it and try again."
        : m === 'not-confirmed' ? 'Tap the link in the confirmation email first, then tap Sign in again.'
        : /rate|seconds|too many/i.test(m) ? 'Too many tries. Wait a few minutes and try again.'
        : 'Could not sign in. Check your connection and try again.';
    }
    b.disabled = false; b.textContent = 'Sign in';
  };
  $('btn-set-pass').onclick = async () => {
    const p = $('inp-newpass').value; if (p.length < 6) { toast('Use at least 6 characters'); return; }
    try { await setPassword(p); $('inp-newpass').value = ''; toast('Password saved. Use it to sign in on your other devices.', 3500); }
    catch (e) { toast('Could not save the password. Try again.', 3000); }
  };
  $('btn-sync-now').onclick = async () => { const ok = await syncNow(); toast(ok ? 'Synced' : getStatus().msg || 'Could not sync', 2500); };
  $('btn-sign-out').onclick = async () => { if (confirm('Sign out on this device? Your progress stays here, it just stops syncing.')) { await signOut(); renderSync(); } };
}
initSync({
  isBusy: () => !!sess,
  getState: () => S,
  setState: (next) => { S = { ...freshState(), ...next }; save(false); const id = screenNow(); if (id === 'home' || id === 'stats') show(id); },
  onStatus: () => renderSync(),
});
addEventListener('online', () => scheduleSync(500));
{ const e = linkErrorInUrl(); if (e) setTimeout(() => toast('That sign-in link had expired or was already used. Send a new one from Settings.', 5000), 600); }

// ---------- wiring ----------
function bind() {
  for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => show(b.dataset.go);
  $('btn-start').onclick = () => startSession(false);
  $('btn-speed').onclick = () => startSession(true);
  $('btn-warm-done').onclick = () => endWarmup();
  $('btn-warm-nothing').onclick = () => revealWarm(null);
  $('btn-yes').onclick = () => answerCount(true);
  $('btn-no').onclick = () => answerCount(false);
  $('btn-warm-threat').onclick = () => startThreat();
  $('btn-next').onclick = () => {
    if (sess.speed && sess.phase === 'done') { $('btn-next').textContent = 'Next'; quit(); return; }
    nextPuzzle();
  };
  $('btn-hint').onclick = () => {
    const cur = sess && sess.cur; if (!cur || cur.state !== 'play') return;
    const u = expectedHint(cur); if (!u) return;
    cur.hinted = true; board.marks = { [u.slice(0, 2)]: 'hint' }; board.render();
  };
  $('btn-quit').onclick = () => { if (confirm('Quit this session? Puzzles you finished are saved.')) quit(); };
  $('btn-finish').onclick = () => quit();
  $('btn-export').onclick = () => {
    const blob = new Blob([JSON.stringify(S, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `gm-puzzles-progress-${today()}.json`; a.click();
  };
  $('inp-import').onchange = async (e) => {
    try { const s = JSON.parse(await e.target.files[0].text()); if (typeof s.rating !== 'number') throw 0; S = { ...freshState(), ...s, resetAt: Date.now() }; save(); toast('Progress imported'); show('home'); }
    catch (err) { toast('That file is not a progress export'); }
    e.target.value = '';
  };
  $('chk-timer').checked = !!S.showTimer;
  $('chk-timer').onchange = (e) => { S.showTimer = e.target.checked; save(); };
  $('btn-update').onclick = () => location.reload();
  bindSync();
  $('btn-reset').onclick = () => { if (confirm('Reset all progress? This cannot be undone.')) { S = { ...freshState(), resetAt: Date.now() }; save(); toast('Progress reset'); show('home'); } };
}
function quit() { if (sess) { sess.clock && sess.clock.stop(); sess.cur = null; } sess = null; board.interactive = false; $('btn-next').textContent = 'Next'; show('home'); scheduleSync(300); }

async function init() {
  bind();
  try {
    const [pz, mg, cw] = await Promise.all(['puzzles.json', 'my_games.json', 'warmups.json'].map((f) => fetch(f).then((r) => r.json())));
    // puzzles made automatically from new chess.com games (refreshed every 12 hours); optional
    const ag = await fetch('games/auto_puzzles.json').then((r) => (r.ok ? r.json() : [])).catch(() => []);
    POOL = pz.map(normLichess); MG = [...mg, ...ag].map(normMG); CW = cw;
    for (const p of [...POOL, ...MG]) BYID[p.id] = p;
  } catch (e) { toast('Could not load puzzles', 5000); }
  show('home');
  $('app-version').textContent = VERSION;
  // pick up new versions automatically: when the app is reopened, check for an update and reload if one arrived
  let hiddenAt = 0, reloading = false;
  const safeReload = () => { if (!sess && !reloading) { reloading = true; location.reload(); } };
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) safeReload(); });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 15 * 60 * 1000) safeReload();
    else scheduleSync(300);
  });
}
init();
