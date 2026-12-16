// ボタン・画面を削除する前の「ミュート解除」の自己テスト：node tools/mic-removal-selftest.js
// 確かめること：①解除だけを行い、ミュートにする操作は一度も出さない ②確認が要る／要らないの判断 ③読み取るだけの確認では何も書き込まない
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMicManager } = require("../mic-manager");

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log("  ok  " + name); } else { fail++; console.log("  NG  " + name); } }

const A = "{0.0.1.00000000}.{AAAAAAAA-0000-0000-0000-000000000001}";
const B = "{0.0.1.00000000}.{BBBBBBBB-0000-0000-0000-000000000002}";
const C = "{0.0.1.00000000}.{CCCCCCCC-0000-0000-0000-000000000003}";
const D = "{0.0.1.00000000}.{DDDDDDDD-0000-0000-0000-000000000004}"; // 未接続
const E = "{0.0.1.00000000}.{EEEEEEEE-0000-0000-0000-000000000005}"; // 状態不明

function makeManager(devs, opts) {
  const log = [];
  const spawn = () => {
    let cb = null;
    return {
      send(m) {
        setImmediate(() => {
          if (opts && opts.failList && m.op === "list") return cb({ id: m.id, ok: false, error: "boom" });
          if (m.op === "list") return cb({ id: m.id, ok: true, devices: devs.map((d) => Object.assign({}, d)) });
          if (m.op === "set") {
            log.push({ ids: m.ids.slice(), mute: m.mute });
            for (const d of devs) if (m.ids.includes(d.id)) d.muted = m.mute;
            return cb({ id: m.id, ok: true });
          }
          cb({ id: m.id, ok: false, error: "unknown-op" });
        });
      },
      onMessage(f) { cb = f; setImmediate(() => f({ type: "ready", ok: true })); },
      onError() {}, terminate() {},
    };
  };
  return { mgr: createMicManager({ spawn }), log };
}
const mk = (id, name, muted, state) => ({ id, name, formFactor: 4, state: state === undefined ? 1 : state, muted });

(async () => {
  console.log("マイクの管理役：削除前の解除");
  {
    const devs = [mk(A, "Mic A", true), mk(B, "Mic B", false), mk(C, "Mic C", true), mk(D, "Mic D", true, 8), mk(E, "Mic E", null)];
    const { mgr, log } = makeManager(devs);
    // 読むだけ
    const peek = await mgr.unmuteForRemoval({ ids: [A, B, D, E], allGroups: [], keepIds: [] }, true);
    ok(peek.ok && peek.targets.map((t) => t.id).sort().join() === [A, E].sort().join(), "ミュート中(A)と状態不明(E)だけが対象。開いている(B)・未接続(D)は対象外");
    ok(log.length === 0, "読むだけの確認では、何も書き込まない");
    ok(devs[0].muted === true, "読むだけの確認では、ミュートの状態が変わらない");
    // 残るボタンが同じマイクを操作できる
    const keep = await mgr.unmuteForRemoval({ ids: [A], allGroups: [], keepIds: [A] }, true);
    ok(keep.ok && keep.targets.length === 0, "残るボタンで同じマイクを操作できるときは、確認の対象にしない");
    // 全マイクまとめて（除外あり）
    const all = await mgr.unmuteForRemoval({ ids: [], allGroups: [[C]], keepIds: [] }, true);
    ok(all.ok && all.targets.map((t) => t.id).sort().join() === [A, E].sort().join(), "「全マイクまとめて」は、除外したマイク(C)を対象にしない");
    // 実際の解除
    const run = await mgr.unmuteForRemoval({ ids: [A, B, E], allGroups: [], keepIds: [] }, false);
    ok(run.ok && run.failed.length === 0, "解除が成功したと返る");
    ok(log.length === 1 && log[0].mute === false && log[0].ids.sort().join() === [A, E].sort().join(), "書き込んだのは「解除(mute=false)」だけで、対象はA・Eだけ");
    ok(devs[0].muted === false && devs[1].muted === false && devs[2].muted === true, "Aは解除、Bはそのまま開いたまま、Cは触っていない");
    ok(log.every((x) => x.mute === false), "どの書き込みも、ミュートにする操作ではない");
    // 残る「全マイクまとめて」ボタンが操作できるマイクは、取り残されない
    const kg = await mgr.unmuteForRemoval({ ids: [C], allGroups: [], keepIds: [], keepGroups: [[]] }, true);
    ok(kg.ok && kg.targets.length === 0, "残る「全マイクまとめて」ボタンが操作できるマイクは、確認の対象にしない");
    const kg2 = await mgr.unmuteForRemoval({ ids: [C], allGroups: [], keepIds: [], keepGroups: [[C]] }, true);
    ok(kg2.ok && kg2.targets.map((t) => t.id).join() === C, "残るボタンが除外しているマイクは、取り残される（確認の対象になる）");
    // 対象が無ければ書き込まない
    const none = await mgr.unmuteForRemoval({ ids: [B], allGroups: [], keepIds: [] }, false);
    ok(none.ok && none.targets.length === 0 && log.length === 1, "開いているマイクだけなら、何も書き込まない");
    // 不正なID
    const bad = await mgr.unmuteForRemoval({ ids: ["bad id\"x", 123, null], allGroups: ["x", 5, null], keepIds: "x" }, true);
    ok(bad.ok && bad.targets.length === 0, "不正なID・形式は無視する");
    mgr.shutdown();
  }
  {
    const devs = [mk(A, "Mic A", true)];
    const { mgr, log } = makeManager(devs, { failList: true });
    const r = await mgr.unmuteForRemoval({ ids: [A], allGroups: [], keepIds: [] }, true);
    ok(r.ok === false, "マイクの状態を読めなかったときは ok=false（呼び出し側は安全側で確認を出す）");
    const r2 = await mgr.unmuteForRemoval({ ids: [A], allGroups: [], keepIds: [] }, false);
    ok(r2.ok === false && log.length === 0, "読めないときは、何も書き込まない");
    mgr.shutdown();
  }

  console.log("ソースの確認");
  const mm = fs.readFileSync(path.join(__dirname, "..", "mic-manager.js"), "utf-8");
  const body = mm.slice(mm.indexOf("unmuteForRemoval(spec, dryRun)"), mm.indexOf("shutdown() {"));
  ok(/applyMute\(.*,\s*false\)/.test(body) && !/applyMute\(.*,\s*true\)/.test(body) && !/mute:\s*true/.test(body), "unmuteForRemoval は、解除(false)の書き込みしか持たない");
  const main = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf-8").replace(/\r\n/g, "\n");
  const resetBody = main.slice(main.indexOf('ipcMain.handle("app:reset"'), main.indexOf("// ---- 設定のバックアップ／復元 ----"));
  ok(resetBody.includes("unmuteForRemoval(resetSpec, false)") && !/mute:\s*true/.test(resetBody) && !resetBody.includes("unmuteEverything()") && resetBody.indexOf("applyMicConfig([])") < resetBody.indexOf("unmuteForRemoval(resetSpec, false)"), "初期化：先にボタンにひもづくマイクの設定を空にしてから、そのマイクのミュートだけを解除する（ボタンのないマイクには触らない）");
  ok(resetBody.indexOf("unmuteForRemoval(resetSpec, false)") > 0 && resetBody.indexOf("unmuteForRemoval(resetSpec, false)") < resetBody.indexOf("saveTiles([])"), "初期化：ボタンを消す前にミュートを解除する");

  console.log("画面側の判断");
  const rsrc = fs.readFileSync(path.join(__dirname, "..", "renderer.js"), "utf-8").replace(/\r\n/g, "\n");
  const part = rsrc.slice(rsrc.indexOf("function micSpecOf"), rsrc.indexOf("// ---------- 削除確認 ----------"));
  const calls = [];
  const toasts = [];
  const reserveCalls = [];
  let askAnswer = true, askArgs = null, apiPlan = [];
  const ctx = {
    window: {
      MicCore: require("../mic-core"),
      api: {
        micUnmuteForRemoval: async (spec, dry) => { calls.push({ spec, dry }); const p = apiPlan.shift(); if (p instanceof Error) throw p; return p; },
        micReserve: async (items) => { reserveCalls.push(items); return { ok: true, added: items.map((x) => ({ id: x.id, name: x.name })) }; },
      },
    },
    showToast: (m) => toasts.push(m), escapeHtml: (x) => x, document: {}, console,
  };
  vm.createContext(ctx);
  vm.runInContext(part + "\nthis.micRemovalSpec = micRemovalSpec; this.prepare = prepareMicBeforeChange; this.MIC_CHANGE_TEXT = MIC_CHANGE_TEXT; this.reserveAfter = reserveMicAfterChange;\naskMicUnmuteConfirm = async (t, u, k) => { askArgs = { t, u, k }; return askAnswer; };", ctx);
  Object.defineProperty(ctx, "askAnswer", { get: () => askAnswer }); // （スクリプト内の askArgs は別の束縛なので、下で取り出す）
  const getAsk = () => vm.runInContext("askArgs", ctx);
  vm.runInContext("var askArgs = null;", ctx);
  const okObj = (r) => !!r && typeof r === "object" && Array.isArray(r.reserve);
  const reset = (plan, answer) => { calls.length = 0; toasts.length = 0; reserveCalls.length = 0; apiPlan = plan.slice(); askAnswer = answer; vm.runInContext("askArgs = null;", ctx); vm.runInContext("askMicUnmuteConfirm = async (t, u, k) => { askArgs = { t, u, k }; return globalThis.__ans; };", ctx); ctx.__ans = answer; };

  const spec = ctx.micRemovalSpec(
    [{ type: "micdev", micDeviceId: A }, { type: "mic", micExcludeIds: [C] }, { type: "link" }],
    [{ type: "micdev", micDeviceId: B }, { type: "mic", micExcludeIds: [D] }, { type: "multi", subActions: [{ type: "micdev", micDeviceId: C }] }]
  );
  ok(JSON.stringify(spec) === JSON.stringify({ ids: [A], allGroups: [[C]], keepIds: [B], keepGroups: [] }), "削除：消すボタンのマイクと、残るボタンのマイクを集める。マルチ操作の中の「1台用」は数えない（保存のとき取り除かれるため）。残る「全まとめて」も数えない");
  const spec2 = ctx.micRemovalSpec([{ type: "mic", micExcludeIds: [] }], [{ type: "mic", micExcludeIds: [C] }], true);
  ok(JSON.stringify(spec2.keepGroups) === JSON.stringify([[C]]), "編集・読み込み：残る「全まとめて」の除外リストを渡す");
  ok(ctx.micRemovalSpec([{ type: "link" }, { type: "app" }], [{ type: "micdev", micDeviceId: A }]) === null, "マイクのボタンがなくならないときは、何も確認しない");

  reset([], true);
  ok(okObj(await ctx.prepare([{ type: "link" }], [], "remove")) && calls.length === 0, "マイクと関係ない削除では、マイクに一切問い合わせない");
  reset([{ ok: true, targets: [], failed: [] }], true);
  ok(okObj(await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "remove")) && calls.length === 1 && calls[0].dry === true && getAsk() === null, "取り残されるマイクが無ければ、聞かずに進む（問い合わせは読むだけ1回）");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [] }], false);
  ok((await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "remove")) === false && calls.length === 1 && calls[0].dry === true, "「やめる」なら、何も解除せず、続けない（書き込みの問い合わせは出さない）");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [] }, { ok: true, targets: [{ id: A }], failed: [] }], true);
  ok(okObj(await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "remove")) && calls.length === 2 && calls[1].dry === false, "「解除して削除」なら、解除してから続ける");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [] }, { ok: true, targets: [{ id: A }], failed: [A] }], true);
  ok((await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "save")) === false && toasts.length === 1 && toasts[0].includes("保存しませんでした"), "解除できなかった（一部でも）ときは、続けず、お知らせする");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [] }, null], true);
  ok((await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "import")) === false && toasts[0].includes("読み込みませんでした"), "解除の応答が無いときも、続けない");
  reset([{ ok: false, error: "unavailable", targets: [], failed: [] }], true);
  ok(okObj(await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "remove")) && getAsk() === null, "この環境でマイクを操作できないときは、聞かずに進む");
  reset([{ ok: false, error: "busy", targets: [], failed: [] }, { ok: true, targets: [], failed: [] }], true);
  ok(okObj(await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "remove")) && getAsk() && getAsk().u === true, "状態を読めなかったときは、安全側で聞く（「読めなかった」と伝える）");
  reset([new Error("ipc")], false);
  ok((await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "remove")) === false && getAsk() && getAsk().u === true, "問い合わせが例外でも、安全側で聞く（落ちない）");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: null }], failed: [] }], false);
  await ctx.prepare([{ type: "micdev", micDeviceId: A }], [], "save");
  ok(getAsk() && getAsk().k === "save", "編集の保存の確認だと分かる種類で聞く");
  ok(["remove", "save", "import"].every((k) => ctx.MIC_CHANGE_TEXT[k] && ctx.MIC_CHANGE_TEXT[k].btn.startsWith("解除して")), "確認のボタンは、どの場面でも「解除して…」");

  // 予約：操作が実際に行われたあとで、つながっていないマイクだけを予約に入れる（やめたときは作らない）
  reset([{ ok: true, targets: [], failed: [], notConnected: [{ id: D, name: "" }] }], true);
  {
    const r = await ctx.prepare([{ type: "micdev", micDeviceId: D, micDeviceName: "Old D" }], [], "remove");
    ok(okObj(r) && r.reserve.length === 1 && r.reserve[0].id === D && r.reserve[0].name === "Old D", "接続されていないマイクは、予約の候補になる（名前は、ボタンに残っている元の名前で補う）");
    ok(reserveCalls.length === 0, "確認の段階では、まだ予約を作らない（操作が行われたあとで作る）");
    reserveCalls.length = 0;
    const msg = await ctx.reserveAfter(r);
    ok(reserveCalls.length === 1 && reserveCalls[0][0].id === D && msg.includes("ミュート解除の予約に入れました") && msg.includes("Old D"), "操作のあとで、予約に入れて、その場の案内を返す");
    reserveCalls.length = 0;
    ok((await ctx.reserveAfter({ reserve: [] })) === "" && reserveCalls.length === 0, "予約の候補が無ければ、何もしない");
    ok((await ctx.reserveAfter({ reserve: [{ id: A, name: "a" }, { id: B, name: "b" }] })).includes("2台"), "複数のときは、1つにまとめて案内する");
  }
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [], notConnected: [{ id: D, name: "D" }] }], false);
  ok((await ctx.prepare([{ type: "micdev", micDeviceId: A }, { type: "micdev", micDeviceId: D }], [], "remove")) === false && reserveCalls.length === 0, "「やめる」を選んだときは、予約を作らない");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [], notConnected: [{ id: D, name: "D" }] }, { ok: true, targets: [{ id: A }], failed: [A] }], true);
  ok((await ctx.prepare([{ type: "micdev", micDeviceId: A }, { type: "micdev", micDeviceId: D }], [], "remove")) === false && reserveCalls.length === 0, "解除に失敗して続けなかったときも、予約を作らない");
  reset([{ ok: true, targets: [{ id: A, name: "Mic A", muted: true }], failed: [], notConnected: [{ id: D, name: "D" }] }, { ok: true, targets: [{ id: A }], failed: [], notConnected: [{ id: D, name: "D" }] }], true);
  {
    const r = await ctx.prepare([{ type: "micdev", micDeviceId: A }, { type: "micdev", micDeviceId: D }], [], "remove");
    ok(okObj(r) && r.reserve.length === 1 && r.reserve[0].id === D, "「解除して削除」を選んだあとは、続けて、未接続のマイクを予約の候補にする");
  }

  console.log("呼び出し箇所の確認");
  const norm = rsrc;
  const idx = (needle, from) => norm.indexOf(needle, from || 0);
  const delAt = idx('document.getElementById("confirmDel").addEventListener');
  ok(delAt > 0 && idx('prepareMicBeforeChange(tiles.filter((x) => x.id === delId)', delAt) > delAt && idx("tiles = tiles.filter((x) => x.id !== delId)", delAt) > idx("prepareMicBeforeChange(", delAt), "ボタン削除：削除する前に確認する");
  const pgAt = idx('document.getElementById("confirmRemovePage2").addEventListener');
  ok(pgAt > 0 && idx("prepareMicBeforeChange(", pgAt) > pgAt && idx("window.api.removePage(target)", pgAt) > idx("prepareMicBeforeChange(", pgAt), "画面削除：削除する前に確認する");
  const svAt = idx("async function saveModalImpl");
  ok(idx('"save"', svAt) > svAt && idx("await persistTiles()", idx('"save"', svAt)) > idx('"save"', svAt), "ボタンの編集保存：保存する前に確認する");
  const imAt = idx('document.getElementById("confirmImport").addEventListener');
  ok(idx('"import"', imAt) > imAt && idx("autoSaveBeforeImport()", imAt) > idx('"import"', imAt), "全体の読み込み：上書きする前に確認する");
  const ipAt = idx('document.getElementById("confirmImportPage").addEventListener');
  ok(idx('"import"', ipAt) > ipAt && idx("autoSaveBeforeImport()", ipAt) > idx('"import"', ipAt), "画面の読み込み：上書きする前に確認する");
  ok(rsrc.includes("ミュートを解除してから${K.then}"), "確認の文面がある");
  ok(!/\bmicUnmuteForRemoval\([^)]*true\)\s*;?\s*\/\/\s*mute/.test(rsrc), "画面側から、ミュートにする要求は出さない");

  console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
  process.exit(fail ? 1 : 0);
})();
