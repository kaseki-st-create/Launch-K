// マイクの自動解除を、本体（main.js）の中から通しで動かす。Electronとワーカー（マイクの読み書き）は、ダミー。
const Module = require("module");
const path = require("path");
const fs = require("fs");
const { EventEmitter } = require("events");
const UD = path.join(require("os").tmpdir(), "launchk-smoke-ud2");
fs.rmSync(UD, { recursive: true, force: true }); fs.mkdirSync(UD);
process.env.SMOKE_UD = UD;
const A = "{0.0.1.00000000}.{AAAAAAAA-0000-0000-0000-000000000001}";
const B = "{0.0.1.00000000}.{BBBBBBBB-0000-0000-0000-000000000002}";
const D = "{0.0.1.00000000}.{DDDDDDDD-0000-0000-0000-000000000004}";
const E = "{0.0.1.00000000}.{EEEEEEEE-0000-0000-0000-000000000005}";
// 既存ユーザー：ボタンと設定がすでにある（自動起動の設定は、保存されていない）
fs.writeFileSync(path.join(UD, "tiles.json"), JSON.stringify([{ id: "t1", name: "会議マイク", type: "micdev", micDeviceId: A, micDeviceName: "Mic A", pageIndex: 0 }]));
fs.writeFileSync(path.join(UD, "settings.json"), JSON.stringify({ accent: "#FFB238" }));
const devs = [
  { id: A, name: "Mic A", formFactor: 4, state: 1, muted: true },
  { id: B, name: "Mic B", formFactor: 4, state: 1, muted: true },
  { id: D, name: "Mic D", formFactor: 4, state: 8, muted: null },
  { id: E, name: "Mic E", formFactor: 4, state: 8, muted: null },
];
const writes = [];
class FakeWorker extends EventEmitter {
  constructor() { super(); setImmediate(() => this.emit("message", { type: "ready", ok: true })); }
  postMessage(m) {
    setImmediate(() => {
      if (m.op === "list") return this.emit("message", { id: m.id, ok: true, devices: devs.map((d) => Object.assign({}, d)) });
      if (m.op === "set") { writes.push({ ids: m.ids.slice(), mute: m.mute }); for (const d of devs) if (m.ids.includes(d.id) && d.state === 1) d.muted = m.mute; return this.emit("message", { id: m.id, ok: true }); }
      this.emit("message", { id: m.id, ok: false, error: "unknown" });
    });
  }
  terminate() { return Promise.resolve(); }
}
const stubPath = path.join(__dirname, "electron-stub.js");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...r) { if (req === "electron") return stubPath; return origResolve.call(this, req, ...r); };
const origLoad = Module._load;
Module._load = function (req, ...r) { if (req === "worker_threads") return Object.assign({}, origLoad.call(this, req, ...r), { Worker: FakeWorker }); return origLoad.call(this, req, ...r); };
Object.defineProperty(process, "platform", { value: "win32" });
process.chdir(path.join(__dirname, "..", ".."));
let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log((c ? "  ok  " : "  NG  ") + n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  require(path.join(__dirname, "..", "..") + "/main.js");
  const el = require(stubPath); const H = el.__handlers;
  for (const cb of el.__ready()) await cb();
  await sleep(400);
  const s0 = await H.get("settings:load")();
  ok(s0.launchAtLogin === false, "すでに使っている人（設定ファイルあり・自動起動の記録なし）は、自動起動がONにならない");
  ok(devs[0].muted === false && devs[1].muted === true, "起動時：ボタンにひもづくMic Aの、ミュートを解除し、ひもづかないMic Bは触らない");
  ok(writes.length === 1 && writes[0].mute === false, "起動時の書き込みは、解除1回だけ");
  const tray = global.__tray;
  ok(tray.tip.includes("Mic A") && tray.tip.includes("ミュートを解除しました"), "トレイの説明に、解除したマイク名と時刻が残る");
  const b1 = (global.__balloons || []).filter((b) => b.content.includes("Launch-Kに紐づけているマイク（Mic A）のミュートを解除しました"));
  ok(b1.length === 1, "Windowsの通知が、決めた文面で1回出る");

  // つながったとき：予約中のマイクE（ミュート）がつながる
  await H.get("mic:reserve")({}, [{ id: E, name: "Mic E" }]);
  await sleep(2300); // 定期確認で、Eが未接続のまま、基準になる
  devs[3].state = 1; devs[3].muted = true;
  await sleep(2600);
  ok(devs[3].muted === false, "つながったとき：予約中のマイクEの、ミュートを解除した");
  const b2 = (global.__balloons || []).filter((b) => b.content.includes("Mic E"));
  ok(b2.length === 1, "つながったときの通知が出る");
  ok((await H.get("micRecords:get")()).rows.find((r) => r.id === E).reserved === false, "解除したあと、予約は済んだことになる");
  // 通知OFF（つながったとき）：通知は出ないが、解除はされ、トレイの説明は残る
  const s = await H.get("settings:load")();
  await H.get("settings:save")({ sender: {} }, { ...s, micNotifyOnConnect: false });
  await H.get("mic:reserve")({}, [{ id: D, name: "Mic D" }]);
  await sleep(2300);
  devs[2].state = 1; devs[2].muted = true;
  const before = (global.__balloons || []).length;
  await sleep(2600);
  ok(devs[2].muted === false, "通知をOFFにしても、解除そのものは行われる");
  ok((global.__balloons || []).length === before, "通知（Windows）はOFFのとき、出ない");
  ok(tray.tip.includes("Mic D"), "OFFのときも、トレイの説明は残る");
  ok(writes.every((w) => w.mute === false), "ここまでの書き込みは、すべて解除（自動でミュートにした処理は無い）");

  // 終了するとき：Aをボタンでミュートしてから、トレイの「終了」
  writes.length = 0;
  const r = await H.get("mic:toggleDevice")({}, A);
  ok(devs[0].muted === true && writes[0].mute === true, "ボタンでAをミュートした（あなたの操作）");
  const quitItem = global.__menuTemplate.find((x) => x.label === "終了");
  global.__dialogAnswer = 1; global.__dialogs = [];
  quitItem.click(); await sleep(300);
  ok(global.__dialogs.length === 1 && global.__dialogs[0].buttons.join() === "解除して終了,やめる" && global.__dialogs[0].defaultId === 1 && global.__dialogs[0].detail.includes("Mic A"), "終了の確認：マイク名つき、初期位置は「やめる」");
  ok(!global.__quit && devs[0].muted === true, "「やめる」なら、終了せず、ミュートもそのまま");
  {
    const meta = global.__dialogMeta[global.__dialogMeta.length - 1], end = global.__dialogEnds[global.__dialogEnds.length - 1];
    ok(meta.parentIdx === 1 && (global.__aotLog || []).some((e) => e.idx === 1 && e.v === true && e.lvl === "screen-saver" && e.seq < meta.seq) && (global.__aotLog || []).some((e) => e.idx === 1 && e.seq > end.seq), "終了の確認：画面が見えているときは、その画面を親に、最前面の層へ引き上げて出し、閉じたあとに戻す");
  }
  global.__dialogAnswer = 0; global.__dialogs = [];
  quitItem.click(); await sleep(600);
  ok(devs[0].muted === false && global.__quit === true, "「解除して終了」なら、解除してから、終了する");
  // 終了の確認：ミュート中のマイクが無いときは、確認なしで終了
  global.__quit = false; global.__dialogs = [];
  quitItem.click(); await sleep(300);
  ok(global.__dialogs.length === 0, "（参考）2回目以降の終了要求は、1回目の処理が続いているため、重ねて確認しない");
  console.log(pass + " 件成功 / " + fail + " 件失敗");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("例外", e.stack); process.exit(2); });
