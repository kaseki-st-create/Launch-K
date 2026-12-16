// 起動したとき・つながったとき・終了するときの「ミュートの自動解除」の自己テスト：node tools/mic-auto-selftest.js
// 確かめること：①解除だけを行い、自動でミュートにする処理は無い ②解除の対象（ボタンにひもづくマイク／予約）
// ③Launch-Kがミュートしたものは、つなぎ直しても解除しない ④起動直後の自動解除は、最初の1回だけ
const fs = require("fs");
const path = require("path");
const core = require("../mic-core");
const { createMicManager } = require("../mic-manager");

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log("  ok  " + name); } else { fail++; console.log("  NG  " + name); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const id = (c, n) => "{0.0.1.00000000}.{" + c.repeat(8) + "-0000-0000-0000-00000000000" + n + "}";
const A = id("A", 1), B = id("B", 2), C = id("C", 3), D = id("D", 4), E = id("E", 5), V = id("F", 6), X = id("9", 7);
const mk = (i, name, state, muted, ff) => ({ id: i, name, formFactor: ff === undefined ? 4 : ff, state, muted });

function makeEnv(devs, opts) {
  opts = opts || {};
  const log = [];
  const notes = [];
  const cleared = [];
  const env = { nowVal: 1000000, failList: false, failSet: false };
  const reserved = new Set(opts.reserved || []);
  const spawn = () => {
    let cb = null;
    return {
      send(m) {
        setImmediate(() => {
          if (m.op === "list") {
            if (env.failList) return cb({ id: m.id, ok: false, error: "boom" });
            return cb({ id: m.id, ok: true, devices: devs.map((d) => Object.assign({}, d)) });
          }
          if (m.op === "set") {
            log.push({ ids: m.ids.slice(), mute: m.mute });
            if (!env.failSet) for (const d of devs) if (m.ids.includes(d.id) && d.state === 1) d.muted = m.mute;
            return cb({ id: m.id, ok: true });
          }
          cb({ id: m.id, ok: false, error: "unknown-op" });
        });
      },
      onMessage(f) { cb = f; setImmediate(() => f({ type: "ready", ok: true })); },
      onError() {}, terminate() {},
    };
  };
  const records = opts.noRecords ? null : {
    observe() {},
    reservedIds: () => Array.from(reserved),
    clearReserved: (ids) => { for (const x of ids) { reserved.delete(x); cleared.push(x); } },
    list: () => opts.recordList || [],
  };
  const mgr = createMicManager({ spawn, now: () => env.nowVal, pollMs: 3600 * 1000, records, onAutoUnmute: (info) => notes.push(info) });
  Object.assign(env, { mgr, log, notes, cleared, reserved, devs });
  return env;
}
// 設定して、最初の読み取りが終わるまで待つ
async function start(env, cfg) { env.mgr.configure(cfg); await sleep(60); }
// もう一度読み取る（直前の読み取りが終わるのを待ってから）
async function tick(env) { await sleep(30); await env.mgr.refresh(); await sleep(10); }
const onlyUnmute = (log) => log.every((x) => x.mute === false);

(async () => {
  console.log("起動したとき");
  {
    const env = makeEnv([mk(A, "Mic A", 1, true), mk(B, "Mic B", 1, true), mk(C, "Mic C", 1, false)]);
    await start(env, { needed: true, boundIds: [A, C], boundGroups: [], startup: true });
    ok(env.devs[0].muted === false, "ボタンにひもづくマイクで、ミュート中のものを、解除した");
    ok(env.devs[1].muted === true, "ボタンにひもづいていないマイクは、触らない（Windows側で自分でミュートしたもの）");
    ok(env.devs[2].muted === false, "もともと開いているマイクは、そのまま");
    ok(env.log.length === 1 && env.log[0].ids.join() === A && onlyUnmute(env.log), "書き込みは、解除（mute=false）1回だけで、対象はAだけ");
    ok(env.notes.length === 1 && env.notes[0].reason === "startup" && env.notes[0].devices.map((d) => d.name).join() === "Mic A", "「起動時」の知らせが、マイク名つきで1回出る");
    await tick(env);
    ok(env.log.length === 1 && env.notes.length === 1, "起動直後の自動解除は、最初の1回だけ（2回目の読み取りでは、動かない）");
    env.mgr.shutdown();
  }
  {
    const env = makeEnv([mk(A, "Mic A", 1, true)]);
    await start(env, { needed: true, boundIds: [A], boundGroups: [] }); // startup を渡さない＝あとからボタンを作ったとき
    ok(env.devs[0].muted === true && env.log.length === 0 && env.notes.length === 0, "アプリの起動時以外（あとからボタンを作ったとき）は、すでにあるミュートを解除しない");
    env.mgr.shutdown();
  }
  {
    const env = makeEnv([mk(A, "Mic A", 1, true)]);
    env.failList = true;
    await start(env, { needed: true, boundIds: [A], boundGroups: [], startup: true });
    env.nowVal += 121 * 1000; // 起動から2分以上たってから、はじめて読めた
    env.failList = false;
    await tick(env);
    ok(env.devs[0].muted === true && env.notes.length === 0, "起動から2分以上たってから読めたときは、「起動直後」として扱わない");
    env.mgr.shutdown();
  }
  {
    const env = makeEnv([mk(A, "Mic A", 1, true)]);
    env.failList = true;
    await start(env, { needed: true, boundIds: [A], boundGroups: [], startup: true });
    env.nowVal += 20 * 1000;
    env.failList = false;
    await tick(env);
    ok(env.devs[0].muted === false && env.notes.length === 1 && env.notes[0].reason === "startup", "起動直後にWindowsのオーディオが準備できていなくても、読めた時点で、起動時の自動解除をする");
    env.mgr.shutdown();
  }

  console.log("つながったとき");
  {
    const env = makeEnv([mk(A, "Mic A", 1, false), mk(D, "Mic D", 8, null)]);
    await start(env, { needed: true, boundIds: [A, D], boundGroups: [] });
    env.devs[1].state = 1; env.devs[1].muted = true; // Dがつながった（Windowsにミュートが残っていた）
    await tick(env);
    ok(env.devs[1].muted === false && env.notes.length === 1 && env.notes[0].reason === "connect" && env.notes[0].devices[0].name === "Mic D", "つながったマイクが、ミュート中なら、解除して、「つながったとき」の知らせを出す");
    ok(onlyUnmute(env.log), "書き込みは、解除だけ");
    env.devs[1].state = 8; await tick(env);
    env.devs[1].state = 1; env.devs[1].muted = false; await tick(env);
    ok(env.notes.length === 1, "つながったマイクが、もう開いているなら、何もしない（知らせも出さない）");
    env.mgr.shutdown();
  }
  {
    const env = makeEnv([mk(A, "Mic A", 1, false), mk(B, "Mic B", 8, null)]);
    await start(env, { needed: true, boundIds: [A], boundGroups: [] });
    env.devs[1].state = 1; env.devs[1].muted = true;
    await tick(env);
    ok(env.devs[1].muted === true && env.log.length === 0, "ボタンにひもづいていないマイクは、つながっても、解除しない");
    env.mgr.shutdown();
  }

  console.log("Launch-Kがミュートしたマイク（つなぎ直しても解除しない）");
  {
    const env = makeEnv([mk(A, "Mic A", 1, false)]);
    await start(env, { needed: true, boundIds: [A], boundGroups: [] });
    const r = await env.mgr.toggleDevice(A); // ボタンでミュート
    ok(r.ok && env.devs[0].muted === true && env.log.length === 1 && env.log[0].mute === true, "ボタンの操作では、ミュートできる（あなたの操作）");
    env.devs[0].state = 8; await tick(env);          // Bluetoothが一瞬切れた
    env.devs[0].state = 1; env.devs[0].muted = true; await tick(env); // つなぎ直したら、ミュートのまま
    ok(env.devs[0].muted === true && env.notes.length === 0, "Launch-Kがこの起動中にミュートしたものは、つなぎ直しても、解除しない");
    env.devs[0].muted = false; await tick(env);     // ほかのアプリが解除した
    env.devs[0].state = 8; await tick(env);
    env.devs[0].state = 1; env.devs[0].muted = true; await tick(env); // こんどは、Windows側のミュート
    ok(env.devs[0].muted === false && env.notes.length === 1, "開いていると確認できたら、控えから外す（そのあとのミュートは、解除する）");
    env.mgr.shutdown();
  }

  console.log("予約");
  {
    const env = makeEnv([mk(D, "Mic D", 8, null), mk(E, "Mic E", 8, null), mk(C, "Mic C", 8, null)], { reserved: [D, E, C] });
    await start(env, { needed: true, boundIds: [], boundGroups: [] });
    env.devs[0].state = 1; env.devs[0].muted = true;
    env.devs[1].state = 1; env.devs[1].muted = false;
    env.devs[2].state = 1; env.devs[2].muted = null;
    env.failSet = false;
    await tick(env);
    ok(env.devs[0].muted === false && env.cleared.includes(D) && !env.reserved.has(D), "予約があるマイクが、つながって、ミュート中なら、解除して、予約を済ませる");
    ok(env.cleared.includes(E) && !env.notes.some((n) => n.devices.some((d) => d.name === "Mic E")), "つながって、すでに開いているなら、予約を済ませるだけで、知らせは出さない");
    ok(env.notes.length === 1 && env.notes[0].devices.map((d) => d.name).join() === "Mic D" && env.notes[0].reason === "connect", "知らせるのは、ミュート中と確認できたものだけ");
    ok(onlyUnmute(env.log), "予約の処理も、解除だけ");
    env.mgr.shutdown();
  }
  {
    const env = makeEnv([mk(D, "Mic D", 8, null)], { reserved: [D] });
    await start(env, { needed: true, boundIds: [], boundGroups: [] });
    env.devs[0].state = 1; env.devs[0].muted = true;
    env.failSet = true; // 解除に失敗する
    await tick(env);
    ok(env.devs[0].muted === true && env.reserved.has(D) && env.notes.length === 0, "解除に失敗したときは、予約を残し、知らせも出さない");
    env.mgr.shutdown();
  }
  {
    const env = makeEnv([mk(D, "Mic D", 1, true)], { reserved: [D] });
    await start(env, { needed: true, boundIds: [], boundGroups: [], startup: true });
    ok(env.devs[0].muted === false && env.notes.length === 1 && env.notes[0].reason === "startup", "予約があるマイクが、起動したときに、すでにつながっていても、解除する");
    env.mgr.shutdown();
  }

  console.log("「すべてのマイクまとめて」のボタン");
  {
    assertVirtual();
    const env = makeEnv([mk(A, "Mic A", 1, true), mk(B, "Mic B", 1, true), mk(V, "VB-Audio Virtual Cable", 1, true), mk(X, "HDMI In", 1, true, 9)]);
    await start(env, { needed: true, boundIds: [], boundGroups: [[B]], startup: true });
    ok(env.devs[0].muted === false, "除外していないマイクは、解除する");
    ok(env.devs[1].muted === true, "除外したマイクは、触らない");
    ok(env.devs[2].muted === true && env.devs[3].muted === true, "仮想マイク・デジタル入力は、対象外");
    env.mgr.shutdown();
  }

  console.log("終了するとき");
  {
    const env = makeEnv([mk(A, "Mic A", 1, false), mk(B, "Mic B", 1, true), mk(E, "Mic E", 1, false)]);
    await start(env, { needed: true, boundIds: [A, E], boundGroups: [] });
    await env.mgr.toggleDevice(A);   // ボタンでミュート
    await env.mgr.toggleDevice(E);   // ボタンでミュート
    env.devs[2].state = 8; await tick(env); // Eが抜けた
    const plan = await env.mgr.exitPlan();
    ok(plan.ok && plan.muted.map((d) => d.name).join() === "Mic A", "終了の確認：ボタンにひもづく接続中のミュート中マイクだけ（ひもづいていないBは入らない）");
    ok(plan.notConnected.map((d) => d.name).join() === "Mic E", "終了の確認：Launch-Kがミュートして、いまつながっていないマイクを知らせる");
    env.log.length = 0;
    const r = await env.mgr.unmuteBound();
    ok(r.ok && r.names.join() === "Mic A" && env.devs[0].muted === false && env.devs[1].muted === true, "終了のときの解除：ボタンにひもづくミュート中のマイクだけ（Bは触らない）");
    ok(env.log.length === 1 && onlyUnmute(env.log) && env.log[0].ids.join() === A, "終了のときの書き込みは、解除だけ");
    const plan2 = await env.mgr.exitPlan();
    ok(plan2.ok && plan2.muted.length === 0, "解除したあとの確認では、ミュート中のマイクは無い");
    env.mgr.shutdown();
  }

  console.log("ボタンを消すときの予約の候補");
  {
    const rec = [{ id: C, name: "Rec C" }, { id: B, name: "Rec B" }];
    const env = makeEnv([mk(A, "Mic A", 8, null), mk(B, "Mic B", 1, false), mk(C, "Mic C", 8, null)], { recordList: rec });
    await start(env, { needed: true, boundIds: [], boundGroups: [] });
    let r = await env.mgr.unmuteForRemoval({ ids: [A], allGroups: [], keepIds: [] }, true);
    ok(r.ok && r.notConnected.length === 1 && r.notConnected[0].id === A && r.notConnected[0].name === "Mic A", "1台用ボタン：つながっていないマイクを、予約の候補にする");
    r = await env.mgr.unmuteForRemoval({ ids: [A], allGroups: [], keepIds: [A] }, true);
    ok(r.notConnected.length === 0, "同じマイクのボタンが残るなら、予約の候補にしない");
    r = await env.mgr.unmuteForRemoval({ ids: [], allGroups: [[]], keepIds: [] }, true);
    ok(r.notConnected.map((x) => x.id).join() === C, "「全マイクまとめて」：記録にあって、つながっていないマイクを候補にする（つながっているBは入らない）");
    r = await env.mgr.unmuteForRemoval({ ids: [], allGroups: [[C]], keepIds: [] }, true);
    ok(r.notConnected.length === 0, "除外していたマイクは、候補にしない");
    r = await env.mgr.unmuteForRemoval({ ids: [], allGroups: [[]], keepIds: [], keepGroups: [[]] }, true);
    ok(r.notConnected.length === 0, "残る「全まとめて」ボタンが操作する範囲は、候補にしない");
    ok(env.log.length === 0, "読むだけの確認では、何も書き込まない");
    env.mgr.shutdown();
  }

  console.log("記録の入れ物が無くても動く");
  {
    const env = makeEnv([mk(A, "Mic A", 1, true)], { noRecords: true });
    await start(env, { needed: true, boundIds: [A], boundGroups: [], startup: true });
    ok(env.devs[0].muted === false, "記録・予約の入れ物が無くても、自動解除は動く");
    env.mgr.shutdown();
  }

  console.log("ソースの確認");
  {
    const mm = fs.readFileSync(path.join(__dirname, "..", "mic-manager.js"), "utf-8");
    ok(!/autoMute|autoIds/.test(mm), "「つないだ瞬間に自動でミュート」は、コードに残っていない");
    const a = mm.indexOf("async function autoUnmute");
    const b = mm.indexOf("// ids を mute(true)／解除(false) にして");
    const part = mm.slice(a, b);
    ok(/applyMute\(.*,\s*false\)/.test(part) && !/applyMute\(.*,\s*true\)/.test(part) && !/mute\s*:\s*true/.test(part), "自動で動く処理（起動時・つながったとき）は、解除（false）の書き込みしか持たない");
    const muteTrue = (mm.match(/mute\s*:\s*true|"mute"|=== "mute"/g) || []).length;
    ok(muteTrue <= 3, "ミュートにする処理は、ボタン操作（toggle）の判断だけ（数が増えていない）");
    const core2 = fs.readFileSync(path.join(__dirname, "..", "mic-core.js"), "utf-8");
    ok(!/autoMute\s*=\s*true|\.autoMute\s*===\s*true/.test(core2), "保存の検査でも、autoMute を有効にする処理は無い（古い設定は取り除く）");
    const t = core.sanitizeMicTiles([{ id: "t1", type: "micdev", micDeviceId: A, micDeviceName: "A", autoMute: true }]);
    ok(t.changed && t.tiles[0].autoMute === undefined, "古いボタンの autoMute は、保存のときに取り除かれる");
  }

  console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
  process.exit(fail ? 1 : 0);
})();

function assertVirtual() {
  if (!core.isVirtual({ name: "VB-Audio Virtual Cable" }) || !core.isDigital({ formFactor: 9 })) throw new Error("テストの前提が違います（仮想・デジタルの判定）");
}
