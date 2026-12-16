const Module = require("module");
const path = require("path");
const fs = require("fs");
const UD1 = path.join(require("os").tmpdir(), "launchk-smoke-ud1");
require("fs").rmSync(UD1, { recursive: true, force: true }); require("fs").mkdirSync(UD1);
process.env.SMOKE_UD = UD1;
const stubPath = path.join(__dirname, "electron-stub.js");
const orig = Module._resolveFilename;
Module._resolveFilename = function (req, ...r) { if (req === "electron") return stubPath; return orig.call(this, req, ...r); };
// Windows として動かす（マイクの処理は、Windowsのときだけ動くため）。koffi が無いので、ワーカーは「使えない」になる。
Object.defineProperty(process, "platform", { value: "win32" });
process.chdir(path.join(__dirname, "..", ".."));
let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log((c ? "  ok  " : "  NG  ") + n); };
(async () => {
  let loadErr = null;
  try { require(path.join(__dirname, "..", "..") + "/main.js"); } catch (e) { loadErr = e; }
  ok(!loadErr, "main.js が、Electronのダミーの上で、エラーなく読み込める" + (loadErr ? "：" + loadErr.stack.split("\n").slice(0, 3).join(" | ") : ""));
  if (loadErr) { console.log(pass + " 件成功 / " + fail + " 件失敗"); process.exit(1); }
  const el = require(stubPath);
  const H = el.__handlers;
  // whenReady の中身を動かす
  let readyErr = null;
  try { for (const cb of el.__ready()) await cb(); } catch (e) { readyErr = e; }
  ok(!readyErr, "起動処理（whenReady）が、エラーなく最後まで動く" + (readyErr ? "：" + readyErr.stack.split("\n").slice(0, 3).join(" | ") : ""));
  const need = ["micRecords:get", "micRecords:remove", "micRecords:cancelReserve", "micRecords:extend", "micRecords:setGuideOpen", "micRecords:open", "mic:reserve", "mic:unmuteForRemoval", "micConsent:get", "micConsent:set", "app:reset", "settings:load", "tiles:save", "pages:remove"];
  ok(need.every((n) => H.has(n)), "新しい通信の処理が、すべて登録されている");

  // 新規インストール（設定もボタンも無い）
  const s0 = await H.get("settings:load")();
  ok(s0.launchAtLogin === true && s0.micNotifyOnStart === true && s0.micNotifyOnConnect === true, "新規インストール：自動起動と、2つの通知が、初期設定でON");
  ok(fs.existsSync(path.join(UD1, "settings.json")) && JSON.parse(fs.readFileSync(path.join(UD1, "settings.json"), "utf-8")).launchAtLogin === true, "新規インストール：初期設定（自動起動ON）が、起動時に保存される");

  // 確認済みの記録
  ok((await H.get("micConsent:get")()).consented === false, "最初は、確認済みではない");
  await H.get("micConsent:set")();
  ok((await H.get("micConsent:get")()).consented === true, "確認済みにすると、記録される");
  ok(fs.existsSync(path.join(UD1, "mic-records.json")) && JSON.parse(fs.readFileSync(path.join(UD1, "mic-records.json"), "utf-8")).ui.consent === 1, "確認済みは、専用のファイル（mic-records.json）に保存される");

  // 予約
  const A = "{0.0.1.00000000}.{AAAAAAAA-0000-0000-0000-000000000001}";
  const r1 = await H.get("mic:reserve")({}, [{ id: A, name: "Mic A" }, { id: "bad\"id", name: "x" }, null]);
  ok(r1.ok && r1.added.length === 1 && r1.added[0].name === "Mic A", "予約：正しいIDだけ入る（不正なIDは無視）");
  let d = await H.get("micRecords:get")();
  ok(d.ok && d.rows.length === 1 && d.rows[0].reserved === true && d.rows[0].bindings.length === 0 && d.rows[0].remainingDays >= 179, "記録の一覧：予約中として出る（ボタンなし・残り約180日）");
  await H.get("tiles:save")({ sender: {} }, [{ id: "t1", name: "会議マイク", type: "micdev", micDeviceId: A, micDeviceName: "Mic A", autoMute: true, pageIndex: 0 }]);
  const saved = JSON.parse(fs.readFileSync(path.join(UD1, "tiles.json"), "utf-8"));
  ok(saved[0].autoMute === undefined && saved[0].micDeviceId === A, "ボタンの保存：古い autoMute は取り除かれ、紐づけは残る");
  d = await H.get("micRecords:get")();
  ok(d.rows[0].bindings.length === 1 && d.rows[0].bindings[0].tile === "会議マイク" && d.rows[0].bindings[0].kind === "one" && d.rows[0].bindings[0].page === 1, "記録の一覧：ボタンにひもづくと、画面とボタン名が出る");
  ok((await H.get("micRecords:extend")({}, A)).ok === true && (await H.get("micRecords:get")()).rows[0].remainingDays >= 209, "＋30日がのびる");
  ok((await H.get("micRecords:cancelReserve")({}, A)).ok === true && (await H.get("micRecords:get")()).rows[0].reserved === false, "予約の取り消し：記録は残る");
  ok((await H.get("micRecords:cancelReserve")({}, A)).ok === false, "予約していないものは、取り消せない");
  ok((await H.get("micRecords:setGuideOpen")({}, false)).ok && (await H.get("micRecords:get")()).guideOpen === false, "説明の開閉が保存される");
  ok((await H.get("micRecords:remove")({}, "bad\"")).ok === false && (await H.get("micRecords:remove")({}, A)).ok === true && (await H.get("micRecords:get")()).rows.length === 0, "一覧から消す（不正なIDは受け付けない）");

  // 通知（トレイ）
  const tray = global.__tray;
  ok(!!tray, "トレイが作られている");
  // 初期化
  await H.get("mic:reserve")({}, [{ id: A, name: "Mic A" }]);
  await H.get("tiles:save")({ sender: {} }, [{ id: "t1", name: "会議マイク", type: "micdev", micDeviceId: A, micDeviceName: "Mic A", pageIndex: 0 }]);
  const res = await H.get("app:reset")({ sender: {} });
  ok(res === true || (res && typeof res === "object"), "初期化が、エラーなく終わる");
  const sAfter = JSON.parse(fs.readFileSync(path.join(UD1, "settings.json"), "utf-8"));
  ok(sAfter.launchAtLogin === true && sAfter.micNotifyOnStart === true, "初期化：自動起動ONに戻る");
  ok((await H.get("micConsent:get")()).consented === false, "初期化：確認済みの記録が消える");
  ok(JSON.parse(fs.readFileSync(path.join(UD1, "tiles.json"), "utf-8")).length === 0, "初期化：ボタンが消える");
  d = await H.get("micRecords:get")();
  ok(d.rows.some((r) => r.id === A && r.reserved), "初期化：予約は残る（つながったとき、解除するため）");

  // 既存ユーザー（設定ファイルだけある）は、自動起動がOFFのまま
  console.log(pass + " 件成功 / " + fail + " 件失敗");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log("例外", e.stack); process.exit(2); });
