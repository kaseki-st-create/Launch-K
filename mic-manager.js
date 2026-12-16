// ============================================================
// mic-manager.js — マイク操作の「本体側の管理役」（メインプロセス）
//
// やること
//  ・COMの処理は、専用のワーカースレッド（mic-worker.js）に任せる。ここは依頼を送って、結果を待つだけ。
//  ・固まったら、2秒（操作は2.5秒）で諦めて、そのワーカーを捨てる。連続で固まったら、しばらく（30秒）は呼ばない。
//    → 本体（Launch-0のサーバーなど）は、マイクの不調に巻き込まれない。
//  ・2秒ごとに録音デバイスの一覧と状態を読み、最新を持っておく（画面・スマホは、これを見るだけ）。
//  ・依頼は1つずつ順番に処理する（状態の読み取りと書き込みが、途中で混ざらないように）。
//  ・自動で解除する（ミュートにする自動の処理は無い）：Launch-Kを起動したとき・マイクがつながったときに、
//    ボタンにひもづくマイク（または、解除の予約があるマイク）がミュート中なら、解除して知らせる。
//    ただし、Launch-Kがこの起動中にミュートしたマイクは、つなぎ直しても解除しない（Bluetoothが一瞬切れたときの対策）。
//
// 安全設計
//  ・読めなかった・古い（7秒以上更新されていない）ときは、「ミュート中」とは言わない（stale / ok=false）。
//  ・書き込みのあとは必ず読み直して、実際の状態で成功・失敗を判断する。
// ============================================================
"use strict";
const core = require("./mic-core");

const POLL_MS = 2000;
const FAST_POLL_MS = 1000;       // 画面が見えているときの確認の間隔
const IDLE_POLL_MS = 10 * 1000; // 予約だけが残っているとき（マイクのボタンが無いとき）の確認の間隔
const LIST_TIMEOUT_MS = 2000;
const SET_TIMEOUT_MS = 2500;
const READY_TIMEOUT_MS = 10 * 1000; // ワーカーの起動（koffiの読み込み・COMの初期化）を待つ上限。初回が遅い環境（ウイルス対策のスキャンなど）で、起動待ちを「固まった」と誤判定しない
const STALE_MS = 7000;
const FAIL_LIMIT = 3;       // 連続でこの回数、固まったら
const BLOCK_MS = 30 * 1000; // この間は、ワーカーを呼ばない

// 本物のワーカースレッドを起動する関数を作る（テストでは、代わりに偽物を渡す）
function defaultSpawn(workerPath) {
  return function spawn() {
    const { Worker } = require("worker_threads");
    const w = new Worker(workerPath);
    return {
      send: (m) => w.postMessage(m),
      onMessage: (cb) => w.on("message", cb),
      onError: (cb) => { w.on("error", cb); w.on("exit", () => cb(new Error("exit"))); },
      terminate: () => { try { Promise.resolve(w.terminate()).catch(() => {}); } catch (e) { /* 無視 */ } },
    };
  };
}

function normalizeDevices(list) {
  const out = [];
  for (const d of Array.isArray(list) ? list : []) {
    if (!d || !core.isSafeDeviceId(d.id)) continue;
    const dev = {
      id: d.id,
      name: core.cleanName(d.name) || "（名前なし）",
      formFactor: Number.isFinite(d.formFactor) ? d.formFactor : 10,
      state: Number.isFinite(d.state) ? d.state : 0,
      muted: d.muted === true ? true : d.muted === false ? false : null,
      // 接続方式（usb / bluetooth / other）と、容器IDが本体のものか。Windowsの情報で分かったときだけ入る（分からなければ null）
      bus: d.bus === "usb" || d.bus === "bluetooth" || d.bus === "other" ? d.bus : null,
      machine: d.machine === true ? true : d.machine === false ? false : null,
    };
    dev.kind = core.kindLabel(dev);
    dev.micLike = core.isMicLike(dev);
    dev.virtual = core.isVirtual(dev);
    dev.label = core.displayName(dev);
    out.push(dev);
  }
  // 画面に出す名前が重なるとき（内蔵マイクが2つ、同じ機種のマイクを2台、など）は、「（2）」「（3）」を付けて見分ける（デバイスIDの順で固定）
  const groups = new Map();
  for (const d of out) { if (!groups.has(d.label)) groups.set(d.label, []); groups.get(d.label).push(d); }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    list.forEach((d, i) => { if (i > 0) d.label = d.label + "（" + (i + 1) + "）"; });
  }
  return out;
}

function createMicManager(opts) {
  const spawn = opts.spawn;
  const now = opts.now || (() => Date.now());
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
  const pollMs = opts.pollMs || POLL_MS;
  const listTimeout = opts.listTimeoutMs || LIST_TIMEOUT_MS;
  const setTimeoutMs = opts.setTimeoutMs || SET_TIMEOUT_MS;
  const blockMs = opts.blockMs || BLOCK_MS;
  const readyTimeout = opts.readyTimeoutMs || READY_TIMEOUT_MS;

  let worker = null;
  let resolveReady = null; // 現在のワーカーの「起動完了」待ちを終わらせる関数
  let readyP = null;       // 現在のワーカーの「起動完了」待ち（true=使える／false=使えない）
  let initFailed = false;  // ワーカーの初期化に失敗した（直後の依頼に、固まった扱いではなく「使えない」と返すため）
  let stuck = false;       // 固まって捨てたワーカーが、まだ残っている可能性（終了を妨げないよう、終了時に確認する）
  let unavailable = false; // この環境ではCOMが使えない（Windows以外・koffiが読めない）
  let seq = 0;
  const pending = new Map();
  let fails = 0;
  let blockedUntil = 0;
  let snap = { ok: false, at: 0, devices: [], error: "starting" };
  let lastSig = "";
  let timer = null;
  let currentPoll = 0;
  let boundIds = new Set();   // ボタンに紐づく1台用のマイクID
  let boundGroups = [];       // 「すべてのマイクまとめて」ボタンの除外リスト（配列の配列）
  const ourMuted = new Set(); // Launch-Kが、この起動中にミュートしたマイクID（メモリの中だけ。ファイルには残さない）
  let startupPending = false; // 起動直後の自動解除が、まだ済んでいない
  let startupDeadline = 0;
  let prevActive = null;
  const records = opts.records || null;                 // 記録・予約の入れ物（無くても動く）
  const onAutoUnmute = typeof opts.onAutoUnmute === "function" ? opts.onAutoUnmute : () => {};
  let queue = Promise.resolve();
  let refreshQueued = false;

  function failAll(error) {
    const cbs = Array.from(pending.values());
    pending.clear();
    for (const cb of cbs) { try { cb({ ok: false, error }); } catch (e) { /* 無視 */ } }
  }
  function killWorker() {
    const w = worker;
    worker = null;
    if (resolveReady) { try { resolveReady(false); } catch (e) { /* 無視 */ } }
    resolveReady = null; readyP = null;
    if (w) { try { w.terminate(); } catch (e) { /* 無視 */ } }
  }
  function noteFailure() {
    fails += 1;
    if (fails >= FAIL_LIMIT) { blockedUntil = now() + blockMs; fails = 0; }
  }
  function ensureWorker() {
    if (worker) return worker;
    const w = spawn();
    worker = w;
    readyP = new Promise((res) => { resolveReady = res; });
    w.onMessage((m) => {
      if (worker !== w || !m) return;
      if (m.type === "ready") {
        if (!m.ok) {
          // Windows以外は、ずっと使えない。それ以外（koffiの読み込みの一時的な失敗など）は、しばらく休んでから、やり直す
          if (/unsupported/.test(String(m.error || ""))) unavailable = true;
          else { blockedUntil = now() + blockMs; initFailed = true; }
          failAll("unavailable"); killWorker();
        }
        else if (resolveReady) { resolveReady(true); }
        return;
      }
      const cb = pending.get(m.id);
      if (cb) cb(m);
    });
    if (w.onError) w.onError(() => { if (worker === w) { failAll("worker-error"); killWorker(); } });
    return w;
  }
  // 起動完了を待つ（上限 READY_TIMEOUT_MS）。使えるなら true
  function waitReady(p) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), readyTimeout);
      p.then((v) => { clearTimeout(t); resolve(!!v); }, () => { clearTimeout(t); resolve(false); });
    });
  }
  // ワーカーに1件依頼して、結果（または失敗）を必ず返す。例外は投げない。
  async function call(op, args, timeoutMs) {
    if (unavailable) return { ok: false, error: "unavailable" };
    if (now() < blockedUntil) return { ok: false, error: "busy" };
    let w;
    try { w = ensureWorker(); } catch (e) { return { ok: false, error: "worker-start" }; }
    // 起動の時間は、依頼の時間切れ（2秒）には数えない（起動が遅いだけで「固まった」と判断しない）
    const up = await waitReady(readyP);
    if (unavailable) return { ok: false, error: "unavailable" };
    if (initFailed) { initFailed = false; return { ok: false, error: "unavailable" }; }
    if (!up || worker !== w) {
      if (worker === w) { stuck = true; noteFailure(); killWorker(); }
      return { ok: false, error: "timeout" };
    }
    return new Promise((resolve) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        stuck = true;
        noteFailure();
        failAll("timeout");
        killWorker(); // 固まったワーカーは捨てる（次の依頼で新しく作る）
        resolve({ ok: false, error: "timeout" });
      }, timeoutMs);
      pending.set(id, (m) => {
        clearTimeout(timer);
        pending.delete(id);
        if (m && m.ok) fails = 0;
        resolve(m && typeof m === "object" ? m : { ok: false, error: "bad-reply" });
      });
      try { w.send(Object.assign({ id, op }, args || {})); } catch (e) {
        clearTimeout(timer); pending.delete(id); resolve({ ok: false, error: "send" });
      }
    });
  }
  // 依頼を1つずつ順番に処理する。内部で想定外の例外が起きても、呼び出し側には例外を投げず、「失敗」の結果として返す
  function enqueue(fn, fallback) {
    const run = async () => {
      try { return await fn(); } catch (e) { return typeof fallback === "function" ? fallback() : { ok: false, error: "internal" }; }
    };
    const p = queue.then(run, run);
    queue = p.then(() => {}, () => {});
    return p;
  }

  function signature(s) {
    return (s.ok ? "1" : "0") + "|" + s.devices.map((d) => d.id + ":" + d.state + ":" + d.muted).join(",");
  }
  function setSnapshot(next) {
    snap = next;
    const sig = signature(next);
    if (sig !== lastSig) { lastSig = sig; try { onChange(view()); } catch (e) { /* 通知の失敗で止めない */ } }
  }
  // 画面・スマホに見せる形。ok=false または古いときは stale=true（このとき「ミュート中」とは表示しない）
  function view() {
    return { ok: snap.ok, stale: !snap.ok || now() - snap.at > STALE_MS, error: snap.error || "", at: snap.at, devices: snap.devices.map((d) => Object.assign({}, d)) };
  }

  async function listFresh() {
    const r = await call("list", {}, listTimeout);
    if (!r.ok || !Array.isArray(r.devices)) {
      setSnapshot({ ok: false, at: snap.at, devices: snap.devices, error: r.error || "list-failed" });
      return { ok: false, error: r.error || "list-failed" };
    }
    const devices = normalizeDevices(r.devices);
    setSnapshot({ ok: true, at: now(), devices, error: "" });
    observeRecords(devices);
    return { ok: true, devices };
  }

  // 記録の更新（失敗しても、マイクの確認は止めない）
  function observeRecords(devices) {
    if (!records || typeof records.observe !== "function") return;
    try {
      records.observe(devices.map((d) => Object.assign({}, d, { digital: core.isDigital(d) })), now());
    } catch (e) { /* 記録の失敗で、止めない */ }
  }
  // ボタンにひもづくマイクか（1台用のボタン、または「すべてのマイクまとめて」の対象）
  function isBound(d) {
    if (boundIds.has(d.id)) return true;
    return boundGroups.some((ex) => core.allMicTargets([d], ex).length > 0);
  }
  function reservedSet() {
    try { return new Set(records && typeof records.reservedIds === "function" ? records.reservedIds() : []); } catch (e) { return new Set(); }
  }

  // 起動したとき・つながったときに、ミュートが残っているものを解除する（解除だけ。ミュートにはしない）。
  //   ・予約があるマイク：ミュート中（または不明）なら解除する。開いていると分かれば、予約を済ませる。
  //   ・ボタンにひもづくマイク：ミュート中と分かっていて、Launch-Kがこの起動中にミュートしたものでないなら、解除する。
  async function autoUnmute(cands, reason) {
    const reserved = reservedSet();
    const targets = [];
    const checkedOpen = [];
    for (const d of cands) {
      if (reserved.has(d.id)) {
        if (d.muted === false) checkedOpen.push(d.id);
        else targets.push(d);
      } else if (isBound(d) && d.muted === true && !ourMuted.has(d.id)) {
        targets.push(d);
      }
    }
    if (checkedOpen.length && records && typeof records.clearReserved === "function") { try { records.clearReserved(checkedOpen); } catch (e) { /* 無視 */ } }
    if (!targets.length) return;
    const r = await applyMute(targets.map((d) => d.id), false); // false＝解除。ミュートにはしない
    const byId = new Map((Array.isArray(r.devices) ? r.devices : []).map((d) => [d.id, d]));
    const done = targets.filter((d) => { const x = byId.get(d.id); return !!x && x.muted === false; });
    for (const d of done) ourMuted.delete(d.id);
    const doneReserved = done.filter((d) => reserved.has(d.id)).map((d) => d.id);
    if (doneReserved.length && records && typeof records.clearReserved === "function") { try { records.clearReserved(doneReserved); } catch (e) { /* 無視 */ } }
    const notify = done.filter((d) => d.muted === true); // ミュート中だと確認できたものだけ知らせる
    if (notify.length) { try { onAutoUnmute({ reason, devices: notify.map((d) => ({ id: d.id, name: d.label || d.name })) }); } catch (e) { /* 通知の失敗で止めない */ } }
  }

  async function refreshInner() {
    const l = await listFresh();
    if (!l.ok) return view();
    const byId = new Map(l.devices.map((d) => [d.id, d]));
    // 「Launch-Kがミュートした」の控えのうち、実際には開いていると分かったものは外す（ほかのアプリ・Windowsが解除したとき）
    for (const id of Array.from(ourMuted)) { const d = byId.get(id); if (d && core.isActive(d) && d.muted === false) ourMuted.delete(id); }
    const activeDevs = l.devices.filter(core.isActive);
    const active = new Set(activeDevs.map((d) => d.id));
    if (startupPending && now() > startupDeadline) startupPending = false; // 起動から時間がたってから読めたときは、「起動直後」として扱わない
    let reason = null;
    let cands = [];
    if (startupPending) { reason = "startup"; startupPending = false; cands = activeDevs; }
    else if (prevActive) { reason = "connect"; cands = activeDevs.filter((d) => !prevActive.has(d.id)); }
    prevActive = active;
    if (reason && cands.length) await autoUnmute(cands, reason);
    return view();
  }

  // ids を mute(true)／解除(false) にして、読み直した実際の状態で成功・失敗を判断する
  async function applyMute(ids, mute) {
    const w = await call("set", { ids, mute }, setTimeoutMs);
    const l = await listFresh();
    if (!l.ok) return { ok: false, error: l.error, failed: ids.slice(), mute, ids: ids.slice() };
    const byId = new Map(l.devices.map((d) => [d.id, d]));
    const failed = ids.filter((id) => { const d = byId.get(id); return !d || d.muted !== mute; });
    if (!w.ok && !failed.length) return { ok: true, failed: [], mute, ids: ids.slice(), devices: l.devices };
    return { ok: failed.length === 0, error: failed.length ? (w.error || "not-applied") : "", failed, mute, ids: ids.slice(), devices: l.devices };
  }

  // 操作の結果から、「Launch-Kがミュートした」控えを更新する（ミュートにできたものは足し、解除したものは外す）
  function noteOurMuted(r) {
    try {
      const ids = Array.isArray(r && r.ids) ? r.ids : null; // applyMute が返す、対象のID
      if (ids) {
        const failed = new Set(Array.isArray(r.failed) ? r.failed : []);
        for (const id of ids) {
          if (failed.has(id)) continue;
          if (r.mute === true) ourMuted.add(id); else ourMuted.delete(id);
        }
      }
    } catch (e) { /* 控えの失敗で、止めない */ }
    return r;
  }

  const api = {
    configure(cfg) {
      const needed = !!(cfg && cfg.needed);
      boundIds = new Set((cfg && Array.isArray(cfg.boundIds) ? cfg.boundIds : []).filter((x) => core.isSafeDeviceId(x)));
      boundGroups = (cfg && Array.isArray(cfg.boundGroups) ? cfg.boundGroups : []).filter((g) => Array.isArray(g)).slice(0, 32).map((g) => g.filter((x) => core.isSafeDeviceId(x)));
      // 起動直後の自動解除は、アプリを起動した最初の1回だけ（main.js が startup:true を渡す）。あとからボタンを作ったときには、働かせない。
      if (cfg && cfg.startup === true && needed) { startupPending = true; startupDeadline = now() + 120 * 1000; }
      // 予約だけが残っていて、マイクのボタンが無いときは、確認の間隔を長くする（つながったことに気づければよいので）
      // 画面が見えているときは、約1秒おき（つながったことに、早く気づけるように）。予約だけのときは、約10秒おき。
      const wantPoll = cfg && cfg.idle === true ? Math.max(pollMs, IDLE_POLL_MS) : (cfg && cfg.fast === true ? Math.min(pollMs, FAST_POLL_MS) : pollMs);
      if (needed && timer && wantPoll !== currentPoll) { clearInterval(timer); timer = null; }
      if (needed && !timer) {
        currentPoll = wantPoll;
        timer = setInterval(() => { api.refresh(); }, wantPoll);
        if (timer.unref) timer.unref();
        api.refresh();
      } else if (!needed && timer) {
        api.shutdown();
      }
    },
    // 最新の状態を読み直す（待っている間に重複して積まない）
    refresh() {
      if (refreshQueued) return Promise.resolve(view());
      refreshQueued = true;
      return enqueue(refreshInner, view).finally(() => { refreshQueued = false; });
    },
    snapshot: view,
    // 固まって捨てたワーカーが残っている可能性があるか（アプリ終了時に、終了を妨げないための確認に使う）
    hasStuck() { return stuck; },
    // 「全マイクまとめて」：1台でもミュートと確認できていなければミュート、全部ミュート済みなら全部解除
    toggleAll(excludeIds) {
      return enqueue(async () => {
        const l = await listFresh();
        if (!l.ok) return { ok: false, error: l.error };
        const targets = core.allMicTargets(l.devices, Array.isArray(excludeIds) ? excludeIds.filter((x) => core.isSafeDeviceId(x)) : []);
        const plan = core.planToggle(targets);
        if (!plan) return { ok: false, error: "no-device" };
        return noteOurMuted(await applyMute(targets.map((d) => d.id), plan === "mute"));
      });
    },
    // 「1台だけ」：接続中のそのデバイスだけを切り替える
    toggleDevice(deviceId) {
      return enqueue(async () => {
        if (!core.isSafeDeviceId(deviceId)) return { ok: false, error: "bad-id" };
        const l = await listFresh();
        if (!l.ok) return { ok: false, error: l.error };
        const d = l.devices.find((x) => x.id === deviceId);
        if (!d || !core.isActive(d)) return { ok: false, error: "not-connected" };
        return noteOurMuted(await applyMute([d.id], d.muted !== true));
      });
    },
    // 非常口：接続中の録音デバイスのうち、ミュートされているもの（または不明のもの）を、すべて解除する
    unmuteEverything() {
      return enqueue(async () => {
        const l = await listFresh();
        if (!l.ok) return { ok: false, error: l.error };
        const ids = l.devices.filter((d) => core.isActive(d) && d.muted !== false).map((d) => d.id);
        if (!ids.length) return { ok: true, failed: [], mute: false, devices: l.devices };
        return noteOurMuted(await applyMute(ids, false));
      });
    },
    // ボタンを削除する前の「ミュートのまま取り残されるマイクの解除」。
    //   ・ここで書き込むのは「ミュート解除（mute=false）」だけ。ミュートにする操作は、この関数のどこにも無い。
    //   ・対象：spec.ids（1台用ボタンのマイク）＋ spec.allGroups の各除外リストに応じた「全マイクまとめて」の対象。
    //     ただし spec.keepIds・spec.keepGroups（残るボタンで、まだ操作できるマイク）は除く。つながっていないマイクは触れない（対象外）。
    //   ・対象のうち、ミュート中（true）または不明（null）のものだけを返す／解除する。開いている（false）ものは触らない。
    //   ・dryRun=true のときは、読むだけで何も変えない（確認を出すかどうかの判断用）。
    //   ・読めなかったときは ok=false（呼び出し側は「安全側」で確認を出す）。
    unmuteForRemoval(spec, dryRun) {
      const safeList = (a) => (Array.isArray(a) ? a : []).filter((x) => core.isSafeDeviceId(x)).slice(0, 64);
      const ids = new Set(safeList(spec && spec.ids));
      const keep = new Set(safeList(spec && spec.keepIds));
      const groups = (spec && Array.isArray(spec.allGroups) ? spec.allGroups : []).filter((g) => Array.isArray(g)).slice(0, 16).map(safeList); // 配列でないものは無視する（空の除外リストと取り違えて、対象が広がらないように）
      const keepGroups = (spec && Array.isArray(spec.keepGroups) ? spec.keepGroups : []).filter((g) => Array.isArray(g)).slice(0, 16).map(safeList); // 残る「全マイクまとめて」ボタンの除外リスト
      return enqueue(async () => {
        const l = await listFresh();
        if (!l.ok) return { ok: false, error: l.error, targets: [], failed: [], notConnected: [] };
        const wanted = new Set(ids);
        for (const ex of groups) for (const d of core.allMicTargets(l.devices, ex)) wanted.add(d.id);
        for (const ex of keepGroups) for (const d of core.allMicTargets(l.devices, ex)) keep.add(d.id); // 残る「全マイクまとめて」ボタンが操作できるマイクは、取り残されない
        const hit = l.devices.filter((d) => core.isActive(d) && wanted.has(d.id) && !keep.has(d.id) && d.muted !== false);
        const targets = hit.map((d) => ({ id: d.id, name: d.label || d.name, muted: d.muted }));
        // つながっていないマイク（読むことも解除することもできない）：呼び出し側が、操作のあとで「予約」に入れる
        //   ・1台用ボタンのマイク（ids）のうち、いま接続中でないもの
        //   ・「全マイクまとめて」ボタンの対象だった、記録にあるマイクのうち、いま接続中でないもの（除外したものは除く）
        const activeIds = new Set(l.devices.filter(core.isActive).map((d) => d.id));
        const keptByGroup = (id) => keepGroups.some((ex) => !ex.includes(id));
        const nc = new Map();
        for (const id of ids) {
          if (activeIds.has(id) || keep.has(id)) continue;
          const d = l.devices.find((x) => x.id === id);
          nc.set(id, d ? (d.label || d.name) : "");
        }
        let recList = [];
        try { recList = records && typeof records.list === "function" ? records.list() : []; } catch (e) { recList = []; }
        for (const rec of recList) {
          if (!rec || activeIds.has(rec.id) || keep.has(rec.id) || keptByGroup(rec.id)) continue;
          if (groups.some((ex) => !ex.includes(rec.id))) nc.set(rec.id, rec.name || "");
        }
        const notConnected = Array.from(nc, ([id, name]) => ({ id, name }));
        if (dryRun || !hit.length) return { ok: true, error: "", targets, failed: [], notConnected };
        const r = noteOurMuted(await applyMute(hit.map((d) => d.id), false)); // false＝解除。ミュートにはしない
        return { ok: !!r.ok, error: r.error || "", targets, failed: r.failed || [], notConnected };
      });
    },
    // ウィンドウの×の確認用（すぐ答える。読み取りを待たない）：ボタンにひもづく接続中のミュート中のマイク。読み取りが古い・読めないときは null
    boundMutedNow() {
      const v = view();
      if (!v.ok || v.stale) return null;
      return v.devices.filter((d) => core.isActive(d) && isBound(d) && d.muted === true).map((d) => ({ id: d.id, name: d.label || d.name }));
    },
    // 終了するときの確認用：ボタンにひもづく接続中のマイクで、ミュート中のもの／Launch-Kがミュートして、いまつながっていないもの
    exitPlan() {
      return enqueue(async () => {
        const l = await listFresh();
        if (!l.ok) return { ok: false, error: l.error, muted: [], notConnected: [] };
        const muted = l.devices.filter((d) => core.isActive(d) && isBound(d) && d.muted === true).map((d) => ({ id: d.id, name: d.label || d.name }));
        const notConnected = l.devices.filter((d) => !core.isActive(d) && ourMuted.has(d.id)).map((d) => ({ id: d.id, name: d.label || d.name }));
        return { ok: true, error: "", muted, notConnected };
      }, () => ({ ok: false, error: "internal", muted: [], notConnected: [] }));
    },
    // 終了・更新の前に、ボタンにひもづく接続中のマイクで、ミュート中のものを解除する（解除だけ）
    unmuteBound() {
      return enqueue(async () => {
        const l = await listFresh();
        if (!l.ok) return { ok: false, error: l.error, names: [], failed: [] };
        const hit = l.devices.filter((d) => core.isActive(d) && isBound(d) && d.muted === true);
        if (!hit.length) return { ok: true, error: "", names: [], failed: [] };
        const r = noteOurMuted(await applyMute(hit.map((d) => d.id), false)); // false＝解除
        return { ok: !!r.ok, error: r.error || "", names: hit.map((d) => d.label || d.name), failed: r.failed || [] };
      }, () => ({ ok: false, error: "internal", names: [], failed: [] }));
    },
    // 初期化のとき：「Launch-Kがミュートした」控えを空にする
    clearOurMuted() { ourMuted.clear(); },
    shutdown() {
      if (timer) { clearInterval(timer); timer = null; }
      prevActive = null;
      failAll("shutdown");
      killWorker();
    },
  };
  return api;
}

module.exports = { createMicManager, defaultSpawn, normalizeDevices, POLL_MS, STALE_MS };
