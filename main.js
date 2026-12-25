const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, globalShortcut, clipboard, nativeImage, screen, desktopCapturer, powerMonitor } = require("electron");
const path = require("path");
const fs = require("fs");
const { exec, execFile, spawn } = require("child_process");
const native = require("./native"); // koffiによるuser32.dll直接呼び出し（利用不可ならnative.availableがfalseになる）
const nativeSnap = require("./native-snap"); // 画面分割（スナップ）専用のkoffi実装。失敗時はPowerShell方式にフォールバック
const { createMicManager, defaultSpawn } = require("./mic-manager"); // マイクを「すべて列挙して1台ずつ」操作する（COMは専用スレッドで実行。固まっても本体は止まらない）
const micCore = require("./mic-core");
const micRecords = require("./mic-records"); // 「マイクの記録」と「ミュート解除の予約」の保存内容のルール
const nativeAudio = require("./native-audio"); // マイク／スピーカーのミュート専用のkoffi実装（同じkoffi）。失敗時はPowerShell方式にフォールバック
const updater = require("./updater"); // 自動アップデート（GitHub Releases）。開発中や読み込み失敗時は何もしない
const { createRemote, makePassRecord, resetPassState, PASS_RE } = require("./remote"); // Launch-0（スマホ操作）の通信。ボタンIDだけを受け取る
const tailscale = require("./tailscale"); // Tailscale（VPN）との連携。接続相手が同じアカウントの端末かの確認など

// ---- Launch-0（スマホ操作）の状態 ----
let launch0Window = null;   // Launch-0のウィンドウ（接続中、PCで開いているのはこれだけ）
let launch0Locked = false;  // Launch-0のロック（常に最前面）
let launch0Closing = false;
let remoteActive = false;   // Launch-0を開いている間 true（この間はショートカットキーの登録・他画面を開く操作を止める）
let remote = null;
let tsClient = null;
let launch0PendingClose = null; // 実行中の操作があるため、終わるまで待っている閉じる処理の理由
let launch0BusyTimer = null;
let launch0ExecDepth = 0;       // スマホから実行中の「ウィンドウ操作を含む処理」の数
let launch0ExecRestore = null;

const ICON_SCRIPT_PATH = path.join(__dirname, "scripts", "get-icon.ps1");

// ---- マイクの記録・ミュート解除の予約（専用のファイル。バックアップには含めない）----
// 記録：つながったことのあるマイクの、名前・最後のミュート状態・最後に接続を確認した日時（180日、最大50台）。
// 予約：つながっていないマイクのボタンを消したときなどに付ける印。次につながったとき、ミュートが残っていれば解除する。
const MIC_RECORDS_PATH = path.join(app.getPath("userData"), "mic-records.json");
let micStore = null;
let micStoreTimer = null;
let micStoreLastSave = 0;
function loadMicStore() {
  if (micStore) return micStore;
  try { micStore = micRecords.sanitizeStore(JSON.parse(fs.readFileSync(MIC_RECORDS_PATH, "utf-8"))); } catch (e) { micStore = micRecords.emptyStore(); }
  try { micRecords.expire(micStore, Date.now()); } catch (e) { /* 無視 */ }
  return micStore;
}
function saveMicStoreNow() {
  if (micStoreTimer) { clearTimeout(micStoreTimer); micStoreTimer = null; }
  if (!micStore) return;
  try {
    const tmp = MIC_RECORDS_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(micStore), "utf-8");
    fs.renameSync(tmp, MIC_RECORDS_PATH);
    micStoreLastSave = Date.now();
  } catch (e) { /* 保存できなくても、動作は続ける */ }
}
function scheduleMicStoreSave() {
  if (micStoreTimer) return;
  micStoreTimer = setTimeout(saveMicStoreNow, 1000);
}
// 管理役（mic-manager）に渡す、記録・予約の入れ物
const micRecordsAdapter = {
  observe(devices, nowMs) {
    const st = loadMicStore();
    const r = micRecords.observe(st, devices, nowMs, micCore.isActive);
    micRecords.expire(st, nowMs);
    if (r.changed) scheduleMicStoreSave();
    else if (r.touched && nowMs - micStoreLastSave >= micRecords.SAVE_INTERVAL_MS) scheduleMicStoreSave(); // 日時だけが変わったときは、間をあけて保存する
  },
  reservedIds() { return micRecords.reservedList(loadMicStore()).map((r) => r.id); },
  clearReserved(ids) {
    const st = loadMicStore();
    let changed = false;
    for (const id of Array.isArray(ids) ? ids : []) { if (micRecords.clearReservation(st, id)) changed = true; }
    if (changed) { scheduleMicStoreSave(); setTimeout(() => applyMicConfig(loadTiles()), 800); } // 予約が無くなると、マイクの確認が要らなくなることがある
  },
  list() { return loadMicStore().records.map((r) => ({ id: r.id, name: r.name })); },
};

// ---- マイク（録音デバイス）の管理役 ----
// 配布版では、ワーカーのファイルは app.asar の外（app.asar.unpacked）に出してある（package.json の asarUnpack）。
const MIC_WORKER_PATH = path.join(__dirname, "mic-worker.js").replace("app.asar" + path.sep, "app.asar.unpacked" + path.sep);
const micManager = createMicManager({
  spawn: defaultSpawn(MIC_WORKER_PATH),
  records: micRecordsAdapter,
  // 状態が変わったら、すべてのウィンドウに知らせる（画面はこれを受けて、その場で表示を更新する）
  onChange: () => { for (const w of allAppWindows()) { try { w.webContents.send("mic:changed"); } catch (e) { /* 無視 */ } } try { if (micRecordsWindow && !micRecordsWindow.isDestroyed()) micRecordsWindow.webContents.send("micRecords:changed"); } catch (e) { /* 無視 */ } },
  // 起動したとき・つながったときに、ミュートを自動で解除したら知らせる
  onAutoUnmute: (info) => notifyMicAutoUnmute(info),
});
// マイク名を並べる（3台まで。それ以上は「ほかN台」）
function micNamesText(names) {
  const list = (Array.isArray(names) ? names : []).filter(Boolean);
  if (list.length <= 3) return list.join("、");
  return list.slice(0, 3).join("、") + " ほか" + (list.length - 3) + "台";
}
// 自動でミュートを解除したことを知らせる：①Windowsの通知　②開いている画面の中　③トレイアイコンの説明（次の出来事まで残る）。
// 通知のON/OFF（起動時・つながったとき）は、①と②だけに効く。③は、OFFでも残す。解除そのものは、OFFでも行う。
function notifyMicAutoUnmute(info) {
  try {
    const names = (info && Array.isArray(info.devices) ? info.devices : []).map((d) => d && d.name).filter(Boolean);
    if (!names.length) return;
    const text = "Launch-Kに紐づけているマイク（" + micNamesText(names) + "）のミュートを解除しました";
    try {
      const t = new Date();
      const hhmm = String(t.getHours()).padStart(2, "0") + ":" + String(t.getMinutes()).padStart(2, "0");
      if (tray && !tray.isDestroyed()) tray.setToolTip(("Launch-K\n" + hhmm + " " + micNamesText(names) + "のミュートを解除しました").slice(0, 120));
    } catch (e) { /* 無視 */ }
    const s = loadSettings();
    const on = info.reason === "startup" ? s.micNotifyOnStart !== false : s.micNotifyOnConnect !== false;
    if (!on) return;
    try { if (tray && !tray.isDestroyed()) tray.displayBalloon({ title: "Launch-K", content: text.slice(0, 240) }); } catch (e) { /* 無視 */ } // Windowsの通知は、長すぎると切れるため
    for (const w of allAppWindows()) { try { if (w.isVisible()) w.webContents.send("mic:notice", text); } catch (e) { /* 無視 */ } }
  } catch (e) { /* 通知の失敗で、他の機能を止めない */ }
}
// タイル設定から、マイクの定期確認が必要か・ボタンにひもづくマイクを決めて、管理役に伝える
// （マイクのボタンがあるとき、または、解除の予約が残っているとき、定期確認を動かす）
// 画面（メイン・別画面・マイクの記録など）が見えているか。見えているときだけ、マイクの確認を約1秒おきにする
function micWindowsVisible() {
  try { return allAppWindows().some((w) => w && !w.isDestroyed() && w.isVisible() && !w.isMinimized()); } catch (e) { return false; }
}
let micSpeedTimer = null;
function updateMicPollSpeed() {
  if (micSpeedTimer) return;
  micSpeedTimer = setTimeout(() => { micSpeedTimer = null; try { applyMicConfig(loadTiles()); } catch (e) { /* 無視 */ } }, 300);
}
let micNeeded = false; // マイクの確認が動いているか（マイクのボタンか、解除の予約があるとき）。動いていないときは、終了・更新でマイクに触らない
function applyMicConfig(tiles, flags) {
  try {
    const list = Array.isArray(tiles) ? tiles : [];
    const spec = micCore.micSpecOf(list);
    const hasMicTile = list.some((t) => t && (t.type === "mic" || t.type === "micdev")) || spec.allGroups.length > 0;
    let reserved = 0;
    try { reserved = micRecords.reservedList(loadMicStore()).length; } catch (e) { reserved = 0; }
    const needed = process.platform === "win32" && (hasMicTile || reserved > 0);
    micNeeded = needed;
    micManager.configure({ needed, boundIds: spec.ids, boundGroups: spec.allGroups, startup: !!(flags && flags.startup), idle: needed && !hasMicTile, fast: micWindowsVisible() });
  } catch (e) { /* マイク設定の失敗で、他の機能を止めない */ }
}
// 「マイク（すべてまとめて）」ボタンは廃止した。保存してあるものを、「マイク（1台ずつ）」のマイク未選択（グレー表示）に変える。
// 名前・アイコン・ショートカットキー・場所は残す。変えたことの案内は、画面が見えたときに、1回だけ出す。
function migrateLegacyAllMic() {
  try {
    const conv = micCore.convertLegacyAllMic(loadTiles());
    if (!conv.changed) return;
    saveTiles(conv.tiles);
    noteLegacyAllMic({ tiles: conv.convertedTiles, subs: conv.removedSubs, multi: conv.multiNames });
  } catch (e) { /* 変換できなくても、起動は続ける（保存のときにも、もう一度変える） */ }
}
function noteLegacyAllMic(info) {
  try {
    if (!info || (!info.tiles && !info.subs)) return;
    const st = loadMicStore();
    const prev = st.ui.legacyAllNotice || { tiles: 0, subs: 0, multi: [] };
    st.ui.legacyAllNotice = { tiles: prev.tiles + (info.tiles || 0), subs: prev.subs + (info.subs || 0), multi: prev.multi.concat(info.multi || []).slice(0, 8) };
    saveMicStoreNow();
  } catch (e) { /* 無視 */ }
}
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    Promise.resolve(promise).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}

// ---- 起動する相手に「前面に出てよい」許可を渡す ----
// ボタンでアプリ・ファイル・リンク・メモを開くとき、起動を頼む直前に呼ぶ。許可がないと、すでに動いている相手
// （Edge・エクスプローラー・メモなど）が、後ろに出たりタスクバーが点滅するだけになることがある。
// 許可は次のユーザー入力まで有効。使えない環境・失敗しても、起動そのものには影響させない。
function allowForegroundForLaunch() {
  try {
    if (process.platform === "win32" && native.available && typeof native.allowSetForegroundAny === "function") native.allowSetForegroundAny();
  } catch (e) { /* 失敗しても、起動は続ける */ }
}

const CONFIG_PATH = path.join(app.getPath("userData"), "tiles.json");
const SETTINGS_PATH = path.join(app.getPath("userData"), "settings.json");
const ICON_PATH = path.join(__dirname, "assets", "icon.png");
const TRAY_ICON_PATH = path.join(__dirname, "assets", "tray-icon.png");

const DEFAULT_SETTINGS = {
  accent: "#FFB238",
  buttonShape: "square",
  iconScale: 100,
  gridColumns: "auto",
  alwaysOnTop: false,
  pageLocks: [], // 画面（ページ）ごとの「常に最前面」。画面番号順のtrue/false
  launchAtLogin: false,
  showShadows: true,
  micNotifyOnStart: true,    // 起動時にマイクのミュートを自動で解除したときの通知（Windowsの通知・画面の中）
  micNotifyOnConnect: true,  // マイクがつながったときに、ミュートを自動で解除したときの通知
};
// 新しくインストールしたか（設定もボタンの保存も、まだ無い）。このときだけ、「Windows起動時に自動起動」を初期でONにする。
// すでに使っている人の設定は、変えない。
const FIRST_RUN = !fs.existsSync(SETTINGS_PATH) && !fs.existsSync(CONFIG_PATH);

let mainWindow = null;
// ページ2以降を「別画面」として開いたときのウィンドウを保持するマップ（key: pageIndex）。
// 同じページを二重に開かないよう、既にあれば新規作成せず表示・フォーカスするだけにする。
const pageWindows = new Map();
let tray = null;
let suspendAlwaysOnTopReassert = false;
app.isQuitting = false;

// ---- スナップ／ズームの操作対象を「直前に使っていた他アプリのウィンドウ」に固定するための追跡 ----
// keybd_event によるキー送信はOS上で今フォーカスされているウィンドウに届く。
// ボタンをクリックした時点ではLaunch-K自身がフォーカスされてしまっているため、
// 何も対策しないとズーム・スナップの操作がLaunch-K自身に効いてしまい、
// 「アプリ画面に対してズームイン・スナップが効いてしまう／肝心の操作対象に効かない」
// という不具合になる。そこで、Launch-Kからフォーカスが外れた直後（＝他のアプリが
// 前面に来た直後）のウィンドウハンドルを記録しておき、ズーム・スナップ実行の直前に
// そのウィンドウを一旦前面に戻してからキーを送ることで、常に「Launch-Kを開く前に
// 使っていたウィンドウ」に対して操作できるようにする。
let lastExternalHwnd = null;
// 自アプリ自身のウィンドウ（メイン・タイマー・使い方）を、誤って「操作対象の
// 他アプリ」として記録してしまわないようにするための判定。
// （例：メインウィンドウからタイマーや使い方のウィンドウを開くと、メインの
// blurイベントが発生し、その時点の最前面ウィンドウ＝自分自身の別ウィンドウを
// 誤記録してしまい、スナップ操作が正しい対象に効かなくなる不具合があった）
function getNativeHwnd(win) {
  if (!win || win.isDestroyed()) return null;
  try {
    const buf = win.getNativeWindowHandle();
    if (buf.length >= 8) return Number(buf.readBigUInt64LE(0));
    if (buf.length >= 4) return buf.readUInt32LE(0);
    return null;
  } catch {
    return null;
  }
}
// 現在生きている自アプリの全ウィンドウ（メイン＋ページ別画面）。破棄済みは除く。
function allAppWindows() {
  const list = [];
  if (mainWindow && !mainWindow.isDestroyed()) list.push(mainWindow);
  for (const w of pageWindows.values()) if (w && !w.isDestroyed()) list.push(w);
  return list;
}
// 自アプリの全ウィンドウのネイティブハンドル（Launch-0を含む）。分割・フォーカスの対象から除外するために使う。
function ownNativeHandles() {
  return [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, tooltipWindow, launch0Window, ...pageWindows.values()]
    .map(getNativeHwnd)
    .filter((h) => h !== null);
}
function isOwnWindowHwnd(hwnd) {
  return [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, tooltipWindow, launch0Window, ...pageWindows.values()]
    .map(getNativeHwnd)
    .some((h) => h !== null && h === hwnd);
}
// 「常に最前面（ロック）」を、メインウィンドウ・ページ別画面のすべてに一括で適用する。
// 色選択ポップアップなどのOS標準ダイアログが開いている間（suspendAlwaysOnTopReassert）は、
// ここで上書きしてしまうとポップアップが裏に隠れてしまうためスキップする。
// 画面（ページ）ごとに独立したロック状態。pageLocks が空の古い設定では、従来の alwaysOnTop を全画面共通で使う。
function isPageLocked(s, pageIndex) {
  if (s && Array.isArray(s.pageLocks) && s.pageLocks.length > 0) return !!s.pageLocks[pageIndex];
  return !!(s && s.alwaysOnTop);
}
function pageIndexOfWindow(win) {
  if (win === mainWindow) return 0;
  for (const [idx, w] of pageWindows.entries()) if (w === win) return idx;
  return 0;
}
// blurのたびに設定ファイルを同期読み込みしないよう、ロック判定用の設定はメモリに持つ（saveSettingsで更新）。
let lockSettingsCache = null;
function getLockSettings() {
  if (!lockSettingsCache) lockSettingsCache = loadSettings();
  return lockSettingsCache;
}
function applyLockToWindow(w, locked, forceRaise) {
  if (!w || w.isDestroyed()) return;
  if (!locked) {
    if (w.isAlwaysOnTop()) w.setAlwaysOnTop(false);
    w.setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: true });
    return;
  }
  if (forceRaise && w.isAlwaysOnTop()) {
    // 既にオンでも、他アプリの最前面ウィンドウに抜かれていることがある。
    // 同じ設定を入れ直しても順位は上がらないため、最前面の層の一番上へ出し直す（フォーカスは奪わない）。
    if (w.isVisible() && !w.isMinimized()) {
      const hwnd = native.available ? getNativeHwnd(w) : null;
      // koffiで直接 SetWindowPos(HWND_TOPMOST) を呼ぶ。使えない環境では Electron の moveTop で代用する。
      if (!(hwnd && native.setTopmostNoActivate(hwnd))) w.moveTop();
    }
  } else {
    w.setAlwaysOnTop(true, "screen-saver");
  }
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
}
// ツールチップは、ロック中のアプリ画面より手前（一番上）に保つ
function raiseTooltipAboveApp() {
  if (tooltipWindow && !tooltipWindow.isDestroyed() && tooltipWindow.isVisible()) tooltipWindow.moveTop();
}
// ファイル・フォルダ選択やバックアップのダイアログを開いている数。開いている間はロックの出し直しを止める
// （ダイアログがロック中の画面の裏に回らないようにするため）。
let dialogOpenCount = 0;
// 押した画面を親にして、開いている間だけその画面を最前面の層へ引き上げてダイアログを出す。
// 閉じたら、元のロックの状態に戻す。fn には親ウィンドウ（無ければ undefined）が渡される。
async function runDialogOnTop(win, fn) {
  const usable = !!(win && !win.isDestroyed());
  const wasAlwaysOnTop = usable ? win.isAlwaysOnTop() : false;
  dialogOpenCount++;
  if (usable) win.setAlwaysOnTop(true, "screen-saver");
  try {
    return await fn(usable ? win : undefined);
  } finally {
    dialogOpenCount--;
    if (usable && !win.isDestroyed()) win.setAlwaysOnTop(wasAlwaysOnTop, "screen-saver");
  }
}
function reassertAlwaysOnTopForAll(forceRaise) {
  if (suspendAlwaysOnTopReassert || dialogOpenCount > 0) return;
  const s = getLockSettings();
  for (const w of allAppWindows()) applyLockToWindow(w, isPageLocked(s, pageIndexOfWindow(w)), !!forceRaise);
  if (forceRaise) raiseTooltipAboveApp();
}
// 他アプリが少し遅れて最前面になることがあるため、フォーカスが外れた直後だけ、
// 間をあけて数回（約0.3秒・1秒・3秒後）出し直す。それ以降は何もしない（常時タイマーは使わない）。
let lockBurstTimers = [];
function scheduleLockReassertBurst() {
  lockBurstTimers.forEach(clearTimeout);
  lockBurstTimers = [300, 1000, 3000].map((ms) => setTimeout(() => {
    try { reassertAlwaysOnTopForAll(true); } catch (e) { /* 失敗しても本体の動作は止めない */ }
  }, ms));
}
// 上記ポップアップ用の一時停止フラグは、どのウィンドウでポップアップを開いても
// 正しく解除できるよう、フォーカスが戻ってきたウィンドウに関わらず共通で扱う。
function handleAnyWindowFocus() {
  if (suspendAlwaysOnTopReassert) {
    suspendAlwaysOnTopReassert = false;
    reassertAlwaysOnTopForAll();
  }
}
function rememberForegroundWindowAsExternal() {
  if (process.platform !== "win32") return;
  // 自分自身のポップアップ（色選択ダイアログ等）を記録してしまわないよう、
  // それらが開いている間（suspendAlwaysOnTopReassert中）は更新をスキップする。
  if (suspendAlwaysOnTopReassert) return;
  // これはウィンドウのblurのたびに呼ばれる頻度の高い処理なので、
  // koffiが使えるならPowerShellを起動せずその場で直接取得する。
  if (native.available) {
    const val = native.getForegroundWindowHandle();
    if (!val) return;
    if (isOwnWindowHwnd(val)) return; // 自アプリ自身のウィンドウは対象外
    lastExternalHwnd = val;
    return;
  }
  // koffiが使えない環境向けの従来方式（フォールバック）
  const script =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class FgHelper { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'; " +
    "[FgHelper]::GetForegroundWindow().ToInt64()";
  exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${script.replace(/"/g, '\\"')}"`, (error, stdout) => {
    if (error) return;
    const val = parseInt(String(stdout).trim(), 10);
    if (!Number.isFinite(val) || val === 0) return;
    if (isOwnWindowHwnd(val)) return; // 自アプリ自身のウィンドウは対象外
    lastExternalHwnd = val;
  });
}
// 今この瞬間の最前面ウィンドウを取得する（restoreExternalFocusの事前チェック用）。
function getCurrentForegroundHwnd() {
  if (process.platform !== "win32") return Promise.resolve(null);
  if (native.available) {
    const val = native.getForegroundWindowHandle();
    return Promise.resolve(val || null);
  }
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class FgHelper2 { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'; ";
  const callScript = "[FgHelper2]::GetForegroundWindow().ToInt64()";
  return runPsSmart("FgHelper2", defScript, callScript).then(({ error, stdout }) => {
    if (error) return null;
    const val = parseInt(String(stdout).trim(), 10);
    return Number.isFinite(val) ? val : null;
  });
}
// ズーム・スナップの直前に、記録しておいたウィンドウを前面に戻す。
// 対象が見つからない・既に閉じられている等で失敗しても、その場合は
// 何もせず（＝現状のフォーカス先に対して）そのままキー送信を続行する。
//
// ボタンをクリックして実行した場合はLaunch-K自身が前面にいるため、記録しておいた
// 「直前の他アプリ」に一旦戻す必要がある。一方、グローバルショートカット経由で
// 実行した場合はLaunch-Kにフォーカスが移っておらず、今前面にあるウィンドウが
// すでに正しい（記録しておいた値より新しい）操作対象になっている。そこで、まず
// 「今すでに自アプリ以外が前面にあるか」を確認し、そうであれば記録値より
// そちらを優先して何もせず終える（記録が古いまま別のウィンドウを前面に
// 呼び戻してしまう＝「開く順が早かった方に効いてしまう」不具合を防ぐ）。
async function restoreExternalFocus() {
  if (process.platform !== "win32") return;
  const cur = await getCurrentForegroundHwnd();
  if (cur !== null && !isOwnWindowHwnd(cur)) return; // 今すでに他アプリが前面＝それが正解
  if (!lastExternalHwnd || isOwnWindowHwnd(lastExternalHwnd)) return;
  if (native.available) {
    if (native.isWindowHandle(lastExternalHwnd)) {
      native.setForegroundWindowHandle(lastExternalHwnd);
      // PowerShell版と同じく、OS側の切り替えが反映されるまで一瞬待つ
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return;
  }
  // koffiが使えない環境向けの従来方式（フォールバック）
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class RestoreHelper { [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); " +
    "[DllImport(\"user32.dll\")] public static extern bool IsWindow(IntPtr hWnd); }'; ";
  const callScript = `$h = [IntPtr]${lastExternalHwnd}; if ([RestoreHelper]::IsWindow($h)) { [RestoreHelper]::SetForegroundWindow($h) | Out-Null; Start-Sleep -Milliseconds 60 }`;
  await runPsSmart("RestoreHelper", defScript, callScript);
}

// ============================================================
// マルチ操作専用：常駐PowerShellセッション（安全設計）
// ------------------------------------------------------------
// 目的：マルチ操作の実行中だけPowerShellプロセスを1本使い回すことで、
//      アクションごとのプロセス起動コスト（Add-Typeのコンパイルを含む）を減らす。
//
// 安全設計の方針（最優先）：
//  1. セッションは「速くするための追加ルート」に過ぎない。セッションが
//     まったく機能しなくても、全操作が今まで通りの「都度exec起動」方式で
//     完全に動作することを大前提にする（=フォールバックが常に効く）。
//  2. セッション側で異常（応答なし・プロセス異常終了・書き込み失敗）が
//     起きたら、その場で即座にセッションを破棄し、それ以降のアクションは
//     自動的に元の方式に戻す。ユーザー操作を失敗させたり、無応答のまま
//     待たせたりしない。
//  3. 1コマンドごとにタイムアウトを設け、ハングしたセッションを検知する。
//  4. Add-Typeの二重定義エラー（同じセッション内で同じC#クラスを2回定義
//     しようとすると失敗する）を避けるため、型ごとに「このセッションで
//     すでに読み込み済みか」をJS側で管理し、初回だけ定義スクリプトを送る。
//     各アクションのC#クラス定義そのものは一切変更していない。
// ============================================================
let multiPsProcess = null;
let multiPsBuf = "";
let multiPsQueue = []; // { script, resolve, reject, sent, timer }
let multiPsLoadedTypes = new Set();
// セッション内で「型定義（Add-Type）を先に読み込み中」のものを型名で管理する。
// 読み込み中に同じ定義をもう一度送ると二重定義エラーになるため、後続の処理はこれの完了を待つ。
let multiPsPendingDefs = new Map();
const MULTI_PS_TIMEOUT_MS = 8000; // 1コマンドあたりの応答待ちタイムアウト（標準）
// 画面分割で「新しく開いたウィンドウ」を待つとき、SnapWin.Run（C#側）は最大この時間待つ。
// ※ SNAP_WINDOW_CS 内の `int limit = waitNew ? 12000 : 0;` と同じ値にしておくこと。
// 以前は7秒だったが、LINE・OBS・編集ソフトなど起動が重いアプリで取りこぼす例があったため延長した。
const SNAP_WAIT_LIMIT_MS = 12000;
// 待機（最大7秒）に加えて、初回のAdd-Type（C#コンパイル）や処理時間の余裕を見込んだタイムアウト。
// 標準の8秒のままだと余裕が1秒しかなく、待機が長引いたとき成功しかけた処理まで
// ハング扱いでセッションごと破棄され、従来方式で二重にやり直してしまうため、別に長めに取る。
// （フォールバック側のexecFileのタイムアウト15秒とも揃えている）
const SNAP_PS_TIMEOUT_MS = SNAP_WAIT_LIMIT_MS + 8000;
const MULTI_PS_MARK = "__LKPS_DONE__";
// このセッションが最後に使われた時刻。呼び出し側（マルチ操作・明るさの長押し）が
// 何らかの理由（ウィンドウを閉じた、レンダラーがクラッシュした等）でendMultiSessionを
// 呼び忘れても、PowerShellプロセスが起動しっぱなしで残り続けないようにするための
// 安全網（アイドルタイムアウト）に使う。
let multiPsLastActivity = 0;
let multiPsIdleCheckTimer = null;
const MULTI_PS_IDLE_KILL_MS = 60000; // これだけ何も実行されなければ、後始末漏れとみなして自動終了する

function killMultiPsSession(reason) {
  const proc = multiPsProcess;
  multiPsProcess = null;
  multiPsLoadedTypes = new Set();
  multiPsPendingDefs = new Map();
  multiPsBuf = "";
  if (multiPsIdleCheckTimer) {
    clearInterval(multiPsIdleCheckTimer);
    multiPsIdleCheckTimer = null;
  }
  const waiting = multiPsQueue.splice(0);
  for (const req of waiting) {
    if (req.timer) clearTimeout(req.timer);
    // 拒否＝呼び出し側(runPsSmart等)が必ずexec方式へフォールバックする
    req.reject(new Error(reason || "session-closed"));
  }
  if (proc) {
    try { proc.stdout.removeAllListeners(); } catch {}
    try { proc.stdin.end(); } catch {}
    try { proc.kill(); } catch {}
  }
}

function startMultiPsSession() {
  if (process.platform !== "win32") return;
  if (multiPsProcess) return; // 二重起動防止
  let proc;
  try {
    proc = spawn("powershell.exe", ["-NoProfile", "-NoLogo", "-NoExit", "-Command", "-"], {
      windowsHide: true,
    });
  } catch (e) {
    multiPsProcess = null;
    return;
  }
  multiPsProcess = proc;
  multiPsBuf = "";
  multiPsLoadedTypes = new Set();
  multiPsLastActivity = Date.now();
  // 呼び出し側（マルチ操作・明るさの長押し）がendMultiSessionを呼び忘れて
  // セッションが残り続けた場合に備えて、一定時間何も実行されなければ自動的に終了する。
  if (!multiPsIdleCheckTimer) {
    multiPsIdleCheckTimer = setInterval(() => {
      if (multiPsProcess && multiPsQueue.length === 0 && Date.now() - multiPsLastActivity > MULTI_PS_IDLE_KILL_MS) {
        killMultiPsSession("idle-timeout");
      }
    }, 15000);
  }

  proc.stdout.on("data", (chunk) => {
    multiPsBuf += chunk.toString();
    let idx;
    while ((idx = multiPsBuf.indexOf(MULTI_PS_MARK)) !== -1) {
      const out = multiPsBuf.slice(0, idx);
      multiPsBuf = multiPsBuf.slice(idx + MULTI_PS_MARK.length);
      const req = multiPsQueue.shift();
      if (req) {
        if (req.timer) clearTimeout(req.timer);
        req.resolve(out);
      }
      sendNextMultiPsCommand();
    }
  });
  proc.stderr.on("data", () => {}); // エラー出力は無視（失敗判定はタイムアウト/exitで行う）
  // プロセスが予期せず終了・エラーになったら、即座にセッションを破棄して
  // 以降はフォールバック（都度exec）方式に自動的に戻す。
  proc.on("error", () => killMultiPsSession("process-error"));
  proc.on("exit", () => {
    if (multiPsProcess === proc) killMultiPsSession("process-exit");
  });
}

function endMultiPsSession() {
  killMultiPsSession("session-end");
}

function sendNextMultiPsCommand() {
  if (!multiPsProcess) return;
  const req = multiPsQueue[0];
  if (!req || req.sent) return;
  req.sent = true;
  req.timer = setTimeout(() => {
    // 応答が返らない＝ハング。セッションごと破棄し、以降はフォールバックへ委ねる。
    killMultiPsSession("timeout");
  }, req.timeoutMs || MULTI_PS_TIMEOUT_MS);
  try {
    multiPsProcess.stdin.write(req.script + `\r\nWrite-Output '${MULTI_PS_MARK}'\r\n`);
  } catch (e) {
    killMultiPsSession("write-error");
  }
}

function runInMultiPsSession(script, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!multiPsProcess) return reject(new Error("no-session"));
    multiPsLastActivity = Date.now(); // アイドルタイムアウトの起点を、実際に使われるたびに更新する
    multiPsQueue.push({ script, resolve, reject, sent: false, timer: null, timeoutMs });
    if (multiPsQueue.length === 1) sendNextMultiPsCommand();
  });
}

// 各アクションから呼ばれる共通の実行関数。
//  typeName   : このスクリプトが定義するC#クラス名（同一クラスの二重定義を避けるためのキー）
//  defScript  : "Add-Type ...;" の部分（クラス定義そのもの。中身は変更しない）
//  callScript : 定義済みのクラスを使って実際に処理を行う部分
// 戻り値は元のexec()のコールバック引数と同じ形（{error, stdout, stderr}）にして、
// 呼び出し側の後処理コードを変更しなくて済むようにしている。
function runPsSmart(typeName, defScript, callScript) {
  return new Promise((resolve) => {
    if (multiPsProcess) {
      const needsDef = !!typeName && !multiPsLoadedTypes.has(typeName);
      const body = (needsDef ? defScript : "") + callScript;
      runInMultiPsSession(body)
        .then((stdout) => {
          if (needsDef && typeName) multiPsLoadedTypes.add(typeName);
          resolve({ error: null, stdout, stderr: "" });
        })
        .catch(() => {
          // セッション経由で失敗 → このアクションだけは確実に成功させるため、
          // 従来のexec方式にフォールバックする（セッションはすでに破棄済み）。
          runPsExecFallback(defScript + callScript, resolve);
        });
      return;
    }
    runPsExecFallback(defScript + callScript, resolve);
  });
}

// 従来通りの「都度exec起動」方式。既存コードの挙動と完全に同一。
function runPsExecFallback(fullScript, resolve) {
  exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${fullScript.replace(/"/g, '\\"')}"`, (error, stdout, stderr) => {
    resolve({ error, stdout, stderr });
  });
}

ipcMain.handle("multi:sessionStart", (event, opts) => {
  startMultiPsSession();
  // このマルチ操作に画面分割が含まれるときは、PowerShellの起動やアプリの起動を待っている間に
  // 画面分割用のC#のコンパイルを先に済ませておく（最初の画面分割の待ちを短くするため）。
  if (opts && opts.preloadSnap) prewarmSnapType();
  return null;
});
ipcMain.handle("multi:sessionEnd", () => {
  endMultiPsSession();
  return null;
});

function loadTiles() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
  } catch (e) {
    return [];
  }
}
function saveTiles(tiles) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(tiles, null, 2), "utf-8");
}
function loadSettings() {
  try {
    const merged = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf-8")) };
    merged.buttonShape = "square"; // ボタンの形は四角のみに固定（過去の「丸」設定を上書き）
    return merged;
  } catch (e) {
    return { ...DEFAULT_SETTINGS, launchAtLogin: FIRST_RUN };
  }
}
function saveSettings(settings) {
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2), "utf-8");
  lockSettingsCache = settings;
}
function applySettings(settings) {
  // ネイティブの色選択ポップアップ表示中などで一時停止している間は、ここで
  // 上書きして再度最前面に戻してしまうとポップアップが裏に隠れてしまうため、
  // suspendAlwaysOnTopReassert中はここでの再適用をスキップする（関数内でチェック）。
  reassertAlwaysOnTopForAll();
  if (!app.isPackaged) return; // 開発時(npm start)は自動起動設定を変更しない
  try {
    app.setLoginItemSettings({ openAtLogin: !!settings.launchAtLogin });
  } catch (e) {}
}

// 起動時のウィンドウの大きさ（内容領域）。PC画面（作業領域）の9%の広さ（1/7以下・1/12以上）にして、
// 削除ボタンは出ないが編集はできる小さめの状態で表示する。
function computeInitialWindowSize() {
  const BASE_W = 960, BASE_H = 680;
  try {
    const wa = screen.getPrimaryDisplay().workArea;
    const k = Math.min(1, Math.sqrt((wa.width * wa.height * 0.09) / (BASE_W * BASE_H)));
    return { width: Math.max(360, Math.round(BASE_W * k)), height: Math.max(300, Math.round(BASE_H * k)) };
  } catch (e) {
    return { width: BASE_W, height: BASE_H };
  }
}

function createWindow() {
  const initialSize = computeInitialWindowSize();
  const win = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    useContentSize: true, // width/height は内容領域の大きさ（枠は含めない）
    backgroundColor: "#14161B",
    autoHideMenuBar: true,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // スマホ操作・ホットキー・マルチ操作はユーザーのクリックを伴わないため、これが無いとサウンドが無音で拒否される
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  win.loadFile("index.html");
  mainWindow = win;

  // ×：ウィンドウを隠すだけで、Launch-Kはトレイに残る。ボタンにひもづく接続中のマイクがミュート中なら、先に確認する。
  win.on("close", (event) => {
    if (app.isQuitting) return;
    event.preventDefault();
    if (closeAskBusy) return;
    let muted = null;
    try { muted = process.platform === "win32" && micNeeded ? micManager.boundMutedNow() : null; } catch (e) { muted = null; } // 読めないときは、聞かずに隠す
    if (muted && !muted.length) closeAskedSignature = ""; // ミュート中のマイクが無くなったら、「聞かない」の記憶もやめる
    if (!muted || !muted.length || closeAskedSignature === micMutedSignature(muted)) { win.hide(); return; }
    closeAskBusy = true;
    askMuteBeforeClose(win, muted).catch(() => { try { win.hide(); } catch (e) { /* 無視 */ } }).finally(() => { closeAskBusy = false; });
  });
  win.on("hide", () => { hideTooltip(true); updateMicPollSpeed(); });
  win.on("show", updateMicPollSpeed);
  win.on("restore", updateMicPollSpeed);
  win.on("minimize", () => { hideTooltip(true); updateMicPollSpeed(); });
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    if (tooltipWindow && !tooltipWindow.isDestroyed()) tooltipWindow.destroy();
  });

  // ロック（常に最前面）がオンのとき、他アプリの操作で前面指定が
  // 上書きされてしまうケースがあるため、フォーカスが外れるたびに再適用する。
  // ただし、色選択（<input type="color">）のようなOS標準のポップアップは
  // このウィンドウ自身が作る別ウィンドウで、開くと一時的にフォーカスが外れる
  // （＝blurが発生する）。そこで毎回screen-saverレベルに戻してしまうと、
  // その最前面ウィンドウがポップアップより手前に出てきてしまい、
  // ポップアップが裏に隠れて操作できなくなる。suspendAlwaysOnTopReassert中は
  // 再適用をスキップし、ポップアップが閉じてこのウィンドウにフォーカスが
  // 戻ったタイミングであらためて最前面設定を復元する。
  win.on("blur", () => {
    reassertAlwaysOnTopForAll(true);
    scheduleLockReassertBurst();
    // Launch-Kからフォーカスが外れた＝他アプリが前面に来た直後なので、
    // そのウィンドウをズーム・スナップの操作対象として記録する。
    rememberForegroundWindowAsExternal();
  });
  win.on("focus", handleAnyWindowFocus);

  applySettings(loadSettings());
}

// ---- ページを「別画面」として開く ----
// ページ0は常にメインウィンドウ。ページ1以降は専用のウィンドウを1つだけ持ち、
// 既に開いていれば新しく作らず前面に出すだけにする（同じページの二重表示を防止）。
function openPageWindow(pageIndex) {
  if (remoteActive) return; // スマホ接続中（Launch-0を開いている間）は、他の画面を開かない
  const idx = Math.max(0, Math.round(Number(pageIndex) || 0));
  if (idx === 0) {
    if (!mainWindow) createWindow();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  const existing = pageWindows.get(idx);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return;
  }
  const pageInitialSize = computeInitialWindowSize();
  const win = new BrowserWindow({
    width: pageInitialSize.width,
    height: pageInitialSize.height,
    useContentSize: true,
    backgroundColor: "#14161B",
    autoHideMenuBar: true,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  win.loadFile("index.html", { query: { page: String(idx) } });
  pageWindows.set(idx, win);
  win.once("ready-to-show", () => win.show());
  // 色選択ポップアップ等が裏に隠れないよう、メインウィンドウと同じ抑制フラグ・
  // 再適用ロジックを共有する（常に最前面はメイン・ページ別画面すべてに一括適用）。
  // ロックは画面ごとに独立している（この画面のロックがオンのときだけ最前面にする）
  if (isPageLocked(loadSettings(), idx)) win.setAlwaysOnTop(true, "screen-saver");
  win.on("blur", () => {
    reassertAlwaysOnTopForAll(true);
    scheduleLockReassertBurst();
  });
  win.on("focus", handleAnyWindowFocus);
  win.on("hide", () => { hideTooltip(true); updateMicPollSpeed(); });
  win.on("show", updateMicPollSpeed);
  win.on("restore", updateMicPollSpeed);
  win.on("minimize", () => { hideTooltip(true); updateMicPollSpeed(); });
  // 画面の削除で番号が繰り上がると、このウィンドウのキー(idx)が変わることがあるため、
  // 番号ではなくウィンドウ自体で探して外す。
  win.on("closed", () => {
    for (const [key, w] of [...pageWindows.entries()]) if (w === win) pageWindows.delete(key);
  });
}
ipcMain.handle("pages:open", (event, pageIndex) => {
  openPageWindow(pageIndex);
  return true;
});
// ---- 「画面切り替え」ボタンで、切り替え後に今の画面を閉じる（＝追加ではなく置き換える）----
// メインウィンドウ（ページ0）はもともとclose時に実際には閉じずトレイに隠れる仕様なので、
// ここでの「閉じる」もそれに従う（トレイに隠れる）。ページ別画面（ページ1以降）は実際に閉じる。
ipcMain.handle("pages:closeCurrent", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) win.close();
  return true;
});
// ---- 画面（ページ）の個別削除 ----
// 削除と番号の繰り上げ（ボタン・画面ごとの設定・開いているウィンドウ）を、ここで一括して行う。
// 例：画面1〜3のうち2を削除 → 旧3が新2になる。削除した画面のボタンも一緒に消える。
// 「画面切り替え」ボタンの切り替え先も、繰り上がりに合わせて付け替える（削除した画面を指していたものは未設定になる）。
ipcMain.handle("pages:remove", (event, pageIndex) => {
  const k = Math.round(Number(pageIndex));
  const s = loadSettings();
  const count = Math.max(1, Math.round(Number(s.pageCount)) || 1);
  if (!Number.isInteger(k) || count <= 1 || k < 0 || k >= count) return { error: "この画面は削除できません" };

  const shiftTarget = (p) => (typeof p === "number" ? (p > k ? p - 1 : p === k ? null : p) : p);
  const oldTiles = loadTiles();
  const tiles = (Array.isArray(oldTiles) ? oldTiles : [])
    .filter((t) => t && typeof t === "object" && (t.pageIndex || 0) !== k)
    .map((t) => {
      const n = { ...t };
      if ((n.pageIndex || 0) > k) n.pageIndex = n.pageIndex - 1;
      if ("targetPage" in n) n.targetPage = shiftTarget(n.targetPage);
      if (Array.isArray(n.subActions)) {
        n.subActions = n.subActions.map((sub) =>
          sub && typeof sub === "object" && "targetPage" in sub ? { ...sub, targetPage: shiftTarget(sub.targetPage) } : sub
        );
      }
      return n;
    });
  if (Array.isArray(s.pageThemes) && k < s.pageThemes.length) s.pageThemes.splice(k, 1);
  if (Array.isArray(s.pageLocks) && k < s.pageLocks.length) s.pageLocks.splice(k, 1);
  s.pageCount = count - 1;
  saveTiles(tiles);
  saveSettings(s);
  applyMicConfig(tiles); // 消した画面にマイクのボタンがあったとき、マイクの確認の設定も更新する（他の保存と同じ）

  // 開いている別画面ウィンドウを付け替える。削除した画面のウィンドウは閉じ、
  // それより後ろの画面は番号を1つ下げて開き直す（新しい番号の内容で読み込み直す）。
  // 画面1（メインウィンドウ）を削除した場合は、旧画面2の中身がメインウィンドウに移るため、
  // 旧画面2の別ウィンドウは重複するので閉じる。
  const next = new Map();
  for (const [idx, win] of [...pageWindows.entries()]) {
    if (!win || win.isDestroyed()) continue;
    if (idx === k || (k === 0 && idx === 1)) { win.close(); continue; }
    if (idx > k) {
      next.set(idx - 1, win);
      win.loadFile("index.html", { query: { page: String(idx - 1) } });
    } else {
      next.set(idx, win);
    }
  }
  pageWindows.clear();
  for (const [idx, win] of next.entries()) pageWindows.set(idx, win);

  for (const w of allAppWindows()) {
    w.webContents.send("tiles:changed");
    w.webContents.send("settings:changed");
  }
  return { ok: true, removedTiles: (Array.isArray(oldTiles) ? oldTiles : []).length - tiles.length };
});

// 実行中の「マルチ操作」の間、全ウィンドウ（メイン＋ページ別画面）を横断して
// ボタン操作・ページ切替をロックするための通知。
ipcMain.on("pages:busySet", (event, isBusy) => {
  for (const w of allAppWindows()) w.webContents.send("pages:busy", !!isBusy);
});

// ---- 更新のための終了準備 ----
// 「今すぐ再起動して更新」のとき、インストーラーを起動する前に呼ぶ。
// インストーラーは古い版のファイルを削除・上書きするため、Launch-K側が使用中のまま残っていると
// 置き換えに失敗する（画面なしの更新だと失敗に気づけず、アイコンだけ「白い紙」になる）。
// そこで、ウィンドウ・常駐PowerShell・グローバルショートカット・トレイをすべて片付け、
// 描画用のプロセスが消えるのを待ってから戻る。途中で何か失敗しても、できるところまで進める。
function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function prepareQuitForUpdate() {
  const note = (...args) => { try { updater.log("prepareQuit:", ...args); } catch (e) { /* ログ失敗は無視 */ } };
  app.isQuitting = true;
  note("isQuitting = true");
  // 更新の再起動は、ご自分で選んだ操作なので、確認なしで、ボタンにひもづくマイクのミュートを解除する（最大3秒。インストーラーの起動を遅らせすぎない）
  try {
    if (process.platform === "win32" && micNeeded) { const r = await withTimeout(micManager.unmuteBound(), 3000, null); note("mic unmute before update:", r ? (r.ok ? "ok" : "failed") : "timeout"); }
  } catch (e) { note("mic unmute failed:", String(e && e.message)); }
  try { unregisterAllHotkeys(); note("global shortcuts released"); } catch (e) { note("release shortcuts failed:", String(e && e.message)); }
  try { killMultiPsSession("update"); note("PowerShell session closed"); } catch (e) { note("close PowerShell failed:", String(e && e.message)); }
  try {
    if (tray && !tray.isDestroyed()) tray.destroy();
    tray = null;
    note("tray removed");
  } catch (e) { note("remove tray failed:", String(e && e.message)); }
  let destroyed = 0;
  try { if (remote) remote.shutdown("app-quit"); note("remote stopped"); } catch (e) { /* 無視 */ }
  const wins = [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, tooltipWindow, launch0Window, ...pageWindows.values()];
  for (const w of wins) {
    try {
      if (w && !w.isDestroyed()) { w.destroy(); destroyed++; }
    } catch (e) { /* 次の窓へ */ }
  }
  note("windows destroyed:", destroyed);
  try { app.releaseSingleInstanceLock(); } catch (e) { /* 無視 */ }
  // 描画用プロセス（Tab）が消えるのを最大3秒待つ
  const startedAt = Date.now();
  while (Date.now() - startedAt < 3000) {
    let tabs = 0;
    try {
      tabs = app.getAppMetrics().filter((m) => m.type === "Tab").length;
    } catch (e) {
      break; // 取得できないときは待たずに進む
    }
    if (tabs === 0) break;
    await waitMs(100);
  }
  await waitMs(500); // OS側のファイルの解放が反映されるまでの少しの余裕
  note("finished (waited", Date.now() - startedAt, "ms)");
}

// ウィンドウの×（トレイに隠すだけ）のときの確認。トレイの「終了」の確認と、似た文面にする。
//   ・「ミュートのまま閉じる」と答えたら、同じミュート中のマイクの組み合わせのままの間は、もう聞かない（毎回聞かれないように）。
let closeAskBusy = false;
let closeAskedSignature = "";
function micMutedSignature(muted) { return muted.map((d) => d.id).sort().join("|"); }
async function askMuteBeforeClose(win, muted) {
  const opts = {
    type: "question",
    title: "Launch-Kのウィンドウを閉じる",
    message: "Launch-Kのウィンドウを閉じます\n（Launch-Kはタスクトレイに残ります）。", // 狭い画面でも読みやすいように、改行する
    detail: "解除されるマイク：" + micNamesText(muted.map((d) => d.name)) + "（ミュート中）",
    buttons: ["解除して閉じる", "ミュートのまま閉じる", "やめる"],
    defaultId: 2, // Enterでは「やめる」
    cancelId: 2,
    noLink: true,
  };
  // ロック中（常に最前面）の画面の裏に、確認が隠れないように、その画面を親にして、最前面の層に引き上げて出す（ほかのダイアログと同じ）。
  // 隠れると、答えを待ち続けて、×を何度押しても反応しなくなる。
  const res = await runDialogOnTop(win, (w) => (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)));
  if (res.response === 2) return; // やめる：閉じない
  if (res.response === 0) {
    await withTimeout(micManager.unmuteBound(), 3500, null); // 解除できなくても、閉じる（トレイに残るので、あとで戻せる）
    closeAskedSignature = "";
  } else {
    closeAskedSignature = micMutedSignature(muted); // ミュートのまま：同じ状態のあいだは、聞かない
  }
  if (win && !win.isDestroyed()) win.hide();
}

// トレイの「終了」：ボタンにひもづくマイクがミュート中なら、確認して、解除してから終了する。
// （Windowsのシャットダウン・強制終了では、ここを通らない。その場合は、次に起動したときに、自動で解除する）
let quitRequested = false;
async function requestQuitFromTray() {
  if (quitRequested) return;
  quitRequested = true;
  try {
    if (process.platform === "win32" && micNeeded) { // マイクのボタンも予約も無いときは、マイクに触らない
      const plan = await withTimeout(micManager.exitPlan(), 3000, null);
      if (plan && plan.ok && (plan.muted.length || plan.notConnected.length)) {
        const lines = [];
        if (plan.muted.length) lines.push("解除されるマイク：" + micNamesText(plan.muted.map((d) => d.name)) + "（ミュート中）");
        if (plan.notConnected.length) lines.push("接続されていないため、いまは解除できないマイク：" + micNamesText(plan.notConnected.map((d) => d.name)) + "\n（Launch-Kがミュートしたものです。次につないだとき、Launch-Kが動いていれば解除します）");
        const hasMuted = plan.muted.length > 0;
        const opts = {
          type: "question",
          title: "Launch-Kを終了",
          message: "Launch-Kを終了します。",
          detail: lines.join("\n\n"),
          buttons: hasMuted ? ["解除して終了", "やめる"] : ["終了する", "やめる"],
          defaultId: 1, // Enterでは「やめる」
          cancelId: 1,
          noLink: true,
        };
        // 画面が見えているときは、その画面を親にして、最前面の層に引き上げて出す（ロック中の画面の裏に隠れて、終了が押せなくならないように）。
        // トレイにだけ残っているときは、親なしで出す。
        const parent = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : null;
        const res = await runDialogOnTop(parent, (w) => (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)));
        if (res.response !== 0) { quitRequested = false; return; }
        if (hasMuted) await withTimeout(micManager.unmuteBound(), 3500, null); // 解除できなくても、終了は止めない（次の起動で、解除する）
      }
    }
  } catch (e) { /* 確認や解除の失敗で、終了できなくならないようにする */ }
  app.isQuitting = true;
  app.quit();
}

function createTray() {
  tray = new Tray(TRAY_ICON_PATH);
  tray.setToolTip("Launch-K");
  const menu = Menu.buildFromTemplate([
    {
      label: "開く",
      click: () => {
        if (focusLaunch0IfActive()) return;
        if (!mainWindow) createWindow();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      // 非常口：画面が使えない・ミュートしたまま戻せないときに、接続中のすべてのマイクのミュートを解除する
      label: "すべてのマイクのミュートを解除",
      click: async () => {
        let msg = "マイクのミュートを解除しました";
        try {
          const r = await micManager.unmuteEverything();
          if (!r || !r.ok) msg = "一部のマイクのミュートを解除できませんでした";
        } catch (e) { msg = "マイクの操作に失敗しました"; }
        try { tray.displayBalloon({ title: "Launch-K", content: msg }); } catch (e) { /* 無視 */ }
      },
    },
    {
      label: "終了",
      click: () => { requestQuitFromTray(); },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => {
    if (focusLaunch0IfActive()) return;
    if (!mainWindow) {
      createWindow();
      return;
    }
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ---- 多重起動の防止 ----
// デスクトップのアイコンを何度押しても、新しいウィンドウを増やさず、
// すでに開いているLaunch-Kを前面に出す（最小化・タスクトレイ格納中でも復帰させる）。
// タスクバー・通知のアイコン／グループ化がインストーラーのappIdと一致するようにする
if (process.platform === "win32") app.setAppUserModelId("com.kaseki.launchk");
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (focusLaunch0IfActive()) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else if (app.isReady()) {
      createWindow();
    }
  });
}

// メディアキー（再生/一時停止・次の曲など）を、Launch-K自身（サウンドボタンの再生）が受け取らないようにする。
// 「メディア」ボタンが送るキーは、いま使っている音楽・動画アプリだけに届く。
try { app.commandLine.appendSwitch("disable-features", "HardwareMediaKeyHandling,MediaSessionService"); } catch (e) { /* 無視 */ }
app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return; // 2つ目のプロセスは何も作らず終了する
  // 既定のアプリケーションメニュー（View > Zoom In/Out に Ctrl+Plus/Ctrl+Minus が
  // 割り当てられている）を残したままだと、ズームボタンがLaunch-K自身にフォーカスが
  // 戻った直後に押された場合、そのショートカットがLaunch-K自身のウィンドウ表示倍率を
  // 変えてしまい、「ズームインが効かない（本来の対象に反映されない）」不具合の一因になる。
  // メニューバー自体は autoHideMenuBar で元々非表示なので、完全に取り除いても支障はない。
  Menu.setApplicationMenu(null);
  migrateLegacyAllMic(); // 廃止した「マイク（すべてまとめて）」のボタンを、画面が読み込む前に変える
  createWindow();
  registerLaunch0Hotkey(); // Ctrl+Shift+Alt+K で Launch-0 を開く
  createTray();
  if (FIRST_RUN && !fs.existsSync(SETTINGS_PATH)) { try { saveSettings(loadSettings()); } catch (e) { /* 無視 */ } } // 新規インストール：初期設定（自動起動ON）を保存しておく
  applyMicConfig(loadTiles(), { startup: true }); // 起動直後に、残っているミュートを自動で解除する（最初の1回だけ）
  updater.init({
    getParentWindow: () => mainWindow,
    isRemoteActive: () => remoteActive, // スマホ接続中は、再起動の案内を後回しにする
    canShowProgressWindow: () => !remoteActive, // スマホ接続中・Launch-0を開いている間は、ゲージの窓は出さない（タスクバーの表示だけ）
    // 閉じてもトレイに残る作りなので、更新のための終了では、ウィンドウ・常駐プロセス・ショートカット登録を
    // すべて片付け、終わるまで待ってからインストーラーを起動する（使用中のファイルを残さないため）。
    prepareQuit: () => prepareQuitForUpdate(),
  });
  app.on("activate", () => {
    if (focusLaunch0IfActive()) return;
    if (!mainWindow) createWindow();
    else mainWindow.show();
  });
});

// リンクは常にOS標準のブラウザで開き、アプリ内に新規ウィンドウを作らせない
app.on("web-contents-created", (event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    // 外部で開くのは、http(s) のリンクだけ（file: や独自のURL形式などを、OSにそのまま渡さない）
    try { if (/^https?:$/i.test(new URL(url).protocol)) { allowForegroundForLaunch(); shell.openExternal(url); } } catch (e) { /* 無効なURLは開かない */ }
    return { action: "deny" };
  });
  // 保険：現状アプリ内に外部URLへ直接遷移させる導線は無いが、万一どこかの
  // 不具合や未知の脆弱性でトップレベルナビゲーションが起きても、自分自身の
  // ローカルHTML（file://）以外への遷移は常に拒否する（preloadが有効なまま
  // 外部ページに乗っ取られる事態を防ぐ）。
  contents.on("will-navigate", (navEvent, targetUrl) => {
    try {
      const target = new URL(targetUrl);
      const current = new URL(contents.getURL());
      if (target.protocol !== "file:" || target.origin !== current.origin) {
        navEvent.preventDefault();
      }
    } catch (e) {
      navEvent.preventDefault();
    }
  });
});

// レンダラーがクラッシュ（応答なし含む）した場合、トレイだけが残って
// 何も操作できなくなるのを防ぐため、該当ウィンドウを作り直す。
app.on("render-process-gone", (event, contents, details) => {
  if (app.isQuitting) return; // 終了・更新の準備中にウィンドウを作り直さない
  if (details && (details.reason === "clean-exit" || details.reason === "killed")) return;
  // Launch-0のウィンドウ自身が異常終了したら、閉じて画面1に戻す（接続も切る）
  if (launch0Window && !launch0Window.isDestroyed() && launch0Window.webContents === contents) {
    setImmediate(() => closeLaunch0("error", { force: true }));
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents === contents) {
    mainWindow.destroy();
    mainWindow = null;
    // Launch-0を開いている間は、画面1を新しく出さない（Launch-0を閉じるときに作り直す）
    if (!remoteActive) createWindow();
  }
});

app.on("window-all-closed", () => {
  // トレイに常駐するため、ウィンドウを閉じてもアプリは終了しない
});

app.on("will-quit", () => {
  try { saveMicStoreNow(); } catch (e) { /* 無視 */ }
  try { micManager.shutdown(); } catch (e) { /* 無視 */ }
  // 固まったマイク用スレッドが残っていると、終了が終わらないことがある。念のため、少し待っても終わらなければ強制終了する
  if (micManager.hasStuck()) setTimeout(() => { try { app.exit(0); } catch (e) { /* 無視 */ } }, 1500);
  try { if (remote) remote.shutdown("app-quit"); } catch (e) { /* 無視 */ }
  if (tooltipWindow && !tooltipWindow.isDestroyed()) tooltipWindow.destroy();
  unregisterAllHotkeys();
  // 明るさの長押しやマルチ操作用に開いたままの常駐PowerShellセッションが
  // あれば、アプリ終了時にプロセスが残ってしまわないよう明示的に閉じる。
  killMultiPsSession("app-quit");
});

// ---- アプリのバージョン表示・更新確認（設定画面から） ----
ipcMain.handle("app:getVersion", () => app.getVersion());
// 更新ログ（update.log）の場所を、エクスプローラーで開く。まだ無ければログのあるフォルダを開く。
ipcMain.handle("app:showUpdateLog", async () => {
  try {
    const logPath = updater.getUpdateLogPath();
    if (logPath) {
      shell.showItemInFolder(logPath);
      return null;
    }
    const err = await shell.openPath(app.getPath("userData"));
    return err ? String(err) : null;
  } catch (e) {
    return String((e && e.message) || e);
  }
});
ipcMain.handle("app:checkForUpdates", () => updater.checkNow(true));
ipcMain.handle("app:takeUpdatedNotice", () => updater.takeUpdatedNotice());

// ---- タイル設定の読み書き ----
ipcMain.handle("tiles:load", () => loadTiles());
ipcMain.handle("tiles:save", (event, tiles) => {
  // マイクのボタンは、保存の直前に必ず検査する（画面・バックアップ・複製など、どこから来た値でも）：
  // 同じデバイスを別のボタンに紐付けていたら後のほうを未選択に戻し、不正なデバイスIDは外す。
  // （検査そのものが失敗しても、保存は止めない。配列でないものは、そのまま扱う）
  let checked = { tiles, changed: false };
  try { if (Array.isArray(tiles)) checked = micCore.sanitizeMicTiles(tiles); } catch (e) { checked = { tiles, changed: false }; }
  tiles = checked.tiles;
  if (checked.legacy) noteLegacyAllMic(checked.legacy); // 古い画面から「すべてまとめて」が送られてきたとき
  saveTiles(tiles);
  applyMicConfig(tiles);
  // 複数ウィンドウ（メイン＋ページ別画面）を開いているとき、変更を保存した
  // ウィンドウ以外にも反映されるよう、他の全ウィンドウへ変更を知らせる。
  // 検査で値を直した場合は、保存した本人のウィンドウにも知らせて、画面に反映させる。
  for (const w of allAppWindows()) {
    if (checked.changed || w.webContents !== event.sender) w.webContents.send("tiles:changed");
  }
  return true;
});

// ---- アプリ設定 ----
ipcMain.handle("settings:load", () => loadSettings());
ipcMain.handle("settings:save", (event, settings) => {
  const merged = { ...DEFAULT_SETTINGS, ...settings };
  merged.buttonShape = "square"; // ボタンの形は四角のみに固定
  merged.pageLocks = Array.isArray(merged.pageLocks) ? merged.pageLocks.map(Boolean) : [];
  if (merged.pageLocks.length > 0) merged.alwaysOnTop = merged.pageLocks.some(Boolean); // 古い版との互換用
  saveSettings(merged);
  applySettings(merged);
  for (const w of allAppWindows()) {
    if (w.webContents !== event.sender) w.webContents.send("settings:changed");
  }
  return merged;
});

// ---- プリセット適用時にウィンドウ自体をぴったりのサイズにリサイズ ----
ipcMain.handle("window:resize", (event, { width, height }) => {
  // レイアウトが画面ごとに独立したため、プリセット適用時は「操作したウィンドウ」自身をリサイズする
  // （別画面で適用したのにメインウィンドウが変わってしまわないように）。
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  if (!win || win.isDestroyed()) return false;
  if (win.isMaximized() || win.isFullScreen()) return false; // 最大化中は大きさを変えない
  const w = Math.max(150, Math.round(width));
  const h = Math.max(120, Math.round(height));
  win.setContentSize(w, h);
  fitWindowToWorkArea(win);
  return true;
});

// ウィンドウが作業領域（モニター）からはみ出さないように、大きさと位置を収める。
function fitWindowToWorkArea(win) {
  try {
    if (win.isMinimized() || win.isMaximized() || win.isFullScreen()) return;
    const b = win.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    const w = Math.min(b.width, wa.width), h = Math.min(b.height, wa.height);
    const x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - w);
    const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - h);
    if (x !== b.x || y !== b.y || w !== b.width || h !== b.height) win.setBounds({ x, y, width: w, height: h });
  } catch (e) {}
}

// ---- 行列が途切れず収まる最小サイズ（内容領域）を設定する ----
// これ未満には縮められない。いまのウィンドウが小さければ、必要な大きさまで自動で広げる。
ipcMain.handle("window:setMinContent", (event, size) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return false;
  const reqW = Math.max(1, Math.ceil(Number(size && size.width) || 0));
  const reqH = Math.max(1, Math.ceil(Number(size && size.height) || 0));
  const [ow, oh] = win.getSize();
  const [cw, ch] = win.getContentSize();
  const exW = ow - cw, exH = oh - ch; // 枠の分（useContentSizeでも、最小サイズは外枠で指定するため）
  const wa = screen.getDisplayMatching(win.getBounds()).workArea;
  const mw = Math.min(reqW, wa.width - exW);
  const mh = Math.min(reqH, wa.height - exH);
  win.setMinimumSize(mw + exW, mh + exH);
  if (cw < mw || ch < mh) {
    win.setContentSize(Math.max(cw, mw), Math.max(ch, mh));
    fitWindowToWorkArea(win);
  }
  return true;
});

// ---- ファイル選択ダイアログ ----
ipcMain.handle("dialog:pickFile", async (event, filters) => {
  // 押した画面（メイン／ページ別画面）を親にして、開いている間だけ最前面へ引き上げる
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const options = { properties: ["openFile"], filters: filters || [] };
  const result = await runDialogOnTop(win, (w) => (w ? dialog.showOpenDialog(w, options) : dialog.showOpenDialog(options)));
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// ---- 実際にファイル／アプリを開く ----
ipcMain.handle("shell:openPath", async (event, targetPath, opts) => {
  if (!targetPath || !fs.existsSync(targetPath)) {
    return "ファイルが見つかりません（移動または削除された可能性があります）";
  }
  const useNative = process.platform === "win32" && native.available;
  const beforeHwnd = useNative ? native.getForegroundWindowHandle() : 0;
  // ボタンでファイル・フォルダを開くときも、ロック（常に最前面）を優先する（ロックを一時的に解いたりしない）
  allowForegroundForLaunch(); // 開く相手が、前面に出てよいようにする
  const errorMessage = await shell.openPath(targetPath);
  if (errorMessage) return errorMessage;
  // 最大化はボタンごとの設定（ボタンの追加・編集画面で、ファイル・フォルダのボタンにだけ付ける）
  // チェックあり→最大化、チェックなし→通常の大きさに戻す（Windowsやアプリが前回の最大化状態を覚えていて、
  // 毎回最大で開いてしまうことがあるため）。ファイル・フォルダ以外（アプリの起動など）は何もしない。
  if (opts && typeof opts.maximize === "boolean" && useNative && isMaximizableTarget(targetPath)) {
    maximizeNewForegroundWindow(beforeHwnd, opts.maximize ? 3 : 9); // 3=SW_MAXIMIZE, 9=SW_RESTORE
  }
  return null;
});

// フォルダ・書類などを開いたとき（アプリ本体の起動は対象外）、新しく前面に出たウィンドウを最大化する
function isMaximizableTarget(p) {
  try {
    if (fs.statSync(p).isDirectory()) return true;
  } catch (e) { return false; }
  return ![".exe", ".lnk", ".bat", ".cmd", ".url", ".msi", ".ps1"].includes(path.extname(p).toLowerCase());
}
function maximizeNewForegroundWindow(beforeHwnd, showCmd) {
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    const h = native.getForegroundWindowHandle();
    if (h && h !== beforeHwnd && !isOwnWindowHwnd(h)) {
      clearInterval(timer);
      native.showWindowHandle(h, showCmd);
      return;
    }
    if (tries >= 20) clearInterval(timer); // 約5秒待っても新しいウィンドウが前に出なければあきらめる
  }, 250);
}

// ---- Windows標準の「メモ」（notepad.exe）専用の開き方 ----
// メモ（Windows 11の新しいメモ帳）は単一インスタンス・タブ方式になっており、
// 「新しいタブ」と「新しいウィンドウ」をコマンドラインの引数だけで作り分ける
// 一般的な方法が無い。そこで、既存のメモウィンドウを探して前面に出したうえで、
// 必要な場合だけアプリ内のショートカットキー（Ctrl+N＝新しいタブ、
// Ctrl+Shift+N＝新しいウィンドウ）をこちらから送信することで実現する。
function findNotepadWindowHwnd() {
  if (process.platform !== "win32") return Promise.resolve(null);
  const script = "(Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 -ExpandProperty MainWindowHandle)";
  return new Promise((resolve) => {
    exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${script.replace(/"/g, '\\"')}"`, (error, stdout) => {
      if (error) return resolve(null);
      const val = parseInt(String(stdout).trim(), 10);
      resolve(Number.isFinite(val) && val !== 0 ? val : null);
    });
  });
}
async function focusHwndAndWait(hwnd) {
  if (native.available && native.isWindowHandle(hwnd)) {
    native.setForegroundWindowHandle(hwnd);
  } else {
    const defScript =
      "Add-Type -Language CSharp -TypeDefinition " +
      "'using System; using System.Runtime.InteropServices; " +
      "public class MemoFocusHelper { [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); }'; ";
    const callScript = `[MemoFocusHelper]::SetForegroundWindow([IntPtr]${hwnd}) | Out-Null`;
    await new Promise((resolve) => {
      exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${(defScript + callScript).replace(/"/g, '\\"')}"`, () => resolve());
    });
  }
  // OS側の切り替えが反映され、キー送信の宛先が確実にメモになるよう一呼吸置く
  await new Promise((resolve) => setTimeout(resolve, 150));
}
function spawnNotepad() {
  return new Promise((resolve) => {
    try {
      allowForegroundForLaunch();
      const child = spawn("notepad.exe", [], { detached: true, stdio: "ignore", windowsHide: false });
      child.on("error", () => resolve("メモを起動できませんでした"));
      child.unref();
      resolve(null);
    } catch (e) {
      resolve("メモを起動できませんでした");
    }
  });
}
async function runMemoAction(mode) {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  const hwnd = await findNotepadWindowHwnd();
  if (!hwnd) {
    // 既存ウィンドウが無ければ、どのモードを選んでいても新しく起動するだけでよい
    return await spawnNotepad();
  }
  await focusHwndAndWait(hwnd);
  if (mode === "addTab") return await pressHotkeyCombo("Control+N");
  if (mode === "newWindow") return await pressHotkeyCombo("Control+Shift+N");
  return null; // "open"：前面に出すだけ
}
ipcMain.handle("app:memoAction", async (event, mode) => runMemoAction(mode));

// ---- .lnk（ショートカット）のリンク先が「メモ」（notepad.exe）かどうかを調べる ----
// デスクトップの「メモ帳.lnk」のように、ショートカット経由でメモが選ばれた場合、
// 選ばれたパスの末尾は notepad.exe ではないため、リンク先まで辿って判定する。
// 判定の流れ：
//   1) リンク先（TargetPath）が notepad.exe（System32 やApp実行エイリアスを含む）
//   2) 「explorer.exe shell:AppsFolder\Microsoft.WindowsNotepad_...」形式（Arguments側に印が出る）
//   3) リンク先も引数も空（ストアアプリのAUMIDだけを持つ形式）の場合は、
//      ショートカットの表示名でスタートメニューのアプリ一覧を引き、メモのAppIDか確認する
// パスはコマンドラインに埋め込まず環境変数で渡す（日本語・空白・引用符を含んでも壊れないように）。
// スクリプト自体もファイルではなく -EncodedCommand で渡すので、asarにパッケージ化された環境でも動く。
const NOTEPAD_LNK_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$lnk = $env:LK_LNK_PATH
$sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$t = [string]$sc.TargetPath
$a = [string]$sc.Arguments
$hit = $false
if ($t -match '(^|[\\/])notepad\.exe$') { $hit = $true }
elseif ($a -match 'Microsoft\.WindowsNotepad_' -or $a -match '(^|[\\/!])notepad\.exe(\s|$|")') { $hit = $true }
elseif (-not $t -and -not $a) {
  $n = [IO.Path]::GetFileNameWithoutExtension($lnk)
  $app = Get-StartApps | Where-Object { $_.Name -eq $n } | Select-Object -First 1
  if ($app -and ($app.AppID -match 'Microsoft\.WindowsNotepad_' -or $app.AppID -match 'notepad\.exe$')) { $hit = $true }
}
if ($hit) { 'yes' } else { 'no' }
`.replace(/\r?\n(?=\s*(elseif|else)\b)/g, " ");
const NOTEPAD_LNK_ENCODED = Buffer.from(NOTEPAD_LNK_SCRIPT, "utf16le").toString("base64");
ipcMain.handle("app:isNotepadShortcut", async (event, lnkPath) => {
  try {
    if (process.platform !== "win32") return false;
    const p = String(lnkPath || "").trim();
    if (!/\.lnk$/i.test(p) || !fs.existsSync(p)) return false;
    return await new Promise((resolve) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", NOTEPAD_LNK_ENCODED],
        { env: { ...process.env, LK_LNK_PATH: p }, timeout: 15000, windowsHide: true },
        (error, stdout) => resolve(!error && /yes/.test(String(stdout || "")))
      );
    });
  } catch (e) {
    return false;
  }
});

// ---- ボタンにマウスを乗せたときの説明（ツールチップ）----
// アプリ画面の中に描画すると、画面の枠（端）で見切れてしまうため、
// 専用の透明ウィンドウ（クリックを通さない・フォーカスを奪わない）に表示して、
// アプリ画面の外にもはみ出して表示できるようにしている。
let tooltipWindow = null;
let tooltipReady = null;
let tooltipSeq = 0;
const TOOLTIP_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; background: transparent; overflow: hidden; }
body { padding: 8px; opacity: 0; font-family: 'Space Grotesk', 'Yu Gothic UI', 'Segoe UI', system-ui, sans-serif; }
#tip { display: inline-block; background: #FAFAFA; color: #1A1A1A; padding: 1px 10px; border-radius: 8px;
  font-size: 10.5px; line-height: 1.4; white-space: nowrap; text-align: left; box-shadow: 0 4px 14px rgba(0,0,0,0.4); }
#n { font-weight: 600; font-size: 10.5px; }
#k { color: #52525B; margin-top: 1px; font-size: 7px; font-family: 'JetBrains Mono', Consolas, monospace; }
</style></head><body><div id="tip"><div id="n"></div><div id="k"></div></div>
<script>
function setTip(name, key) {
  document.body.style.opacity = '0';
  document.getElementById('n').textContent = name;
  var k = document.getElementById('k');
  k.textContent = '';
  k.style.display = key ? 'block' : 'none';
  if (key) {
    // 修飾キー（Ctrl Alt Sft）は灰色、最後の英数字キーだけ黒にする
    var i = key.lastIndexOf(' ');
    if (i >= 0) { var m = document.createElement('span'); m.textContent = key.slice(0, i + 1); k.appendChild(m); }
    var l = document.createElement('span'); l.textContent = i >= 0 ? key.slice(i + 1) : key; l.style.color = '#1A1A1A'; k.appendChild(l);
  }
  var r = document.getElementById('tip').getBoundingClientRect();
  return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
}
</script></body></html>`;
function ensureTooltipWindow() {
  if (tooltipWindow && !tooltipWindow.isDestroyed()) return tooltipReady;
  const win = new BrowserWindow({
    width: 200, height: 60, show: false, frame: false, transparent: true, hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, "screen-saver");
  tooltipWindow = win;
  tooltipReady = new Promise((resolve) => win.webContents.once("did-finish-load", resolve));
  win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(TOOLTIP_HTML));
  win.on("closed", () => { if (tooltipWindow === win) tooltipWindow = null; });
  return tooltipReady;
}
// ツールチップは、ウィンドウ自体は隠さず「中身を透明にする」ことで消す。
// ウィンドウを隠すと描画が止まり、次に表示したとき直前の内容が一瞬だけ残って見えてしまうため
// （別のボタンに移ったとき、前のツールチップが少し出てから新しいものに切り替わっていた）。
// アプリ画面自体が隠れる・最小化するときだけ、ウィンドウごと隠す。
let tooltipOwnerId = null; // いまツールチップを出している画面（webContents）。他の画面の再描画で消されないようにする
function hideTooltip(hideWindow) {
  tooltipSeq++;
  if (hideWindow === true) tooltipOwnerId = null;
  if (!tooltipWindow || tooltipWindow.isDestroyed()) return;
  tooltipWindow.webContents.executeJavaScript("document.body.style.opacity='0'").catch(() => {});
  if (hideWindow === true && tooltipWindow.isVisible()) tooltipWindow.hide();
}
ipcMain.on("tooltip:hide", (event) => {
  // 別の画面が表示中のツールチップは、その画面以外からの「消す」では消さない
  if (tooltipOwnerId !== null && event.sender.id !== tooltipOwnerId) return;
  hideTooltip(false);
});
ipcMain.on("tooltip:show", async (event, payload) => {
  try {
    if (!payload || !payload.rect) return;
    // メインだけでなく、ページ別画面（2ページ目以降）からの表示にも対応するため、
    // 送信元のウィンドウを基準にする。
    const srcWin = BrowserWindow.fromWebContents(event.sender);
    if (!srcWin || srcWin.isDestroyed() || !srcWin.isVisible() || srcWin.isMinimized()) return;
    const seq = ++tooltipSeq;
    tooltipOwnerId = event.sender.id;
    await ensureTooltipWindow();
    if (seq !== tooltipSeq || !tooltipWindow || tooltipWindow.isDestroyed()) return;
    const name = String(payload.name || "").slice(0, 200);
    const key = String(payload.key || "").slice(0, 100);
    const size = await tooltipWindow.webContents.executeJavaScript(`setTip(${JSON.stringify(name)}, ${JSON.stringify(key)})`);
    if (seq !== tooltipSeq || !tooltipWindow || tooltipWindow.isDestroyed()) return;
    const PAD = 8; // 影の分の余白（HTML側のbody paddingと合わせる）
    const GAP = -1; // ボタン（またはアイコン）の下端とツールチップの間隔（負の値＝少し重ねる。座標は整数なので-0.5は指定できず、-1pxにしている）
    const cb = srcWin.getContentBounds();
    const r = payload.rect;
    const tileLeft = cb.x + r.left, tileRight = cb.x + r.right;
    const tileTop = cb.y + r.top, tileBottom = cb.y + r.bottom;
    const wa = screen.getDisplayNearestPoint({
      x: Math.round((tileLeft + tileRight) / 2),
      y: Math.round((tileTop + tileBottom) / 2),
    }).workArea;
    // 基本はボタンの真下・中央。画面（モニター）の下端に収まらなければ真上に出す。
    let boxX = Math.round((tileLeft + tileRight) / 2 - size.w / 2);
    let boxY = Math.round(tileBottom + GAP);
    if (boxY + size.h > wa.y + wa.height) boxY = Math.round(tileTop - GAP - size.h);
    boxX = Math.max(wa.x + 2, Math.min(boxX, wa.x + wa.width - size.w - 2));
    boxY = Math.max(wa.y + 2, boxY);
    const tipBounds = { x: boxX - PAD, y: boxY - PAD, width: size.w + PAD * 2, height: size.h + PAD * 2 };
    tooltipWindow.setBounds(tipBounds);
    // 拡大率の異なる別モニターへ移すと、1回の指定では位置・大きさがずれることがあるため、もう一度指定する
    tooltipWindow.setBounds(tipBounds);
    // ロック（常に最前面）中のアプリ画面もTOPMOST同士で、後から前面に出し直されるため、
    // ツールチップも表示のたびに最前面の層へ出し直し、その中でも一番上に持ってくる
    // （これをしないとアプリ画面の後ろに隠れて見えない）。
    tooltipWindow.setAlwaysOnTop(true, "screen-saver");
    if (!tooltipWindow.isVisible()) tooltipWindow.showInactive();
    tooltipWindow.moveTop();
    // 内容の入れ替えと移動が終わってから、初めて見えるようにする
    if (seq !== tooltipSeq) return;
    await tooltipWindow.webContents.executeJavaScript("document.body.style.opacity='1'");
  } catch (e) { /* ツールチップの失敗で本体の動作を止めない */ }
});

// ---- 外部リンクを開く ----
// 通常は既定のブラウザに任せる（すでにブラウザが開いていれば新しいタブになる）。
// マルチ操作で「リンクを開く→画面分割」を続けるときは、同じブラウザの別タブに入ってしまうと
// 左右など別々の場所に分けられないため、newWindow指定のときは新しいウィンドウで開く。
let defaultBrowserExeCache;
function regQueryValue(key, valueArgs) {
  return new Promise((resolve) => {
    execFile("reg", ["query", key, ...valueArgs], { windowsHide: true }, (error, stdout) => {
      if (error) return resolve(null);
      const m = /REG_\w+\s+(.+)$/m.exec(String(stdout || ""));
      resolve(m ? m[1].trim() : null);
    });
  });
}
async function getDefaultBrowserExe() {
  // 検出に成功した結果だけキャッシュする。失敗（null）を記憶したままにすると、
  // 起動直後にたまたま一度だけ検出に失敗しただけで、以後ずっと「新しいウィンドウで
  // 開く」処理が無言でスキップされ続けてしまう（＝普通のタブとして開かれてしまう）ため。
  if (defaultBrowserExeCache) return defaultBrowserExeCache;
  let result = null;
  try {
    const progId = await regQueryValue("HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice", ["/v", "ProgId"]);
    if (progId) {
      const cmd = await regQueryValue(`HKEY_CLASSES_ROOT\\${progId}\\shell\\open\\command`, ["/ve"]);
      if (cmd) {
        const m = /^"([^"]+\.exe)"/i.exec(cmd) || /^(\S+\.exe)/i.exec(cmd);
        if (m && fs.existsSync(m[1])) result = m[1];
      }
    }
  } catch (e) { /* 取得できなければ通常の開き方にフォールバック */ }
  if (result) defaultBrowserExeCache = result;
  return result;
}
// ---- 指定ブラウザで開く（リンクの「開くブラウザ」設定）----
// 「既定」以外が選ばれている場合は、その特定のブラウザを直接起動してURLを渡す。
// レジストリのApp Paths（多くの環境で最も確実にインストール場所が取れる方法）を優先し、
// 見つからない場合はよくあるインストール先も候補として確認する。
const BROWSER_EXE_NAMES = {
  chrome: "chrome.exe",
  edge: "msedge.exe",
};
const browserExeCache = {};
async function findBrowserExeByName(exeName) {
  // こちらも同様に、成功結果だけをキャッシュする（失敗を永久記憶しない）。
  if (browserExeCache[exeName]) return browserExeCache[exeName];
  let found = null;
  for (const hive of ["HKCU", "HKLM"]) {
    try {
      const p = await regQueryValue(`${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`, ["/ve"]);
      if (p && fs.existsSync(p)) { found = p; break; }
    } catch (e) { /* 次の候補を試す */ }
  }
  if (!found) {
    const pf = process.env["ProgramFiles"];
    const pf86 = process.env["ProgramFiles(x86)"];
    const local = process.env["LocalAppData"];
    const candidates = [];
    if (exeName === "chrome.exe") {
      if (pf) candidates.push(path.join(pf, "Google", "Chrome", "Application", "chrome.exe"));
      if (pf86) candidates.push(path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"));
      if (local) candidates.push(path.join(local, "Google", "Chrome", "Application", "chrome.exe"));
    } else if (exeName === "msedge.exe") {
      if (pf86) candidates.push(path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"));
      if (pf) candidates.push(path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
    for (const c of candidates) { if (c && fs.existsSync(c)) { found = c; break; } }
  }
  if (found) browserExeCache[exeName] = found;
  return found;
}
function browserLaunchArgs(exePath, url, forceNewWindow) {
  const name = path.basename(exePath).toLowerCase();
  const chromiumFamily = ["chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe", "opera.exe", "chromium.exe"];
  if (chromiumFamily.includes(name)) {
    // マルチ操作の画面分割のために新しいウィンドウを要求されたときは、--new-window で
    // 普通のブラウザウィンドウ（タブ・アドレスバーつき）を新しく開く。
    // 以前は --app=URL（タブ・アドレスバーの無い「アプリ」表示のウィンドウ）にしていたが、
    // ブラウザの設定に関係なくアプリ表示で開いてしまうため、やめた。
    // 画面分割の予定が無い普段のリンクは、これまで通り [url] だけを渡す。
    if (forceNewWindow) return ["--new-window", url];
    return [url];
  }
  return [url];
}
function spawnBrowser(exePath, url, forceNewWindow) {
  return new Promise((resolve) => {
    try {
      const args = browserLaunchArgs(exePath, url, forceNewWindow);
      allowForegroundForLaunch();
      const child = spawn(exePath, args, { detached: true, stdio: "ignore", windowsHide: false });
      child.on("error", () => resolve(false));
      child.unref();
      resolve(true);
    } catch (e) {
      resolve(false);
    }
  });
}
async function openUrlInNewBrowserWindow(url) {
  if (process.platform !== "win32" || !/^https?:\/\//i.test(url)) return false;
  const exe = await getDefaultBrowserExe();
  if (!exe) return false;
  const name = path.basename(exe).toLowerCase();
  let args = null;
  if (["chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe", "opera.exe", "chromium.exe"].includes(name)) args = ["--new-window", url];
  else if (name === "firefox.exe") args = ["-new-window", url];
  if (!args) return false;
  try {
    allowForegroundForLaunch();
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}
// リンクを開く実処理
async function runOpenExternal(url, opts) {
  try {
    // ブラウザの実行ファイルに直接渡す経路（spawn）があるため、ここで渡されるurlは
    // 必ずhttp(s)であることを保証する。そうでなければブラウザ側のコマンドライン
    // スイッチ（例："--remote-debugging-port=..."）として解釈されてしまう余地があるため。
    if (!/^https?:\/\//i.test(String(url || ""))) return "無効なURLです";
    const browserKey = opts && opts.browser;
    // 「既定」以外のブラウザ（Chrome／Edge）が明示的に選ばれている場合は、そのブラウザを直接起動する。
    if (browserKey && browserKey !== "default") {
      if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
      const exeName = BROWSER_EXE_NAMES[browserKey];
      const exePath = exeName ? await findBrowserExeByName(exeName) : null;
      if (!exePath) return "指定したブラウザが見つかりませんでした（インストールされているか確認してください）";
      const ok = await spawnBrowser(exePath, url, !!(opts && opts.newWindow));
      return ok ? null : "指定したブラウザを起動できませんでした";
    }
    if (opts && opts.newWindow) {
      const ok = await openUrlInNewBrowserWindow(url);
      if (ok) return null;
      // 新しいウィンドウを要求されたのに実現できなかった場合、これまでは黙って
      // 普通のタブとして開いていたため、マルチ操作で複数ウィンドウに分割したいのに
      // 実際には同じウィンドウにタブが増えるだけ、という不具合に気づけなかった。
      // 開くこと自体は続行しつつ、原因に気づけるようトーストで知らせる。
      allowForegroundForLaunch();
      await shell.openExternal(url);
      return "既定のブラウザを新しいウィンドウで開けなかったため、通常の方法（タブ）で開きました";
    }
    allowForegroundForLaunch();
    await shell.openExternal(url);
    return null;
  } catch (e) {
    return e.message;
  }
}
ipcMain.handle("shell:openExternal", async (event, url, opts) => runOpenExternal(url, opts));

// ---- クリップボードにコピー ----
ipcMain.handle("clipboard:write", (event, text) => {
  clipboard.writeText(String(text ?? ""));
  return true;
});

// ---- クリップボードに画像をコピー ----
ipcMain.handle("clipboard:writeImage", (event, filePath) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) return "画像ファイルが見つかりません";
    const img = nativeImage.createFromPath(filePath);
    if (!img || img.isEmpty()) return "画像を読み込めませんでした";
    clipboard.writeImage(img);
    return null;
  } catch (e) {
    return e.message;
  }
});

// ---- クリップボードにファイル／フォルダそのものをコピー（Explorerなどに貼り付けるとファイルコピーになる） ----
// ElectronのclipboardモジュールにはCF_HDROP（ファイル参照）を書き込む手段が無いため、
// 既存のPowerShell依存の他機能と同様、Windows標準のSet-Clipboard -LiteralPathで実現する。
ipcMain.handle("clipboard:writeFile", (event, filePath) => {
  return new Promise((resolve) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) return resolve("ファイル・フォルダが見つかりません（移動または削除された可能性があります）");
      if (process.platform !== "win32") return resolve("この機能はWindowsのみ対応しています");
      // 文字列のシェル引数化を避けるため、パスは-EncodedCommandでBase64化したスクリプトの中に
      // 直接埋め込む（PowerShellの単一引用符内なので、埋め込み前に ' だけ '' へエスケープする）。
      const psPath = String(filePath).replace(/'/g, "''");
      const script = `Set-Clipboard -LiteralPath '${psPath}'`;
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      execFile(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
        (error, stdout, stderr) => {
          if (error) return resolve("コピーに失敗しました：" + String(stderr || error.message).trim());
          resolve(null);
        }
      );
    } catch (e) {
      resolve(e.message);
    }
  });
});

// ---- クリップボードの内容を、直前まで使っていた他アプリの入力欄にそのまま貼り付ける ----
// VK_CONTROL=0x11, VK_V=0x56
function pressPasteKeys() {
  if (native.available && native.pressKeyCombo([0x11, 0x56])) { // Ctrl+V
    return Promise.resolve(null);
  }
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class PasteHelper { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; ";
  const callScript =
    "[PasteHelper]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); " +
    "[PasteHelper]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero); " +
    "[PasteHelper]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero); " +
    "[PasteHelper]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero);";
  return runPsSmart("PasteHelper", defScript, callScript).then(({ error, stderr }) =>
    error ? (stderr && stderr.toString()) || error.message : null
  );
}
ipcMain.handle("system:pasteToActiveWindow", async () => {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  // コピー操作ボタンをクリックした時点ではLaunch-K自身にフォーカスがあるため、
  // ズーム・スナップと同様に、直前まで使っていたウィンドウへ一旦フォーカスを
  // 戻してからCtrl+Vを送ることで、そのウィンドウの入力欄に直接貼り付ける。
  await restoreExternalFocus();
  return await pressPasteKeys();
});

// ---- キーの組み合わせを送信（基本ショートカットなど、アプリ内部の固定の操作で使う）----
// （Discordなどへ任意のキーを送るボタンは廃止した）
// 「Control+Alt+Shift+M」のような文字列を受け取り、各キーのkeydownを押す順、
// keyupを逆順で送信する。対応するのは英数字1文字＋Control/Alt/Shift/Metaの組み合わせのみ。
function parseAcceleratorToVkCodes(combo) {
  const parts = String(combo || "").split("+").filter(Boolean);
  if (!parts.length) return null;
  const codes = [];
  for (const part of parts) {
    if (part === "Control") codes.push(0x11);
    else if (part === "Alt") codes.push(0x12);
    else if (part === "Shift") codes.push(0x10);
    else if (part === "Meta") codes.push(0x5b);
    else if (/^[A-Z0-9]$/.test(part)) codes.push(part.charCodeAt(0));
    else return null;
  }
  return codes;
}
// 送るキーが、Launch-K自身の起動用ショートカットと同じだと、送ったキーを自分で受け取ってしまい、
// 本来の相手（Discordなど）に届かない。設定画面で同じキーにならないようにしているが、念のため、
// 送っている間だけその登録を外し、送り終わったら戻す。
function pressHotkeyCombo(combo) {
  const key = hotkeyMapKey(combo);
  const entry = key ? activeHotkeys.get(key) : null;
  let suspended = false;
  if (entry) {
    try {
      globalShortcut.unregister(entry.accelerator);
      suspended = true;
    } catch (e) { /* 外せなければそのまま送る */ }
  }
  const restore = () => {
    if (!suspended) return;
    setTimeout(() => {
      try {
        // 送っている間に登録内容が作り直されていなければ元に戻す
        if (activeHotkeys.get(key) === entry && !globalShortcut.isRegistered(entry.accelerator)) {
          globalShortcut.register(entry.accelerator, entry.callback);
        }
      } catch (e) { /* 無視 */ }
    }, 250);
  };
  let result;
  try {
    result = pressHotkeyComboRaw(combo);
  } catch (e) {
    restore();
    return Promise.resolve(String((e && e.message) || e));
  }
  return Promise.resolve(result).then(
    (value) => { restore(); return value; },
    (err) => { restore(); return String((err && err.message) || err); }
  );
}
function pressHotkeyComboRaw(combo) {
  const codes = parseAcceleratorToVkCodes(combo);
  if (!codes) return Promise.resolve("送信するキーが設定されていません");
  if (native.available && native.pressKeyCombo(codes)) {
    return Promise.resolve(null);
  }
  const downs = codes.map((c) => `[HotkeyHelper]::keybd_event(${c}, 0, 0, [UIntPtr]::Zero);`).join(" ");
  const ups = codes.slice().reverse().map((c) => `[HotkeyHelper]::keybd_event(${c}, 0, 2, [UIntPtr]::Zero);`).join(" ");
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class HotkeyHelper { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; ";
  const callScript = downs + " " + ups;
  return runPsSmart("HotkeyHelper", defScript, callScript).then(({ error, stderr }) =>
    error ? (stderr && stderr.toString()) || error.message : null
  );
}
// ---- 基本ショートカット（ワンボタン）----
// 自由なキー登録は受け付けず、ここに書いた固定の組み合わせだけを送る（安全設計）。
// Ctrl+Alt+Shift+英数字の「起動用ショートカット」とは別物で、衝突しない。
const BASIC_SHORTCUTS = {
  copy: "Control+C",
  cut: "Control+X",
  paste: "Control+V",
  undo: "Control+Z",
  redo: "Control+Y",
  selectAll: "Control+A",
  save: "Control+S",
  find: "Control+F",
  closeTab: "Control+W",          // ブラウザのタブを閉じる
  reopenTab: "Control+Shift+T",   // 閉じたタブを復元する
};
// ブラウザ以外のウィンドウに送ると別の物（エクスプローラー、Wordの文書など）が閉じてしまうため、
// 「前面のウィンドウがブラウザのときだけ」送る操作。
const BROWSER_ONLY_SHORTCUTS = new Set(["closeTab", "reopenTab"]);
const BROWSER_PROCESS_NAMES = new Set([
  "chrome", "msedge", "firefox", "brave", "vivaldi", "opera", "opera_gx", "chromium",
  "arc", "whale", "librewolf", "floorp", "waterfox", "thorium", "zen", "iexplore",
]);
// いま前面にあるウィンドウのプロセス名（拡張子なし・小文字）を返す。取れなければ null。
function getForegroundProcessName() {
  if (process.platform !== "win32") return Promise.resolve(null);
  // まず、koffiで直接調べる（PowerShellを起動しないので、すぐ返る）。
  // 取れなかったとき（管理者権限のアプリなど）は、従来のPowerShell方式で確かめ直す。
  if (native.processNameAvailable) {
    const quick = native.getForegroundProcessName();
    if (quick) return Promise.resolve(quick);
  }
  return getForegroundProcessNamePowerShell();
}
function getForegroundProcessNamePowerShell() {
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class FgProcHelper { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); " +
    "[DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); }'; ";
  const callScript =
    "$fgPid = [uint32]0; " +
    "[FgProcHelper]::GetWindowThreadProcessId([FgProcHelper]::GetForegroundWindow(), [ref]$fgPid) | Out-Null; " +
    "try { (Get-Process -Id $fgPid -ErrorAction Stop).ProcessName } catch { '' }";
  return runPsSmart("FgProcHelper", defScript, callScript).then(({ error, stdout }) => {
    if (error) return null;
    const lines = String(stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const name = lines.length ? lines[lines.length - 1].toLowerCase() : "";
    return name || null;
  });
}
ipcMain.handle("system:basicShortcut", async (event, id) => {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  const combo = Object.prototype.hasOwnProperty.call(BASIC_SHORTCUTS, id) ? BASIC_SHORTCUTS[id] : null;
  if (!combo) return "未対応のショートカットです";
  // 直前まで使っていたウィンドウへフォーカスを戻してから送る
  await restoreExternalFocus();
  if (BROWSER_ONLY_SHORTCUTS.has(id)) {
    const name = await getForegroundProcessName();
    if (!name) return "前面のウィンドウを確認できなかったため、送信しませんでした";
    if (!BROWSER_PROCESS_NAMES.has(name)) {
      return `前面のウィンドウがブラウザではないため、送信しませんでした（${name}）。先にブラウザを前面にしてください`;
    }
  }
  return await pressHotkeyCombo(combo);
});

// ---- スリープ・シャットダウン ----
// スリープは、「休止状態」ではなく、必ず「スリープ」にする。
// （以前の「rundll32 powrprof.dll,SetSuspendState 0,1,0」は、引数が正しく渡らず、休止状態が有効なPCでは、休止状態になっていた。
//   PowerState.Suspend を直接指定すれば、休止状態の設定に関係なく、スリープになる）
function runSleep() {
  const script = "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)";
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script], { windowsHide: true }, (error, stdout, stderr) => {
      finish(error ? (stderr && stderr.toString().trim()) || error.message : null);
    });
    // スリープに入ると、この命令は、復帰するまで終わらない。起動に失敗したときだけエラーを返し、数秒たっても動いていれば、成功とみなす
    setTimeout(() => finish(null), 5000);
  });
}
function runPowerAction(action) {
  if (process.platform !== "win32") return Promise.resolve("この機能は現在Windowsのみ対応しています");
  if (action === "sleep") return runSleep();
  const commands = {
    shutdown: "shutdown /s /t 0",
    restart: "shutdown /r /t 0",
  };
  const cmd = commands[action];
  if (!cmd) return Promise.resolve("不明な操作です");
  return new Promise((resolve) => {
    exec(cmd, (error, stdout, stderr) => {
      resolve(error ? (stderr && stderr.toString()) || error.message : null);
    });
  });
}
ipcMain.handle("system:power", async (event, action) => runPowerAction(action));

// ---- PC全体の音量操作 ----
const VOLUME_KEY_CODES = { up: 0xaf, down: 0xae, mute: 0xad };
function pressVolumeKey(code, count) {
  if (native.available && native.pressKeyRepeat(code, count)) {
    return Promise.resolve(null);
  }
  const n = Math.max(1, Math.min(10, Number(count) || 1));
  const callScript = Array.from(
    { length: n },
    () => `[VolumeHelper]::keybd_event(${code}, 0, 0, [UIntPtr]::Zero); [VolumeHelper]::keybd_event(${code}, 0, 2, [UIntPtr]::Zero);`
  ).join(" ");
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class VolumeHelper { " +
    "[DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; ";
  return runPsSmart("VolumeHelper", defScript, callScript).then(({ error, stderr }) =>
    error ? (stderr && stderr.toString()) || error.message : null
  );
}
ipcMain.handle("system:volume", async (event, action, count) => {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  const code = VOLUME_KEY_CODES[action];
  if (!code) return "不明な操作です";
  return await pressVolumeKey(code, count);
});

// ---- 今使っているウィンドウを画面の半分・4分の1にスナップ ----
// VK_LWIN=0x5B, VK_LEFT=0x25, VK_UP=0x26, VK_RIGHT=0x27, VK_DOWN=0x28
// 4分の1スナップは、Windows標準の挙動（半分にスナップした直後に上下キーを送ると
// その半分の中でさらに上下にスナップされる）を利用して、2段階のキー送信で実現する。
function pressSnapKeys(arrowCodes) {
  const codes = Array.isArray(arrowCodes) ? arrowCodes : [arrowCodes];
  return new Promise((resolve) => {
    const seq = codes
      .map((code, i) => {
        // 1段階目のスナップが画面に反映されるまで少し待ってから2段階目を送る。
        // 待たずに連続で送ると、Windows側の処理が追いつかず反応しないことがある。
        const wait = i > 0 ? "Start-Sleep -Milliseconds 120; " : "";
        return `${wait}[SnapHelper]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); [SnapHelper]::keybd_event(${code}, 0, 0, [UIntPtr]::Zero); [SnapHelper]::keybd_event(${code}, 0, 2, [UIntPtr]::Zero); [SnapHelper]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero);`;
      })
      .join(" ");
    // スナップを実行すると、Windowsが「反対側に何を表示するか選んでください」という
    // スナップアシストの候補一覧をポップアップで出してくることがある。これが出たまま
    // だと画面がそこで止まって見え、次の操作の邪魔にもなるため、少し待ってから
    // Escapeキーを送って自動的に閉じる（ポップアップが出ていない場合は何も起きない）。
    const dismissSnapAssist = "Start-Sleep -Milliseconds 180; [SnapHelper]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero); [SnapHelper]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero);";
    const script =
      "Add-Type -Language CSharp -TypeDefinition " +
      "'using System; using System.Runtime.InteropServices; " +
      "public class SnapHelper { " +
      "[DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; " +
      seq + " " + dismissSnapAssist;
    exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${script.replace(/"/g, '\\"')}"`, (error, stdout, stderr) => {
      resolve(error ? (stderr && stderr.toString()) || error.message : null);
    });
  });
}
// ---- 画面分割（スナップ）----
// 以前は「Windowsキー＋矢印キー」をキー送信で再現していたため、
//  ・直前に使っていたウィンドウを取り違えて別のウィンドウに効く／Launch-K自身に効く
//  ・スナップアシストの一覧やタイミングのズレで、四分割のウィンドウが同じ場所に重なる
// といった不具合が起きやすかった。
// そこで、対象ウィンドウを特定したうえで、そのウィンドウが今いるモニターの作業領域から
// 半分／四分の一の矩形を計算し、SetWindowPosで直接配置する方式に変更した（1回のPowerShell実行で完結）。
// 対象の特定は次の順：
//   (1) 今すでに他アプリが前面ならそれ  (2) Launch-Kの1つ後ろ（＝直前に使っていた）ウィンドウ  (3) 記録済みのウィンドウ
// 失敗した場合（管理者権限のアプリ等）のみ、従来のキー送信方式にフォールバックする。
const SNAP_WINDOW_CS = `
using System;
using System.Text;
using System.Runtime.InteropServices;
public class SnapWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowAttributeInt(IntPtr h, int attr, out int v, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowAttributeRect(IntPtr h, int attr, out RECT r, int size);

  static bool IsOwn(IntPtr h, long[] own) {
    long v = h.ToInt64();
    for (int i = 0; i < own.Length; i++) { if (own[i] == v) return true; }
    return false;
  }
  static bool IsUsed(IntPtr h, long[] used) {
    long v = h.ToInt64();
    for (int i = 0; i < used.Length; i++) { if (used[i] == v) return true; }
    return false;
  }
  const int MinCandidateWidth = 200;
  const int MinCandidateHeight = 150;
  static bool IsCandidate(IntPtr h, long[] own) {
    if (h == IntPtr.Zero) return false;
    if (IsOwn(h, own)) return false;
    if (!IsWindow(h) || !IsWindowVisible(h) || IsIconic(h)) return false;
    int cloaked = 0;
    if (DwmGetWindowAttributeInt(h, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
    int ex = GetWindowLong(h, -20);
    if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return false;
    if (GetWindowTextLength(h) == 0) return false;
    if (GetWindow(h, 4) != IntPtr.Zero) return false; // GW_OWNER持ち（ダイアログ・更新確認ポップアップ等）は除外
    RECT rect;
    if (GetWindowRect(h, out rect) && (rect.Right - rect.Left < MinCandidateWidth || rect.Bottom - rect.Top < MinCandidateHeight)) return false;
    StringBuilder sb = new StringBuilder(256);
    GetClassName(h, sb, 256);
    string c = sb.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd" || c == "Windows.UI.Core.CoreWindow") return false;
    return true;
  }

  // waitNewで待ち始める前から画面にあった候補ウィンドウの一覧（詳細はnative-snap.js参照）
  static System.Collections.Generic.HashSet<long> CollectPreExisting(long[] own) {
    var set = new System.Collections.Generic.HashSet<long>();
    try {
      IntPtr h = GetTopWindow(IntPtr.Zero);
      int guard = 0;
      while (h != IntPtr.Zero && guard < 1000) {
        if (IsCandidate(h, own)) set.Add(h.ToInt64());
        h = GetWindow(h, 2);
        guard++;
      }
    } catch (Exception) { }
    return set;
  }

  public static string Run(string dir, long[] own, long recorded, bool waitNew, long[] used, bool acceptExisting) {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
    catch (Exception) { try { SetProcessDPIAware(); } catch (Exception) { } }

    IntPtr target = IntPtr.Zero;
    int start = Environment.TickCount;
    // マルチ操作で複数のアプリ・ウィンドウを開いて連続で分割する場合、LINEやメモ帳のような
    // 起動・表示に時間がかかるアプリでも取りこぼさないよう、待つ時間には余裕を持たせる。
    int limit = waitNew ? 12000 : 0;
    // 待ち始める前から画面にあった候補ウィンドウは「新しいウィンドウ」として採用しない
    // （詳細はnative-snap.jsのcollectPreExisting参照）。ただしacceptExisting指定時は行わない。
    var preExisting = (waitNew && !acceptExisting) ? CollectPreExisting(own) : null;
    // 直前の動作で開いたウィンドウが前面に出てくるまで待つ（マルチ操作のときのみ）。
    // Launch-K自身や、このマルチ操作の中ですでに配置済みのウィンドウ（used）が前面にいる間は
    // 「まだ新しいウィンドウが来ていない」とみなす。
    while (true) {
      IntPtr fg0 = GetForegroundWindow();
      if (IsCandidate(fg0, own) && !(waitNew && IsUsed(fg0, used)) && !(waitNew && !acceptExisting && preExisting.Contains(fg0.ToInt64()))) { target = fg0; break; }
      if (Environment.TickCount - start >= limit) break;
      System.Threading.Thread.Sleep(30);
    }
    // 新しいウィンドウを検出した直後は、アプリ自身が起動処理の途中で位置・大きさを
    // 変えることがある（その場合、配置してもすぐ上書きされてしまう）。固定の待ち時間の代わりに、
    // 位置・大きさが一定になる（50msごとに3回連続で同じ）まで、最大0.6秒だけ待つ。
    if (waitNew && target != IntPtr.Zero) {
      RECT prev; RECT cur;
      if (GetWindowRect(target, out prev)) {
        int stable = 0;
        int t0 = Environment.TickCount;
        while (stable < 3 && Environment.TickCount - t0 < 600) {
          System.Threading.Thread.Sleep(50);
          if (!GetWindowRect(target, out cur)) break;
          if (cur.Left == prev.Left && cur.Top == prev.Top && cur.Right == prev.Right && cur.Bottom == prev.Bottom) stable++;
          else { stable = 0; prev = cur; }
        }
      }
      // 待っている間に閉じられた（スプラッシュ画面など）場合は、以降の探し直しに回す
      if (!IsWindow(target)) target = IntPtr.Zero;
    }
    IntPtr fg = GetForegroundWindow();
    // 重要：waitNewのときは、時間切れになっても「すでに配置済みのウィンドウ」には
    // 絶対にフォールバックしない。ここで除外しないと、例えば同じブラウザで新しい
    // ウィンドウが実際には開かれず（タブとして既存ウィンドウに吸収された等）、
    // すでに右半分へ配置したウィンドウを誤って左半分へ動かしてしまい、
    // 「2つのタブが1つのウィンドウにまとまる」ように見える不具合になっていた。
    if (target == IntPtr.Zero && IsCandidate(fg, own) && !(waitNew && IsUsed(fg, used)) && !(waitNew && !acceptExisting && preExisting.Contains(fg.ToInt64()))) target = fg;
    if (target == IntPtr.Zero) {
      IntPtr from = IsOwn(fg, own) ? fg : (own.Length > 0 ? new IntPtr(own[0]) : IntPtr.Zero);
      if (from != IntPtr.Zero) {
        IntPtr h = GetWindow(from, 2);
        int guard = 0;
        while (h != IntPtr.Zero && guard < 400) {
          // GW_OWNER持ちの除外はIsCandidate内で行うようになったため、ここでの重複チェックは不要
          if (IsCandidate(h, own) && !(waitNew && IsUsed(h, used)) && !(waitNew && !acceptExisting && preExisting.Contains(h.ToInt64()))) { target = h; break; }
          h = GetWindow(h, 2);
          guard++;
        }
      }
    }
    if (target == IntPtr.Zero && recorded != 0) {
      IntPtr r = new IntPtr(recorded);
      // JS版と同じく、recordedもpreExisting除外の対象にする（acceptExisting指定時は例外）
      if (IsCandidate(r, own) && !(waitNew && IsUsed(r, used)) && !(waitNew && !acceptExisting && preExisting.Contains(r.ToInt64()))) target = r;
    }
    if (target == IntPtr.Zero) return "ERR:notarget";

    if (IsZoomed(target)) ShowWindow(target, 9);

    MONITORINFO mi = new MONITORINFO();
    mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    IntPtr mon = MonitorFromWindow(target, 2);
    if (mon == IntPtr.Zero || !GetMonitorInfo(mon, ref mi)) return "ERR:monitor";
    int L = mi.rcWork.Left, T = mi.rcWork.Top;
    int W = mi.rcWork.Right - mi.rcWork.Left, H = mi.rcWork.Bottom - mi.rcWork.Top;
    int halfW = W / 2, halfH = H / 2;
    int x = L, y = T, w = W, hh = H;
    switch (dir) {
      case "left": w = halfW; break;
      case "right": x = L + halfW; w = W - halfW; break;
      case "top-left": w = halfW; hh = halfH; break;
      case "top-right": x = L + halfW; w = W - halfW; hh = halfH; break;
      case "bottom-left": y = T + halfH; w = halfW; hh = H - halfH; break;
      case "bottom-right": x = L + halfW; y = T + halfH; w = W - halfW; hh = H - halfH; break;
      default: return "ERR:dir";
    }
    // Windows10/11のウィンドウは、見た目の外側に見えない影の枠を持つため、その分を補正して
    // 画面（作業領域）にぴったり・隣のウィンドウと重ならないように配置する。
    RECT wr; RECT fr;
    int dl = 0, dt = 0, dr = 0, db = 0;
    if (GetWindowRect(target, out wr) && DwmGetWindowAttributeRect(target, 9, out fr, Marshal.SizeOf(typeof(RECT))) == 0) {
      dl = fr.Left - wr.Left; dt = fr.Top - wr.Top; dr = wr.Right - fr.Right; db = wr.Bottom - fr.Bottom;
    }
    x -= dl; y -= dt; w += dl + dr; hh += dt + db;
    // SWP_NOZORDER(0x4) | SWP_NOACTIVATE(0x10)
    if (!SetWindowPos(target, IntPtr.Zero, x, y, w, hh, 0x4 | 0x10)) return "ERR:setpos";
    SetForegroundWindow(target);
    return "OK:" + target.ToInt64().ToString();
  }
}
`;
// このマルチ操作の中ですでに配置（分割）したウィンドウのhwnd一覧。
// waitForNewで新しいウィンドウを待つときに、これらへ誤って再フォールバックしないよう
// PowerShell側に渡して除外する（「新しいウィンドウのつもりが、既に配置済みの
// ウィンドウが動かされてしまう」不具合の対策）。マルチ操作の最初の分割（fresh）で
// リセットする。
let usedSnapHwnds = [];
let snapQueue = Promise.resolve();
// 画面分割用C#クラス（SnapWin）の定義スクリプト。先読み（prewarmSnapType）と通常実行で共有する。
const SNAP_DEF_SCRIPT = "Add-Type -TypeDefinition @'\n" + SNAP_WINDOW_CS + "\n'@\n";
// 型が本当に定義できたかをPowerShell自身に確かめさせる（失敗を「読み込み済み」と誤認しないため）
const SNAP_DEF_CHECK = "[bool]('SnapWin' -as [type])";
function prewarmSnapType() {
  if (!multiPsProcess) return;
  if (multiPsLoadedTypes.has("SnapWin") || multiPsPendingDefs.has("SnapWin")) return;
  const proc = multiPsProcess;
  const p = runInMultiPsSession(SNAP_DEF_SCRIPT + SNAP_DEF_CHECK, SNAP_PS_TIMEOUT_MS)
    .then((stdout) => {
      // 同じセッションのままで、かつ定義に成功したときだけ「読み込み済み」にする
      if (multiPsProcess === proc && /True/.test(String(stdout || ""))) multiPsLoadedTypes.add("SnapWin");
    })
    .catch(() => {}) // 失敗しても、通常の画面分割が自分で定義するので何もしない
    .then(() => { if (multiPsPendingDefs.get("SnapWin") === p) multiPsPendingDefs.delete("SnapWin"); });
  multiPsPendingDefs.set("SnapWin", p);
}
async function snapWindowDirect(direction, waitForNew, usedHwnds, acceptExisting) {
  // 自アプリのウィンドウは、分割・配置の対象にしない（Launch-0も含める。含めないと、スマホからのマルチ操作で
  // Launch-0自身が分割されてしまう）
  const own = ownNativeHandles();
  // まずkoffiによるネイティブ実装を試す（PowerShell起動もコンパイルも挟まないため高速）。
  // ここで何か想定外のエラーが起きた場合だけ、下の従来方式（PowerShell）にフォールバックする。
  if (nativeSnap.available) {
    try {
      const res = await nativeSnap.run(direction, own, Number(lastExternalHwnd) || 0, !!waitForNew, usedHwnds || [], !!acceptExisting);
      return res;
    } catch (e) {
      // 何もしない：このまま下の従来方式へフォールバック
    }
  }
  const usedList = (usedHwnds || []).join(",");
  const defScript = SNAP_DEF_SCRIPT;
  const callScript = `[SnapWin]::Run('${direction}', [long[]]@(${own.join(",")}), ${Number(lastExternalHwnd) || 0}, ${waitForNew ? "$true" : "$false"}, [long[]]@(${usedList}), ${acceptExisting ? "$true" : "$false"})`;

  // 先読み中なら、その完了を待つ（二重定義を避ける。待ち中に先読みが終わっていればすぐ進む）
  if (multiPsProcess) {
    const pending = multiPsPendingDefs.get("SnapWin");
    if (pending) await pending;
  }
  if (multiPsProcess) {
    const needsDef = !multiPsLoadedTypes.has("SnapWin");
    const body = (needsDef ? defScript : "") + callScript;
    // 新しいウィンドウを待つ場合は、待機時間（最大7秒）を見込んだ長めのタイムアウトを使う
    return runInMultiPsSession(body, waitForNew ? SNAP_PS_TIMEOUT_MS : undefined)
      .then((stdout) => {
        // OK:/ERR: が返ってきた＝クラスが実際に使えた。何も返らないときは定義に失敗している可能性があるので登録しない
        if (needsDef && /(OK|ERR):/.test(String(stdout || ""))) multiPsLoadedTypes.add("SnapWin");
        const m = /OK:(\d+)/.exec(String(stdout || ""));
        if (m) return { ok: true, hwnd: Number(m[1]) };
        return { ok: false };
      })
      .catch(() => snapWindowDirectFallback(defScript, callScript));
  }
  return snapWindowDirectFallback(defScript, callScript);
}
// セッションが使えない場合の従来方式（-EncodedCommandでの都度exec起動）。挙動は変更していない。
function snapWindowDirectFallback(defScript, callScript) {
  const script = defScript + callScript;
  const b64 = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64],
      { timeout: 20000, windowsHide: true }, // SNAP_WAIT_LIMIT_MS(12秒)延長に合わせて、待ちきる前にタイムアウトしないよう調整
      (error, stdout) => {
        const m = /OK:(\d+)/.exec(String(stdout || ""));
        if (m) return resolve({ ok: true, hwnd: Number(m[1]) });
        resolve({ ok: false });
      }
    );
  });
}
function runSnapAction(direction, opts) {
  if (process.platform !== "win32") return Promise.resolve("この機能は現在Windowsのみ対応しています");
  const codes = {
    left: [0x25],
    right: [0x27],
    "top-left": [0x25, 0x26],
    "top-right": [0x27, 0x26],
    "bottom-left": [0x25, 0x28],
    "bottom-right": [0x27, 0x28],
  };
  const code = codes[direction];
  if (!code) return Promise.resolve("不明な操作です");
  const waitForNew = !!(opts && opts.waitForNew);
  const acceptExisting = !!(opts && opts.acceptExisting);
  const fresh = !!(opts && opts.fresh);
  if (fresh) usedSnapHwnds = [];
  // 連打・マルチ操作でも1つずつ順番に処理し、同時に走って配置が混線しないようにする
  const job = snapQueue.then(async () => {
    const res = await snapWindowDirect(direction, waitForNew, usedSnapHwnds, acceptExisting);
    if (res.ok) {
      if (usedSnapHwnds.indexOf(res.hwnd) === -1) usedSnapHwnds.push(res.hwnd);
      return null;
    }
    // 直接配置できなかった場合（管理者権限のアプリなど、または新しいウィンドウを
    // 見つけられなかった場合）のみ、従来のキー送信方式で試す
    await restoreExternalFocus();
    // キーは「いま前面にあるウィンドウ」に届く。前面が自アプリ（Launch-0など）のままなら、
    // そのウィンドウが分割されてしまうので、キーは送らない。
    if (native.available) {
      const fg = native.getForegroundWindowHandle();
      if (fg && isOwnWindowHwnd(fg)) return "分割する対象のウィンドウを特定できず、Launch-Kのウィンドウが前面だったため、分割は行いませんでした";
    }
    const fallbackErr = await pressSnapKeys(code);
    if (fallbackErr) return fallbackErr;
    if (waitForNew) return "新しく開いたウィンドウを検出できなかったため、直前のウィンドウに対して分割操作を行いました";
    return null;
  });
  snapQueue = job.catch(() => {});
  return job;
}
ipcMain.handle("system:snap", (event, direction, opts) => runSnapAction(direction, opts));

// ---- 画面の拡大・縮小（Ctrl+ / Ctrl- 相当）----
// VK_CONTROL=0x11, VK_OEM_PLUS=0xBB, VK_OEM_MINUS=0xBD
const ZOOM_KEY_CODES = { in: 0xbb, out: 0xbd };
function pressZoomKeys(keyCode, count) {
  const n = Math.max(1, Math.min(5, Number(count) || 1));
  if (native.available) {
    // Ctrlを押したまま対象キーをn回押して離し、最後にCtrlを離す。
    // 途中で失敗しても、Ctrlキーが押しっぱなしのまま残ってしまう（＝以降の
    // ユーザー操作すべてにCtrlがかかり続ける）方がPowerShell側との二重送信より
    // 実害が大きいため、成否に関わらずkeyUpだけは必ず試みる。
    let ok = native.keyDown(0x11);
    for (let i = 0; i < n; i++) {
      if (!native.pressKey(keyCode)) ok = false;
    }
    if (!native.keyUp(0x11)) ok = false;
    if (ok) return Promise.resolve(null);
    // 失敗時のみPowerShell側でも実行するため、稀にCtrl+キーが二重に送られる
    // 可能性はあるが、上記の理由によりrelease優先とする。
  }
  const presses = Array.from(
    { length: n },
    () => `[ZoomHelper]::keybd_event(${keyCode}, 0, 0, [UIntPtr]::Zero); [ZoomHelper]::keybd_event(${keyCode}, 0, 2, [UIntPtr]::Zero);`
  ).join(" ");
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class ZoomHelper { " +
    "[DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; ";
  const callScript =
    "[ZoomHelper]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero); " +
    presses +
    "[ZoomHelper]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero);";
  return runPsSmart("ZoomHelper", defScript, callScript).then(({ error, stderr }) =>
    error ? (stderr && stderr.toString()) || error.message : null
  );
}
ipcMain.handle("system:zoom", async (event, direction, count) => {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  const code = ZOOM_KEY_CODES[direction];
  if (!code) return "不明な操作です";
  // Launch-K自身ではなく、直前まで使っていたウィンドウをズーム対象にするため、
  // キーを送る前にそのウィンドウを前面に戻す。
  await restoreExternalFocus();
  return await pressZoomKeys(code, count);
});

// ---- 画面の明るさ調整（対応しているノートPCの内蔵ディスプレイのみ）----
function adjustBrightness(delta) {
  const callScript =
    "$ErrorActionPreference='Stop'; " +
    "try { " +
    "$cur = (Get-WmiObject -Namespace root/wmi -Class WmiMonitorBrightness | Select-Object -First 1 -ExpandProperty CurrentBrightness); " +
    `$new = [Math]::Max(0, [Math]::Min(100, $cur + (${delta}))); ` +
    "(Get-WmiObject -Namespace root/wmi -Class WmiMonitorBrightnessMethods | Select-Object -First 1).WmiSetBrightness(1, $new); " +
    // 変化がなかった＝すでに上限/下限だったかどうかを判定して出力する
    "if ($new -eq $cur) { Write-Output 'CLAMPED' } else { Write-Output 'OK' }" +
    "} catch { Write-Error $_.Exception.Message }";
  return runPsSmart(null, "", callScript).then(({ error, stdout }) => {
    const out = String(stdout || "");
    // セッション経由の場合、Write-Errorの内容は拾えないため、成功マーカー
    // (OK/CLAMPED)が出力に含まれるかどうかで成否を判定する（execのerror有無だけに頼らない）。
    if (error || (!out.includes("OK") && !out.includes("CLAMPED"))) {
      return "このPCでは明るさ調整に対応していない可能性があります";
    } else if (out.includes("CLAMPED")) {
      return "明るさはすでに上限（または下限）です";
    }
    return null;
  });
}
ipcMain.handle("system:brightness", async (event, delta) => {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  return await adjustBrightness(delta);
});

// ---- メディア操作（再生/一時停止・次/前の曲）----
// VK_MEDIA_NEXT_TRACK=0xB0, VK_MEDIA_PREV_TRACK=0xB1, VK_MEDIA_PLAY_PAUSE=0xB3
const MEDIA_KEY_CODES = { playpause: 0xb3, next: 0xb0, prev: 0xb1 };
function pressMediaKey(code) {
  if (native.available && native.pressKey(code)) {
    return Promise.resolve(null);
  }
  const defScript =
    "Add-Type -Language CSharp -TypeDefinition " +
    "'using System; using System.Runtime.InteropServices; " +
    "public class MediaHelper { " +
    "[DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }'; ";
  const callScript = `[MediaHelper]::keybd_event(${code}, 0, 0, [UIntPtr]::Zero); [MediaHelper]::keybd_event(${code}, 0, 2, [UIntPtr]::Zero);`;
  return runPsSmart("MediaHelper", defScript, callScript).then(({ error, stderr }) =>
    error ? (stderr && stderr.toString()) || error.message : null
  );
}
ipcMain.handle("system:media", async (event, action) => {
  if (process.platform !== "win32") return "この機能は現在Windowsのみ対応しています";
  const code = MEDIA_KEY_CODES[action];
  if (!code) return "不明な操作です";
  return await pressMediaKey(code);
});

// ---- ミュートの操作と状態の取得（マイク／スピーカー）----
// Windowsには音量ミュートのようなVK（仮想キー）がマイク用には存在しないため、
// Core Audio APIのIAudioEndpointVolumeインターフェースをPowerShell経由のC#で直接呼び出す。
// 同じC#で、マイクとスピーカーの「いまの実際のミュート状態」も読み取る
// （アイコンの「ミュート中」表示を、押した回数からの推測ではなく実際の状態に合わせるため）。
const CORE_AUDIO_CS =
  "using System; using System.Runtime.InteropServices; " +
  // IMMDeviceEnumerator と IAudioEndpointVolume のGUIDが取り違えられていたのが
  // 「E_NOINTERFACE / InvalidCastException」の原因だった。
  // 正しくは IMMDeviceEnumerator = A95664D2-9614-4F35-A746-DE8DB63617E6、
  // IAudioEndpointVolume = 5CDF2C82-841E-4546-9722-0CF74078229A（Windows SDK定義）。
  "[Guid(\"A95664D2-9614-4F35-A746-DE8DB63617E6\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] " +
  "interface IMMDeviceEnumerator { int NotImpl1(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice); } " +
  "[Guid(\"D666063F-1587-4E43-81F1-B948E807363F\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] " +
  "interface IMMDevice { int Activate(ref Guid id, int clsCtx, IntPtr activationParams, out IAudioEndpointVolume aev); } " +
  "[Guid(\"5CDF2C82-841E-4546-9722-0CF74078229A\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] " +
  "interface IAudioEndpointVolume { int NotImpl1(); int NotImpl2(); int GetChannelCount(out int c); " +
  "int SetMasterVolumeLevel(float l, Guid g); int SetMasterVolumeLevelScalar(float l, Guid g); " +
  "int GetMasterVolumeLevel(out float l); int GetMasterVolumeLevelScalar(out float l); " +
  "int SetChannelVolumeLevel(int ch, float l, Guid g); int SetChannelVolumeLevelScalar(int ch, float l, Guid g); " +
  "int GetChannelVolumeLevel(int ch, out float l); int GetChannelVolumeLevelScalar(int ch, out float l); " +
  "int SetMute(bool m, Guid g); int GetMute(out bool m); } " +
  "[ComImport, Guid(\"BCDE0395-E52F-467C-8E3D-C4579291692E\")] class MMDeviceEnumeratorComObject { } " +
  "public class AudioMuteHelper { " +
  // dataFlow: 0=再生（スピーカー）, 1=録音（マイク）／role: 0=eConsole, 1=eMultimedia
  "static IAudioEndpointVolume VolFor(int flow, int role) { " +
  "var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject(); IMMDevice dev; " +
  "Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(flow, role, out dev)); " +
  "IAudioEndpointVolume epv; var epvId = typeof(IAudioEndpointVolume).GUID; " +
  "Marshal.ThrowExceptionForHR(dev.Activate(ref epvId, 23, IntPtr.Zero, out epv)); return epv; } " +
  "public static bool ToggleMicMute() { var epv = VolFor(1, 1); bool muted; epv.GetMute(out muted); epv.SetMute(!muted, Guid.Empty); return !muted; } " +
  // 1=ミュート中, 0=ミュートなし, -1=取得できなかった（デバイスが無いなど）
  "public static int GetMuteState(int flow, int role) { try { var epv = VolFor(flow, role); bool m; epv.GetMute(out m); return m ? 1 : 0; } catch { return -1; } } }";
const CORE_AUDIO_DEF_SCRIPT = `Add-Type -Language CSharp -TypeDefinition '${CORE_AUDIO_CS.replace(/'/g, "''")}'; `;

// マイクの操作の失敗を、画面に出す日本語にする
const MIC_ERRORS = {
  "no-device": "接続中のマイクがありません",
  "not-connected": "このマイクは接続されていません",
  "bad-id": "マイクを特定できませんでした。ボタンの設定をやり直してください",
  busy: "マイクの応答がありません。少し待ってから、もう一度お試しください",
  timeout: "マイクの応答がありません。少し待ってから、もう一度お試しください",
  unavailable: "この環境では、マイクの操作を利用できません",
};
function micErrorText(r) {
  if (r && r.failed && r.failed.length && r.error !== "busy") return "一部のマイクを切り替えられませんでした（マイクの状態を確認してください）";
  return MIC_ERRORS[r && r.error] || "マイクの操作に失敗しました";
}
// 「全マイクまとめて」：1台でもミュートと確認できていなければミュート、全部ミュート済みなら全部解除。戻り値の muted は、読み直して確認できた実際の状態
ipcMain.handle("system:mic", async (event, excludeIds) => {
  if (process.platform !== "win32") return { error: "この機能は現在Windowsのみ対応しています" };
  const r = await micManager.toggleAll(Array.isArray(excludeIds) ? excludeIds : []);
  if (!r || !r.ok) return { error: micErrorText(r) };
  const agg = micCore.aggregate(micCore.allMicTargets(r.devices, Array.isArray(excludeIds) ? excludeIds : []));
  return { muted: agg.state === "muted" };
});
// 「1台だけ」のマイクボタン
ipcMain.handle("mic:toggleDevice", async (event, deviceId) => {
  if (process.platform !== "win32") return { error: "この機能は現在Windowsのみ対応しています" };
  const r = await micManager.toggleDevice(String(deviceId || ""));
  if (!r || !r.ok) return { error: micErrorText(r) };
  const d = (r.devices || []).find((x) => x.id === deviceId);
  return { muted: !!(d && d.muted === true) };
});
// ボタン（またはページ）を削除する前に、ミュートのまま取り残されるマイクを調べる／解除する。解除（ミュートを外す）だけで、ミュートにはしない。
// spec = { ids:[1台用ボタンのマイクID], allGroups:[[全マイクまとめて用の除外ID], ...], keepIds:[残るボタンが操作できるマイクID] }
ipcMain.handle("mic:unmuteForRemoval", async (event, spec, dryRun) => {
  if (process.platform !== "win32") return { ok: false, error: "unavailable", targets: [], failed: [] };
  const s = spec && typeof spec === "object" ? spec : {};
  return micManager.unmuteForRemoval({ ids: s.ids, allGroups: s.allGroups, keepIds: s.keepIds, keepGroups: s.keepGroups }, dryRun === true);
});
// 画面から届く「音声の機器が変わった」知らせ：すぐ読み直す（つないだ直後に、ボタンの表示・自動解除・記録に反映するため）。
// 届かなくても、定期確認が働くので、困らない。短い間に何度も来ても、続けて読み直しすぎない。
let micHintAt = 0;
ipcMain.on("mic:deviceChanged", () => {
  try {
    if (process.platform !== "win32" || !micNeeded) return;
    const t = Date.now();
    if (t - micHintAt < 300) return;
    micHintAt = t;
    micManager.refresh().catch(() => {});
    setTimeout(() => { micManager.refresh().catch(() => {}); }, 700); // 認識が少し遅れるマイクのための、2回目
  } catch (e) { /* 無視 */ }
});
// 画面・スマホが見る「いまのマイクの状態」（管理役が2秒ごとに読んだ最新。ここでは COM を呼ばない）
// ボタンを消すなどの操作が、実際に行われたあと、つながっていないマイクを「ミュート解除の予約」に入れる。
// （つながっていない間は、ミュートを読むことも解除することもできない。次につながったとき、ミュートが残っていれば解除する）
ipcMain.handle("mic:reserve", (event, items) => {
  const list = (Array.isArray(items) ? items : []).slice(0, 64)
    .filter((x) => x && typeof x === "object" && micRecords.isSafeId(x.id))
    .map((x) => ({ id: x.id, name: typeof x.name === "string" ? x.name : "" }));
  // いま接続中のマイクは、予約しない（つながる瞬間を待つ必要がないため）
  let activeIds = new Set();
  try { activeIds = new Set(micManager.snapshot().devices.filter(micCore.isActive).map((d) => d.id)); } catch (e) { activeIds = new Set(); }
  const targets = list.filter((x) => !activeIds.has(x.id));
  if (!targets.length) return { ok: true, added: [] };
  const st = loadMicStore();
  const added = micRecords.reserve(st, targets, Date.now());
  scheduleMicStoreSave();
  applyMicConfig(loadTiles()); // 予約があると、マイクの確認を続ける
  return { ok: true, added };
});
// 「マイク（すべてまとめて）」を廃止したことの案内：画面が見えているときに、1回だけ取り出す（取り出したら、消える）
ipcMain.handle("micLegacyNotice:take", () => {
  const st = loadMicStore();
  const n = st.ui.legacyAllNotice || null;
  if (n) { st.ui.legacyAllNotice = null; saveMicStoreNow(); }
  return { ok: true, notice: n };
});
// 最初のマイクボタンを保存するときの注意書き：確認済みか（このPCの専用ファイルに保存。バックアップには含めない）
ipcMain.handle("micConsent:get", () => ({ ok: true, consented: loadMicStore().ui.consent >= micRecords.CONSENT_VERSION }));
ipcMain.handle("micConsent:set", () => {
  const st = loadMicStore();
  st.ui.consent = micRecords.CONSENT_VERSION;
  saveMicStoreNow();
  return { ok: true };
});
// 切断中のボタンの絵のために、つながっていた最後のミュートの状態（記録から）を添えて渡す
function micSnapshotWithLast(v) {
  try {
    const last = {};
    for (const r of loadMicStore().records) { if (r.lastMuted === true || r.lastMuted === false) last[r.id] = r.lastMuted; }
    return Object.assign({}, v, { lastMuted: last });
  } catch (e) { return v; }
}
ipcMain.handle("mic:snapshot", () => micSnapshotWithLast(micManager.snapshot()));
// 設定画面で一覧を出す直前などに、最新を読み直す
ipcMain.handle("mic:refresh", async () => { try { return micSnapshotWithLast(await micManager.refresh()); } catch (e) { return micSnapshotWithLast(micManager.snapshot()); } });

// スピーカーとマイクの「いまの実際のミュート状態」を返す。分からないものは null。
// 例）{ speaker: true, mic: false }
async function readMuteStates() {
  if (nativeAudio.available) {
    try { return nativeAudio.readStates(); } catch (e) { /* 従来の方式へ */ }
  }
  const r = await readMuteStatesPowerShell();
  r.slow = true; // PowerShell方式は重いので、呼び出し側は読む間隔を長めにする
  return r;
}
async function readMuteStatesPowerShell() {
  const callScript =
    "$ErrorActionPreference='Stop'; try { " +
    "Write-Output ('SPK=' + [AudioMuteHelper]::GetMuteState(0, 0) + ';MIC=' + [AudioMuteHelper]::GetMuteState(1, 1)) " +
    "} catch { Write-Output ('ERROR:' + $_.Exception.Message) }";
  const { error, stdout } = await runPsSmart("AudioMuteHelper", CORE_AUDIO_DEF_SCRIPT, callScript);
  const out = String(stdout || "");
  const spk = /SPK=(-?\d)/.exec(out);
  const mic = /MIC=(-?\d)/.exec(out);
  // クラスの読み込みに失敗した場合などは、どちらの値も返らない（＝分からない）
  if (error || (!spk && !mic)) return { speaker: null, mic: null };
  const toBool = (m) => (m && m[1] === "1" ? true : m && m[1] === "0" ? false : null);
  return { speaker: toBool(spk), mic: toBool(mic) };
}
ipcMain.handle("audio:getMuteStates", async () => {
  if (process.platform !== "win32") return { speaker: null, mic: null };
  try {
    const r = await readMuteStates();
    // マイクの状態は mic:snapshot（専用スレッドで読む）を使う。ここでは返さない
    return Object.assign({}, r, { mic: null });
  } catch (e) {
    return { speaker: null, mic: null };
  }
});

// ---- ネイティブの色選択ポップアップなど、このウィンドウ自身が開く別ウィンドウが
// 「常に最前面」設定に隠されてしまわないよう、開く直前に一時停止する ----
ipcMain.handle("window:suspendAlwaysOnTop", () => {
  suspendAlwaysOnTopReassert = true;
  if (mainWindow) mainWindow.setAlwaysOnTop(false);
  return true;
});

// ---- 選んだアプリ／ファイルのアイコンを自動取得（「アプリ」タイル用）----
// LINEやMicrosoft 365版PowerPointなど、Windowsストア（UWP/Appx）版のアプリは
// デスクトップの.lnkが実体のexeではなく「explorer.exe shell:AppsFolder\...」を
// 指しているため、Electron標準のapp.getFileIcon()では実アイコンが取得できず、
// 汎用の「アイコンなしショートカット」画像になってしまう。
// そこでまずPowerShell(get-icon.ps1)で.lnkの中身を調べ、必要なら
// shell:AppsFolder\<パッケージID> 形式に変換したうえでIShellItemImageFactory
// 経由の高解像度アイコン取得を試み、失敗した場合のみ従来の方法にフォールバックする。
function getRobustFileIconDataUrl(targetPath, size) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ICON_SCRIPT_PATH, "-Path", targetPath, "-Size", String(size || 256)],
      { maxBuffer: 20 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve(null);
        const b64 = String(stdout || "").trim();
        resolve(b64 ? `data:image/png;base64,${b64}` : null);
      }
    );
  });
}
ipcMain.handle("shell:getFileIcon", async (event, targetPath) => {
  try {
    if (!targetPath || !fs.existsSync(targetPath)) return null;
    if (process.platform === "win32") {
      const robust = await getRobustFileIconDataUrl(targetPath, 256);
      if (robust) return robust;
    }
    const icon = await app.getFileIcon(targetPath, { size: "large" });
    if (!icon || icon.isEmpty()) return null;
    return icon.toDataURL();
  } catch (e) {
    return null;
  }
});

// ---- タイマー専用のミニウィンドウ ----
// ・ハンバーガーメニューなしのシンプルな専用画面
// ・ロック（常に最前面）は既定でオン
// ・鳴ったら音でお知らせする（音自体はレンダラー側でWeb Audioにより生成）
let timerWindow = null;
let timerAlwaysOnTopEnabled = true; // タイマー画面側のロック状態をメインプロセス側でも把握しておく
let timerSuspendReassert = false; // ネイティブの色選択ポップアップ表示中など、一時的にロック再適用を止めるためのフラグ
function createOrShowTimerWindow(seconds, opts) {
  // スマホ接続中は、Launch-0以外を開かない。ただし、スマホからタイマーのボタンを押したとき（Launch-0の中からの要求）は、PCでタイマー画面を開く
  if (remoteActive && !(opts && opts.fromLaunch0)) return;
  if (timerWindow && !timerWindow.isDestroyed()) {
    timerWindow.show();
    timerWindow.focus();
    try { timerWindow.moveTop(); } catch (e) { /* 無視 */ }
    if (seconds) timerWindow.webContents.send("timer:start", Math.max(1, Math.round(Number(seconds))));
    return;
  }
  timerWindow = new BrowserWindow({
    width: 380, // ハンバーガーメニューを開いても、横のスクロールバーが出ないように、少し広くした
    height: 470,
    minWidth: 300,
    minHeight: 340,
    resizable: true, // ウィンドウ比率に応じて文字サイズが追従するようにするため、サイズ変更を許可
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true, // ロックの初期設定はオン
    frame: false,
    show: false,
    title: "タイマー",
    icon: process.platform === "win32" ? path.join(__dirname, "assets", "icon.ico") : undefined,
    webPreferences: {
      preload: path.join(__dirname, "timer-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      autoplayPolicy: "no-user-gesture-required", // タイマーが鳴る時点では、操作の直後とは限らないため
    },
  });
  timerWindow.setMenuBarVisibility(false);
  timerWindow.loadFile("timer.html");
  timerWindow.once("ready-to-show", () => { timerWindow.show(); try { timerWindow.moveTop(); } catch (e) { /* 無視 */ } });
  // 常に最前面ロック中でも、このウィンドウ自身が開くネイティブの色選択ポップアップなどが
  // 裏に隠れてしまわないよう、メインウィンドウと同じ仕組み（一時停止→再フォーカスで再適用）を用意する。
  timerWindow.on("blur", () => {
    if (timerAlwaysOnTopEnabled && timerWindow && !timerSuspendReassert) {
      timerWindow.setAlwaysOnTop(true, "screen-saver");
    }
  });
  timerWindow.on("focus", () => {
    if (timerSuspendReassert) {
      timerSuspendReassert = false;
      if (timerAlwaysOnTopEnabled && timerWindow) timerWindow.setAlwaysOnTop(true, "screen-saver");
    }
  });
  // 時間の指定がある場合だけ強制的にその時間で開始する。指定がなければ、
  // タイマー画面側が自分の状態（前回の続き・既定の5分）をそのまま復元する。
  if (seconds) {
    timerWindow.webContents.once("did-finish-load", () => {
      timerWindow.webContents.send("timer:start", Math.max(1, Math.round(Number(seconds))));
    });
  }
  timerWindow.on("closed", () => { timerWindow = null; broadcastTimerState(); });
  broadcastTimerState();
}
ipcMain.handle("timer:open", (event, seconds) => {
  createOrShowTimerWindow(seconds, { fromLaunch0: isLaunch0Sender(event) });
  return true;
});
ipcMain.on("timer:setAlwaysOnTop", (event, val) => {
  timerAlwaysOnTopEnabled = !!val;
  if (timerWindow && !timerWindow.isDestroyed()) timerWindow.setAlwaysOnTop(!!val, "screen-saver");
});
ipcMain.handle("timer:suspendAlwaysOnTop", () => {
  timerSuspendReassert = true;
  if (timerWindow && !timerWindow.isDestroyed()) timerWindow.setAlwaysOnTop(false);
  return true;
});
// タイマー画面が開いているかを、ボタンのある画面すべてに知らせる（開いている間は、タイマーのボタンを少し暗くする。押せなくはならない）
function timerIsOpen() { return !!(timerWindow && !timerWindow.isDestroyed()); }
function broadcastTimerState() {
  const open = timerIsOpen();
  for (const w of [mainWindow, launch0Window, ...pageWindows.values()]) {
    try { if (w && !w.isDestroyed()) w.webContents.send("timer:state", open); } catch (e) { /* 無視 */ }
  }
}
ipcMain.handle("timer:isOpen", () => timerIsOpen());
ipcMain.on("timer:minimize", () => {
  if (timerWindow && !timerWindow.isDestroyed()) timerWindow.minimize();
});
ipcMain.on("timer:close", () => {
  if (timerWindow && !timerWindow.isDestroyed()) timerWindow.close();
});

// ---- 「使い方」専用のミニウィンドウ ----
// ・テキストのみのシンプルな専用画面（ハンバーガーメニューなし）
// ・ロック（常に最前面）は、メインウィンドウと同じ仕様で既定オフ
let guideWindow = null;
function createOrShowGuideWindow() {
  if (remoteActive) return;
  if (guideWindow && !guideWindow.isDestroyed()) {
    guideWindow.show();
    guideWindow.focus();
    return;
  }
  guideWindow = new BrowserWindow({
    width: 420,
    height: 480,
    minWidth: 280,
    minHeight: 260,
    resizable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false, // メインウィンドウと同じく、ロックの初期設定はオフ
    frame: false,
    show: false,
    title: "使い方",
    icon: process.platform === "win32" ? path.join(__dirname, "assets", "icon.ico") : undefined,
    webPreferences: {
      preload: path.join(__dirname, "guide-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  guideWindow.setMenuBarVisibility(false);
  guideWindow.loadFile("guide.html");
  guideWindow.once("ready-to-show", () => guideWindow.show());
  guideWindow.on("closed", () => { guideWindow = null; });
}
ipcMain.handle("guide:open", () => {
  createOrShowGuideWindow();
  return true;
});
// 「使い方」と「スマホから操作の手順」は同じ部品（guide-preload.js）を使うので、
// ロック・閉じるは、押したウィンドウ自身に対して行う。
ipcMain.on("guide:setAlwaysOnTop", (event, val) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (w && !w.isDestroyed()) w.setAlwaysOnTop(!!val, "screen-saver");
});
ipcMain.on("guide:close", (event) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (w && !w.isDestroyed()) w.close();
});

// ---- 「スマホから操作の手順（Tailscaleの導入手順）」専用のミニウィンドウ ----
// ・「使い方」と同じ作り（テキストのみ・ハンバーガーメニューなし）。ロック（常に最前面）は既定オフ
let setupGuideWindow = null;
function createOrShowSetupGuideWindow() {
  if (remoteActive) return;
  if (setupGuideWindow && !setupGuideWindow.isDestroyed()) {
    setupGuideWindow.show();
    setupGuideWindow.focus();
    return;
  }
  setupGuideWindow = new BrowserWindow({
    width: 460,
    height: 560,
    minWidth: 280,
    minHeight: 260,
    resizable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false,
    frame: false,
    show: false,
    title: "スマホから操作の手順",
    icon: process.platform === "win32" ? path.join(__dirname, "assets", "icon.ico") : undefined,
    webPreferences: {
      preload: path.join(__dirname, "guide-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  setupGuideWindow.setMenuBarVisibility(false);
  setupGuideWindow.loadFile("setup-guide.html");
  setupGuideWindow.once("ready-to-show", () => setupGuideWindow.show());
  setupGuideWindow.on("closed", () => { setupGuideWindow = null; });
}
ipcMain.handle("guide:openSetup", () => {
  createOrShowSetupGuideWindow();
  return true;
});

// ---- ショートカットの一覧（一覧を見るだけの別ウィンドウ）----
let shortcutsWindow = null;
function createOrShowShortcutsWindow() {
  if (remoteActive) return;
  if (shortcutsWindow && !shortcutsWindow.isDestroyed()) {
    shortcutsWindow.show();
    shortcutsWindow.focus();
    return;
  }
  shortcutsWindow = new BrowserWindow({
    width: 560,
    height: 620,
    minWidth: 380,
    minHeight: 320,
    resizable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false,
    frame: false,
    show: false,
    title: "ショートカットの一覧",
    icon: process.platform === "win32" ? path.join(__dirname, "assets", "icon.ico") : undefined,
    webPreferences: {
      preload: path.join(__dirname, "shortcuts-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  shortcutsWindow.setMenuBarVisibility(false);
  shortcutsWindow.loadFile("shortcuts.html");
  shortcutsWindow.once("ready-to-show", () => { if (shortcutsWindow && !shortcutsWindow.isDestroyed()) shortcutsWindow.show(); });
  shortcutsWindow.on("closed", () => { shortcutsWindow = null; });
}
ipcMain.handle("shortcuts:open", () => {
  createOrShowShortcutsWindow();
  return true;
});
// 一覧に必要なデータ（ボタンと画面数）。読むだけで、何も変更しない。
ipcMain.handle("shortcuts:getData", () => {
  const settings = loadSettings();
  const pageCount = Math.max(1, Math.min(6, Number(settings && settings.pageCount) || 1));
  return { tiles: loadTiles(), pageCount };
});
ipcMain.on("shortcuts:setAlwaysOnTop", (event, val) => {
  if (shortcutsWindow && !shortcutsWindow.isDestroyed()) shortcutsWindow.setAlwaysOnTop(!!val, "screen-saver");
});
ipcMain.on("shortcuts:minimize", () => {
  if (shortcutsWindow && !shortcutsWindow.isDestroyed()) shortcutsWindow.minimize();
});
ipcMain.on("shortcuts:close", () => {
  if (shortcutsWindow && !shortcutsWindow.isDestroyed()) shortcutsWindow.close();
});

// ---- マイクの記録（一覧を見て、予約の取り消しなどができる別ウィンドウ）----
let micRecordsWindow = null;
function createOrShowMicRecordsWindow() {
  if (remoteActive) return;
  if (micRecordsWindow && !micRecordsWindow.isDestroyed()) {
    micRecordsWindow.show();
    micRecordsWindow.focus();
    return;
  }
  micRecordsWindow = new BrowserWindow({
    width: 820,
    height: 640,
    minWidth: 640, // これより狭いと、右の列（保存の残り・操作ボタン）が見切れる
    minHeight: 360,
    resizable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: false,
    frame: false,
    show: false,
    title: "マイクの記録",
    icon: process.platform === "win32" ? path.join(__dirname, "assets", "icon.ico") : undefined,
    webPreferences: {
      preload: path.join(__dirname, "mic-records-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  micRecordsWindow.setMenuBarVisibility(false);
  micRecordsWindow.loadFile("mic-records.html");
  micRecordsWindow.once("ready-to-show", () => { if (micRecordsWindow && !micRecordsWindow.isDestroyed()) micRecordsWindow.show(); });
  micRecordsWindow.on("closed", () => { micRecordsWindow = null; updateMicPollSpeed(); });
  micRecordsWindow.on("show", updateMicPollSpeed);
  micRecordsWindow.on("hide", updateMicPollSpeed);
  micRecordsWindow.on("minimize", updateMicPollSpeed);
  micRecordsWindow.on("restore", updateMicPollSpeed);
}
// 画面に出す一覧を作る（読むだけ）。接続中かどうかは、いまの読み取りで、最後の状態は、記録から。
function buildMicRecordsData() {
  const now = Date.now();
  const st = loadMicStore();
  try { if (micRecords.expire(st, now).length) scheduleMicStoreSave(); } catch (e) { /* 無視 */ }
  const snap = micManager.snapshot();
  const liveOk = !!(snap && snap.ok && !snap.stale);
  const live = new Map((snap && Array.isArray(snap.devices) ? snap.devices : []).filter(micCore.isActive).map((d) => [d.id, d]));
  const tiles = loadTiles();
  const settings = loadSettings();
  const pageCount = Math.max(1, Math.min(6, Number(settings && settings.pageCount) || 1));
  const rows = st.records.map((r) => {
    const d = live.get(r.id);
    const connected = liveOk ? !!d : null; // null＝いまは読めていない（不明）
    const muted = d && liveOk ? (d.muted === true ? true : d.muted === false ? false : null) : r.lastMuted;
    const bindings = [];
    for (const t of Array.isArray(tiles) ? tiles : []) {
      if (!t || typeof t !== "object") continue;
      const page = (Number(t.pageIndex) || 0) + 1;
      const label = String(t.name || "（名前なし）").slice(0, 60);
      const visit = (x, inSub) => {
        if (!x || typeof x !== "object") return;
        if (x.type === "micdev" && !inSub && x.micDeviceId === r.id) bindings.push({ page, tile: label, kind: "one", excluded: false });
        else if (x.type === "mic") bindings.push({ page, tile: label + (inSub ? "（マルチ操作）" : ""), kind: "all", excluded: Array.isArray(x.micExcludeIds) && x.micExcludeIds.includes(r.id) });
      };
      visit(t, false);
      if (Array.isArray(t.subActions)) t.subActions.forEach((x) => visit(x, true));
    }
    return { id: r.id, name: r.name, connected, muted, lastSeen: r.lastSeen, remainingDays: micRecords.remainingDays(r, now), reserved: r.reserved === true, bindings };
  });
  const rank = (x) => (x.connected === true ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (b.lastSeen || 0) - (a.lastSeen || 0));
  return { ok: true, now, pageCount, liveOk, rows, guideOpen: st.ui.guideOpen !== false };
}
function micRecordsChanged() {
  scheduleMicStoreSave();
  applyMicConfig(loadTiles()); // 予約が増減すると、マイクの確認が要るかどうかも変わる
}
ipcMain.handle("micRecords:open", () => { createOrShowMicRecordsWindow(); return true; });
ipcMain.handle("micRecords:get", () => { try { return buildMicRecordsData(); } catch (e) { return { ok: false, rows: [] }; } });
ipcMain.handle("micRecords:remove", (event, id) => {
  if (!micRecords.isSafeId(id)) return { ok: false };
  const ok = micRecords.removeRecord(loadMicStore(), id);
  if (ok) micRecordsChanged();
  return { ok };
});
ipcMain.handle("micRecords:cancelReserve", (event, id) => {
  if (!micRecords.isSafeId(id)) return { ok: false };
  const ok = micRecords.cancelReservation(loadMicStore(), id);
  if (ok) micRecordsChanged();
  return { ok };
});
ipcMain.handle("micRecords:extend", (event, id) => {
  if (!micRecords.isSafeId(id)) return { ok: false };
  const ok = micRecords.extend(loadMicStore(), id, Date.now());
  if (ok) scheduleMicStoreSave();
  return { ok };
});
ipcMain.handle("micRecords:setGuideOpen", (event, open) => {
  loadMicStore().ui.guideOpen = open !== false;
  scheduleMicStoreSave();
  return { ok: true };
});
ipcMain.on("micRecords:setAlwaysOnTop", (event, val) => {
  if (micRecordsWindow && !micRecordsWindow.isDestroyed()) micRecordsWindow.setAlwaysOnTop(!!val, "screen-saver");
});
ipcMain.on("micRecords:minimize", () => {
  if (micRecordsWindow && !micRecordsWindow.isDestroyed()) micRecordsWindow.minimize();
});
ipcMain.on("micRecords:close", () => {
  if (micRecordsWindow && !micRecordsWindow.isDestroyed()) micRecordsWindow.close();
});

// ---- フォルダ選択ダイアログ ----
ipcMain.handle("dialog:pickFolder", async (event) => {
  // 押した画面を親にする（2ページ目以降の画面から押しても、その画面の前に出る）
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const options = { properties: ["openDirectory"] };
  const result = await runDialogOnTop(win, (w) => (w ? dialog.showOpenDialog(w, options) : dialog.showOpenDialog(options)));
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// ---- グローバルショートカット ----
// 起動用ショートカット（ボタンに登録するキー）をOSに登録する。
// 全ウィンドウ（メイン＋ページ別画面）が同じ一覧を送ってくるため、
//  ・一覧が前回と同じで、登録に失敗したキーも無いときは、登録し直さない（無駄な解除・再登録をしない）
//  ・同じキーが一覧に2回あっても、先に出てきたほうだけ登録し、残りは「登録できなかったキー」として返す
const activeHotkeys = new Map(); // 小文字にしたキー → { id, accelerator, callback }
// ============================================================================
// Launch-0（スマホから操作する）
//  ・開く：画面1〜6・タイマー・使い方などをすべて閉じ、Launch-0のウィンドウだけを開く
//  ・接続中：PCで開いているのはLaunch-0だけ。ショートカットキー（グローバル）は止める
//  ・終わる：サーバーを止め、Launch-0を閉じて、画面1を表示する
//  ・通信そのものは remote.js、画面は launch0.js（index.html?mode=launch0）
// ============================================================================
function focusLaunch0IfActive() {
  if (!remoteActive) return false;
  if (launch0Window && !launch0Window.isDestroyed()) {
    if (launch0Window.isMinimized()) launch0Window.restore();
    launch0Window.show();
    launch0Window.focus();
  }
  return true; // Launch-0を開いている間は、メイン画面は出さない
}
function isLaunch0Sender(event) {
  return !!(launch0Window && !launch0Window.isDestroyed() && event && event.sender === launch0Window.webContents);
}
function sendToLaunch0(channel, payload) {
  try {
    if (launch0Window && !launch0Window.isDestroyed()) launch0Window.webContents.send(channel, payload);
  } catch (e) { /* 無視 */ }
}
function ensureRemote() {
  if (remote) return remote;
  if (!tsClient) tsClient = tailscale.createClient();
  remote = createRemote({
    mobileHtmlPath: path.join(__dirname, "mobile.html"),
    appVersion: app.getVersion(),
    tailscale: tsClient,
    getPass: () => loadPassRecord(),
    emit: (evt) => {
      if (evt.type === "tap") rememberForegroundWindowAsExternal(); // ズーム・画面分割の対象（いま前面にある他アプリ）を記録
      sendToLaunch0("remote:event", evt);
      if (evt.type === "pending" && launch0Window && !launch0Window.isDestroyed()) {
        // 許可の確認に気づけるよう、前面に出して点滅させる
        try { launch0Window.show(); launch0Window.focus(); launch0Window.flashFrame(true); } catch (e) { /* 無視 */ }
      }
      if (evt.type === "ended") setImmediate(() => closeLaunch0(evt.reason));
    },
  });
  return remote;
}
function openLaunch0() {
  if (launch0Window && !launch0Window.isDestroyed()) { focusLaunch0IfActive(); return; }
  launch0Closing = false;
  remoteActive = true;
  unregisterAllHotkeys();
  hideTooltip(true);
  // 大きさ・位置はメイン画面にそろえる
  let size = computeInitialWindowSize();
  let pos = null;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      // 大きさは、メイン画面・画面2以降と同じ「初期サイズ」にする（メイン画面を大きくしていても、そのサイズは引き継がない）。位置だけ引き継ぐ。
      pos = mainWindow.getPosition();
    }
  } catch (e) { /* 既定の大きさのまま */ }
  // 他の画面をすべて閉じる（画面1はトレイに隠すだけ。終了後に再表示する）
  for (const w of [...pageWindows.values()]) { try { if (w && !w.isDestroyed()) w.close(); } catch (e) { /* 無視 */ } }
  for (const w of [timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow]) { try { if (w && !w.isDestroyed()) w.close(); } catch (e) { /* 無視 */ } }
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide(); } catch (e) { /* 無視 */ }

  const win = new BrowserWindow({
    width: size.width, height: size.height,
    x: pos ? pos[0] : undefined, y: pos ? pos[1] : undefined,
    useContentSize: true,
    backgroundColor: "#14161B",
    autoHideMenuBar: true,
    icon: ICON_PATH,
    title: "Launch-0",
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required" },
  });
  launch0Window = win;
  // Launch-0は、外のページを開いたり、再読み込み・開発者ツールで中身を操作したりできないようにする
  // （再読み込みすると、画面の状態だけが消えて、サーバーが動いたままになってしまうため）
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    const k = String(input.key || "").toLowerCase();
    const ctrl = !!(input.control || input.meta);
    if (k === "f5" || k === "f12" || (ctrl && k === "r") || (ctrl && input.shift && (k === "i" || k === "j" || k === "c"))) e.preventDefault();
  });
  win.loadFile("index.html", { query: { mode: "launch0" } });
  win.once("ready-to-show", () => { if (!win.isDestroyed()) win.show(); });
  // ロックの初期状態は、画面1と同じ
  launch0Locked = isPageLocked(loadSettings(), 0);
  if (launch0Locked) win.setAlwaysOnTop(true, "screen-saver");
  win.on("blur", () => {
    // スマホから開いたタイマー画面がフォーカスを持っている間は、Launch-0が前面を取り戻さない（タイマー画面が裏に隠れないように）
    const timerHasFocus = !!(timerWindow && !timerWindow.isDestroyed() && timerWindow.isFocused());
    if (launch0Locked && !win.isDestroyed() && !timerHasFocus) win.setAlwaysOnTop(true, "screen-saver");
    rememberForegroundWindowAsExternal();
  });
  win.on("focus", handleAnyWindowFocus);
  win.on("close", (event) => {
    if (launch0Window !== win || launch0Closing || app.isQuitting) return;
    // 実行中の操作があるあいだは閉じない（途中で止まると、PCで中途半端な状態になるため）
    if (remote && remote.isBusy()) {
      event.preventDefault();
      dialog.showMessageBox(win, { type: "info", buttons: ["OK"], title: "Launch-0", message: "スマホからの操作を実行中です。完了するまで閉じられません。" }).catch(() => {});
      return;
    }
    const st = remote ? remote.status() : null;
    if (st && st.session && st.session.state === "active") {
      // 接続中にうっかり閉じてしまわないよう確認する
      event.preventDefault();
      dialog.showMessageBox(win, {
        type: "question", buttons: ["切断して閉じる", "キャンセル"], defaultId: 1, cancelId: 1,
        title: "Launch-0", message: "スマホとの接続を切断して、Launch-0を閉じますか？",
      }).then((r) => { if (r.response === 0) closeLaunch0("closed"); }).catch(() => {});
    }
  });
  win.on("closed", () => {
    if (launch0Window === win) { launch0Window = null; closeLaunch0("closed", { force: true }); }
  });
  // PCがスリープ・休止・画面ロックしても、切断はしない。スマホには「PCがロックされています」と知らせ、ボタンを使えなくする。
  // 戻ったときの扱い（15分未満は自動で復帰／15分以上はLaunch-pass／30分超は切断）は remote.js が行う。
  // ※スリープと休止は、Electronの通知（suspend）では区別できない。休止から戻った場合は、復帰後の接続の確認で、つながらなければ切断になる。
  // ※再起動・シャットダウン・ログオフは、アプリが終了するときに切断する（will-quit）。
  pcSuspended = false; pcLocked = false;
  const syncAway = () => {
    if (!remote) return;
    try { if (pcSuspended || pcLocked) remote.pcAway(pcSuspended ? "sleep" : "lock"); else remote.pcBack(); } catch (e) { /* 無視 */ }
  };
  const onSuspend = () => { pcSuspended = true; syncAway(); };
  const onResume = () => { pcSuspended = false; syncAway(); };
  const onLock = () => { pcLocked = true; syncAway(); };
  const onUnlock = () => { pcLocked = false; syncAway(); };
  powerMonitor.on("suspend", onSuspend);
  powerMonitor.on("resume", onResume);
  powerMonitor.on("lock-screen", onLock);
  powerMonitor.on("unlock-screen", onUnlock);
  launch0PowerHandlers.push(["suspend", onSuspend], ["resume", onResume], ["lock-screen", onLock], ["unlock-screen", onUnlock]);
}
let pcSuspended = false, pcLocked = false; // PCがスリープ・休止中／画面ロック中
const launch0PowerHandlers = [];
function closeLaunch0(reason, opts) {
  if (launch0Closing) return;
  // スマホから実行中の操作（特にマルチ操作）は、Launch-0の中で動いている。ここで閉じると途中で止まってしまうので、
  // 終わるまで待ってから閉じる（接続は先に切れていてもよい）。固まった場合は、remote.js側の上限時間で解除される。
  const force = !!(opts && opts.force) || app.isQuitting;
  if (!force && remote && remote.isBusy() && launch0Window && !launch0Window.isDestroyed()) {
    if (!launch0PendingClose) launch0PendingClose = reason;
    sendToLaunch0("remote:event", { type: "closing-wait" });
    if (!launch0BusyTimer) {
      launch0BusyTimer = setInterval(() => {
        if (remote && remote.isBusy() && launch0Window && !launch0Window.isDestroyed()) return;
        clearInterval(launch0BusyTimer);
        launch0BusyTimer = null;
        const r = launch0PendingClose || "closed";
        launch0PendingClose = null;
        closeLaunch0(r, { force: true });
      }, 300);
    }
    return;
  }
  if (launch0BusyTimer) { clearInterval(launch0BusyTimer); launch0BusyTimer = null; }
  launch0PendingClose = null;
  launch0ExecDepth = 0; launch0ExecRestore = null;
  launch0Closing = true;
  try { if (remote) remote.shutdown(reason); } catch (e) { /* 無視 */ }
  for (const [ev, h] of launch0PowerHandlers) { try { powerMonitor.removeListener(ev, h); } catch (e) { /* 無視 */ } }
  launch0PowerHandlers.length = 0;
  const w = launch0Window;
  launch0Window = null;
  if (w && !w.isDestroyed()) { try { w.destroy(); } catch (e) { /* 無視 */ } }
  // スマホから開いたタイマー画面は、接続が終わるとき（Launch-0を閉じるとき）に、確認なしで閉じる
  if (timerWindow && !timerWindow.isDestroyed()) { try { timerWindow.close(); } catch (e) { /* 無視 */ } }
  remoteActive = false;
  launch0Locked = false;
  lastHotkeySignature = null; // 止めていたショートカットキーを、あらためて登録できるようにする
  registerLaunch0Hotkey();
  if (app.isQuitting) return;
  // 画面1を表示する（他の画面は元に戻さない）
  try {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
    const target = mainWindow;
    const notify = () => {
      if (!target || target.isDestroyed()) return;
      target.webContents.send("tiles:changed"); // ショートカットキーの登録をやり直す
      target.webContents.send("settings:changed");
      target.webContents.send("launch0:ended", reason);
    };
    if (target.webContents.isLoading()) target.webContents.once("did-finish-load", notify);
    else notify();
  } catch (e) { /* 無視 */ }
  try { updater.onRemoteClosed(); } catch (e) { /* 無視 */ } // 後回しにした更新の案内を出す
}

ipcMain.handle("launch0:open", () => {
  if (remoteActive) { focusLaunch0IfActive(); return true; }
  try {
    openLaunch0();
  } catch (e) {
    // 開けなかったときは、状態を元に戻して画面1を表示する
    try { closeLaunch0("error", { force: true }); } catch (e2) { /* 無視 */ }
    return false;
  }
  return true;
});
ipcMain.handle("launch0:init", (event) => {
  if (!isLaunch0Sender(event)) return null;
  // 画面が（何かの理由で）読み込み直された場合、前の状態は失われているので、動いている通信は安全のため止める
  if (remote && remote.status().running) { try { remote.shutdown("closed"); } catch (e) { /* 無視 */ } }
  return { locked: launch0Locked };
});
ipcMain.handle("launch0:setLock", (event, flag) => {
  if (!isLaunch0Sender(event)) return false;
  launch0Locked = !!flag;
  try { launch0Window.setAlwaysOnTop(launch0Locked, launch0Locked ? "screen-saver" : "normal"); } catch (e) { /* 無視 */ }
  return launch0Locked;
});
ipcMain.handle("launch0:close", (event, reason) => {
  if (!isLaunch0Sender(event)) return false;
  // 操作の実行中は、完了するまで閉じられない
  if (remote && remote.isBusy()) return false;
  const r = reason === "cancel" ? "cancel" : "user-pc";
  setImmediate(() => closeLaunch0(r));
  return true;
});
// ---- Launch-pass（4桁の数字）：PCで決める。平文では保存せず、ソルト付きハッシュだけを保存する ----
const PASS_FILE = path.join(app.getPath("userData"), "launch0-pass.json");
let passRecordCache;
function loadPassRecord() {
  if (passRecordCache !== undefined) return passRecordCache;
  try {
    const j = JSON.parse(fs.readFileSync(PASS_FILE, "utf-8"));
    passRecordCache = j && j.v === 1 && /^[0-9a-f]{32}$/.test(String(j.salt)) && /^[0-9a-f]{64}$/.test(String(j.hash)) ? { v: 1, salt: j.salt, hash: j.hash } : null;
  } catch (e) { passRecordCache = null; }
  return passRecordCache;
}
ipcMain.handle("launch0:passStatus", (event) => (isLaunch0Sender(event) ? { set: !!loadPassRecord() } : null));
ipcMain.handle("launch0:setPass", (event, pass) => {
  if (!isLaunch0Sender(event)) return { ok: false, error: "denied" };
  if (remote && remote.status().running) return { ok: false, error: "running" }; // 接続の準備中・接続中は変えられない（接続の前に決める）
  if (typeof pass !== "string" || !PASS_RE.test(pass)) return { ok: false, error: "format" };
  try {
    const rec = makePassRecord(pass);
    const tmp = PASS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(rec), { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(tmp, PASS_FILE);
    passRecordCache = rec;
    resetPassState();
    return { ok: true };
  } catch (e) { return { ok: false, error: "write" }; }
});
ipcMain.handle("remote:start", async (event, args) => {
  if (!isLaunch0Sender(event)) return { error: "denied" };
  try {
    return await ensureRemote().start(args || {});
  } catch (e) {
    const m = e && e.message ? String(e.message) : "";
    return { error: m === "no-lan" || m === "no-pass" || m === "tailscale-unavailable" || /^ts-[a-z-]+$/.test(m) ? m : "failed" };
  }
});
// Tailscaleの状態（入っているか・動いているか・このPCのアカウントなど）。画面に出す最小限の情報だけ返す
ipcMain.handle("launch0:tsStatus", async (event) => {
  if (!isLaunch0Sender(event)) return null;
  try {
    if (!tsClient) tsClient = tailscale.createClient();
    const st = await tsClient.status();
    if (!st.ok) return { ok: false, reason: st.reason || "error" };
    return { ok: true, ip: st.selfIp, selfName: st.selfName, login: st.login, display: st.display, tailnet: st.tailnet };
  } catch (e) {
    return { ok: false, reason: "error" };
  }
});
// ---- Windowsファイアウォール：Tailscale用の許可の確認・追加（追加は管理者の確認が出る） ----
// 開発時(npm start)とインストール版で、規則名を分ける（実行ファイルが違うため、互いに上書きしないように）
const FW_RULE_NAME = "Launch-K Launch-0 (Tailscale)" + (app.isPackaged ? "" : " (dev)");
const FW_SAVED_PATH_FILE = path.join(app.getPath("userData"), "launch0-fw.json"); // 規則を追加したときの実行ファイルの場所（netsh の出力が文字化けしても判定できるよう、控えておく）
function fwSavedPath() {
  try { return String(JSON.parse(fs.readFileSync(FW_SAVED_PATH_FILE, "utf-8")).program || ""); } catch (e) { return ""; }
}
function fwNormPath(t) { return String(t || "").replace(/\//g, "\\").toLowerCase(); }
// 規則の状態：exists=規則がある／pathOk=その規則が「いまの実行ファイル」を指している
// 判定は、netsh の出力に今の実行ファイルの場所が含まれるか（日本語環境のため UTF-8 と Shift_JIS の両方で読む）。
// 読めなかった場合に備え、規則を追加したときに控えた場所とも照らし合わせる。見出しの文言（言語で変わる）には頼らない。
function fwRuleStatus() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ exists: false, pathOk: false });
    execFile("netsh", ["advfirewall", "firewall", "show", "rule", "name=" + FW_RULE_NAME, "verbose"], { windowsHide: true, timeout: 8000, encoding: "buffer" }, (err, stdout) => {
      if (err) return resolve({ exists: false, pathOk: false });
      const want = fwNormPath(process.execPath);
      const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || ""));
      let hit = false;
      for (const enc of ["utf-8", "shift_jis"]) {
        try { if (fwNormPath(new TextDecoder(enc).decode(buf)).includes(want)) { hit = true; break; } } catch (e) { /* 次の読み方へ */ }
      }
      if (!hit && fwNormPath(fwSavedPath()) === want) hit = true;
      // 日本語以外のWindowsで、ユーザー名に漢字などがあり、出力が文字化けして読めないときの最後の手段：
      // 日本語（ASCII以外）の部分を取り除いた「骨組み」（例：c:\users\\appdata\local\programs\launch-k\launch-k.exe）が含まれていれば、合っているとみなす。
      // （実際は合っているのに、「場所が違います」と誤って警告しないため）
      if (!hit && /[^\x00-\x7f]/.test(want)) {
        const skeleton = (t) => t.replace(/[^\x00-\x7f]/g, "");
        const wantSk = skeleton(want);
        for (const enc of ["utf-8", "shift_jis", "latin1"]) {
          try { if (skeleton(fwNormPath(new TextDecoder(enc).decode(buf))).includes(wantSk)) { hit = true; break; } } catch (e) { /* 次へ */ }
        }
      }
      resolve({ exists: true, pathOk: hit });
    });
  });
}
ipcMain.handle("launch0:fwCheck", async (event) => {
  if (!isLaunch0Sender(event)) return null;
  const st = await fwRuleStatus();
  return { supported: process.platform === "win32", exists: st.exists, pathOk: st.pathOk };
});
ipcMain.handle("launch0:fwAdd", async (event) => {
  if (!isLaunch0Sender(event)) return { ok: false };
  if (process.platform !== "win32") return { ok: false };
  // このアプリが、Tailscaleの番号帯（100.64.0.0/10）の中だけで受け付ける規則を1つ用意する。固定の文字列だけを使う。
  // すでに同名の規則があれば「削除せずに」実行ファイルの場所などを書き換える（途中でやめても、元の規則が消えない）。無ければ追加する。
  // 管理者の確認（UAC）は1回だけ。結果は「終了コード」で受け取る（管理者権限のスクリプトが、一般ユーザーが書き換えられる場所にファイルを書くことはしない）。
  const q = (a) => "'" + String(a).replace(/'/g, "''") + "'";
  const setArgs = ["advfirewall", "firewall", "set", "rule", 'name="' + FW_RULE_NAME + '"', "new", 'program="' + process.execPath + '"', "localip=100.64.0.0/10", "remoteip=100.64.0.0/10", "profile=any", "enable=yes"];
  const addArgs = ["advfirewall", "firewall", "add", "rule", 'name="' + FW_RULE_NAME + '"', "dir=in", "action=allow", "protocol=TCP", 'program="' + process.execPath + '"', "localip=100.64.0.0/10", "remoteip=100.64.0.0/10", "profile=any", "enable=yes"];
  const inner =
    "$ErrorActionPreference='Stop'; $code=1; try { " +
    "$p = Start-Process -FilePath netsh -ArgumentList @(" + setArgs.map(q).join(",") + ") -Wait -PassThru -WindowStyle Hidden; $code = $p.ExitCode; " +
    "if ($code -ne 0) { $r = Start-Process -FilePath netsh -ArgumentList @(" + addArgs.map(q).join(",") + ") -Wait -PassThru -WindowStyle Hidden; $code = $r.ExitCode } " +
    "} catch { $code = 1 }; exit $code";
  const encoded = Buffer.from(inner, "utf16le").toString("base64");
  // 管理者側の終了コードを、そのまま外側の終了コードにする。UACで「いいえ」を選ぶと Start-Process が失敗して、0以外で終わる
  const cmd = "$p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','" + encoded + "'); exit $p.ExitCode";
  const succeeded = await new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], { windowsHide: true, timeout: 60000 }, (err) => resolve(!err));
  });
  // 0以外で終わった・管理者の確認で「いいえ」・時間切れのときは、失敗（このとき元の規則は変わらない）
  if (!succeeded) return { ok: false };
  try { fs.writeFileSync(FW_SAVED_PATH_FILE, JSON.stringify({ program: process.execPath }), "utf-8"); } catch (e) { /* 控えが書けなくても、規則自体は有効 */ }
  const st = await fwRuleStatus();
  return { ok: st.exists };
});
// ---- スマホから実行する間だけ、Launch-0を前面から外す ----
// マルチ操作や画面分割は「いま前面にあるウィンドウ」にキーを送る。Launch-0が前面に残っていると、
// Launch-0自身が分割・移動されてしまうので、実行の間だけ最小化し、終わったら（前面を奪わずに）元に戻す。
ipcMain.handle("launch0:execMode", async (event, on) => {
  if (!isLaunch0Sender(event)) return false;
  const win = launch0Window;
  if (!win || win.isDestroyed()) return false;
  try {
    if (on) {
      launch0ExecDepth += 1;
      if (launch0ExecDepth === 1) {
        launch0ExecRestore = { top: launch0Locked, minimized: win.isMinimized() };
        win.setAlwaysOnTop(false);
        if (!win.isMinimized()) win.minimize();
        await waitMs(180); // 最小化が反映され、前面が元のアプリに戻るのを待つ
        rememberForegroundWindowAsExternal();
      }
    } else {
      launch0ExecDepth = Math.max(0, launch0ExecDepth - 1);
      if (launch0ExecDepth === 0 && launch0ExecRestore) {
        const r = launch0ExecRestore;
        launch0ExecRestore = null;
        if (!r.minimized) win.showInactive();
        if (r.top) win.setAlwaysOnTop(true, "screen-saver");
      }
    }
  } catch (e) { /* 無視 */ }
  return true;
});
ipcMain.handle("remote:stop", (event) => {
  if (!isLaunch0Sender(event)) return false;
  if (remote) remote.shutdown("closed");
  return true;
});
ipcMain.handle("remote:approve", (event, ok) => (isLaunch0Sender(event) && remote ? remote.approve(!!ok) : false));
ipcMain.handle("remote:pause", (event, flag) => { if (isLaunch0Sender(event) && remote) remote.pause(!!flag); return true; });
ipcMain.handle("remote:extend", (event) => { if (isLaunch0Sender(event) && remote) remote.extend(); return true; });
// 操作の実行中は切断できない。切断した（またはできる）ときtrue、実行中のため断ったときfalse
ipcMain.handle("remote:disconnect", (event) => (isLaunch0Sender(event) && remote ? remote.disconnect("user-pc") : false));
ipcMain.on("remote:tapResult", (event, seq, ok, msg) => {
  if (!isLaunch0Sender(event) || !remote || !Number.isInteger(seq)) return;
  remote.tapResult(seq, !!ok, typeof msg === "string" ? msg : "");
});
ipcMain.on("remote:pushState", (event, state) => {
  if (!isLaunch0Sender(event) || !remote || !state || typeof state !== "object") return;
  const pick = (v) => (v === true ? true : v === false ? false : null);
  const out = { speaker: pick(state.speaker), mic: pick(state.mic) };
  if (typeof state.timer === "boolean") out.timer = state.timer; // タイマー画面が開いているか（スマホのタイマーのボタンを暗くする）
  // サウンドボタンごとの状態（"snd:ボタンID"）と、マイクボタンごとの状態（"mic:ボタンID"）→ サウンドは true/false、マイクは true/false か決まった文字。キーの形と個数を確かめてから通す
  let n = 0;
  for (const k of Object.keys(state)) {
    if (n >= 256) break;
    if (/^snd:[A-Za-z0-9_-]{1,64}$/.test(k) && typeof state[k] === "boolean") { out[k] = state[k]; n += 1; }
    // マイクは、true/false のほかに、決まった7つの文字（muted / open / partial / unknown / none / none_muted＝つながっていない・最後はミュート中 / unselected）だけ通す。
    // ※ launch0.js の l0MicWire が出す文字を増やしたときは、ここにも足す（足し忘れると、スマホに届かない。tools/mic-wiring-selftest.js が確かめる）
    else if (/^mic:[A-Za-z0-9_-]{1,64}$/.test(k) && (typeof state[k] === "boolean" || state[k] === "muted" || state[k] === "open" || state[k] === "partial" || state[k] === "unknown" || state[k] === "none" || state[k] === "none_muted" || state[k] === "unselected")) { out[k] = state[k]; n += 1; }
  }
  remote.pushState(out);
});
// 画像アイコンを、スマホ用に小さなPNGにして返す（保存されているボタンに設定された画像だけ）
ipcMain.handle("launch0:iconData", async (event, tileId, off) => {
  if (!isLaunch0Sender(event)) return "";
  try {
    const t = loadTiles().find((x) => x && x.id === tileId);
    const v = t && t.icon && t.icon.kind === "image" ? (off === true ? t.icon.offValue : t.icon.value) : ""; // off：ミュート中の表示に選んだ画像
    if (typeof v !== "string" || !v) return "";
    if (v.startsWith("data:image/")) return v.length < 700000 ? v : "";
    const ext = path.extname(v).toLowerCase();
    if (ext === ".gif" || ext === ".webp") {
      const st = fs.statSync(v);
      if (st.size > 500 * 1024) return "";
      const buf = fs.readFileSync(v);
      // 拡張子だけでなく、中身が本当にその画像かも確かめる（画像以外のファイルを、スマホへ送らないため）
      const head = buf.slice(0, 4).toString("latin1");
      const okMagic = ext === ".gif" ? head === "GIF8" : head === "RIFF" && buf.slice(8, 12).toString("latin1") === "WEBP";
      if (!okMagic) return "";
      return "data:image/" + ext.slice(1) + ";base64," + buf.toString("base64");
    }
    const img = nativeImage.createFromPath(v);
    if (!img || img.isEmpty()) return "";
    const sz = img.getSize();
    const out = sz.width > 160 ? img.resize({ width: 160, quality: "good" }) : img;
    return "data:image/png;base64," + out.toPNG().toString("base64");
  } catch (e) {
    return "";
  }
});

let lastHotkeySignature = null;
let lastHotkeyFailed = [];
// ショートカットキーの比較用の形：大文字小文字・修飾キーの並び順・別名（Ctrl/Control/CommandOrControl など）の違いを同じものとして扱う
function hotkeyMapKey(accelerator) {
  const parts = String(accelerator || "").split("+").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const mods = new Set();
  let key = "";
  for (const p of parts) {
    if (p === "ctrl" || p === "control" || p === "commandorcontrol" || p === "cmdorctrl") mods.add("control");
    else if (p === "alt" || p === "option") mods.add("alt");
    else if (p === "shift") mods.add("shift");
    else if (p === "meta" || p === "super" || p === "win" || p === "windows" || p === "cmd" || p === "command") mods.add("meta");
    else key = p;
  }
  return [...["control", "alt", "shift", "meta"].filter((m) => mods.has(m)), key].join("+");
}
// Launch-0を開くキー（予約。ボタンには登録できない）。スマホ接続中・Launch-0を開いている間は効かない
const LAUNCH0_HOTKEY = "Control+Shift+Alt+K";
function registerLaunch0Hotkey() {
  try {
    if (remoteActive || app.isQuitting) return;
    if (globalShortcut.isRegistered(LAUNCH0_HOTKEY)) return;
    globalShortcut.register(LAUNCH0_HOTKEY, () => {
      if (remoteActive || app.isQuitting) return;
      try { openLaunch0(); } catch (e) { try { closeLaunch0("error", { force: true }); } catch (e2) { /* 無視 */ } }
    });
  } catch (e) { /* 登録できなくても、ほかの機能は続ける */ }
}
// すべての起動用ショートカットの登録を解除し、記憶もリセットする
function unregisterAllHotkeys() {
  try { globalShortcut.unregisterAll(); } catch (e) { /* 無視 */ }
  activeHotkeys.clear();
  lastHotkeySignature = null;
  lastHotkeyFailed = [];
}
ipcMain.handle("hotkeys:register", (event, list) => {
  if (remoteActive) return []; // スマホ接続中は、起動用ショートカットキー（グローバル）を登録しない
  const clean = [];
  const failed = [];
  const seen = new Set([hotkeyMapKey(LAUNCH0_HOTKEY)]); // Launch-0を開くキーは予約済み（ボタンには登録しない）
  (Array.isArray(list) ? list : []).forEach((item) => {
    if (!item || typeof item.accelerator !== "string" || !item.accelerator) return;
    const key = hotkeyMapKey(item.accelerator);
    if (seen.has(key)) {
      failed.push(item.accelerator); // 同じキーの二重登録
      return;
    }
    seen.add(key);
    clean.push({ id: String(item.id), accelerator: item.accelerator });
  });
  const signature = JSON.stringify(clean.map((c) => [c.id, c.accelerator]).sort());
  if (signature === lastHotkeySignature && lastHotkeyFailed.length === 0 && failed.length === 0) {
    return [];
  }
  try { globalShortcut.unregisterAll(); } catch (e) { /* 無視 */ }
  activeHotkeys.clear();
  clean.forEach(({ id, accelerator }) => {
    try {
      const callback = () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("hotkey:triggered", id);
      };
      const ok = globalShortcut.register(accelerator, callback);
      if (ok) activeHotkeys.set(hotkeyMapKey(accelerator), { id, accelerator, callback });
      else failed.push(accelerator);
    } catch (e) {
      failed.push(accelerator);
    }
  });
  registerLaunch0Hotkey();
  lastHotkeySignature = signature;
  lastHotkeyFailed = failed.slice();
  return failed;
});

// ---- スクリーンショット（範囲を選んで、そのままアイコン／背景に使う）----
// 流れ：Launch-Kの窓を一時的に隠す → 画面を撮る → 全画面の選択用ウィンドウ（capture.html）に
//       固まった画面を出してドラッグで範囲を選ばせる → 切り抜いて用途に合わせて整える → 窓を元に戻す。
//   kind="icon"       : 正方形で選ばせ、最大256pxのPNG(data URL)にする（既存のアプリアイコン取得と同じ形式）。
//   kind="background" : メインウィンドウと同じ縦横比で選ばせ（Shiftで自由）、userData/backgrounds に保存してパスを返す。
const BG_DIR = path.join(app.getPath("userData"), "backgrounds");
const ICON_CAPTURE_SIZE = 256;
const BG_CAPTURE_MAX_WIDTH = 2560;
let captureBusy = false;

function runCaptureSelector(display, jpegDataUrl, aspect, hint) {
  return new Promise((resolve) => {
    const b = display.bounds;
    const sel = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height,
      frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, hasShadow: false, show: false,
      backgroundColor: "#000000",
      webPreferences: {
        preload: path.join(__dirname, "capture-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    sel.setAlwaysOnTop(true, "screen-saver");
    sel.setBounds(b); // 拡大率の異なる別モニターでも位置・大きさがずれないよう、作成後にもう一度指定する
    let settled = false;
    let fallbackTimer = null;
    let guardTimer = null;
    let escOwned = false;       // この範囲選択のためにEscを登録したか（終わったら、登録した分だけ解除する）
    let refocusCount = 0;
    const startedAt = Date.now();
    const CAPTURE_MAX_MS = 120 * 1000; // 何があっても、2分で自動的にキャンセルして元に戻る（操作不能のまま残さない）
    const cancelSel = () => finish(null);
    // Escは「このウィンドウがキー入力を受け取っているとき」だけでなく、PC全体で拾う。
    // アプリのロックの解除などでフォーカスが動いても、Escで必ず戻れるようにするため。
    // （他のショートカットの再登録で unregisterAll されることがあるので、見張りの中で登録し直す）
    const ensureEsc = () => {
      if (settled) return;
      try {
        if (!globalShortcut.isRegistered("Escape")) {
          if (globalShortcut.register("Escape", cancelSel)) escOwned = true;
        }
      } catch (e) { /* 登録できなくても、ウィンドウ内のEsc・フォーカスの取り戻しで戻れる */ }
    };
    const finish = (rect) => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      clearInterval(guardTimer);
      if (escOwned) { try { globalShortcut.unregister("Escape"); } catch (e) { /* 無視 */ } }
      ipcMain.removeListener("capture:done", onDone);
      ipcMain.removeListener("capture:ready", onReady);
      if (!sel.isDestroyed()) sel.destroy();
      resolve(rect || null);
    };
    const showSel = () => { if (!sel.isDestroyed() && !sel.isVisible()) { sel.show(); sel.focus(); } };
    // 見張り：フォーカスや最前面が奪われていたら取り戻す（ロックの解除・他アプリの割り込みなど）。時間切れなら取りやめる。
    guardTimer = setInterval(() => {
      if (settled || sel.isDestroyed()) return;
      if (Date.now() - startedAt > CAPTURE_MAX_MS) { cancelSel(); return; }
      ensureEsc();
      if (!sel.isVisible()) return; // まだ表示前（画像の読み込み待ち）
      try {
        sel.setAlwaysOnTop(true, "screen-saver");
        if (!sel.isFocused() && refocusCount < 60) { refocusCount += 1; sel.show(); sel.focus(); }
      } catch (e) { /* 無視 */ }
    }, 400);
    // ウィンドウ内でのEsc（レンダラーまで届かない場合に備えて、メイン側でも検知する）
    sel.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") { event.preventDefault(); cancelSel(); }
    });
    const onDone = (event, rect) => { if (event.sender === sel.webContents) finish(rect); };
    const onReady = (event) => { if (event.sender === sel.webContents) showSel(); };
    ipcMain.on("capture:done", onDone);
    ipcMain.on("capture:ready", onReady);
    sel.on("closed", () => finish(null));
    // 画像の読み込みが何らかの理由で通知されなくても、操作不能のまま残らないようにする
    fallbackTimer = setTimeout(showSel, 2500);
    sel.webContents.on("did-finish-load", () => {
      sel.webContents.send("capture:init", { image: jpegDataUrl, aspect, hint });
    });
    sel.loadFile("capture.html");
  });
}

ipcMain.handle("capture:screen", async (event, kind) => {
  if (captureBusy) return { error: "すでにスクリーンショットの範囲選択中です" };
  if (kind !== "icon" && kind !== "background") return { error: "不明な用途です" };
  captureBusy = true;

  // 撮影中に映り込まないよう、表示中の自分のウィンドウをいったん隠す。
  // 比率や「編集中の画面に戻す」対象は、呼び出し元のウィンドウ（メイン／ページ別画面）を優先する。
  const callerWin = BrowserWindow.fromWebContents(event.sender);
  const refWin = (callerWin && !callerWin.isDestroyed()) ? callerWin : (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
  const display = refWin ? screen.getDisplayMatching(refWin.getBounds()) : screen.getPrimaryDisplay();
  let aspect = 1;
  if (kind === "background") {
    const [cw, ch] = refWin ? refWin.getContentSize() : [960, 680];
    aspect = ch > 0 ? cw / ch : 960 / 680;
  }
  const hidden = [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, ...pageWindows.values()].filter((w) => w && !w.isDestroyed() && w.isVisible());
  const refWasHidden = !!refWin && hidden.includes(refWin);
  try {
    hideTooltip(true);
    hidden.forEach((w) => w.hide());
    await new Promise((r) => setTimeout(r, 300)); // 画面から実際に消えるのを待つ

    const sf = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: Math.round(display.bounds.width * sf), height: Math.round(display.bounds.height * sf) },
    });
    const idx = screen.getAllDisplays().findIndex((d) => d.id === display.id);
    const source = sources.find((s) => s.display_id === String(display.id)) || sources[idx] || sources[0];
    if (!source || source.thumbnail.isEmpty()) return { error: "画面を取得できませんでした" };
    const thumb = source.thumbnail;

    const hint = kind === "icon"
      ? "ドラッグで正方形の範囲を選択　／　Enterで画面全体　／　Escでキャンセル"
      : "ドラッグで範囲を選択（アプリと同じ比率・Shiftで自由）　／　Enterで画面全体　／　Escでキャンセル";
    const jpeg = "data:image/jpeg;base64," + thumb.toJPEG(88).toString("base64");
    const rect = await runCaptureSelector(display, jpeg, aspect, hint);
    if (!rect) return null; // キャンセル

    const size = thumb.getSize();
    const x = Math.max(0, Math.min(size.width - 1, Math.round(rect.x * size.width)));
    const y = Math.max(0, Math.min(size.height - 1, Math.round(rect.y * size.height)));
    const w = Math.max(1, Math.min(size.width - x, Math.round(rect.w * size.width)));
    const h = Math.max(1, Math.min(size.height - y, Math.round(rect.h * size.height)));
    let img = thumb.crop({ x, y, width: w, height: h });

    if (kind === "icon") {
      // アイコン枠は正方形（object-fit: cover）なので、あらかじめ正方形の中央で切り抜いて表示と一致させる
      const s = img.getSize();
      const side = Math.min(s.width, s.height);
      if (s.width !== s.height) {
        img = img.crop({ x: Math.floor((s.width - side) / 2), y: Math.floor((s.height - side) / 2), width: side, height: side });
      }
      const target = Math.min(ICON_CAPTURE_SIZE, side); // 小さい範囲を無理に拡大しない
      if (side !== target) img = img.resize({ width: target, height: target, quality: "best" });
      return { dataUrl: img.toDataURL() };
    }

    const s = img.getSize();
    if (s.width > BG_CAPTURE_MAX_WIDTH) img = img.resize({ width: BG_CAPTURE_MAX_WIDTH, quality: "best" });
    fs.mkdirSync(BG_DIR, { recursive: true });
    const fileName = `bg-${Date.now()}.png`;
    const filePath = path.join(BG_DIR, fileName);
    fs.writeFileSync(filePath, img.toPNG());
    // 撮り直しのたびにファイルが溜まらないよう、古い背景ファイルを削除する。
    // ただし、ページごとに別々の背景画像を持てるようになったため、他のページで
    // 今まさに使われているファイルまで消してしまわないよう、現在いずれかの
    // ページで参照中のファイル名は削除対象から除外する。
    try {
      const s = loadSettings();
      const inUse = new Set(
        (Array.isArray(s.pageThemes) ? s.pageThemes : [])
          .map((pt) => pt && pt.bgImagePath)
          .filter(Boolean)
          .map((p) => path.basename(p))
      );
      for (const f of fs.readdirSync(BG_DIR)) {
        if (f !== fileName && /^bg-\d+\.png$/.test(f) && !inUse.has(f)) {
          try { fs.unlinkSync(path.join(BG_DIR, f)); } catch {}
        }
      }
    } catch {}
    return { path: filePath };
  } catch (e) {
    return { error: "スクリーンショットに失敗しました：" + (e && e.message ? e.message : e) };
  } finally {
    // 隠していたウィンドウを戻す。呼び出し元のウィンドウは前面に出して、編集中の画面にそのまま戻れるようにする
    hidden.forEach((w) => { if (!w.isDestroyed() && w !== refWin) w.showInactive(); });
    if (refWasHidden && refWin && !refWin.isDestroyed()) { refWin.show(); refWin.focus(); }
    captureBusy = false;
  }
});

// ---- 全画面スクリーンショット（そのまま画像ファイルとして保存）----
// 範囲選択はせず、いまの画面全体を撮って「ピクチャ\Launch-K Screenshots」にPNGで保存する。
// 撮影中はLaunch-Kの窓をいったん隠して映り込まないようにし、終わったら元に戻す。
ipcMain.handle("capture:fullScreenshot", async (event) => {
  if (captureBusy) return { error: "スクリーンショットの処理中です" };
  captureBusy = true;
  const callerWin = BrowserWindow.fromWebContents(event.sender);
  const refWin = (callerWin && !callerWin.isDestroyed()) ? callerWin : (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
  const display = refWin ? screen.getDisplayMatching(refWin.getBounds()) : screen.getPrimaryDisplay();
  // Launch-0（スマホから撮影を実行したとき、前面に出ている）も映り込まないよう隠す
  const hidden = [mainWindow, timerWindow, guideWindow, setupGuideWindow, shortcutsWindow, micRecordsWindow, launch0Window, ...pageWindows.values()].filter((w) => w && !w.isDestroyed() && w.isVisible());
  try {
    hideTooltip(true);
    hidden.forEach((w) => w.hide());
    await new Promise((r) => setTimeout(r, 300)); // 画面から実際に消えるのを待つ
    const sf = display.scaleFactor || 1;
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: Math.round(display.bounds.width * sf), height: Math.round(display.bounds.height * sf) },
    });
    const idx = screen.getAllDisplays().findIndex((d) => d.id === display.id);
    const source = sources.find((s) => s.display_id === String(display.id)) || sources[idx] || sources[0];
    if (!source || source.thumbnail.isEmpty()) return { error: "画面を取得できませんでした" };
    const dir = path.join(app.getPath("pictures"), "Launch-K Screenshots");
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const filePath = path.join(dir, `screenshot-${stamp}.png`);
    fs.writeFileSync(filePath, source.thumbnail.toPNG());
    return { path: filePath };
  } catch (e) {
    return { error: "スクリーンショットに失敗しました：" + (e && e.message ? e.message : e) };
  } finally {
    hidden.forEach((w) => { if (!w.isDestroyed()) w.showInactive(); });
    captureBusy = false;
  }
});

// ---- 全データの初期化（リセット） ----
ipcMain.handle("app:reset", async (event) => {
  // マイク：初期化するとマイクのボタンが無くなり、ミュートしたままのマイクを画面から戻せなくなる。
  // そのため、先に「ミュート解除」だけを行う（ミュートにする操作はしない）。対象は、ボタンにひもづく、接続中のマイクだけ
  // （ボタンのないマイク、Windows側で自分でミュートしたマイクには触らない）。
  // 先に、ボタンにひもづくマイクの設定と定期確認を止めて、初期化のあとにつないだマイクを、勝手に操作しないようにする。
  let micFailed = false;
  let toReserve = [];
  if (process.platform === "win32") {
    const resetSpec = (() => { try { return micCore.micRemovalSpec(loadTiles(), [], false); } catch (e) { return null; } })();
    // 初期化で消えるボタンのマイクのうち、いまつながっていないもの：初期化が行われたあとで、「予約」に入れる
    try {
      if (resetSpec) {
        const dry = await withTimeout(micManager.unmuteForRemoval(resetSpec, true), 5000, null);
        if (dry && dry.ok && Array.isArray(dry.notConnected)) toReserve = dry.notConnected;
      }
    } catch (e) { /* 予約できなくても、初期化は続ける */ }
    try { applyMicConfig([]); } catch (e) { /* 無視 */ }
    try {
      if (resetSpec) {
        const r = await withTimeout(micManager.unmuteForRemoval(resetSpec, false), 12000, { ok: false, error: "timeout" }); // false＝解除だけ
        if (!r || (!r.ok && r.error !== "unavailable") || (Array.isArray(r.failed) && r.failed.length)) micFailed = true; // 「この環境では使えない」は、解除するものが無いので失敗扱いにしない
      }
    } catch (e) { micFailed = true; }
    try { micManager.clearOurMuted(); } catch (e) { /* 無視 */ }
  }
  unregisterAllHotkeys();
  try { saveTiles([]); } catch (e) {}
  try { saveSettings({ ...DEFAULT_SETTINGS, launchAtLogin: true }); } catch (e) {} // 初期化したときは、自動起動もONに戻る
  try { fs.rmSync(BG_DIR, { recursive: true, force: true }); } catch (e) {}
  applySettings({ ...DEFAULT_SETTINGS, launchAtLogin: true });
  // マイクの注意書きの「確認済み」を消す（もう一度、最初のマイクボタンを保存するときに出る）。予約は、残す（つながったとき、解除するため）。
  let reservedNames = [];
  try {
    const st = loadMicStore();
    st.ui.consent = 0;
    if (toReserve.length) reservedNames = micRecords.reserve(st, toReserve, Date.now()).map((x) => x.name);
    saveMicStoreNow();
  } catch (e) { /* 無視 */ }
  if (process.platform === "win32") {
    try {
      if (micRecords.reservedList(loadMicStore()).length > 0) applyMicConfig([]); // 予約が残っているときは、確認を続ける
      else micManager.shutdown();
    } catch (e) { /* 無視 */ }
  }
  // 初期化するとページは1つに戻るため、ページ別画面として開いていたウィンドウは全て閉じる。
  for (const w of pageWindows.values()) { if (w && !w.isDestroyed()) w.close(); }
  pageWindows.clear();
  for (const w of allAppWindows()) {
    if (w.webContents !== event.sender) { w.webContents.send("tiles:changed"); w.webContents.send("settings:changed"); }
  }
  return micFailed || reservedNames.length ? { micFailed, reserved: reservedNames } : true;
});

// ---- 設定のバックアップ／復元 ----
// 書き出し：このPCだけが持つ鍵で署名を付ける（このPCで書き出したものは、読み込むとき「自分のバックアップ」と分かる）。
// 読み込み：第三者から受け取ったファイルでも安全なように、backup-sanitize.js で、知っている項目だけを型・長さ・範囲つきで残す。
// 読み込む前に、いまの状態を自動で保存しておく（userData/backups。新しい10件だけ残す）。
const backupSanitize = require("./backup-sanitize");
let backupKeyCache = null;
function getBackupKey() {
  if (backupKeyCache) return backupKeyCache;
  const keyPath = path.join(app.getPath("userData"), "backup-key.bin");
  try {
    const k = fs.readFileSync(keyPath);
    if (k.length === 32) { backupKeyCache = k; return k; }
  } catch (e) { /* なければ作る */ }
  const k = require("crypto").randomBytes(32);
  try { fs.writeFileSync(keyPath, k, { mode: 0o600 }); } catch (e) { /* 書けなくても、このまま使う */ }
  backupKeyCache = k;
  return k;
}
ipcMain.handle("backup:export", async (event, data, defaultName) => {
  // 画面単体のバックアップでは「mission-deck-screen2.json」のような名前を初期値にする（安全な文字だけ許可）
  const safeName = typeof defaultName === "string" && /^[\w.\-]{1,60}\.json$/.test(defaultName) ? defaultName : "mission-deck-backup.json";
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const saveOptions = { defaultPath: safeName, filters: [{ name: "JSON", extensions: ["json"] }] };
  const result = await runDialogOnTop(win, (w) => (w ? dialog.showSaveDialog(w, saveOptions) : dialog.showSaveDialog(saveOptions)));
  if (result.canceled || !result.filePath) return "キャンセルされました";
  try {
    const out = data && typeof data === "object" && Array.isArray(data.tiles)
      ? { ...data, signature: backupSanitize.signTiles(getBackupKey(), JSON.parse(JSON.stringify(data.tiles))) } // 書き出した文字列と同じ形で署名する（undefinedの項目は消える）
      : data;
    fs.writeFileSync(result.filePath, JSON.stringify(out, null, 2), "utf-8");
    return null;
  } catch (e) {
    return e.message;
  }
});
ipcMain.handle("backup:import", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const openOptions = { properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] };
  const result = await runDialogOnTop(win, (w) => (w ? dialog.showOpenDialog(w, openOptions) : dialog.showOpenDialog(openOptions)));
  if (result.canceled || result.filePaths.length === 0) return { error: "キャンセルされました" };
  try {
    const file = result.filePaths[0];
    const st = fs.statSync(file);
    if (!st.isFile()) return { error: "ファイルを選んでください" };
    if (st.size > backupSanitize.MAX_FILE_BYTES) return { error: "ファイルが大きすぎます（Launch-Kのバックアップではない可能性があります）" };
    let text = fs.readFileSync(file, "utf-8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // メモ帳などが付けるBOM
    const parsed = JSON.parse(text);
    const trusted = !!(parsed && typeof parsed === "object" && Array.isArray(parsed.tiles) && backupSanitize.verifySignature(getBackupKey(), parsed.tiles, parsed.signature));
    const r = backupSanitize.sanitizeBackup(parsed, { trusted });
    if (!r.ok) return { error: r.error };
    return { data: r.data, report: r.report };
  } catch (e) {
    return { error: "読み込みに失敗しました：" + (e instanceof SyntaxError ? "JSONの形式が正しくありません" : e.message) };
  }
});
// 読み込む前の自動保存（取り込みに失敗しても、元に戻せるように）
ipcMain.handle("backup:autoSave", async () => {
  try {
    const dir = path.join(app.getPath("userData"), "backups");
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const file = path.join(dir, `before-import-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.json`);
    const tiles = loadTiles();
    fs.writeFileSync(file, JSON.stringify({ tiles, settings: loadSettings(), signature: backupSanitize.signTiles(getBackupKey(), JSON.parse(JSON.stringify(Array.isArray(tiles) ? tiles : []))) }, null, 2), "utf-8");
    const olds = fs.readdirSync(dir).filter((n) => /^before-import-.*\.json$/.test(n)).sort();
    while (olds.length > 10) { try { fs.unlinkSync(path.join(dir, olds.shift())); } catch (e) { break; } }
    return { path: file };
  } catch (e) {
    return { error: e.message };
  }
});
