const Module = require("module"); const path = require("path"); const fs = require("fs"); const { EventEmitter } = require("events");
const mode = process.argv[2]; // "none" = ボタンも予約も無い / "reserved" = 予約だけ
const UD = path.join(require("os").tmpdir(), "launchk-smoke-ud3-" + mode); fs.rmSync(UD, { recursive: true, force: true }); fs.mkdirSync(UD);
process.env.SMOKE_UD = UD;
const D = "{0.0.1.00000000}.{DDDDDDDD-0000-0000-0000-000000000004}";
fs.writeFileSync(path.join(UD, "tiles.json"), "[]"); fs.writeFileSync(path.join(UD, "settings.json"), "{}");
if (mode === "reserved") fs.writeFileSync(path.join(UD, "mic-records.json"), JSON.stringify({ v: 1, records: [{ id: D, name: "Mic D", lastMuted: null, lastSeen: null, expiresAt: Date.now() + 100 * 86400000, reserved: true }], ui: { guideOpen: true, consent: 0 } }));
let spawned = 0, lists = 0;
class FakeWorker extends EventEmitter {
  constructor() { super(); spawned++; setImmediate(() => this.emit("message", { type: "ready", ok: true })); }
  postMessage(m) { setImmediate(() => { if (m.op === "list") { lists++; return this.emit("message", { id: m.id, ok: true, devices: [{ id: D, name: "Mic D", formFactor: 4, state: 8, muted: null }] }); } this.emit("message", { id: m.id, ok: true }); }); }
  terminate() { return Promise.resolve(); }
}
const stubPath = path.join(__dirname, "electron-stub.js");
const o1 = Module._resolveFilename; Module._resolveFilename = function (r, ...a) { return r === "electron" ? stubPath : o1.call(this, r, ...a); };
const o2 = Module._load; Module._load = function (r, ...a) { return r === "worker_threads" ? Object.assign({}, o2.call(this, r, ...a), { Worker: FakeWorker }) : o2.call(this, r, ...a); };
Object.defineProperty(process, "platform", { value: "win32" }); process.chdir(path.join(__dirname, "..", ".."));
let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log((c ? "  ok  " : "  NG  ") + n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  require(path.join(__dirname, "..", "..") + "/main.js"); const el = require(stubPath);
  for (const cb of el.__ready()) await cb();
  await sleep(500);
  if (mode === "none") {
    ok(spawned === 0, "マイクのボタンも予約も無いとき：マイクの処理（ワーカー）を、起動しない");
    global.__dialogs = [];
    global.__menuTemplate.find((x) => x.label === "終了").click(); await sleep(200);
    ok(global.__quit === true && global.__dialogs.length === 0 && spawned === 0, "終了：確認も出さず、すぐ終了する（マイクに触らない）");
  } else {
    ok(spawned === 1 && lists >= 1, "予約だけが残っているとき：マイクの確認を動かす");
    const first = lists;
    await sleep(3500);
    ok(lists === first, "予約だけのときは、確認の間隔が長い（約10秒）。3.5秒では増えない");
  }
  console.log(pass + " 件成功 / " + fail + " 件失敗"); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("例外", e.stack); process.exit(2); });
