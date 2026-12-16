// マイクの自動解除まわりの「つなぎ」の確認（ソースの文字列で、つながり方を確かめる）：node tools/mic-wiring-selftest.js
const fs = require("fs");
const path = require("path");
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log("  ok  " + name); } else { fail++; console.log("  NG  " + name); } }
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf-8").replace(/\r\n/g, "\n");
const main = read("main.js"), rend = read("renderer.js"), pre = read("preload.js"), rpre = read("mic-records-preload.js"), html = read("mic-records.html");
const idx = (s, needle, from) => s.indexOf(needle, from || 0);

console.log("終了するとき");
{
  const tray = main.slice(idx(main, "function createTray()"), idx(main, "// ---- 多重起動の防止 ----"));
  ok(/label: "終了",\s*click: \(\) => \{ requestQuitFromTray\(\); \}/.test(tray), "トレイの「終了」は、確認と解除を通る");
  const q = main.slice(idx(main, "async function requestQuitFromTray"), idx(main, "function createTray()"));
  ok(/defaultId: 1/.test(q) && /cancelId: 1/.test(q) && /"解除して終了", "やめる"/.test(q), "終了の確認：初期位置は「やめる」（Enterでは解除・終了しない）");
  ok(idx(q, "exitPlan()") > 0 && idx(q, "unmuteBound()") > idx(q, "dialog.showMessageBox") && idx(q, "app.quit()") > idx(q, "unmuteBound()"), "順番：確認 → 解除 → 終了");
  ok(/withTimeout\(micManager\.unmuteBound\(\), 3500/.test(q) && /withTimeout\(micManager\.exitPlan\(\), 3000/.test(q), "解除と確認には時間の上限がある（終了できなくならない）");
  ok(/if \(res\.response !== 0\) \{ quitRequested = false; return; \}/.test(q), "「やめる」なら、終了しない");
  const u = main.slice(idx(main, "async function prepareQuitForUpdate"), idx(main, "async function prepareQuitForUpdate") + 1800);
  ok(/withTimeout\(micManager\.unmuteBound\(\), 3000/.test(u) && idx(u, "unmuteBound") < idx(u, "unregisterAllHotkeys"), "更新の再起動の前に、確認なしで、最大3秒、解除する");
  ok(/process\.platform === "win32" && micNeeded\) \{ \/\/ マイクのボタンも予約も無いときは、マイクに触らない/.test(q), "終了：マイクのボタンも予約も無いときは、マイクに触らない");
  ok(/process\.platform === "win32" && micNeeded\) \{ const r = await withTimeout\(micManager\.unmuteBound\(\), 3000/.test(u), "更新の前：マイクのボタンも予約も無いときは、マイクに触らない");
  ok(/idle: needed && !hasMicTile/.test(main), "予約だけが残っているときは、確認の間隔を長くする");
  ok(/app\.on\("will-quit", \(\) => \{\s*try \{ saveMicStoreNow\(\);/.test(main), "終了のときに、記録を保存する");
  ok(/if \(!gotSingleInstanceLock\) return; \/\/ 2つ目のプロセスは何も作らず終了する/.test(main), "重複して起動したときは、マイクの処理を何もしない");
}

console.log("起動・設定");
{
  ok(/applyMicConfig\(loadTiles\(\), \{ startup: true \}\)/.test(main), "起動したとき、最初の1回だけ「起動直後」の指定をつけて設定する");
  ok(main.split("startup: true").length === 2, "「起動直後」の指定は、起動の1か所だけ");
  ok(/micNotifyOnStart: true/.test(main) && /micNotifyOnConnect: true/.test(main), "通知の初期設定は、両方ON");
  ok(/const FIRST_RUN = !fs\.existsSync\(SETTINGS_PATH\) && !fs\.existsSync\(CONFIG_PATH\)/.test(main) && /launchAtLogin: FIRST_RUN/.test(main), "自動起動は、新しくインストールしたときだけ、初期設定ON");
  ok(/saveSettings\(\{ \.\.\.DEFAULT_SETTINGS, launchAtLogin: true \}\)/.test(main) && /settings = \{ \.\.\.DEFAULT_SETTINGS, launchAtLogin: true \}/.test(rend), "初期化したときは、自動起動もONに戻る（本体・画面の両方）");
  ok(/DEFAULT_SETTINGS = \{[\s\S]*?launchAtLogin: false,/.test(main), "すでに使っている人の既定値は、OFFのまま（勝手にONにならない）");
}

console.log("通知");
{
  const n = main.slice(idx(main, "function notifyMicAutoUnmute"), idx(main, "// タイル設定から、マイクの定期確認が必要か"));
  ok(idx(n, "setToolTip") > 0 && idx(n, "setToolTip") < idx(n, "if (!on) return"), "トレイの説明は、通知がOFFでも、残す");
  ok(idx(n, "displayBalloon") > idx(n, "if (!on) return") && idx(n, 'w.webContents.send("mic:notice"') > idx(n, "if (!on) return"), "Windowsの通知と、画面の中の表示は、OFFなら出さない");
  ok(/info\.reason === "startup" \? s\.micNotifyOnStart !== false : s\.micNotifyOnConnect !== false/.test(n), "起動時とつながったときで、別々のON/OFFを見る");
  ok(/\.slice\(0, 120\)/.test(n), "トレイの説明は、長さを抑える");
  ok(/ほか" \+ \(list\.length - 3\) \+ "台"/.test(main), "4台以上のときは、「ほかN台」に省く");
}

console.log("窓の扱い");
{
  const count = (s) => (s.match(/micRecordsWindow/g) || []).length;
  ok(count(main) >= 14, "「マイクの記録」の窓は、ほかの窓と同じ一覧（最前面・隠す・閉じる・片付け）に入っている");
  for (const needle of ["return [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, tooltipWindow", "const wins = [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow", "for (const w of [timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow])", "const hidden = [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, ...pageWindows", "const hidden = [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, launch0Window"]) {
    ok(main.includes(needle), "窓の一覧に入っている：" + needle.slice(0, 60));
  }
  ok(/if \(remoteActive\) return;\s*if \(micRecordsWindow/.test(main), "スマホ接続中（Launch-0）は、この窓を開かない（ショートカット一覧と同じ）");
}

console.log("予約・記録");
{
  const reset = main.slice(idx(main, 'ipcMain.handle("app:reset"'), idx(main, "// ---- 設定のバックアップ／復元 ----"));
  ok(idx(reset, "micRemovalSpec(loadTiles()") > 0 && idx(reset, "micRemovalSpec(loadTiles()") < idx(reset, "saveTiles([])"), "初期化：ボタンを消す前に、予約の候補を調べる");
  ok(idx(reset, "unmuteForRemoval(resetSpec, false)") > 0 && idx(reset, "unmuteForRemoval(resetSpec, false)") < idx(reset, "saveTiles([])") && idx(reset, "micRecords.reserve(") > idx(reset, "saveTiles([])"), "初期化：解除が先、予約は初期化のあと");
  ok(/st\.ui\.consent = 0/.test(reset) && !/removeRecord|records = \[\]/.test(reset), "初期化：確認済みの記録は消す。予約と記録は消さない");
  ok(/applyMicConfig\(tiles\); \/\/ 消した画面/.test(main), "画面を削除したあとの、マイクの確認の更新（修正）");
  ok(/ipcMain\.handle\("mic:reserve"/.test(main) && /!activeIds\.has\(x\.id\)/.test(main), "予約：いま接続中のマイクは、予約しない");
  ok(/ipcMain\.handle\("micConsent:get"/.test(main) && /ipcMain\.handle\("micConsent:set"/.test(main), "確認済みの記録の読み書きがある（専用ファイル）");
  ok(!/micConsent|consent/.test(read("backup-sanitize.js")) && !/consent/.test(rend.slice(idx(rend, "function persistSettings"), idx(rend, "function persistSettings") + 600)), "確認済みの記録は、バックアップ・設定には入らない");
  ok(/MIC_RECORDS_PATH = path\.join\(app\.getPath\("userData"\), "mic-records\.json"\)/.test(main), "記録は、専用のファイルに保存する");
  ok(/needed = process\.platform === "win32" && \(hasMicTile \|\| reserved > 0\)/.test(main), "予約が残っているあいだは、マイクボタンが無くても、確認を続ける");
}

console.log("窓・橋渡し（preload）");
{
  ok(!/mute|Mute/.test(rpre.replace(/setAlwaysOnTop/g, "")), "「マイクの記録」の窓の橋渡しには、ミュートを変える操作が無い");
  ok(/remove|cancelReserve|extend|setGuideOpen/.test(rpre) && /getData/.test(rpre), "窓でできるのは、一覧の読み取り・消す・予約の取り消し・期間をのばす・説明の開閉");
  ok(/micReserve:/.test(pre) && /micConsentGet:/.test(pre) && /openMicRecords:/.test(pre) && /onMicNotice:/.test(pre), "画面側の橋渡しがそろっている");
  ok(!/innerHTML/.test(html), "「マイクの記録」の画面は、innerHTMLを使わない（マイク名などを、文字として表示する）");
  ok(/prefers-reduced-motion: reduce/.test(html) && /animation: pulse/.test(html), "点滅は、接続中だけ。「アニメーションを減らす」設定のときは止まる");
  ok(/一覧から消す/.test(html) && /予約を取り消す/.test(html) && /＋30日/.test(html), "操作：一覧から消す／予約を取り消す／＋30日");
  ok(/askConfirm\("「" \+ row\.name \+ "」の予約を取り消します/.test(html) && /askConfirm\(msg, "一覧から消す"/.test(html), "予約の取り消しと、一覧から消すには、確認がある");
  ok(/modalOpen/.test(html) && /if \(!modalOpen\) render\(\)/.test(html), "確認を出している間は、表示を作り直さない");
}

console.log("画面側（renderer）");
{
  ok(/<div class="settings-section boxed">\s*<h3>🎤 マイクの記録<\/h3>/.test(rend), "設定：マイクの記録は、枠で囲む");
  ok(/confirmMicNotifyOff\(\)/.test(rend) && /ONのままにする（おすすめ）/.test(rend) && /通知をOFFにしても、解除そのものは行われます/.test(rend), "通知をOFFにするときだけ、確認が出る");
  ok(!/最初のうちは/.test(rend), "通知の確認の文面に、「最初のうちは」は無い");
  const save = rend.slice(idx(rend, "async function saveModalImpl"), idx(rend, "// ---------- ボタン・画面を削除するとき"));
  ok(idx(save, "ensureMicConsent()") > 0 && idx(save, "ensureMicConsent()") < idx(save, "prepareMicBeforeChange(") && idx(save, "prepareMicBeforeChange(") < idx(save, "await persistTiles()") && idx(save, "reserveMicAfterChange") > idx(save, "await persistTiles()"), "保存：注意書き → 解除の確認 → 保存 → 予約（保存のあと）");
  ok(/delayMs: 2000/.test(rend) && /red: true/.test(rend) && /border:3px solid #E53935/.test(rend), "最初の注意書きは、赤枠で、「確認しました」は約2秒後に押せる");
  ok(/e\.stopImmediatePropagation\(\)/.test(rend.slice(idx(rend, "function askStandaloneChoice"), idx(rend, "function askStandaloneChoice") + 4200)), "確認の画面のEnter・Escは、ほかの処理（編集画面の「Enterで保存」など）に届かない");
  const del = rend.slice(idx(rend, 'document.getElementById("confirmDel").addEventListener'), idx(rend, 'document.getElementById("confirmDel").addEventListener') + 1500);
  ok(idx(del, "await persistTiles()") < idx(del, "reserveMicAfterChange"), "ボタン削除：削除が行われたあとで、予約に入れる");
  ok(/if \(window\.api\.onMicNotice\)/.test(rend), "画面が開いているときは、画面の中にも通知を出す");
  ok(/settings = \{ \.\.\.DEFAULT_SETTINGS, \.\.\.data\.settings, launchAtLogin: settings\.launchAtLogin \}/.test(rend), "バックアップの読み込みで、このPCの「自動起動」の設定は変わらない");
  ok(!/micAutoMute|autoMute = |t\.autoMute/.test(rend.replace("delete t.autoMute", "").replace("delete cleaned.autoMute", "")), "「つないだ瞬間に自動でミュート」の画面は、無くなっている");
}

console.log("「マイク（すべて）」の廃止・×の確認・切断中の絵・反応・見た目");
{
  const shortcuts = read("shortcuts.html"), spre = read("shortcuts-preload.js"), l0 = read("launch0.js"), mob = read("mobile.html");
  // 廃止
  ok(/function migrateLegacyAllMic\(\)/.test(main) && idx(main, "migrateLegacyAllMic();") < idx(main, "createWindow();", idx(main, "migrateLegacyAllMic();")) && idx(main, "migrateLegacyAllMic(); //") > idx(main, "Menu.setApplicationMenu(null);"), "起動の最初に、画面がボタンを読み込む前に、保存データを変換する");
  ok(/Object\.keys\(TYPE_META\)\.filter\(\(k\) => k !== "mic"\)/.test(rend) && /k !== "micdev" && k !== "mic"/.test(rend), "ボタンの種類の選択肢と、マルチ操作の動作の選択肢から、「すべて」を外す");
  ok(/ipcMain\.handle\("micLegacyNotice:take"/.test(main) && /micLegacyNoticeTake:/.test(pre) && /document\.visibilityState !== "visible"/.test(rend), "案内は、画面が見えているときだけ、1回取り出して出す");
  ok(/マイクボタン（すべて）は、この版でなくなりました/.test(rend) && /お手数ですが、各ボタンを編集して/.test(rend) && /report\.legacyAllMic/.test(rend), "案内の文面がある。バックアップの読み込み後にも出る");
  // ×
  const close = main.slice(idx(main, 'win.on("close", (event) => {'), idx(main, 'win.on("hide", () => { hideTooltip(true); updateMicPollSpeed(); })'));
  ok(/buttons: \["解除して閉じる", "ミュートのまま閉じる", "やめる"\]/.test(main) && /defaultId: 2/.test(main) && /cancelId: 2/.test(main), "×の確認：3つのボタン、初期位置は「やめる」");
  ok(/micManager\.boundMutedNow\(\)/.test(close) && /closeAskedSignature/.test(close), "×：いまの読み取りで判断し、同じ状態のあいだは、もう聞かない");
  ok(main.split("askMuteBeforeClose(").length === 3, "×の確認は、メインウィンドウの1か所だけ（別画面・ほかの窓の×は、対象にしない）");
  ok(main.includes('message: "Launch-Kのウィンドウを閉じます\\n（Launch-Kはタスクトレイに残ります）。"'), "×の確認：「（Launch-Kはタスクトレイに残ります）」を、改行して、次の行に出す");
  // 切断中の絵
  ok(/function micLastMutedOf\(tile\)/.test(rend) && /if \(st === "none"\) return micLastMutedOf\(tile\)/.test(rend) && /JSON\.stringify\(ms\.lastMuted \|\| \{\}\)/.test(rend), "切断中のボタンは、最後に確認した状態の絵（暗く）で見せる");
  ok(/micSnapshotWithLast\(micManager\.snapshot\(\)\)/.test(main) && /lastMuted: last/.test(main), "画面に渡す状態に、最後に確認したミュートの状態を添える");
  ok(/none_muted/.test(l0) && /v === "none_muted"/.test(mob) && /mv === "none_muted"/.test(mob), "スマホのボタンにも、同じ絵を出す（none_muted）");
  // 反応
  ok(/addEventListener\("devicechange"/.test(rend) && /ipcMain\.on\("mic:deviceChanged"/.test(main) && /micDeviceChanged:/.test(pre), "Windowsの「機器が変わった」知らせを受けて、すぐ読み直す");
  ok(/fast: micWindowsVisible\(\)/.test(main) && /FAST_POLL_MS = 1000/.test(read("mic-manager.js")) && /updateMicPollSpeed/.test(main), "画面が見えているときだけ、確認を約1秒おきにする");
  ok(/api\.onChanged/.test(read("mic-records.html")) && /micRecords:changed/.test(main) && /setInterval\(function \(\) \{ if \(!document\.hidden\) load\(\); \}, 5000\)/.test(read("mic-records.html")), "マイクの記録の窓は、変化の知らせで、すぐ更新する（定期は5秒おき）");
  // 見た目・文面
  ok(/<span>起動時 : ミュート解除時に通知する<\/span>/.test(rend) && /<span>接続されたとき : ミュート解除時に通知する<\/span>/.test(rend), "通知のスイッチの表記");
  ok(/同じ設定になります<br>（ボタン自体はコピーされません）。/.test(rend), "「画面を追加します」の文面：（ボタン自体はコピーされません）を改行");
  ok(/minBtn/.test(shortcuts) && /minimize/.test(spre) && /ipcMain\.on\("shortcuts:minimize"/.test(main), "ショートカットの一覧に、最小化ボタン");
  ok(/minBtn/.test(html) && /minimize/.test(rpre) && /ipcMain\.on\("micRecords:minimize"/.test(main), "マイクの記録に、最小化ボタン");
  ok(/\(!t\.icon\.offValue \|\| \(curOff && curOff\.toggle\)\)/.test(rend) && !/!editingOff \? 1 : 0/.test(rend), "オン/オフ対応のアイコン：オン用で選ぶと、オフ用も合わせる（別の絵を自分で選んでいるときは残す）");
  // 初期化・文面
  ok(/ボタンにひもづくマイクのミュートも解除します。<\/p>/.test(rend) && !/Windows側でミュートしたマイクも含みます/.test(rend), "初期化の確認文：ボタンにひもづくマイクだけが対象");
  ok(!/「すべてのマイクまとめて」のボタンは、除外したマイク以外/.test(rend), "最初の注意書きから、「すべて」の説明が無くなっている");
}

console.log("スマホ（Launch-0）に渡すマイクの状態");
{
  const l0 = read("launch0.js"), mob = read("mobile.html");
  // PCが出す文字（l0MicWire）を、すべて、本体の通す一覧（remote:pushState）が通すこと。足し忘れると、スマホに届かず、表示が変わらない
  const wire = l0.slice(idx(l0, "function l0MicWire(st)"), idx(l0, "function l0MicWire(st)") + 400).split("\n")[0];
  const emitted = Array.from(wire.matchAll(/st === "([a-z_]+)"/g)).map((m) => m[1]);
  const push = main.slice(idx(main, 'ipcMain.on("remote:pushState"'), idx(main, 'ipcMain.on("remote:pushState"') + 1800);
  ok(emitted.length >= 7, "PCが出すマイクの状態の文字が、すべて読み取れる（" + emitted.join(" / ") + "）");
  for (const st of emitted) ok(push.includes('state[k] === "' + st + '"'), "本体がスマホへ通す一覧に、「" + st + "」が入っている");
  const mobHandled = ["none", "none_muted", "unselected"].every((v) => mob.includes('mv === "none"') && mob.includes('"' + v + '"'));
  ok(mobHandled && /v === "muted" \|\| v === "none_muted"/.test(mob), "スマホの画面が、「つながっていない」の状態を、暗く・ミュートの絵で出す");
}

console.log("スマホへ渡す状態の、本体での検査（実際に動かす）");
{
  const a = idx(main, 'ipcMain.on("remote:pushState"');
  const b = idx(main, "// 画像アイコンを、スマホ用に小さなPNGにして返す", a);
  let handler = null;
  const sent = [];
  new Function("ipcMain", "isLaunch0Sender", "remote", main.slice(a, b))({ on: (n, f) => { handler = f; } }, () => true, { pushState: (o) => sent.push(o) });
  const states = { speaker: true, "mic:a1": "muted", "mic:a2": "open", "mic:a3": "none_muted", "mic:a4": "none", "mic:a5": "unselected", "mic:a6": "partial", "mic:a7": "unknown", "mic:a8": "bogus", "mic:bad id": "muted", "snd:s1": false };
  handler({}, states);
  const out = sent[0] || {};
  ok(!!handler && sent.length === 1, "本体の検査が、動く");
  ok(out["mic:a3"] === "none_muted" && out["mic:a1"] === "muted" && out["mic:a2"] === "open" && out["mic:a4"] === "none" && out["mic:a5"] === "unselected" && out["mic:a6"] === "partial" && out["mic:a7"] === "unknown", "決まった文字は、すべて、スマホへ通る（つながっていない・最後はミュート中も）");
  ok(out["mic:a8"] === undefined && out["mic:bad id"] === undefined, "決まっていない文字・不正なキーは、通らない");
  ok(out["snd:s1"] === false && out.speaker === true, "サウンドとスピーカーの状態は、これまでどおり通る");
}

console.log("見た目の修正（赤枠の改行・警告の位置・記録の窓の最小幅）");
{
  const sc = rend.slice(idx(rend, "async function ensureMicConsent"), idx(rend, "async function ensureMicConsent") + 3500);
  ok(/d\.style\.whiteSpace = "pre-line"/.test(rend.slice(idx(rend, "function askStandaloneChoice"), idx(rend, "function askStandaloneChoice") + 3000)), "確認の画面の本文は、改行（・の箇条書き）をそのまま出す");
  const iUninstall = idx(sc, "アンインストールでは、ミュートは解除されません"), iList = idx(sc, "ボタンで選んだマイクのミュートを自動で解除します"), iFirst = idx(sc, "ミュートは Windows 側のマイク");
  ok(iFirst > 0 && iUninstall > iFirst && iUninstall < iList, "最初の注意書き：「アンインストールでは解除されない」の警告が、2番目（箇条書きより前）にある");
  ok(/minWidth: 640/.test(main.slice(idx(main, "function createOrShowMicRecordsWindow"), idx(main, "function createOrShowMicRecordsWindow") + 800)), "「マイクの記録」の窓の最小幅は640px（右の列が見切れない）");
}

console.log("確認画面が、ロック中（常に最前面）の画面の裏に隠れない");
{
  const a = main.slice(idx(main, "async function askMuteBeforeClose"), idx(main, "// トレイの「終了」：ボタンにひもづくマイクがミュート中なら"));
  const b = main.slice(idx(main, "async function requestQuitFromTray"), idx(main, "function createTray()"));
  ok(/runDialogOnTop\(win, \(w\) => \(w \? dialog\.showMessageBox\(w, opts\) : dialog\.showMessageBox\(opts\)\)\)/.test(a) && !/await dialog\.showMessageBox\(/.test(a), "×の確認は、runDialogOnTop（親の画面を最前面の層へ引き上げる）を通して出す");
  ok(/runDialogOnTop\(parent, \(w\) => \(w \? dialog\.showMessageBox\(w, opts\) : dialog\.showMessageBox\(opts\)\)\)/.test(b) && !/await dialog\.showMessageBox\(/.test(b), "トレイの「終了」の確認も、runDialogOnTop を通して出す");
  // 新しく足したダイアログが、runDialogOnTop を通さずに出されていないか（Launch-0の1件は、画面を親にしている既存のもの）
  const direct = (main.match(/await dialog\.showMessageBox\(/g) || []).length;
  ok(direct === 0, "確認画面（awaitで待つ showMessageBox）が、runDialogOnTop を通さずに出されている箇所は無い（" + direct + "件）");
}

console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
process.exit(fail ? 1 : 0);
