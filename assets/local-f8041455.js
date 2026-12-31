// 單機版的底層：把紀錄存在這台裝置（IndexedDB），不連任何帳號。
// 程式本體只透過 window.claude.use("db" | "user" | "downloads") 存取資料，這裡提供同樣的介面。
(() => {
  'use strict';

  const DB_NAME = 'home-workout-3d-local';
  const STORE = 'docs';
  const ua = navigator.userAgent;
  const isIOS = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const isApp = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

  // ---------- 存檔 ----------
  const fail = (code, message) => Object.assign(new Error(message || code), { code });
  const explain = (e) => (e && e.code && typeof e.code === 'string' ? e
    : fail(e && e.name === 'QuotaExceededError' ? 'quota_exceeded' : 'unavailable', String(e)));

  let opening = null;
  const open = () => (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { opening = null; };
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
  }).catch((e) => { opening = null; throw e; }));

  // iPhone 把 app 放到背景太久，資料庫連線可能會斷；斷了就重開一次再做。
  async function run(mode, work) {
    for (let attempt = 0; ; attempt++) {
      try {
        const db = await open();
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE, mode);
          const out = {};
          tx.oncomplete = () => resolve(out.value);
          tx.onabort = () => reject(out.error || tx.error || new Error('aborted'));
          work(tx.objectStore(STORE), out, tx);
        });
      } catch (e) {
        if (attempt || (e && typeof e.code === 'string') || (e && e.name === 'QuotaExceededError')) throw explain(e);
        const db = await Promise.resolve(opening).catch(() => null);
        if (db) db.close();
        opening = null;
      }
    }
  }

  const plain = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const merge = (into, from) => {
    const out = { ...into };
    for (const [k, v] of Object.entries(from)) out[k] = plain(v) && plain(out[k]) ? merge(out[k], v) : v;
    return out;
  };
  const copy = (v) => JSON.parse(JSON.stringify(v));

  const META = Object.freeze({ fromCache: false, hasPendingWrites: false });
  const docSnap = (path, body) => ({
    id: path.slice(path.lastIndexOf('/') + 1), exists: body !== undefined, data: () => body, metadata: META,
  });

  const listeners = new Set(); // { path, next, error }
  const readList = (path) => run('readonly', (store, out) => {
    const range = IDBKeyRange.bound(`${path}/`, `${path}/\uffff`);
    const keys = store.getAllKeys(range);
    const values = store.getAll(range);
    values.onsuccess = () => {
      out.value = keys.result.map((key, i) => [key, values.result[i]])
        .filter(([key]) => !key.slice(path.length + 1).includes('/'))
        .map(([key, body]) => docSnap(key, body));
    };
  });
  async function deliver(l) {
    try {
      const docs = await readList(l.path);
      if (!listeners.has(l)) return;
      l.live = true;
      l.next({ docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: META });
    } catch (e) {
      // 已經讀到過就先留著舊的，下次寫入會再讀；一開始就讀不到才算失敗。
      console.warn(e);
      if (!l.live && listeners.delete(l)) l.error?.(explain(e));
    }
  }
  const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
  const announce = (path) => Promise.all([...listeners].filter((l) => l.path === parentOf(path)).map(deliver));

  // 同一台裝置開了兩個視窗時，互相通知。
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(DB_NAME) : null;
  if (channel) channel.onmessage = ({ data }) => { if (typeof data === 'string') announce(data); };

  async function write(path, change) {
    await run('readwrite', (store, out, tx) => {
      const got = store.get(path);
      got.onsuccess = () => {
        try {
          store.put(change(got.result), path);
        } catch (e) {
          out.error = e;
          tx.abort();
        }
      };
    });
    channel?.postMessage(path);
    await announce(path);
  }

  const doc = (path) => ({
    id: path.slice(path.lastIndexOf('/') + 1),
    path,
    get: () => run('readonly', (store, out) => {
      const got = store.get(path);
      got.onsuccess = () => { out.value = docSnap(path, got.result); };
    }),
    set: (body) => write(path, () => copy(body)),
    update: (body) => write(path, (old) => {
      if (old === undefined) throw fail('invalid_argument', 'no such document');
      return merge(old, copy(body));
    }),
  });
  const collection = (path) => ({
    path,
    doc: (id) => doc(`${path}/${id}`),
    onSnapshot(next, error) {
      const l = { path, next, error };
      listeners.add(l);
      deliver(l);
      return () => listeners.delete(l);
    },
  });

  // ---------- 存成檔案 ----------
  // iPhone 主畫面的 app 沒有下載列，所以用分享畫面（可以選「儲存到檔案」）。其他裝置直接下載。
  async function save({ filename, data }) {
    const type = filename.endsWith('.json') ? 'application/json' : 'text/csv';
    const file = new File([data], filename, { type });
    if (isIOS && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return { status: 'saved' };
      } catch (e) {
        if (e.name === 'AbortError') throw fail('declined');
        if (e.name === 'InvalidStateError') throw fail('rate_limited');
        console.warn(e);
      }
    }
    const url = URL.createObjectURL(file);
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { status: 'saved' };
  }

  const parts = {
    db: async () => { if (!('indexedDB' in window)) return null; await open(); return { doc, collection }; },
    user: async () => ({ id: async () => 'me' }),
    downloads: async () => ({ save }),
  };
  window.claude = { use: async (name) => (parts[name] ? parts[name]() : null) };

  // 請瀏覽器不要自動清掉紀錄。
  navigator.storage?.persist?.().catch(() => {});

  // ---------- 從動作示範返回 ----------
  // 全螢幕的 app 沒有瀏覽器的上一頁，所以示範頁自己放一顆返回鍵，回到點進來的那一頁，停在原本的位置。
  // 這段比程式本體早執行，所以換頁時會先跑到這裡，這時候畫面還是舊的那一頁。
  const isMove = (page) => /^#\/?move[-/]/.test(page);
  const chosenDay = () => document.querySelector('main [id^=day-][aria-pressed=true]');
  const scrollers = () => [...document.querySelectorAll('main, main .info')];
  let page = location.hash;
  let depth = history.state?.depth ?? 0; // 這一頁前面還有幾頁是在 app 裡面走過來的
  let origin = null; // 從哪一頁點進示範
  const trail = window.trail = {
    muscle: null, // 解剖圖上選的那一塊，由解剖圖自己寫進來
    returning: false,
    back() { if (depth) history.back(); else location.replace('#moves'); },
    // 還沒按開始以前先選的組數，看完示範回來還在；關掉 app 或隔天就重來。
    want(day) { return wants[`${new Date().toDateString()} ${day}`] ??= {}; },
    // 自己的課表裡，沒有 pair 記號的兩個動作一組，是以前從內建課表抄來的，拆開來一個一個做。
    unpair: (settings) => (settings.plan ? { ...settings, plan: { ...settings.plan, days: Object.fromEntries(Object.entries(settings.plan.days).map(([id, day]) => [id, {
      ...day, blocks: day.blocks.flatMap((b) => (b.moves.length > 1 && !b.pair ? b.moves.map((move) => ({ moves: [move], restSec: b.restSec })) : [b])),
    }])) } } : settings),
    toast: (text) => toast(text, 2500, 'local-toast high'),
    // 手指還按著的時候先不要重畫，不然那一下會不見。
    whenFree(work) { if (pressed) waiting.push(work); else work(); },
  };
  const wants = {};
  let pressed = false;
  const waiting = [];
  addEventListener('pointerdown', () => { pressed = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) {
    addEventListener(type, () => setTimeout(() => { pressed = false; waiting.splice(0).forEach((work) => work()); }, 60), true);
  }
  addEventListener('hashchange', () => {
    const last = page;
    page = location.hash;
    if (history.state?.depth === undefined) history.replaceState({ depth: ++depth }, '');
    else depth = history.state.depth;
    if (isMove(page) && !isMove(last)) origin = { page: last, day: chosenDay()?.id, folds: [...document.querySelectorAll('main details[open][id]')].map((d) => d.id), tops: scrollers().map((s) => s.scrollTop) };
    trail.returning = isMove(last) && origin?.page === page;
    if (trail.returning) setTimeout(putBack, 0, origin);
  });
  // 紀錄要一點時間才讀得出來，所以等內容出現、夠長了，再捲回去。手指一碰就不再動它。
  function putBack({ page: to, day, folds, tops }) {
    const until = Date.now() + 3000;
    let stop = false;
    const touched = () => { stop = true; };
    for (const type of ['pointerdown', 'wheel', 'keydown']) addEventListener(type, touched, { once: true, capture: true });
    (function step() {
      if (stop || location.hash !== to || Date.now() > until) return;
      const button = day && document.getElementById(day);
      if (button && button !== chosenDay()) button.click();
      folds = folds.filter((id) => { const fold = document.getElementById(id); if (fold) fold.open = true; return !fold; });
      const now = scrollers();
      tops.forEach((top, i) => { if (now[i]) now[i].scrollTop = top; });
      if ((day && !button) || folds.length || tops.some((top, i) => Math.abs((now[i]?.scrollTop ?? 0) - top) > 1)) setTimeout(step, 50);
    })();
  }

  // ---------- 像 app 一點 ----------
  if (isIOS) {
    // 點小字的選單時，iPhone 會自動放大整個畫面；這樣寫就不會，兩指放大還是可以用。
    document.querySelector('meta[name=viewport]').content += ', maximum-scale=1';
    // 鍵盤收起來以後，畫面有時候會停在被推上去的位置。
    addEventListener('focusout', () => setTimeout(() => {
      if (!/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || '')) scrollTo(0, 0);
    }, 50));
  }

  const el = (tag, props, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  function toast(text, ms = 5000, className = 'local-toast') {
    const node = el('p', { className, role: 'status' }, text);
    document.body.append(node);
    setTimeout(() => node.remove(), ms);
  }

  // 在 iPhone 的 Safari 打開（還不是主畫面的 app）：告訴他怎麼放到主畫面。
  function guide() {
    const close = () => sheet.remove();
    const step = (...kids) => el('li', {}, ...kids);
    const b = (text) => el('b', {}, text);
    const sheet = el('div', { className: 'local-guide', role: 'dialog', ariaLabel: '放到主畫面' },
      el('div', {},
        el('img', { src: 'icons/apple-touch-icon.png', alt: '', width: 64, height: 64 }),
        el('h2', {}, '最後三步，放到主畫面'),
        el('ol', {},
          step('按 ', b('分享'), '。找不到的話，它在網址列的 ', b('≡'), ' 或 ', b('⋯'), ' 裡面。'),
          step('往下滑，按 ', b('加入主畫面'), '。'),
          step('確認 ', b('打開為網頁 App'), ' 是開的，按右上角的 ', b('加入'), '。')),
        el('p', {}, '以後從主畫面的圖示打開，紀錄才會存在那裡。在 Safari 這裡記的不會搬過去。'),
        el('button', { type: 'button', onclick: close }, '先在這裡看看')));
    document.body.append(sheet);
  }

  addEventListener('DOMContentLoaded', () => {
    if ((isIOS && !isApp) || location.search === '?guide') guide(); // 網址加 ?guide 可以在電腦上看這張說明
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const first = !sw.controller;
    sw.register('sw.js', { scope: './', updateViaCache: 'none' }).catch(console.warn);
    if (first) sw.ready.then(() => { if (isApp || !isIOS) toast('下載好了，以後沒有網路也能打開。'); });
  });
})();
