// 身體變化的照片：正面、左側、右側、左手臂、右手臂。
// 照片只放在這台裝置自己的資料庫（跟訓練紀錄分開放，存壞了也不會影響紀錄），這個檔案裡沒有任何上傳的程式。
// 要離開手機只有一條路：自己存備份，而且當下選了「放照片」。
(() => {
  'use strict';

  const DB_NAME = 'home-workout-3d-photos';
  const STORES = ['shots', 'thumb', 'full']; // 日期和大小、小圖、原圖。分開放，打開日曆時才不用讀原圖。
  const EVERY = 14; // 建議幾天拍一組
  const LATER = 3; // 按「先不拍」以後，過幾天再提醒
  const FULL = [1080, 1440];
  const THUMB = [270, 360];
  const WAITS = [5, 10]; // 倒數幾秒：平常 5 秒，來不及可以換成 10 秒
  const POSES = [
    { id: 'front', name: '正面', how: '手機直直靠在桌上或架子上，大約肚子的高度。按下去再往後退，頭到膝蓋都進畫面。' },
    { id: 'left-side', name: '左側', how: '手機不要動。面對手機往右轉 90 度，讓身體左邊對著手機，手不要擋到肚子。' },
    { id: 'right-side', name: '右側', how: '手機不要動。面對手機往左轉 90 度，讓身體右邊對著手機，手不要擋到肚子。' },
    { id: 'left-arm', name: '左手臂', how: '右手拿手機，左手臂抬到旁邊，手肘彎起來用力。' },
    { id: 'right-arm', name: '右手臂', how: '左手拿手機，右手臂抬到旁邊，手肘彎起來用力。' },
  ];
  // 第一版的側面只有一張，沒有記是哪一邊。照片原封不動留著，照樣看得到、刪得掉、能備份，只是不再拍新的。
  const OLD_SIDE = { id: 'side', name: '側面' };
  const SIDES = ['left-side', 'right-side'];
  const ALL = [POSES[0], OLD_SIDE, ...POSES.slice(1)];
  const COMPARE = { side: SIDES, 'left-side': ['side'], 'right-side': ['side'] }; // 也可以拿來比的
  const MANY = ['', '一', '兩', '三', '四', '五', '六'];

  const pad = (n) => String(n).padStart(2, '0');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / 864e5;
  const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayNumber(v));
  const short = (date) => { const [y, m, d] = date.split('-').map(Number); return `${y === new Date().getFullYear() ? '' : `${y}/`}${m}/${d}`; };
  const keyOf = (date, pose) => `${date}/${pose}`;
  const poseOf = (id) => ALL.find((p) => p.id === id);
  const megabytes = (bytes) => `${Math.max(0.1, bytes / 1048576).toFixed(1)} MB`;
  const remember = (name, value) => { try { localStorage.setItem(name, value); } catch { /* 記不住就用預設的 */ } };
  const recall = (name) => { try { return localStorage.getItem(name); } catch { return null; } };

  function el(tag, props = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k in node && k !== 'list') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    node.append(...kids.filter((kid) => kid !== null && kid !== undefined && kid !== false));
    return node;
  }
  const button = (text, onclick, props = {}) => el('button', { type: 'button', onclick, ...props, className: `button ${props.className ?? ''}`.trim() }, text);

  // ---------- 存檔 ----------
  let opening = null;
  const open = () => (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => STORES.forEach((s) => req.result.createObjectStore(s));
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => { opening = null; };
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
  }).catch((e) => { opening = null; throw e; }));
  // 跟訓練紀錄一樣：iPhone 把 app 放在背景太久，連線可能會斷，斷了就重開一次再做。
  async function run(stores, mode, work) {
    for (let attempt = 0; ; attempt++) {
      try {
        const db = await open();
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(stores, mode);
          const out = {};
          tx.oncomplete = () => resolve(out.value);
          tx.onabort = () => reject(tx.error || new Error('aborted'));
          try { work((name) => tx.objectStore(name), out); } catch (e) { reject(e); tx.abort(); } // 寫到一半出錯，就當作都沒寫
        });
      } catch (e) {
        if (attempt || e?.name === 'QuotaExceededError') throw e;
        const db = await Promise.resolve(opening).catch(() => null);
        db?.close();
        opening = null;
      }
    }
  }
  const read = (store, key) => run([store], 'readonly', (at, out) => { const q = at(store).get(key); q.onsuccess = () => { out.value = q.result; }; });

  let index = new Map(); // 日期/姿勢 → { date, pose, at, bytes }
  let broken = false;
  async function load() {
    try {
      const reading = run(['shots'], 'readonly', (at, out) => { const q = at('shots').getAll(); q.onsuccess = () => { out.value = q.result; }; });
      const list = await Promise.race([reading, new Promise((_, reject) => setTimeout(() => reject(new Error('photos: no answer')), 4000))]);
      index = new Map(list.map((shot) => [keyOf(shot.date, shot.pose), shot]));
      broken = false;
    } catch (e) {
      console.warn(e);
      broken = true;
    }
  }
  const urls = new Map(); // 小圖的網址，只在這台裝置的記憶體裡
  const forget = (key) => { URL.revokeObjectURL(urls.get(key)); urls.delete(key); };
  const blobUrl = (buffer) => URL.createObjectURL(new Blob([buffer], { type: 'image/jpeg' }));

  async function put({ date, pose, at, full, thumb }) {
    const key = keyOf(date, pose);
    const shot = { date, pose, at, bytes: full.byteLength + thumb.byteLength };
    await run(STORES, 'readwrite', (store) => {
      store('shots').put(shot, key);
      store('thumb').put(thumb, key);
      store('full').put(full, key);
    });
    forget(key);
    index.set(key, shot);
  }
  async function remove(date, pose) {
    const key = keyOf(date, pose);
    await run(STORES, 'readwrite', (store) => STORES.forEach((s) => store(s).delete(key)));
    forget(key);
    index.delete(key);
  }

  const shotsOn = (date) => ALL.filter((p) => index.has(keyOf(date, p.id)));
  function missingOn(date) {
    const missing = POSES.filter((p) => !index.has(keyOf(date, p.id)));
    const oldSet = date !== today() && index.has(keyOf(date, 'side')) && !SIDES.some((id) => index.has(keyOf(date, id)));
    return oldSet ? missing.filter((p) => !SIDES.includes(p.id)) : missing; // 以前那一組本來就是四張，不算少拍
  }
  const datesOf = (pose) => [...index.values()].filter((s) => !pose || s.pose === pose).map((s) => s.date).filter((d, i, all) => all.indexOf(d) === i).sort();
  const totalBytes = () => [...index.values()].reduce((sum, s) => sum + s.bytes, 0);

  // ---------- 畫成 3:4 的 JPEG ----------
  function draw(source, [sw, sh], [w, h], { turn = 0, whole = false } = {}) {
    const canvas = el('canvas', { width: w, height: h });
    const g = canvas.getContext('2d');
    g.fillStyle = '#1d2a30';
    g.fillRect(0, 0, w, h);
    const [seenW, seenH] = turn % 180 ? [sh, sw] : [sw, sh];
    const k = Math[whole ? 'min' : 'max'](w / seenW, h / seenH);
    g.translate(w / 2, h / 2);
    g.rotate((turn * Math.PI) / 180);
    g.drawImage(source, (-sw * k) / 2, (-sh * k) / 2, sw * k, sh * k);
    return canvas;
  }
  const encode = (canvas, quality) => new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? blob.arrayBuffer().then(resolve, reject) : reject(new Error('photos: no jpeg'))), 'image/jpeg', quality);
  });
  async function still(source, size, options) {
    const big = draw(source, size, FULL, options);
    const small = draw(big, FULL, THUMB);
    const [full, thumb] = await Promise.all([encode(big, 0.86), encode(small, 0.75)]);
    big.width = small.width = 0; // iPhone 給畫布的記憶體很少，用完就還
    return { full, thumb };
  }

  // ---------- 問一句 ----------
  function ask(title, lines, choices) {
    return new Promise((resolve) => {
      const box = el('dialog', { className: 'ask', 'aria-label': title },
        el('h2', {}, title), ...lines.map((line) => el('p', {}, line)),
        el('div', { className: 'choices' }, ...choices.map(([text, value, className]) => button(text, () => { box.returnValue = value; box.close(value); }, { className }))));
      box.addEventListener('close', () => { box.remove(); resolve(box.returnValue || ''); });
      document.body.append(box);
      box.showModal();
    });
  }
  function waiting(text) {
    const line = el('p', { role: 'status' }, text);
    const box = el('dialog', { className: 'ask', oncancel: (e) => e.preventDefault() }, line);
    document.body.append(box);
    box.showModal();
    return { say: (now) => { line.textContent = now; }, end: () => { box.close(); box.remove(); } };
  }
  const tell = (title, line) => ask(title, [line], [['知道了', 'ok', 'main']]);

  // ---------- 拍照 ----------
  let closeOpen = null;
  const closeAll = () => closeOpen?.();
  addEventListener('hashchange', closeAll);

  function shoot({ date, poses, live: withCamera = true, done }) {
    closeAll();
    let pose = poses[0];
    let facing = recall('photo-camera') === 'environment' ? 'environment' : 'user';
    let ghostOn = recall('photo-ghost') !== 'off';
    let stream = null;
    let round = 0; // 每次重開鏡頭就加一，晚到的舊鏡頭才不會蓋掉新的
    let ready = false;
    let counting = null;
    let taken = null; // 拍好、還沒按「用這張」的那一張
    let takenUrl = '';
    let ghostUrl = '';
    let busy = false;
    let closed = false;
    let picking = false; // 正在用 iPhone 的相機或相簿
    let changed = false;
    let sound = null;

    const video = el('video', { muted: true, playsInline: true, autoplay: true, 'aria-label': '鏡頭畫面' });
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    const shown = el('img', { className: 'shown', alt: '剛剛拍的', hidden: true });
    const ghost = el('img', { className: 'ghost', alt: '', hidden: true });
    const count = el('p', { className: 'count', role: 'timer', hidden: true });
    const note = el('div', { className: 'no-camera', hidden: true });
    const frame = el('div', { className: 'frame' }, video, shown, ghost, note, count);
    const chips = el('div', { className: 'poses', role: 'group', 'aria-label': '拍哪一張' });
    const how = el('p', { className: 'how' });
    const tools = el('div', { className: 'tools' });
    const main = el('div', { className: 'shutter' });
    const said = el('p', { className: 'sr-only', role: 'status' });
    const picker = el('input', { type: 'file', accept: 'image/*', className: 'sr-only', tabIndex: -1, 'aria-label': '選一張照片', onchange: picked, oncancel: () => { picking = false; if (!taken) start(); } });
    const box = el('dialog', { className: 'shoot', 'aria-label': '拍身體照片' },
      el('header', {}, el('h2', {}, '身體照片'), button('關掉', () => box.close(), { className: 'small' })),
      chips, el('div', { className: 'stage' }, frame), how, tools, main, picker, said);

    const waitKey = () => `photo-count-${pose.id}`; // 換了名字，第一版選過的 3 秒、10 秒就不再用
    const waitFor = () => WAITS.find((n) => String(n) === recall(waitKey())) ?? WAITS[0];
    const otherWait = () => WAITS.find((n) => n !== waitFor());
    const turnKey = () => `photo-turn-${facing}`;
    const turn = () => (Number(recall(turnKey())) || 0) % 360;

    function stop() {
      round++;
      ready = false;
      cancelCount();
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
    }
    function trouble(line) {
      stop();
      note.replaceChildren(el('p', {}, line), el('p', {}, '也可以用下面的按鈕，用 iPhone 的相機拍，或從相簿選。'), button('再試一次', start, {}));
      note.hidden = false;
      paint();
    }
    async function start() {
      stop();
      if (closed || taken) return;
      if (!withCamera) { note.replaceChildren(el('p', {}, '這是以前的日子，用下面的按鈕選一張照片。')); note.hidden = false; paint(); return; }
      note.hidden = true;
      paint();
      const mine = round;
      const stale = () => closed || mine !== round;
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera here'), { name: 'NotFoundError' });
        const got = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
        if (stale()) { got.getTracks().forEach((t) => t.stop()); return; }
        stream = got;
        got.getVideoTracks()[0]?.addEventListener('ended', () => { if (!stale()) trouble('鏡頭被關掉了。'); });
        video.srcObject = got;
        Promise.resolve(video.play()).catch((e) => console.warn(e));
        // iPhone 有時候會給一個一直沒有畫面的鏡頭，也不會說有錯，所以等一下就自己判斷。
        const until = Date.now() + 6000;
        while (!stale() && !(video.videoWidth && video.readyState >= 2)) {
          if (Date.now() > until) { trouble('鏡頭開了，可是沒有畫面。'); return; }
          await new Promise((r) => setTimeout(r, 100));
        }
        if (stale()) return;
        ready = true;
        paint();
      } catch (e) {
        if (stale()) return;
        console.warn(e);
        trouble(e.name === 'NotAllowedError' || e.name === 'SecurityError' ? '沒有允許用相機，所以這裡沒有畫面。' : e.name === 'NotFoundError' ? '這裡找不到相機。' : '相機現在打不開。');
      }
    }

    function beep(high) {
      if (!sound || sound.state !== 'running') return;
      const [o, g] = [sound.createOscillator(), sound.createGain()];
      o.frequency.value = high ? 1320 : 880;
      g.gain.setValueAtTime(0.25, sound.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, sound.currentTime + (high ? 0.35 : 0.15));
      o.connect(g).connect(sound.destination);
      o.start();
      o.stop(sound.currentTime + 0.4);
    }
    function cancelCount() {
      clearInterval(counting);
      counting = null;
      count.hidden = true;
    }
    function press() {
      if (counting) { cancelCount(); paint(); return; }
      if (!ready || busy) return;
      try { sound ??= new (window.AudioContext || window.webkitAudioContext)(); sound.resume?.(); } catch { sound = null; } // 沒有聲音也能拍
      const end = Date.now() + waitFor() * 1000;
      let last = waitFor() + 1;
      const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000);
        if (left <= 0) { cancelCount(); beep(true); snap(); return; }
        if (left === last) return;
        last = left;
        count.textContent = String(left);
        if (left <= 3) beep(false);
      };
      count.hidden = false;
      counting = setInterval(tick, 50);
      tick();
      paint();
    }
    async function snap() {
      if (!ready || busy || taken) return;
      busy = true;
      const mine = round;
      frame.classList.add('flash');
      setTimeout(() => frame.classList.remove('flash'), 250);
      try {
        const shot = await still(video, [video.videoWidth, video.videoHeight], { turn: turn() });
        if (closed || mine !== round) return;
        review(shot);
      } catch (e) {
        console.warn(e);
        await tell('這張沒拍成', '再按一次試試看。');
      } finally {
        busy = false;
        if (!closed) paint();
      }
    }
    async function picked() {
      picking = false;
      const file = picker.files?.[0];
      picker.value = '';
      if (!file) return start();
      busy = true;
      paint();
      const url = URL.createObjectURL(file);
      try {
        const image = new Image();
        image.src = url;
        await (image.decode ? image.decode() : new Promise((ok, no) => { image.onload = ok; image.onerror = no; }));
        const shot = await still(image, [image.naturalWidth, image.naturalHeight], { whole: true });
        if (!closed) review(shot);
      } catch (e) {
        console.warn(e);
        await tell('這張照片打不開', '換一張再試試看。');
        if (!closed) start();
      } finally {
        URL.revokeObjectURL(url);
        busy = false;
        if (!closed) paint();
      }
    }
    function review(shot) {
      stop();
      taken = shot;
      takenUrl = blobUrl(shot.full);
      shown.src = takenUrl;
      note.hidden = true;
      said.textContent = `${pose.name}拍好了`;
      paint();
    }
    function drop() {
      taken = null;
      URL.revokeObjectURL(takenUrl);
      takenUrl = '';
      shown.removeAttribute('src');
    }
    async function keep() {
      if (busy || !taken) return;
      busy = true;
      paint();
      try {
        await put({ date, pose: pose.id, at: Date.now(), ...taken });
        changed = true;
      } catch (e) {
        console.warn(e);
        busy = false;
        paint();
        await tell('這張沒有存成功', e?.name === 'QuotaExceededError' ? '手機的空間滿了。先清一點空間，再按一次「用這張」。訓練紀錄和其他照片都沒有動到。' : '再按一次「用這張」試試看。訓練紀錄和其他照片都沒有動到。');
        return;
      }
      busy = false;
      if (closed) return;
      drop();
      const next = poses.find((p) => p !== pose && !index.has(keyOf(date, p.id)));
      if (next) { go(next); return; }
      box.close();
      trail.toast(poses.length > 1 ? `${shotsOn(date).length} 張都存好了，在日曆裡看得到。` : '存好了。');
    }
    async function go(next) {
      if (busy) return;
      drop();
      pose = next;
      showGhost();
      start();
    }
    async function showGhost() {
      URL.revokeObjectURL(ghostUrl);
      ghostUrl = '';
      ghost.removeAttribute('src');
      ghost.hidden = true;
      const [mine, last] = [pose, datesOf(pose.id).filter((d) => d < date).at(-1)];
      if (!last) return;
      try {
        const full = await read('full', keyOf(last, pose.id));
        if (closed || mine !== pose || !full) return;
        ghostUrl = blobUrl(full);
        ghost.src = ghostUrl;
        ghost.dataset.date = last;
        paint();
      } catch (e) { console.warn(e); }
    }
    function paint() {
      const mirrored = facing === 'user' && !taken;
      frame.classList.toggle('mirror', mirrored);
      frame.dataset.turn = String(turn());
      video.hidden = !!taken || !note.hidden;
      shown.hidden = !taken;
      ghost.hidden = !ghostUrl || !ghostOn || !note.hidden;
      chips.replaceChildren(...(poses.length > 1 ? poses.map((p) => el('button', {
        type: 'button', className: 'toggle', 'aria-pressed': String(p === pose), disabled: busy || !!counting, onclick: () => { if (p !== pose) go(p); },
      }, `${index.has(keyOf(date, p.id)) ? '✓' : ''}${p.name}`)) : [el('p', {}, `${short(date)} ${pose.name}`)]));
      how.textContent = taken ? (ghostUrl ? '跟上次的影子對一下，姿勢差不多就可以。' : '看一下清不清楚，有沒有拍完整。') : pose.how;
      const tool = (text, onclick, label) => el('button', { type: 'button', className: 'tool', onclick, 'aria-label': label, disabled: busy || !!counting }, text);
      const shadow = ghostUrl && note.hidden ? tool(`影子：${ghostOn ? '開' : '關'}`, () => { ghostOn = !ghostOn; remember('photo-ghost', ghostOn ? 'on' : 'off'); paint(); }, `上次的影子，現在${ghostOn ? '開著' : '關著'}`) : null;
      if (taken) {
        tools.replaceChildren(...[shadow].filter(Boolean));
        main.replaceChildren(button('重拍', () => { drop(); start(); }, { disabled: busy }), button(busy ? '正在存' : '用這張', keep, { className: 'main', disabled: busy }));
        return;
      }
      tools.replaceChildren(...(ready ? [
        tool(`倒數 ${waitFor()} 秒`, () => { remember(waitKey(), String(otherWait())); paint(); }, `倒數 ${waitFor()} 秒，按一下換成 ${otherWait()} 秒`),
        tool('換鏡頭', () => { facing = facing === 'user' ? 'environment' : 'user'; remember('photo-camera', facing); start(); }, '換前後鏡頭'),
        shadow,
        tool('畫面歪了', () => { remember(turnKey(), String((turn() + 90) % 360)); paint(); }, '畫面歪了，轉 90 度'),
      ] : []).filter(Boolean));
      main.replaceChildren(...[
        withCamera && note.hidden ? button(counting ? '取消' : ready ? `拍${pose.name}` : '正在開鏡頭', press, { className: 'main', disabled: (!ready && !counting) || busy }) : null,
        button(busy ? '正在處理' : '用 iPhone 相機或相簿', () => { stop(); picking = true; picker.click(); }, { disabled: busy || !!counting, className: note.hidden ? '' : 'main' }),
      ].filter(Boolean));
    }
    // 換到別的 app 就關掉鏡頭，回來再開。從 iPhone 相機回來時，先等一下看有沒有拿到照片。
    const hidden = () => {
      if (taken) return;
      if (document.hidden) { stop(); paint(); return; }
      setTimeout(() => { if (!closed && !document.hidden && !taken && !busy && !stream && note.hidden) { picking = false; start(); } }, picking ? 1200 : 0);
    };
    document.addEventListener('visibilitychange', hidden);
    const shut = () => box.close();
    closeOpen = shut;
    box.addEventListener('close', () => {
      closed = true;
      if (closeOpen === shut) closeOpen = null;
      document.removeEventListener('visibilitychange', hidden);
      stop();
      drop();
      URL.revokeObjectURL(ghostUrl);
      sound?.close?.().catch?.(() => {});
      box.remove();
      if (changed) done?.();
    });
    document.body.append(box);
    box.showModal();
    showGhost();
    start();
  }

  // ---------- 看照片、跟以前比 ----------
  function look({ date, pose, done }) {
    closeAll();
    let big = null;
    let other;
    let made = [];
    let turnOf = 0;
    const body = el('div', { className: 'look-body' });
    const box = el('dialog', { className: 'shoot look', 'aria-label': '看身體照片' },
      el('header', {}, el('h2', {}, `${short(date)} 的照片`), button('關掉', () => box.close(), { className: 'small' })), body);
    const release = () => { made.forEach((u) => URL.revokeObjectURL(u)); made = []; };
    async function paint() {
      const mine = ++turnOf;
      const { id, name } = poseOf(pose);
      const here = { key: keyOf(date, id), date, pose: id };
      const same = [id, ...(COMPARE[id] ?? [])];
      const others = same.flatMap((p) => datesOf(p).filter((d) => d !== date).map((d) => ({ key: keyOf(d, p), date: d, pose: p })))
        .sort((a, b) => a.date.localeCompare(b.date));
      // 先找同一個姿勢、比較早的那一張；沒有才拿沒分左右的那一張。
      const best = (list) => list.filter((o) => o.pose === id).at(-1) ?? list.filter((o) => o.pose === same[1]).at(-1) ?? list.at(-1);
      const against = others.find((o) => o.key === other) ?? best(others.filter((o) => o.date < date)) ?? best(others);
      other = against?.key;
      const shots = [index.has(here.key) ? here : null, against].filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
      const pictures = await Promise.all(shots.map((o) => read('full', o.key).catch((e) => { console.warn(e); return null; })));
      if (mine !== turnOf || !box.isConnected) return;
      release();
      if (!shots.some((o) => o.key === big)) big = null;
      const nameIf = (o) => (o.pose === id ? '' : ` 的${poseOf(o.pose).name}`);
      const pair = el('div', { className: `pair${shots.length > 1 && !big ? '' : ' one'}` }, ...shots.map((o, i) => {
        if (big && big !== o.key) return null;
        const url = pictures[i] ? blobUrl(pictures[i]) : '';
        if (url) made.push(url);
        const label = `${short(o.date)}${nameIf(o)}${o === here ? '（這天）' : ''}`;
        const full = `${short(o.date)} 的${poseOf(o.pose).name}`;
        return el('figure', {}, el('button', { type: 'button', 'aria-label': `${full}，${big ? '縮小' : '放大'}`, disabled: shots.length < 2, onclick: () => { big = big ? null : o.key; paint(); } },
          url ? el('img', { src: url, alt: full }) : el('p', {}, '這張讀不出來')), el('figcaption', {}, label));
      }));
      const select = el('select', { id: 'compare-with', onchange: () => { other = select.value; big = null; paint(); } },
        ...[...others].reverse().map((o) => el('option', { value: o.key, selected: o.key === other }, `${short(o.date)}${nameIf(o)}${o === others[0] ? '（最早）' : ''}`)));
      let hint = others.length ? '' : `再拍一次${name}，這裡就會並排比。`;
      if (id === 'side' && !against) hint = '這張側面是還沒分左右的時候拍的。以後拍了左側或右側，這裡可以並排比。';
      else if (against && (id === 'side') !== (against.pose === 'side')) hint = `${short(id === 'side' ? date : against.date)} 的側面那時候還沒分左右。方向不一樣的話，換另一側來比。`;
      const sidesLeft = POSES.filter((p) => SIDES.includes(p.id) && !index.has(keyOf(date, p.id)));
      const again = (text, poses) => button(text, () => { box.close(); shoot({ date, poses, live: date === today(), done }); });
      body.replaceChildren(...[
        el('div', { className: 'poses', role: 'group', 'aria-label': '看哪一張' }, ...ALL.filter((p) => p !== OLD_SIDE || index.has(keyOf(date, p.id))).map((p) => el('button', { type: 'button', className: 'toggle', 'aria-pressed': String(p.id === id), disabled: !index.has(keyOf(date, p.id)), onclick: () => { pose = p.id; big = null; paint(); } }, p.name))),
        pair,
        others.length ? el('p', { className: 'against' }, el('label', { htmlFor: 'compare-with' }, '跟哪一天比'), select) : null,
        hint ? el('p', { className: 'how' }, hint) : null,
        el('div', { className: 'shutter' },
          id !== 'side' ? again(date === today() ? '重拍這張' : '換一張', [poseOf(id)]) : date === today() && sidesLeft.length ? again(`拍${sidesLeft.map((p) => p.name).join('和')}`, sidesLeft) : null,
          button('刪掉這張', async () => {
            if (await ask('要刪掉這張照片嗎？', [`${short(date)} 的${name}。刪掉以後救不回來，其他照片和紀錄都不會動。`], [['留著', '', ''], ['刪掉', 'yes', 'danger']]) !== 'yes') return;
            try { await remove(date, id); } catch (e) { console.warn(e); await tell('沒有刪掉', '再試一次。'); return; }
            done?.();
            const left = shotsOn(date)[0];
            if (!left) { box.close(); return; }
            pose = left.id;
            paint();
          }, { className: 'danger-line' })),
      ].filter(Boolean));
    }
    const shut = () => box.close();
    closeOpen = shut;
    box.addEventListener('close', () => { if (closeOpen === shut) closeOpen = null; release(); box.remove(); });
    document.body.append(box);
    box.showModal();
    paint();
  }

  // ---------- 日曆那一天、今天那一頁 ----------
  function thumb(date, pose) {
    const key = keyOf(date, pose);
    const img = el('img', { alt: '' });
    if (urls.has(key)) img.src = urls.get(key);
    else {
      read('thumb', key).then((buffer) => {
        if (!buffer) return;
        if (!urls.has(key)) urls.set(key, blobUrl(buffer));
        img.src = urls.get(key);
      }).catch((e) => console.warn(e));
    }
    return img;
  }
  function day(date, redraw) {
    const [have, isToday] = [shotsOn(date), date === today()];
    if (broken) return el('div', { className: 'body-shots' }, el('p', { className: 'goal-line' }, el('b', {}, '照片'), el('span', {}, '現在讀不到，不代表照片不見了。把 app 關掉再打開看看。')));
    if (!have.length && !isToday) return null;
    const missing = missingOn(date);
    return el('div', { className: 'body-shots' },
      el('p', { className: 'goal-line' }, el('b', {}, '照片'),
        el('span', {}, have.length ? (missing.length ? `拍了 ${have.length} 張，${isToday ? '還沒' : '沒'}拍${missing.map((p) => p.name).join('、')}` : `${MANY[have.length]}張都有`) : '今天還沒拍'),
        isToday && missing.length ? button(have.length ? '接著拍' : '拍照', () => shoot({ date, poses: have.length ? missing : POSES, done: redraw }), { className: 'small', id: 'shots-take' }) : null),
      have.length ? el('div', { className: `shots${have.length > 4 ? ' five' : ''}` }, ...have.map((p) => el('button', { type: 'button', id: `shot-${p.id}`, 'aria-label': `看${p.name}，可以跟以前比`, onclick: () => look({ date, pose: p.id, done: redraw }) }, thumb(date, p.id), el('span', {}, p.name)))) : null);
  }
  function nudge(redraw) {
    if (broken) return null;
    const now = today();
    const [have, missing, last] = [shotsOn(now), missingOn(now), datesOf().filter((d) => d < now).at(-1)];
    const card = (line, action, poses) => el('section', { className: 'block shots-card', id: 'shots-card' }, el('h2', {}, '身體照片'), el('p', {}, line),
      el('div', { className: 'choices' }, button(action, () => shoot({ date: now, poses, done: redraw }), { className: 'main', id: 'shots-start' }),
        have.length ? null : button('先不拍', () => { remember('photo-later', now); redraw(); })));
    if (have.length) return missing.length ? card(`今天拍了 ${have.length} 張，還沒拍${missing.map((p) => p.name).join('、')}。少拍也沒關係，拍好的都存著。`, '接著拍', missing) : null;
    const later = recall('photo-later');
    if (isDate(later) && dayNumber(now) - dayNumber(later) < LATER && later <= now) return null;
    if (!last) return card('體重看不出來的變化，照片看得出來。正面、左側、右側、左手臂、右手臂，一組五張，兩週拍一次，只存在這台手機裡。', '拍第一組', POSES);
    const days = dayNumber(now) - dayNumber(last);
    return days >= EVERY ? card(`上次拍是 ${short(last)}，${days === EVERY ? '剛好兩週' : `過了 ${days} 天`}。拍的時候會疊上次的影子，姿勢比較好對。`, '拍今天的照片', POSES) : null;
  }

  // ---------- 備份 ----------
  // 有照片的備份：照片放在檔案最後面，一張一行。整個檔案還是正常的 JSON，舊版也讀得進去，只是不會讀照片。
  const MARK = ',\n"photos":[\n';
  const toBase64 = (buffer) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([buffer]));
  });
  const fromBase64 = (text) => {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('photos: not a jpeg');
    return bytes.buffer;
  };
  async function backup(text) {
    if (!index.size) return text;
    const size = totalBytes() * 1.34;
    const choice = await ask('這次的備份要放照片嗎？', [
      `這裡有 ${index.size} 張身體照片，放進去檔案大約 ${megabytes(size)}。`,
      '放了照片，拿到這個檔案的人就看得到。要讓照片只留在手機裡，存的時候選「我的 iPhone」，不要選 iCloud 雲碟，也不要傳給別人。',
    ], [['不放照片', 'plain', 'main'], ['放照片', 'photos', ''], ['先不備份', '', '']]);
    if (choice === 'plain') return text;
    if (choice !== 'photos') return null;
    const wait = waiting('正在把照片放進備份');
    let file;
    let missed = 0;
    try {
      const parts = [text.trimEnd().replace(/\}$/, '').trimEnd(), MARK];
      let first = true;
      for (const [key, shot] of [...index].sort(([a], [b]) => a.localeCompare(b))) {
        const [full, small] = [await read('full', key), await read('thumb', key)];
        if (!full || !small) { missed++; continue; }
        parts.push(`${first ? '' : ',\n'}${JSON.stringify({ date: shot.date, pose: shot.pose, at: shot.at, thumb: await toBase64(small), full: await toBase64(full) })}`);
        first = false;
        wait.say(`正在把照片放進備份：${parts.length - 2}／${index.size}`);
      }
      parts.push('\n]}');
      file = new Blob(parts, { type: 'application/json' });
    } catch (e) {
      console.warn(e);
      wait.end();
      await tell('備份沒有做好', '照片讀到一半出了問題，所以沒有存檔。照片和紀錄都還在，再試一次，或先存一份不放照片的。');
      return null;
    }
    wait.end();
    // iPhone 的分享畫面要剛按完才肯打開，所以做好以後再請他按一次。
    const save = await ask('有照片的備份做好了', [`檔案 ${megabytes(file.size)}。${missed ? `有 ${missed} 張讀不出來，沒有放進去。` : ''}`], [['先不存', '', ''], ['存起來', 'yes', 'main']]);
    if (save !== 'yes') return null;
    file.withPhotos = true;
    return file;
  }
  const named = (name, data) => (data.withPhotos ? name.replace('備份-', '備份-含照片-') : name);
  const saved = (data) => { if (data.withPhotos) remember('photo-backup', today()); };

  let incoming = null; // 備份檔裡的照片，一張一行，等他選好怎麼讀才放進來
  async function openBackup(file) {
    incoming = null;
    const text = await file.text();
    const cut = text.lastIndexOf(MARK);
    if (cut < 0) return text;
    incoming = text.slice(cut + MARK.length, text.lastIndexOf('\n]}')).split('\n').map((line) => line.replace(/,$/, '')).filter(Boolean);
    return `${text.slice(0, cut)}\n}`;
  }
  async function take(how) {
    const lines = incoming;
    incoming = null;
    if (!lines || !how) return;
    const seen = new Set();
    let bad = 0;
    let full = false;
    let step = 0;
    const wait = waiting('正在讀照片');
    for (const line of lines) {
      if (step++ % 5 === 0) { wait.say(`正在讀照片：${step}／${lines.length}`); await new Promise((next) => setTimeout(next)); }
      try {
        const shot = JSON.parse(line);
        if (!isDate(shot.date) || !poseOf(shot.pose) || typeof shot.at !== 'number') throw new Error('photos: bad record');
        const key = keyOf(shot.date, shot.pose);
        if (how === 'add' && index.has(key)) continue; // 合併時只補這裡沒有的，不蓋掉手機裡的照片
        await put({ date: shot.date, pose: shot.pose, at: shot.at, full: fromBase64(shot.full), thumb: fromBase64(shot.thumb) });
        seen.add(key);
      } catch (e) {
        console.warn(e);
        bad++;
        if (e?.name === 'QuotaExceededError') { full = true; break; }
      }
    }
    wait.end();
    // 覆蓋：檔案裡的都好好放進來了，才把這裡多的刪掉。
    if (how === 'replace' && !bad) for (const { date, pose } of [...index.values()]) if (!seen.has(keyOf(date, pose))) await remove(date, pose).catch((e) => console.warn(e));
    if (bad) await tell('有些照片沒有讀進來', full ? '手機的空間滿了，後面的照片沒有放進來。訓練紀錄都讀好了。清一點空間再讀一次，選「合併」就會補上。' : `${bad} 張照片的內容有問題，沒有放進來。其他照片和訓練紀錄都讀好了。`);
  }
  const tail = () => (index.size ? `、照片 ${index.size} 張` : '');
  const inFile = () => (incoming?.length ? `、照片 ${incoming.length} 張` : '');
  const mergeNote = () => (incoming?.length ? '照片只補這裡沒有的，不會蓋掉現在的。' : '');
  const replaceNote = () => (incoming?.length ? '照片也會換成檔案裡的。' : index.size ? '檔案裡沒有照片，所以這裡的照片會留著。' : '');
  const backupNote = () => { const last = recall('photo-backup'); return index.size ? (isDate(last) ? `照片上次放進備份：${short(last)}。` : '照片還沒有放進備份過。') : ''; };

  window.photos = { load, has: (date) => shotsOn(date).length > 0, any: () => index.size > 0, day, nudge, backup, named, saved, open: openBackup, take, tail, inFile, mergeNote, replaceNote, backupNote };
})();
