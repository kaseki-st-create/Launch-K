// 「マイクの記録」と「ミュート解除の予約」の自己テスト：node tools/mic-records-selftest.js
const R = require("../mic-records");
const core = require("../mic-core");

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log("  ok  " + name); } else { fail++; console.log("  NG  " + name); } }

const A = "{0.0.1.00000000}.{AAAAAAAA-0000-0000-0000-000000000001}";
const B = "{0.0.1.00000000}.{BBBBBBBB-0000-0000-0000-000000000002}";
const C = "{0.0.1.00000000}.{CCCCCCCC-0000-0000-0000-000000000003}";
const T0 = Date.UTC(2026, 10, 24, 9, 0, 0);
const DAY = R.DAY_MS;
const dev = (id, name, state, muted, extra) => Object.assign({ id, name, label: name, state, muted, micLike: true, virtual: false, digital: false }, extra || {});

console.log("記録の更新");
{
  const st = R.emptyStore();
  let r = R.observe(st, [dev(A, "Mic A", 1, false), dev(B, "Mic B", 8, true)], T0, core.isActive);
  ok(r.changed && st.records.length === 1 && st.records[0].id === A, "接続中のマイクだけ記録する（未接続のマイクは記録しない）");
  ok(st.records[0].expiresAt === T0 + 180 * DAY && st.records[0].lastMuted === false && st.records[0].lastSeen === T0, "保存は180日、最後の状態と日時を残す");
  r = R.observe(st, [dev(A, "Mic A", 1, false)], T0 + 2000, core.isActive);
  ok(!r.changed && st.records[0].lastSeen === T0 + 2000, "状態が同じなら、日時だけ更新する（すぐの保存は要らない）");
  r = R.observe(st, [dev(A, "Mic A", 1, true)], T0 + 4000, core.isActive);
  ok(r.changed && st.records[0].lastMuted === true, "ミュートの状態が変わったら、変化として知らせる");
  r = R.observe(st, [dev(A, "Mic A", 8, false)], T0 + 6000, core.isActive);
  ok(st.records[0].lastMuted === true && st.records[0].lastSeen === T0 + 4000, "つながっていない間は、最後に確認した状態と日時を、そのまま残す");
  R.observe(st, [dev(A, "Mic A", 1, true)], T0 + 100 * DAY, core.isActive);
  ok(st.records[0].expiresAt === T0 + 280 * DAY, "同じマイクがもう一度つながったら、期限を180日に戻す");
  R.observe(st, [dev(C, "Virtual", 1, false, { virtual: true }), dev("{x}.{y}", "HDMI", 1, false, { digital: true }), dev("{x}.{z}", "Other", 1, false, { micLike: false })], T0, core.isActive);
  ok(st.records.length === 1, "仮想・デジタル・マイクらしくないデバイスは、記録しない");
}

console.log("期限");
{
  const st = R.emptyStore();
  R.observe(st, [dev(A, "Mic A", 1, false), dev(B, "Mic B", 1, true)], T0, core.isActive);
  R.reserve(st, [{ id: C, name: "Mic C" }], T0);
  ok(R.expire(st, T0 + 179 * DAY).length === 0, "179日では、消えない");
  const gone = R.expire(st, T0 + 181 * DAY);
  ok(gone.length === 3 && st.records.length === 0, "180日を過ぎると、記録も予約も、消える");
  const st2 = R.emptyStore();
  R.observe(st2, [dev(A, "Mic A", 1, false)], T0, core.isActive);
  ok(R.remainingDays(st2.records[0], T0) === 180 && R.remainingDays(st2.records[0], T0 + 150 * DAY) === 30 && R.remainingDays(st2.records[0], T0 + 500 * DAY) === 0, "残り日数の計算");
  ok(R.extend(st2, A, T0) === true && st2.records[0].expiresAt === T0 + 210 * DAY, "「＋30日」で30日のびる");
  let n = 0; while (R.extend(st2, A, T0)) { n += 1; if (n > 100) break; }
  ok(st2.records[0].expiresAt === T0 + 365 * DAY && R.extend(st2, A, T0) === false, "残りが365日を超えるところまでで止まる");
  ok(R.extend(st2, "{no}.{such}", T0) === false, "存在しないマイクは、のばせない");
}

console.log("予約");
{
  const st = R.emptyStore();
  const added = R.reserve(st, [{ id: A, name: "Mic A" }, { id: "bad id\"" , name: "x" }, null], T0);
  ok(added.length === 1 && st.records[0].reserved === true && st.records[0].lastSeen === null && st.records[0].lastMuted === null, "記録が無いマイクでも、名前だけの記録を作って予約する。不正なIDは無視");
  R.observe(st, [dev(A, "Mic A (new)", 1, true)], T0 + DAY, core.isActive);
  ok(st.records[0].reserved === true && st.records[0].name === "Mic A (new)" && st.records[0].lastMuted === true, "つながって記録が更新されても、予約は残る（予約を済ませるのは、解除したあと）");
  ok(R.clearReservation(st, A) === true && st.records[0].reserved === false && R.reservedList(st).length === 0, "予約を済ませる");
  R.reserve(st, [{ id: A, name: "" }], T0);
  ok(R.cancelReservation(st, A) === true && st.records.length === 1 && st.records[0].reserved === false, "予約の取り消しは、記録を残す");
  ok(R.cancelReservation(st, A) === false, "予約していないものは、取り消せない");
  R.reserve(st, [{ id: A, name: "" }], T0);
  ok(R.removeRecord(st, A) === true && st.records.length === 0, "一覧から消すと、予約も一緒に消える");
}

console.log("件数の上限");
{
  const st = R.emptyStore();
  for (let i = 0; i < 60; i++) {
    const id = "{0.0.1.00000000}.{" + String(i).padStart(8, "0") + "-0000-0000-0000-000000000000}";
    R.observe(st, [dev(id, "Mic " + i, 1, false)], T0 + i * 1000, core.isActive);
  }
  ok(st.records.length === R.MAX_RECORDS, "最大50台");
  ok(!st.records.some((r) => r.name === "Mic 0") && st.records.some((r) => r.name === "Mic 59"), "いっぱいのときは、古いものから消す");
  const st2 = R.emptyStore();
  const oldId = "{0.0.1.00000000}.{OLDOLD00-0000-0000-0000-000000000000}";
  R.reserve(st2, [{ id: oldId, name: "予約中の古いマイク" }], T0);
  for (let i = 0; i < 55; i++) {
    const id = "{0.0.1.00000000}.{" + String(i).padStart(8, "0") + "-1111-0000-0000-000000000000}";
    R.observe(st2, [dev(id, "Mic " + i, 1, false)], T0 + (i + 1) * 1000, core.isActive);
  }
  ok(st2.records.length === R.MAX_RECORDS && st2.records.some((r) => r.id === oldId), "予約中のものは、古くても、最後まで残す");
}

console.log("保存ファイルの読み込み");
{
  ok(R.sanitizeStore(null).records.length === 0 && R.sanitizeStore("x").records.length === 0 && R.sanitizeStore([]).records.length === 0, "壊れた内容は、空に戻す（落ちない）");
  const s = R.sanitizeStore({ records: [{ id: A, name: "A\u0000\n", expiresAt: T0, lastMuted: "yes", reserved: 1 }, { id: A, expiresAt: T0 }, { id: "bad\"", expiresAt: T0 }, { id: B }, null], ui: { guideOpen: false, consent: 1 } });
  ok(s.records.length === 1 && s.records[0].lastMuted === null && s.records[0].reserved === false && !/[\u0000\n]/.test(s.records[0].name), "重複・不正なID・期限がないもの・制御文字を取り除く。不正な値は安全な値にする");
  ok(s.ui.guideOpen === false && s.ui.consent === 1, "説明の開閉と、確認済みの記録を読む");
  ok(R.sanitizeStore({ ui: { consent: -5, guideOpen: "x" } }).ui.consent === 0, "不正な確認済みの値は、0（未確認）にする");
  const big = { records: [] };
  for (let i = 0; i < 1000; i++) big.records.push({ id: "{a}.{" + i + "}", expiresAt: T0 });
  ok(R.sanitizeStore(big).records.length <= R.MAX_RECORDS * 2, "異常に大きいファイルでも、読み込みの量を抑える");
}

console.log("ソースの確認");
{
  const fs = require("fs");
  const src = fs.readFileSync(require("path").join(__dirname, "..", "mic-records.js"), "utf-8");
  ok(!/mute\s*:\s*true|setMute|SetMute|applyMute/.test(src), "mic-records.js は、ミュートにする操作を一切持たない");
}

console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
process.exit(fail ? 1 : 0);
