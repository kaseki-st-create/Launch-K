// 「マイク（すべて）」の変換・ウィンドウの×の確認・変化の知らせを、本体（main.js）の中から通しで動かす。Electronとワーカーは、ダミー。
const Module = require("module"); const path = require("path"); const fs = require("fs"); const { EventEmitter } = require("events");
const UD = path.join(require("os").tmpdir(), "launchk-smoke-ud4"); fs.rmSync(UD, { recursive: true, force: true }); fs.mkdirSync(UD);
process.env.SMOKE_UD = UD;
const A = "{0.0.1.00000000}.{AAAAAAAA-0000-0000-0000-000000000001}";
const D = "{0.0.1.00000000}.{DDDDDDDD-0000-0000-0000-000000000004}";
// 1.2.8 で作ったデータ：「すべて」ボタン、マルチ操作の中の「すべて」、選んだマイクのボタン
fs.writeFileSync(path.join(UD, "tiles.json"), JSON.stringify([
  { id: "t1", name: "全部ミュート", type: "mic", micExcludeIds: [], autoMute: true, hotkey: "", pageIndex: 0, color: "#FF6B5E" },
  { id: "t2", name: "会議マイク", type: "micdev", micDeviceId: A, micDeviceName: "Mic A", pageIndex: 0 },
  { id: "t3", name: "まとめ", type: "multi", pageIndex: 0, subActions: [{ type: "mic" }, { type: "volume", action: "mute" }] },
]));
fs.writeFileSync(path.join(UD, "settings.json"), "{}");
fs.writeFileSync(path.join(UD, "mic-records.json"), JSON.stringify({ v: 1, records: [{ id: D, name: "Mic D", lastMuted: null, lastSeen: null, expiresAt: Date.now() + 100 * 86400000, reserved: true }], ui: { guideOpen: true, consent: 1, legacyAllNotice: null } }));
const devs = [{ id: A, name: "Mic A", formFactor: 4, state: 1, muted: false }, { id: D, name: "Mic D", formFactor: 4, state: 8, muted: null }];
const writes = [];
class FakeWorker extends EventEmitter {
  constructor() { super(); setImmediate(() => this.emit("message", { type: "ready", ok: true })); }
  postMessage(m) { setImmediate(() => {
    if (m.op === "list") return this.emit("message", { id: m.id, ok: true, devices: devs.map((d) => Object.assign({}, d)) });
    if (m.op === "set") { writes.push({ ids: m.ids.slice(), mute: m.mute }); for (const d of devs) if (m.ids.includes(d.id) && d.state === 1) d.muted = m.mute; return this.emit("message", { id: m.id, ok: true }); }
    this.emit("message", { id: m.id, ok: false, error: "unknown" }); }); }
  terminate() { return Promise.resolve(); }
}
const stubPath = path.join(__dirname, "electron-stub.js");
const o1 = Module._resolveFilename; Module._resolveFilename = function (r, ...a) { return r === "electron" ? stubPath : o1.call(this, r, ...a); };
const o2 = Module._load; Module._load = function (r, ...a) { return r === "worker_threads" ? Object.assign({}, o2.call(this, r, ...a), { Worker: FakeWorker }) : o2.call(this, r, ...a); };
Object.defineProperty(process, "platform", { value: "win32" }); process.chdir(path.join(__dirname, "..", ".."));
let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log((c ? "  ok  " : "  NG  ") + n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  require(path.join(__dirname, "..", "..", "main.js")); const el = require(stubPath); const H = el.__handlers;
  for (const cb of el.__ready()) await cb();
  await sleep(500);
  // ---- 「マイク（すべて）」の変換
  const saved = JSON.parse(fs.readFileSync(path.join(UD, "tiles.json"), "utf-8"));
  const t1 = saved.find((x) => x.id === "t1"), t3 = saved.find((x) => x.id === "t3");
  ok(t1 && t1.type === "micdev" && t1.micDeviceId === "" && t1.name === "全部ミュート" && t1.autoMute === undefined && t1.micExcludeIds === undefined, "起動時に、保存してある「すべて」のボタンが、マイク未選択の「1台ずつ」に変わる（名前は残る）");
  ok(t3 && t3.subActions.length === 1 && t3.subActions[0].type === "volume", "マルチ操作の中の「すべて」が、取り除かれる");
  ok(saved.find((x) => x.id === "t2").micDeviceId === A, "選んであるマイクのボタンは、そのまま");
  const n1 = await H.get("micLegacyNotice:take")();
  ok(n1.notice && n1.notice.tiles === 1 && n1.notice.subs === 1 && n1.notice.multi.join() === "まとめ", "案内の情報が取り出せる（変えたボタン1個・取り除いた動作1個・マルチ操作の名前）");
  ok((await H.get("micLegacyNotice:take")()).notice === null, "案内は、1回取り出したら、もう出ない");
  const loaded = await H.get("tiles:load")();
  ok(Array.isArray(loaded) && !loaded.some((x) => x.type === "mic"), "画面が読み込むボタンに、「すべて」は残っていない");
  // 古い画面から「すべて」が送られてきても、保存のとき変わる
  await H.get("tiles:save")({ sender: {} }, [{ id: "z1", name: "古い画面", type: "mic", micExcludeIds: [] }]);
  ok(JSON.parse(fs.readFileSync(path.join(UD, "tiles.json"), "utf-8"))[0].type === "micdev" && (await H.get("micLegacyNotice:take")()).notice.tiles === 1, "古い画面から送られてきても、保存のとき変わり、案内の情報が残る");
  await H.get("tiles:save")({ sender: {} }, [{ id: "t2", name: "会議マイク", type: "micdev", micDeviceId: A, micDeviceName: "Mic A", pageIndex: 0 }]);
  await sleep(2300);

  // ---- 最後に確認した状態を、画面に渡す（切断中のボタンの絵のため）
  devs[0].muted = true; // ほかのアプリ・Windowsがミュートした
  await sleep(2300);
  let snap = await H.get("mic:snapshot")();
  ok(snap.lastMuted && snap.lastMuted[A] === true, "画面に渡す状態に、「つながっていた最後のミュートの状態」が入る（記録から）");
  devs[0].state = 8; devs[0].muted = null; // 抜いた
  await sleep(2300);
  snap = await H.get("mic:snapshot")();
  ok(snap.lastMuted[A] === true && snap.devices.find((d) => d.id === A).state === 8, "抜いたあとも、最後の状態（ミュート中）が残る");
  devs[0].state = 1; devs[0].muted = false; await sleep(2300);

  // ---- ウィンドウの×
  const closeH = (global.__winHandlers || []).find((h) => h.idx === 1 && h.ev === "close");
  ok(!!closeH, "メインウィンドウの×の処理がある");
  const press = async () => { let prevented = false; const before = global.__hideCount || 0; closeH.fn({ preventDefault() { prevented = true; } }); await sleep(250); return { prevented, hidden: (global.__hideCount || 0) - before }; };
  let r = await press();
  ok(r.prevented && r.hidden === 1, "ミュート中のマイクが無いときは、聞かずに、トレイに隠す");
  devs[0].muted = true; await sleep(2300); // 画面のボタンに紐づくAが、ミュート中になった（Windows側）
  global.__dialogs = []; global.__dialogAnswer = 2;
  r = await press();
  ok(global.__dialogs.length === 1 && global.__dialogs[0].buttons.join() === "解除して閉じる,ミュートのまま閉じる,やめる" && global.__dialogs[0].defaultId === 2 && global.__dialogs[0].detail.includes("Mic A"), "×：ミュート中のマイクがあれば、マイク名つきで確認する。初期位置は「やめる」");
  ok(r.hidden === 0 && devs[0].muted === true, "「やめる」なら、隠さず、ミュートもそのまま");
  {
    // ロック中（常に最前面）の画面の裏に隠れないこと：その画面を親にして、最前面の層に引き上げてから出し、終わったら戻す
    const meta = global.__dialogMeta[global.__dialogMeta.length - 1], end = global.__dialogEnds[global.__dialogEnds.length - 1];
    const before = (global.__aotLog || []).filter((e) => e.idx === 1 && e.v === true && e.lvl === "screen-saver" && e.seq < meta.seq);
    const after = (global.__aotLog || []).filter((e) => e.idx === 1 && e.seq > end.seq);
    ok(meta.parentIdx === 1, "×の確認：メインウィンドウを親にして出す");
    ok(before.length >= 1 && after.length >= 1, "×の確認：出す前に最前面の層へ引き上げ、閉じたあとに元へ戻す（ロック中の画面の裏に隠れない）");
  }
  global.__dialogAnswer = 1; global.__dialogs = [];
  r = await press();
  ok(r.hidden === 1 && devs[0].muted === true, "「ミュートのまま閉じる」なら、ミュートのまま、トレイに隠す");
  global.__dialogs = [];
  r = await press();
  ok(global.__dialogs.length === 0 && r.hidden === 1, "同じミュートの状態のあいだは、もう聞かない");
  global.__dialogAnswer = 0;
  devs[0].muted = false; await sleep(2300); await press(); // いったん、ミュート中が無くなる（聞かない記憶をやめる）
  devs[0].muted = true; await sleep(2300);
  global.__dialogs = []; writes.length = 0;
  r = await press();
  ok(global.__dialogs.length === 1 && devs[0].muted === false && r.hidden === 1 && writes.every((w) => w.mute === false), "ミュート中が無くなったあとは、また聞く。「解除して閉じる」なら、解除して隠す（解除だけの書き込み）");

  // ---- 変化の知らせ（機器が変わった）：定期確認を待たずに、読み直す
  const hint = el.__listeners.get("mic:deviceChanged");
  ok(typeof hint === "function", "「機器が変わった」知らせの受け口がある");
  await sleep(1500);
  devs[1].state = 1; devs[1].muted = true; // 予約中のDがつながった（ミュートが残っていた）
  hint(); await sleep(450);
  ok(devs[1].muted === false, "知らせを受けると、定期確認を待たずに、すぐ読み直して、予約中のマイクを解除する");
  console.log(pass + " 件成功 / " + fail + " 件失敗"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("例外", e.stack); process.exit(2); });
