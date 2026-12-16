// 「マイクの記録」の窓と、確認の画面の動きを、擬似ブラウザ（jsdom）で確かめる：node tools/ui-selftest.js
// jsdom が入っていないときは、何もせずに終わる（npm install --no-save jsdom で、入れられる）。
let JSDOM;
try { ({ JSDOM } = require("jsdom")); } catch (e) { console.log("jsdom が入っていないため、この確認はスキップしました。"); process.exit(0); }
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
let pass = 0, fail = 0; const ok = (c, n) => { c ? pass++ : fail++; console.log((c ? "  ok  " : "  NG  ") + n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  // ---------- マイクの記録の窓 ----------
  const html = fs.readFileSync(path.join(root, "mic-records.html"), "utf-8");
  const calls = [];
  const NOW = Date.now();
  let rows = [
    { id: "A", name: "Realtek <b>Mic</b>", connected: true, muted: true, lastSeen: NOW, remainingDays: 180, reserved: false, bindings: [{ page: 1, tile: "会議", kind: "one", excluded: false }] },
    { id: "B", name: "USB Mic", connected: false, muted: false, lastSeen: NOW - 5 * 86400000, remainingDays: 176, reserved: false, bindings: [{ page: 2, tile: "全マイク", kind: "all", excluded: true }] },
    { id: "C", name: "Bluetooth Headset", connected: false, muted: null, lastSeen: NOW - 40 * 86400000, remainingDays: 20, reserved: true, bindings: [] },
    { id: "D", name: "Open Live", connected: true, muted: false, lastSeen: NOW, remainingDays: 100, reserved: false, bindings: [] },
    { id: "E", name: "Unknown Live", connected: true, muted: null, lastSeen: NOW, remainingDays: 100, reserved: false, bindings: [] },
    { id: "F", name: "Lost", connected: null, muted: true, lastSeen: NOW, remainingDays: 100, reserved: false, bindings: [] },
  ];
  let guideOpen = true;
  const dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w) {
      w.micRecordsApi = {
        getData: async () => ({ ok: true, now: NOW, pageCount: 2, liveOk: true, rows, guideOpen }),
        remove: async (id) => { calls.push(["remove", id]); return { ok: true }; },
        cancelReserve: async (id) => { calls.push(["cancel", id]); return { ok: true }; },
        extend: async (id) => { calls.push(["extend", id]); return { ok: true }; },
        setGuideOpen: async (o) => { calls.push(["guide", o]); guideOpen = o; return { ok: true }; },
        setAlwaysOnTop: () => {}, close: () => calls.push(["close"]), minimize: () => calls.push(["minimize"]), onChanged: (cb) => { w.__changed = cb; },
      };
    },
  });
  await sleep(200);
  const d = dom.window.document;
  const rowEls = Array.from(d.querySelectorAll(".row:not(.head)"));
  ok(rowEls.length === 6, "記録の数だけ、行が出る");
  const dotOf = (i) => rowEls[i].querySelector(".dot").className;
  ok(/red/.test(dotOf(0)) && /blink/.test(dotOf(0)), "接続中・ミュート：赤（点滅）");
  ok(/green/.test(dotOf(1)) && !/blink/.test(dotOf(1)), "接続なし・開いている：緑（点滅なし）");
  ok(/yellow/.test(dotOf(2)) && !/blink/.test(dotOf(2)), "接続なし・不明：黄（点滅なし）");
  ok(/green/.test(dotOf(3)) && /blink/.test(dotOf(3)), "接続中・開いている：緑（点滅）");
  ok(/gray/.test(dotOf(4)) && /blink/.test(dotOf(4)), "接続中・不明：灰（点滅）");
  ok(/gray/.test(dotOf(5)) && !/blink/.test(dotOf(5)), "接続を読めていないとき：灰（点滅なし）");
  ok(rowEls[0].textContent.includes("Realtek <b>Mic</b>") && !rowEls[0].querySelector("b"), "マイク名は、文字として表示する（タグとして解釈されない）");
  ok(rowEls[0].textContent.includes("いま") && rowEls[0].textContent.includes("画面1 「会議」（1台用）"), "接続中は「いま」。紐づけに、画面とボタン名が出る");
  ok(rowEls[1].textContent.includes("画面2 「全マイク」（全マイク・除外中）"), "「全マイク」ボタンの除外中が出る");
  ok(rowEls[2].textContent.includes("ボタンなし") && rowEls[2].textContent.includes("⏳ つながったら解除する予約中"), "ボタンなしでも表示する。予約中の印が出る");
  ok(rowEls[2].textContent.includes("あと20日 ⚠") && !rowEls[0].textContent.includes("⚠"), "残りが30日以下だと、⚠が付く");
  ok(!!rowEls[2].textContent.match(/\d\d\/\d\d \d\d:\d\d/), "接続なしの行は、最後に接続を確認した日時が出る");
  const btnText = (i) => Array.from(rowEls[i].querySelectorAll("button")).map((b) => b.textContent);
  ok(btnText(2).join() === "＋30日,予約を取り消す,一覧から消す" && btnText(0).join() === "＋30日,一覧から消す", "「予約を取り消す」は、予約中の行にだけある");
  // ＋30日：確認なし
  rowEls[0].querySelectorAll("button")[0].click(); await sleep(30);
  ok(calls.some((c) => c[0] === "extend" && c[1] === "A"), "＋30日は、確認なしで実行される");
  // 予約を取り消す：確認が出る。やめる→何も起きない
  calls.length = 0;
  rowEls[2].querySelectorAll("button")[1].click(); await sleep(30);
  const ov = d.getElementById("overlay");
  ok(ov.classList.contains("show") && d.getElementById("modal").textContent.includes("予約を取り消します"), "予約を取り消すときは、確認が出る");
  ok(d.activeElement && d.activeElement.textContent === "やめる", "確認の初期位置は「やめる」");
  d.activeElement.click(); await sleep(30);
  ok(!ov.classList.contains("show") && !calls.some((c) => c[0] === "cancel"), "「やめる」なら、何も起きない");
  rowEls[2].querySelectorAll("button")[1].click(); await sleep(30);
  Array.from(d.querySelectorAll("#modal button")).find((b) => /予約を取り消す/.test(b.textContent)).click(); await sleep(30);
  ok(calls.some((c) => c[0] === "cancel" && c[1] === "C"), "確認のあと、予約が取り消される");
  // 一覧から消す：予約中は、予約も消えると書いてある
  rowEls[2].querySelectorAll("button")[2].click(); await sleep(30);
  ok(d.getElementById("modal").textContent.includes("予約も一緒に消えます"), "予約中の行を消すときは、予約も消えることを知らせる");
  d.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await sleep(30);
  ok(!ov.classList.contains("show") && !calls.some((c) => c[0] === "remove") && !calls.some((c) => c[0] === "close"), "Escで確認を閉じる（窓は閉じない・消さない）");
  // 説明の開閉
  const gh = d.querySelector(".guide-head"), gb = d.querySelector(".guide-body");
  ok(!gb.hidden && gh.textContent.startsWith("▼"), "説明は、初回は開いている");
  calls.length = 0; gh.click(); await sleep(30);
  ok(gb.hidden && gh.textContent.startsWith("▶") && calls.some((c) => c[0] === "guide" && c[1] === false), "説明を閉じると、閉じた状態を保存する");
  gh.click(); await sleep(30);
  ok(!gb.hidden && calls.some((c) => c[0] === "guide" && c[1] === true), "もう一度開くと、開いた状態を保存する");
  ok(d.querySelector(".guide-body").textContent.includes("すべてのマイクのミュートを解除") && d.querySelector(".guide-body").textContent.includes("設定 → システム → サウンド → 入力"), "説明に、トレイとWindows設定での戻し方がある");
  // 最小化ボタン・変化の知らせ
  calls.length = 0; d.getElementById("minBtn").click();
  ok(calls.some((c) => c[0] === "minimize"), "最小化ボタンで、窓を最小化する");
  rows = rows.concat([{ id: "G", name: "New Mic", connected: true, muted: false, lastSeen: NOW, remainingDays: 180, reserved: false, bindings: [] }]);
  dom.window.__changed(); await sleep(60);
  ok(d.querySelectorAll(".row:not(.head)").length === 7, "マイクの状態が変わった知らせを受けると、定期更新を待たず、すぐ一覧が更新される");
  // 空の一覧
  rows = []; dom.window.__changed(); await sleep(60);
  ok(d.querySelector(".empty") && d.querySelector(".empty").textContent.includes("まだ記録がありません"), "記録が無いときの案内が出る（変化の知らせで切り替わる）");
  dom.window.close();

  // ---------- 確認の画面（askStandaloneChoice）----------
  const src = fs.readFileSync(path.join(root, "renderer.js"), "utf-8").replace(/\r\n/g, "\n");
  const a = src.indexOf("function askStandaloneChoice");
  const b = src.indexOf("// ---------- 最初のマイクボタンを保存するときの注意書き");
  const fnSrc = src.slice(a, b);
  const mkWin = () => { const w = new JSDOM('<body><div id="overlay" class="overlay show"><button id="saveBtn">保存</button></div></body>', { runScripts: "outside-only" }).window; let saves = 0; w.document.getElementById("saveBtn").addEventListener("click", () => saves++); w.document.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); w.document.getElementById("saveBtn").click(); } }, true); w.eval(fnSrc + "\nwindow.ask = askStandaloneChoice;"); return { w, saves: () => saves }; };
  const key = (w, k) => (w.document.activeElement || w.document.body).dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const consent = (w) => w.ask({ red: true, title: "⚠ マイクのミュートについて", paragraphs: ["本文", { text: "強調", strong: true }], buttons: [{ label: "やめる", value: false }, { label: "確認しました", value: true, danger: true, delayMs: 300 }], defaultIndex: 0, cancelValue: false });
  {
    const { w, saves } = mkWin();
    const p = consent(w);
    const box = w.document.querySelector(".modal");
    ok(/E53935/i.test(box.style.cssText) || /229, ?57, ?53/.test(box.style.cssText), "赤枠で出る");
    const [cancel, okb] = Array.from(w.document.querySelectorAll(".modal button"));
    ok(okb.disabled === true && w.document.activeElement === cancel, "「確認しました」は、最初は押せない。初期位置は「やめる」");
    okb.click(); await sleep(20);
    ok(!!w.document.querySelector(".modal"), "押せない間にクリックしても、先へ進まない");
    ok(saves() === 0, "ここまでで、編集画面の保存は動いていない");
    await sleep(350);
    ok(okb.disabled === false, "約0.3秒（本番は2秒）たつと、押せるようになる");
    okb.click();
    ok((await p) === true && !w.document.querySelector(".modal"), "押すと、「確認しました」で閉じる");
  }
  {
    const { w, saves } = mkWin();
    const p = consent(w);
    key(w, "Enter");
    ok((await p) === false && saves() === 0, "押せない間のEnterは、初期位置の「やめる」になる（確認したことにならない。編集画面の保存も動かない）");
  }
  {
    const { w, saves } = mkWin();
    const p = consent(w);
    await sleep(350);
    key(w, "Enter");
    ok((await p) === false && saves() === 0, "2秒後でも、Enterだけでは「やめる」（確認したことにならない）");
  }
  {
    const { w } = mkWin();
    const p = consent(w);
    await sleep(350);
    w.document.querySelectorAll(".modal button")[1].focus();
    key(w, "Enter");
    ok((await p) === true, "自分で「確認しました」にフォーカスを移してEnterを押したときは、確認したことになる");
  }
  {
    const { w } = mkWin();
    const p = consent(w);
    key(w, "Escape");
    ok((await p) === false, "Escで、「やめる」");
  }
  {
    const { w } = mkWin();
    const p = w.ask({ title: "通知をOFFにしますか？", paragraphs: ["x"], buttons: [{ label: "ONのままにする（おすすめ）", value: false }, { label: "OFFにする", value: true, danger: true }], defaultIndex: 0, cancelValue: false });
    ok(w.document.activeElement.textContent === "ONのままにする（おすすめ）", "通知のOFF確認：初期位置は「ONのままにする」");
    key(w, "Enter");
    ok((await p) === false, "Enterでは、OFFにならない");
    const p2 = w.ask({ title: "t", paragraphs: ["<img src=x onerror=alert(1)>"], buttons: [{ label: "OK", value: 1 }], defaultIndex: 0, cancelValue: 0 });
    ok(!w.document.querySelector(".modal img") && w.document.querySelector(".modal").textContent.includes("<img"), "文面は、文字として表示する（タグとして解釈されない）");
    key(w, "Escape"); await p2;
  }
  console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
  process.exit(fail ? 1 : 0);
})();
