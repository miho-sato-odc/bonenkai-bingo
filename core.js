// 静かなビンゴ：共通の部品（データの置き場所とビンゴの判定）
import { SUPABASE } from './config.js';

const params = new URLSearchParams(location.search);
export const DEMO = !SUPABASE || params.has('demo');

// ---------- データの置き場所 ----------
// Supabase（本番）と、同じブラウザの中だけで動く試し用（demo）の2つ。使い方は同じ。
let api;

async function makeSupabase() {
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
  const sb = createClient(SUPABASE.url, SUPABASE.key, { auth: { persistSession: true } });
  const T = 'bingo_docs';
  const colOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const idOf = (p) => p.slice(p.lastIndexOf('/') + 1);
  const ok = (r) => { if (r.error) throw r.error; return r.data; };
  const subs = new Set();
  let chan = null;
  const refetchAll = () => subs.forEach((s) => s.refetch());
  function ensureChan() {
    if (chan) return;
    chan = sb.channel('bingo')
      .on('postgres_changes', { event: '*', schema: 'public', table: T }, (pl) => {
        const row = (pl.new && pl.new.path) ? pl.new : (pl.old || {});
        const path = row.path || '';
        subs.forEach((s) => { if (s.match(path)) s.refetch(); });
      })
      .subscribe((status) => { if (status === 'SUBSCRIBED') refetchAll(); });
    // スマホの画面を戻したとき・電波が戻ったときに、最新を読み直す
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refetchAll(); });
    window.addEventListener('online', refetchAll);
  }
  function addSub(match, load, cb) {
    let timer = null;
    const s = {
      match,
      refetch() {
        clearTimeout(timer);
        timer = setTimeout(async () => { try { cb(await load()); } catch (e) { /* 次の知らせで読み直す */ } }, 120);
      },
    };
    subs.add(s);
    ensureChan();
    s.refetch();
    return () => subs.delete(s);
  }
  const api = {
    async signIn() {
      const { data } = await sb.auth.getSession();
      if (data && data.session) return data.session.user.id;
      const r = ok(await sb.auth.signInAnonymously());
      return r.user.id;
    },
    async becomeHost(key) {
      return !!ok(await sb.rpc('bingo_become_host', { k: key }));
    },
    async get(p) {
      const r = ok(await sb.from(T).select('data').eq('path', p).maybeSingle());
      return r ? r.data : null;
    },
    async set(p, data) {
      ok(await sb.from(T).upsert({ path: p, col: colOf(p), id: idOf(p), data }));
    },
    async merge(p, data) {
      const cur = (await api.get(p)) || {};
      await api.set(p, { ...cur, ...data });
    },
    async del(p) { ok(await sb.from(T).delete().eq('path', p)); },
    now() { return null; },
    watch(p, cb) { return addSub((x) => x === p, () => api.get(p), cb); },
    watchCol(c, cb) {
      return addSub((x) => colOf(x) === c, async () => {
        const rows = ok(await sb.from(T).select('id,data').eq('col', c));
        return rows.map((r) => ({ id: r.id, ...r.data }));
      }, cb);
    },
  };
  return api;
}

function makeDemo() {
  const KEY = 'silentbingo-demo';
  const ch = new BroadcastChannel(KEY);
  const listeners = new Set();
  const load = () => JSON.parse(localStorage.getItem(KEY) || '{}');
  const save = (all) => {
    localStorage.setItem(KEY, JSON.stringify(all));
    ch.postMessage(1);
    fire();
  };
  const fire = () => listeners.forEach((f) => f());
  ch.onmessage = fire;
  const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  const colOf = (all, p) => Object.keys(all)
    .filter((k) => k.startsWith(p + '/') && k.split('/').length === p.split('/').length + 1)
    .map((k) => ({ id: k.split('/').pop(), ...clone(all[k]) }));
  return {
    async signIn() {
      const k = 'silentbingo-demo-uid-' + (params.get('p') || location.pathname);
      let uid = localStorage.getItem(k);
      if (!uid) { uid = 'u' + Math.random().toString(36).slice(2, 10); localStorage.setItem(k, uid); }
      return uid;
    },
    async get(p) { return clone(load()[p]); },
    async set(p, data) { const a = load(); a[p] = clone(data); save(a); },
    async merge(p, data) { const a = load(); a[p] = { ...(a[p] || {}), ...clone(data) }; save(a); },
    async del(p) { const a = load(); delete a[p]; save(a); },
    now() { return Date.now(); },
    async becomeHost() { return true; },
    watch(p, cb) { const f = () => cb(clone(load()[p])); listeners.add(f); f(); return () => listeners.delete(f); },
    watchCol(p, cb) { const f = () => cb(colOf(load(), p)); listeners.add(f); f(); return () => listeners.delete(f); },
  };
}

export async function store() {
  if (!api) api = DEMO ? makeDemo() : await makeSupabase();
  return api;
}

// ---------- ビンゴ ----------
// カードは横5×縦5。左の列から B(1-15) I(16-30) N(31-45) G(46-60) O(61-75)。真ん中は FREE（0）。
export function makeCard() {
  const cols = [];
  for (let c = 0; c < 5; c++) {
    const pool = [];
    for (let n = c * 15 + 1; n <= c * 15 + 15; n++) pool.push(n);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    cols.push(pool.slice(0, 5));
  }
  const card = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) card.push(cols[c][r]);
  card[12] = 0;
  return card;
}

const LINES = (() => {
  const L = [];
  for (let i = 0; i < 5; i++) {
    L.push([0, 1, 2, 3, 4].map((k) => i * 5 + k));
    L.push([0, 1, 2, 3, 4].map((k) => k * 5 + i));
  }
  L.push([0, 6, 12, 18, 24]);
  L.push([4, 8, 12, 16, 20]);
  return L;
})();

// 結果：bingo＝そろった列の数、reach＝あと1つの列の数
export function judge(card, drawn) {
  const set = new Set(drawn || []);
  const open = (i) => card[i] === 0 || set.has(card[i]);
  let bingo = 0;
  let reach = 0;
  for (const line of LINES) {
    const n = line.filter(open).length;
    if (n === 5) bingo++;
    else if (n === 4) reach++;
  }
  return { bingo, reach };
}

export function letterOf(n) {
  return n ? 'BINGO'[Math.floor((n - 1) / 15)] : '';
}

export function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

// 写真を小さくして文字（data URL）にする。データの置き場所の1件の上限に収めるため。
export function shrinkPhoto(file, max = 520) {
  return new Promise((res, rej) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s);
      c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('photo')); };
    img.src = url;
  });
}

export function safePhoto(v) {
  return typeof v === 'string' && v.startsWith('data:image/') ? v : '';
}

// ---------- 演出 ----------
export const STAMPS = ['👏', '🎉', '😆', '🍖', '❤️'];
export const SPIN_MS = 2400;

// 番号のルーレット：数字がくるくる回って止まる
export function spin(target, final, render, ms = SPIN_MS) {
  const t0 = Date.now();
  const tick = () => {
    const left = ms - (Date.now() - t0);
    if (left <= 0) { render(final, true); return; }
    render(1 + Math.floor(Math.random() * 75), false);
    setTimeout(tick, left < 600 ? 160 : 70);
  };
  tick();
}

// 紙ふぶき
export function confetti(ms = 4500) {
  const box = el('div', { class: 'confetti' });
  const colors = ['#D4537E', '#EF9F27', '#1D9E75', '#378ADD', '#7F77DD', '#F4C0D1'];
  for (let i = 0; i < 90; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + 'vw';
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = (2.2 + Math.random() * 2) + 's';
    p.style.animationDelay = Math.random() * 0.8 + 's';
    box.append(p);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), ms);
}

// 景品の一覧（最後の景品は目立たせる）
export function prizeListNode(list) {
  const sorted = [...list].sort((a, b) => (a.order || 0) - (b.order || 0));
  return el('ul', { class: 'plist' }, ...sorted.map((z, i) => {
    const last = i === sorted.length - 1 && sorted.length > 1;
    const img = z.secret ? "" : safePhoto(z.photo);
    return el("li", { class: last ? "last" : "" },
      img ? el("img", { src: img, alt: "" }) : null,
      el("div", { style: last ? "font-size:20px;font-weight:700" : "font-size:16px" },
        last ? el("span", { class: "tag" }, "最後の景品") : (i + 1) + ". ", prizeName(z)));
  }));
}

// ひみつの景品は、当たるまで「？？？」
export function prizeName(z) {
  return z && z.secret && !z.givenTo ? '？？？（当たったら発表）' : (z ? z.name : '');
}

// ビンゴのお知らせの中身。ひみつの景品は「景品は……」のあと、3秒で「これです！」と出す
export function announceBody(name, p, big, noPrizes) {
  const fs = big ? [22, 52, 26, 40] : [16, 32, 18, 28];
  const prizeLine = el('div', { style: 'font-size:' + fs[2] + 'px' });
  const imgBox = el('div');
  const showPrize = () => {
    prizeLine.textContent = p ? "景品：" + p.name : (noPrizes ? "" : "景品は、あとでお知らせします");
    const img = safePhoto(p && p.photo);
    imgBox.replaceChildren(img ? el('img', { src: img, alt: '', style: big ? 'max-height:40vh' : '' }) : el('span'));
  };
  if (p && p.secret) {
    prizeLine.textContent = '景品は……';
    imgBox.replaceChildren(el('div', { style: 'font-size:' + fs[3] + 'px;font-weight:700;color:var(--pink-dd);margin-top:14px' }, '？？？'));
    setTimeout(() => {
      prizeLine.textContent = "景品は……";
      const img = safePhoto(p.photo);
      imgBox.replaceChildren(el("div", { class: "spin", style: "margin-top:14px" },
        el("div", { style: "font-size:" + fs[2] + "px;color:var(--pink-d)" }, "これです！"),
        el("div", { style: "font-size:" + fs[3] + "px;font-weight:700;color:var(--pink-dd)" }, p.name),
        img ? el("img", { src: img, alt: "", style: big ? "max-height:40vh" : "" }) : null));
      confetti();
    }, 3500);
  } else {
    showPrize();
  }
  return el('div', {},
    el('div', { class: 'hit' },
      el('div', { style: 'font-size:' + fs[0] + 'px' }, 'ビンゴが出ました'),
      el('div', { style: 'font-size:' + fs[1] + 'px;font-weight:700;margin:8px 0' }, (name || '') + ' さん'),
      prizeLine),
    imgBox);
}
