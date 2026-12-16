// ============================================================
// mic-records.js — 「マイクの記録」と「ミュート解除の予約」の、保存内容のルール（画面・通信に依存しない部分）
//
// 記録：Launch-Kが確認できた録音デバイスの、名前・最後のミュート状態・最後に接続を確認した日時。
//   ・保存は180日（最後に接続を確認した日から。つながるたびに延びる）。最大50台。
//   ・バックアップには含めない（このPCだけの情報。専用のファイルに保存する）。
// 予約：「つながったら、ミュートが残っていれば解除する」という印。ボタンを消したときなど、
//   つながっていないマイクに付ける（つながっていない間は、読むことも解除することもできないため）。
//   ・予約は記録の1項目（reserved=true）。期限を過ぎると、記録と一緒に消える。「＋30日」で延ばせる。
// このファイルは、ミュートにする操作を一切持たない（記録と予約の管理だけ）。
// ============================================================
"use strict";

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 180;   // 最後に接続を確認してから、記録を残す日数
const EXTEND_DAYS = 30;       // 「＋30日」で延ばす日数
const MAX_REMAIN_DAYS = 365;  // 延ばしても、残りがこれを超えないようにする
const MAX_RECORDS = 50;
const SAVE_INTERVAL_MS = 5 * 60 * 1000; // 接続中の「最後に確認した日時」だけが変わるときは、これだけ間をあけて保存する
const CONSENT_VERSION = 1;    // 最初のマイクボタンの注意書きの版（文面を変えて、もう一度出したいときに上げる）

function emptyStore() {
  return { v: 1, records: [], ui: { guideOpen: true, consent: 0, legacyAllNotice: null } };
}

function cleanText(s, max) {
  return String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function isSafeId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 200 && /^[\x20-\x7e]+$/.test(id) && !/["'<>\\]/.test(id);
}

function num(n) {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

// 保存ファイルから読んだ値を、安全な形に直す（壊れていても、空に戻すだけで、止めない）
function sanitizeStore(raw) {
  const out = emptyStore();
  if (!raw || typeof raw !== "object") return out;
  const seen = new Set();
  for (const r of Array.isArray(raw.records) ? raw.records : []) {
    if (!r || typeof r !== "object" || !isSafeId(r.id) || seen.has(r.id)) continue;
    const expiresAt = num(r.expiresAt);
    if (expiresAt === null) continue;
    seen.add(r.id);
    out.records.push({
      id: r.id,
      name: cleanText(r.name, 120) || "（名前なし）",
      lastMuted: r.lastMuted === true ? true : r.lastMuted === false ? false : null,
      lastSeen: num(r.lastSeen),
      expiresAt,
      reserved: r.reserved === true,
    });
    if (out.records.length >= MAX_RECORDS * 2) break; // 異常に大きいファイルでも、読み込みで止まらない
  }
  if (raw.ui && typeof raw.ui === "object") {
    if (raw.ui.guideOpen === false) out.ui.guideOpen = false;
    const c = Number(raw.ui.consent);
    if (Number.isInteger(c) && c >= 0 && c <= 1000) out.ui.consent = c;
    // 「マイク（すべて）」を廃止したことの案内（更新後の最初に、1回だけ出す）。まだ出していないときだけ残る
    const n = raw.ui.legacyAllNotice;
    if (n && typeof n === "object") {
      const ti = Number(n.tiles), su = Number(n.subs);
      out.ui.legacyAllNotice = {
        tiles: Number.isInteger(ti) && ti > 0 && ti < 10000 ? ti : 0,
        subs: Number.isInteger(su) && su > 0 && su < 10000 ? su : 0,
        multi: (Array.isArray(n.multi) ? n.multi : []).slice(0, 8).map((x) => cleanText(x, 40)),
      };
      if (!out.ui.legacyAllNotice.tiles && !out.ui.legacyAllNotice.subs) out.ui.legacyAllNotice = null;
    }
  }
  return out;
}

function find(store, id) {
  return store.records.find((r) => r.id === id) || null;
}

// 50台を超えたら、古いものから消す。予約中のものは最後まで残す。
function trim(store) {
  if (store.records.length <= MAX_RECORDS) return;
  const order = (r) => (r.lastSeen === null ? -1 : r.lastSeen);
  const normal = store.records.filter((r) => !r.reserved).sort((a, b) => order(a) - order(b));
  const reservedList = store.records.filter((r) => r.reserved).sort((a, b) => order(a) - order(b));
  let over = store.records.length - MAX_RECORDS;
  const drop = new Set();
  for (const r of normal) { if (over <= 0) break; drop.add(r.id); over -= 1; }
  for (const r of reservedList) { if (over <= 0) break; drop.add(r.id); over -= 1; }
  store.records = store.records.filter((r) => !drop.has(r.id));
}

// 期限を過ぎた記録を消す。消したものを返す。
function expire(store, nowMs) {
  const gone = store.records.filter((r) => r.expiresAt < nowMs);
  if (gone.length) store.records = store.records.filter((r) => r.expiresAt >= nowMs);
  return gone;
}

// 読み取った一覧から、記録を更新する。
//   devices：{id, name, state, muted, micLike, virtual, label ...}（mic-manager の normalizeDevices の形）
//   isActive：接続中かを返す関数
//   対象は「マイクらしく、仮想・デジタルでない」デバイスだけ（ほかの録音デバイスは、記録しない）
// 戻り値：{ changed: すぐ保存したい変化があった, touched: 日時だけが変わった }
function observe(store, devices, nowMs, isActive) {
  let changed = false;
  let touched = false;
  for (const d of Array.isArray(devices) ? devices : []) {
    if (!d || !isSafeId(d.id) || !d.micLike || d.virtual || d.digital) continue;
    if (!isActive(d)) continue; // つながっていない間は、記録を変えない（最後に確認した状態を残す）
    const lastMuted = d.muted === true ? true : d.muted === false ? false : null;
    const name = cleanText(d.label || d.name, 120) || "（名前なし）";
    let r = find(store, d.id);
    if (!r) {
      r = { id: d.id, name, lastMuted, lastSeen: nowMs, expiresAt: nowMs + RETENTION_DAYS * DAY_MS, reserved: false };
      store.records.push(r);
      changed = true;
      continue;
    }
    if (r.name !== name) { r.name = name; changed = true; }
    if (r.lastMuted !== lastMuted) { r.lastMuted = lastMuted; changed = true; }
    // 接続を確認するたびに、保存の期限を180日に戻す（予約中は、延長した分より短くならないようにする）
    const nextExpire = nowMs + RETENTION_DAYS * DAY_MS;
    if (nextExpire > r.expiresAt) r.expiresAt = nextExpire;
    if (r.lastSeen === null || nowMs - r.lastSeen >= SAVE_INTERVAL_MS) { r.lastSeen = nowMs; touched = true; }
    else r.lastSeen = nowMs;
  }
  if (changed) trim(store);
  return { changed, touched };
}

// 予約を付ける。items：[{id, name}]。記録がなければ（つながったことが無い）、名前だけの記録を作る。
// 戻り値：予約に入れたもの（すでに予約中だったものも含む）
function reserve(store, items, nowMs) {
  const added = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || !isSafeId(it.id)) continue;
    let r = find(store, it.id);
    if (!r) {
      r = { id: it.id, name: cleanText(it.name, 120) || "（名前なし）", lastMuted: null, lastSeen: null, expiresAt: nowMs + RETENTION_DAYS * DAY_MS, reserved: false };
      store.records.push(r);
    } else if (cleanText(it.name, 120) && r.name === "（名前なし）") {
      r.name = cleanText(it.name, 120);
    }
    r.reserved = true;
    // 予約したときから180日は残す（最後に見たのが古くても、すぐ期限切れにならないように）
    const nextExpire = nowMs + RETENTION_DAYS * DAY_MS;
    if (nextExpire > r.expiresAt) r.expiresAt = nextExpire;
    added.push({ id: r.id, name: r.name });
  }
  trim(store);
  return added;
}

function cancelReservation(store, id) {
  const r = find(store, id);
  if (!r || !r.reserved) return false;
  r.reserved = false;
  return true;
}

function removeRecord(store, id) {
  const n = store.records.length;
  store.records = store.records.filter((r) => r.id !== id);
  return store.records.length !== n;
}

// 保存の期限を30日のばす（残りが365日を超えない範囲まで）。戻り値：のばせたか
function extend(store, id, nowMs) {
  const r = find(store, id);
  if (!r) return false;
  const cap = nowMs + MAX_REMAIN_DAYS * DAY_MS;
  if (r.expiresAt >= cap) return false;
  r.expiresAt = Math.min(r.expiresAt + EXTEND_DAYS * DAY_MS, cap);
  return true;
}

// 予約を済ませた（つながって確認できた）ことにする
function clearReservation(store, id) {
  return cancelReservation(store, id);
}

function reservedList(store) {
  return store.records.filter((r) => r.reserved);
}

function remainingDays(rec, nowMs) {
  return Math.max(0, Math.ceil((rec.expiresAt - nowMs) / DAY_MS));
}

module.exports = {
  DAY_MS, RETENTION_DAYS, EXTEND_DAYS, MAX_REMAIN_DAYS, MAX_RECORDS, SAVE_INTERVAL_MS, CONSENT_VERSION,
  emptyStore, sanitizeStore, find, trim, expire, observe, reserve, cancelReservation, removeRecord, extend,
  clearReservation, reservedList, remainingDays, isSafeId,
};
