const COLORS = ["#FF6B5E", "#FFB238", "#7C9CFF", "#7BD87B", "#FFDE59", "#FFFFFF", "#9AA1AC", "#000000"];
const CUSTOM_COLOR_KEY = "custom";
// 固定色スワッチ＋「カスタマイズ」（カラーピッカー）を1行に描画する共通ヘルパー。
// タイルのアイコン色（CSS・絵文字どちらでも使う共通の「カラー」欄）と、
// 設定パネルのアクセントカラーの両方から呼び出す。
// currentColor がプリセットのどれとも一致しない場合は、カスタムの丸をその色で
// 塗って「選択中」として表示する（＝自由に選んだ色を保持・表示できる）。
// onPick(color, committed) の第2引数 committed は「値が確定したか」を示す。
// ・プリセットの丸をクリック／ネイティブ色選択ポップアップを閉じたとき → true（呼び出し元で全体を再描画してよい）
// ・ネイティブ色選択ポップアップをドラッグ操作中 → false（呼び出し元は軽い見た目更新だけに留めること）
// 行数・列数の設定用「スピナー」＋左に「自動」ボタン。
// 「自動」がオン（初期設定はこちら）のときはスピナーは薄く表示されるが、
// ▲▼はそのまま操作可能で、押した瞬間に自動から固定値へ切り替わる。
function buildDimensionSpinner(container, settingsKey, min, max) {
  container.innerHTML = "";
  const isAuto = currentPageTheme()[settingsKey] === "auto";

  const autoBtn = document.createElement("div");
  autoBtn.className = "opt-btn" + (isAuto ? " active" : "");
  autoBtn.textContent = "自動";
  autoBtn.addEventListener("click", () => applyDimensionValue(settingsKey, "auto"));
  container.appendChild(autoBtn);

  const spinner = document.createElement("div");
  spinner.className = "spinner" + (isAuto ? " is-auto" : "");

  const valueEl = document.createElement("div");
  valueEl.className = "spinner-value mono";
  valueEl.textContent = isAuto ? "-" : String(currentPageTheme()[settingsKey]);
  spinner.appendChild(valueEl);

  const arrows = document.createElement("div");
  arrows.className = "spinner-arrows";
  const upArrow = document.createElement("div");
  upArrow.className = "spinner-arrow";
  upArrow.textContent = "▲";
  upArrow.addEventListener("click", () => {
    const base = isAuto ? min - 1 : Number(currentPageTheme()[settingsKey]);
    applyDimensionValue(settingsKey, Math.min(max, base + 1));
  });
  const downArrow = document.createElement("div");
  downArrow.className = "spinner-arrow";
  downArrow.textContent = "▼";
  downArrow.addEventListener("click", () => {
    const base = isAuto ? min + 1 : Number(currentPageTheme()[settingsKey]);
    applyDimensionValue(settingsKey, Math.max(min, base - 1));
  });
  arrows.appendChild(upArrow);
  arrows.appendChild(downArrow);
  spinner.appendChild(arrows);

  container.appendChild(spinner);
}
async function applyDimensionValue(settingsKey, value) {
  currentPageTheme()[settingsKey] = value; // このウィンドウの画面だけに反映（他の画面には影響しない）
  currentPage = 0;
  lastClampNotice = null;
  await persistSettings();
  renderGrid();
  renderSettingsPanel();
}

function buildColorRow(container, currentColor, onPick) {
  container.innerHTML = "";
  const isCustom = !COLORS.includes(currentColor);
  const presetDots = [];
  COLORS.forEach((c) => {
    const dot = document.createElement("div");
    dot.className = "color-dot" + (!isCustom && currentColor === c ? " active" : "");
    dot.style.background = c;
    dot.addEventListener("click", () => onPick(c, true));
    container.appendChild(dot);
    presetDots.push(dot);
  });
  const customDot = document.createElement("div");
  customDot.className = "color-dot" + (isCustom ? " active" : "");
  customDot.title = "カスタマイズ";
  customDot.style.background = isCustom
    ? currentColor
    : "conic-gradient(red, orange, yellow, green, blue, violet, red)";
  customDot.style.position = "relative";
  customDot.style.overflow = "hidden";
  customDot.innerHTML = `<input type="color" value="${isCustom ? safeColor(currentColor) : "#FFB238"}" style="position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:none;padding:0;" />`;
  const customInput = customDot.querySelector("input");
  // 「常に最前面」表示中は、ネイティブの色選択ポップアップが開いた瞬間の
  // フォーカス移動でメインウィンドウの最前面設定が再適用され、
  // ポップアップが裏に隠れてしまうため、開く前に一旦それを止めておく。
  customInput.addEventListener("mousedown", () => window.api.suspendAlwaysOnTop());
  // 以前は色をドラッグして選んでいる最中（inputイベントのたび）に呼び出し元で
  // モーダル全体を再描画していたため、この<input type="color">自体が毎回作り直され、
  // ネイティブの色選択ポップアップとの紐付けが失われて「うまく設定できない」不具合に
  // なっていた。ドラッグ中は見た目（このスウォッチの色）だけをその場で直接更新し、
  // 呼び出し元への通知はするが全体の再描画はさせない。ポップアップを閉じて値が
  // 確定した（change）時にだけ、全体の再描画をしてよいことを伝える。
  customInput.addEventListener("input", (e) => {
    customDot.style.background = e.target.value;
    presetDots.forEach((d) => d.classList.remove("active"));
    customDot.classList.add("active");
    onPick(e.target.value, false);
  });
  customInput.addEventListener("change", (e) => onPick(e.target.value, true));
  container.appendChild(customDot);
}

// サウンドボタンで使える音声ファイルの拡張子（これ以外は登録も再生もしない）
const SOUND_EXTS = ["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"];
// 「ファイル」ボタンには登録しない音声ファイル（音声は「サウンド」ボタンに登録する）
const AUDIO_ONLY_EXTS = ["mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "wma", "mid", "midi", "amr", "aiff", "aif"];
function fileExt(path) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(path || ""));
  return m ? m[1].toLowerCase() : "";
}
const isSoundFile = (path) => SOUND_EXTS.includes(fileExt(path));
const isAudioOnlyFile = (path) => AUDIO_ONLY_EXTS.includes(fileExt(path));

const TYPE_META = {
  link: { label: "リンク" },
  app: { label: "アプリ" },
  sound: { label: "サウンド" },
  file: { label: "ファイル" },
  folder: { label: "フォルダ" },
  volume: { label: "音量" },
  power: { label: "電源" },
  mic: { label: "マイク（すべてまとめて）" },
  micdev: { label: "マイク（1台ずつ）" },
  clipboard: { label: "コピー" },
  window: { label: "画面分割" },
  pageswitch: { label: "Launch-K画面切り替え" },
  brightness: { label: "明るさ" },
  media: { label: "メディア" },
  qr: { label: "QRコード" },
  zoom: { label: "ズーム" },
  timer: { label: "タイマー" },
  shortcutKeys: { label: "ショートカット" },
  screenshotFull: { label: "全画面スクショ" },
  multi: { label: "マルチ操作" },
};
// マルチ操作の中に入れられる動作の種類（無限再帰になる「マルチ操作」自身と、
// 常時ユーザーの操作待ちで一連の自動実行に向かない「QRコード」表示は除く）
// マルチ操作の動作に選べない種類：マルチ操作自身・QR・サウンド（サウンドは一時停止／再開・重複なしの管理があるため、単独のボタンだけで使う）
const SUB_ACTION_TYPES = Object.keys(TYPE_META).filter((k) => k !== "multi" && k !== "qr" && k !== "sound" && k !== "micdev" && k !== "mic"); // 「マイク（すべてまとめて）」は廃止
// Windows標準の「メモ」（notepad.exe）だけは、新しいウィンドウ・新しいタブを
// 区別する一般的な起動方法が無いため、専用の判定・選択肢を用意する。
// 選ばれたのが notepad.exe そのものではなく、デスクトップ等の「メモ帳.lnk」（ショートカット）の
// 場合もあるため、.lnk はリンク先まで辿って判定する（解決結果はパスごとに記憶しておく）。
// isNotepadPath は画面描画中にも使う同期関数なので、.lnk の判定は resolveNotepadShortcut で
// 先に済ませておき、その結果（記憶済みの答え）だけを参照する。
const notepadLnkCache = new Map(); // 小文字化した.lnkのパス -> true/false
const notepadLnkPending = new Map(); // 判定中の問い合わせ（同じパスの二重問い合わせ防止）
function lnkKey(p) { return String(p || "").trim().toLowerCase(); }
function isLnkPath(p) { return /\.lnk$/i.test(String(p || "").trim()); }
function isNotepadPath(p) {
  const s = String(p || "").trim();
  if (/(^|[\\/])notepad\.exe$/i.test(s)) return true;
  return isLnkPath(s) && notepadLnkCache.get(lnkKey(s)) === true;
}
// .lnk でまだリンク先を調べていないか（＝ resolveNotepadShortcut を呼ぶ必要があるか）
function needsNotepadResolve(p) {
  return isLnkPath(p) && !notepadLnkCache.has(lnkKey(p));
}
async function resolveNotepadShortcut(p) {
  if (!isLnkPath(p)) return isNotepadPath(p);
  const key = lnkKey(p);
  if (notepadLnkCache.has(key)) return notepadLnkCache.get(key) === true;
  if (!notepadLnkPending.has(key)) {
    const job = (async () => {
      let result = false;
      try { result = !!(await window.api.isNotepadShortcut(String(p).trim())); } catch (e) { result = false; }
      notepadLnkCache.set(key, result);
      notepadLnkPending.delete(key);
      return result;
    })();
    notepadLnkPending.set(key, job);
  }
  return notepadLnkPending.get(key);
}
const MEMO_MODES = {
  open: { label: "既存のウィンドウを開く" },
  addTab: { label: "既存のウィンドウに追加" },
  newWindow: { label: "新規のウィンドウ" },
};
// リンクを開くブラウザの選択肢。「既定」以外を選ぶと、そのブラウザで直接開く
// （マルチ操作で「画面分割」を続ける場合は、既存ウィンドウのタブにせず新しいウィンドウで開く）。
const BROWSER_OPTIONS = {
  default: { label: "既定のブラウザ" },
  chrome: { label: "Google Chrome" },
  edge: { label: "Microsoft Edge" },
};
const CLIPBOARD_ACTIONS = {
  text: { label: "テキスト", glyph: "📋" },
  image: { label: "画像", glyph: "🖼" },
  file: { label: "ファイル", glyph: "📄" },
  folder: { label: "フォルダ", glyph: "📁" },
};
const BRIGHTNESS_ACTIONS = {
  up: { label: "明るくする", glyph: "🔆" },
  down: { label: "暗くする", glyph: "🌙" },
};
const MEDIA_ACTIONS = {
  playpause: { label: "再生/一時停止", glyph: "⏯" },
  next: { label: "次の曲", glyph: "⏭" },
  prev: { label: "前の曲", glyph: "⏮" },
};
const WINDOW_ACTIONS = {
  left: { label: "左半分にスナップ", glyph: "◧" },
  right: { label: "右半分にスナップ", glyph: "◨" },
  "top-left": { label: "左上1/4にスナップ", glyph: "◰" },
  "top-right": { label: "右上1/4にスナップ", glyph: "◳" },
  "bottom-left": { label: "左下1/4にスナップ", glyph: "◱" },
  "bottom-right": { label: "右下1/4にスナップ", glyph: "◲" },
};
const VOLUME_ACTIONS = {
  up: { label: "音量を上げる", glyph: "🔊" },
  down: { label: "音量を下げる", glyph: "🔉" },
  mute: { label: "ミュート切替", glyph: "🔇" },
};
const POWER_ACTIONS = {
  sleep: { label: "スリープ", glyph: "💤" },
  shutdown: { label: "シャットダウン", glyph: "⏻" },
  restart: { label: "再起動", glyph: "🔁" },
};
const ZOOM_ACTIONS = {
  in: { label: "ズームイン", glyph: "🔍" },
  out: { label: "ズームアウト", glyph: "🔍" },
};
// 基本的なショートカットをワンクリックで送る（ボタン式・キーの自由登録はなし）。
// 実際に送るキーの組み合わせはmain.js側の固定リスト（BASIC_SHORTCUTS）が決めるので、
// ここでは「識別名」と表示だけを持つ。
const SHORTCUT_ACTIONS = {
  copy: { label: "コピー", glyph: "Ctrl+C" },
  cut: { label: "切り取り", glyph: "Ctrl+X" },
  paste: { label: "貼り付け", glyph: "Ctrl+V" },
  undo: { label: "元に戻す", glyph: "Ctrl+Z" },
  redo: { label: "やり直し", glyph: "Ctrl+Y" },
  selectAll: { label: "すべて選択", glyph: "Ctrl+A" },
  save: { label: "保存", glyph: "Ctrl+S" },
  find: { label: "検索", glyph: "Ctrl+F" },
  // ブラウザのタブ操作。前面のウィンドウがブラウザのときだけ送られる（main.js側で確認する）
  closeTab: { label: "タブを閉じる", glyph: "Ctrl+W" },
  reopenTab: { label: "閉じたタブを復元", glyph: "Ctrl+Shift+T" },
};

// ---------- CSSアイコン（自分で描いたSVGアイコン集） ----------
// 「なし」を廃止した代わりに用意する、絵文字にも画像挿入にも頼らない内蔵アイコン。
// オン/オフの状態を持つもの（スピーカー・マイク）は、選択肢としては1つだけ見せて、
// 実際の状態（ミュート中かどうか）に応じて内部で自動的にオフ用の見た目に切り替える。
function svgWrap(inner) {
  return `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}
const CSS_ICONS = {
  link:        { label: "リンク",       svg: svgWrap(`<path d="M9 15l6-6"/><path d="M10 6l1-1a4 4 0 0 1 6 6l-1 1"/><path d="M14 18l-1 1a4 4 0 0 1-6-6l1-1"/>`) },
  app:         { label: "アプリ",       svg: svgWrap(`<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>`) },
  file:        { label: "ファイル",     svg: svgWrap(`<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/>`) },
  folder:      { label: "フォルダ",     svg: svgWrap(`<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H10l2 2h7.5A1.5 1.5 0 0 1 21 8.5v10A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z"/>`) },
  clipboard:   { label: "コピー",       svg: svgWrap(`<rect x="7" y="4" width="10" height="16" rx="1.5"/><rect x="9.5" y="2" width="5" height="3" rx="1"/>`) },
  qr:          { label: "QR",          svg: svgWrap(`<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20v.01"/>`) },
  music:       { label: "音符",         svg: svgWrap(`<circle cx="7" cy="18" r="3"/><circle cx="17" cy="16" r="3"/><path d="M10 18V5l10-2v13"/>`),
                 offSvg: svgWrap(`<circle cx="7" cy="18" r="3"/><circle cx="17" cy="16" r="3"/><path d="M10 18V5l10-2v13"/><path d="M4 4l16 16" stroke="#FF6B5E"/>`) },
  sun:         { label: "太陽",         svg: svgWrap(`<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>`) },
  moon:        { label: "月",           svg: svgWrap(`<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>`) },
  sleep:       { label: "スリープ",     svg: `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" stroke="none"><text x="2" y="9" font-size="8.5" font-weight="700" font-family="'Space Grotesk',system-ui,sans-serif">Z</text><text x="8.5" y="15" font-size="6.5" font-weight="700" font-family="'Space Grotesk',system-ui,sans-serif">Z</text><text x="13.5" y="20.5" font-size="4.5" font-weight="700" font-family="'Space Grotesk',system-ui,sans-serif">z</text></svg>` },
  power:       { label: "電源",         svg: svgWrap(`<path d="M12 3v8"/><path d="M6.5 6.5a8 8 0 1 0 11 0"/>`) },
  restart:     { label: "再起動",       svg: svgWrap(`<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 3v5h-5"/>`) },
  "volume-up": { label: "音量アップ",   svg: svgWrap(`<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9a4 4 0 0 1 0 6"/><path d="M19.5 6.5a8 8 0 0 1 0 11"/>`) },
  "volume-down": { label: "音量ダウン", svg: svgWrap(`<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 10.5a2.5 2.5 0 0 1 0 3"/>`) },
  speaker:     { label: "スピーカー",   svg: svgWrap(`<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9a4 4 0 0 1 0 6"/>`), toggle: true,
                 offSvg: svgWrap(`<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9l5 5M21 9l-5 5" stroke="#FF6B5E"/>`) },
  mic:         { label: "マイク",       svg: svgWrap(`<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0"/><path d="M12 17v4M9 21h6"/>`), toggle: true,
                 offSvg: svgWrap(`<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0"/><path d="M12 17v4M9 21h6"/><path d="M4 4l16 16" stroke="#FF6B5E"/>`) },
  "snap-left": { label: "左スナップ",   svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="2 2"/><rect x="4.5" y="6" width="6" height="12" fill="currentColor" stroke="none" opacity="0.65"/>`) },
  "snap-right": { label: "右スナップ",  svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="2 2"/><rect x="13.5" y="6" width="6" height="12" fill="currentColor" stroke="none" opacity="0.65"/>`) },
  "snap-top-left":     { label: "左上1/4スナップ", svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="2 2"/><path d="M3 12h18" stroke-dasharray="2 2"/><rect x="4.5" y="6" width="6" height="5" fill="currentColor" stroke="none" opacity="0.65"/>`) },
  "snap-top-right":    { label: "右上1/4スナップ", svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="2 2"/><path d="M3 12h18" stroke-dasharray="2 2"/><rect x="13.5" y="6" width="6" height="5" fill="currentColor" stroke="none" opacity="0.65"/>`) },
  "snap-bottom-left":  { label: "左下1/4スナップ", svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="2 2"/><path d="M3 12h18" stroke-dasharray="2 2"/><rect x="4.5" y="13" width="6" height="5" fill="currentColor" stroke="none" opacity="0.65"/>`) },
  "snap-bottom-right": { label: "右下1/4スナップ", svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16" stroke-dasharray="2 2"/><path d="M3 12h18" stroke-dasharray="2 2"/><rect x="13.5" y="13" width="6" height="5" fill="currentColor" stroke="none" opacity="0.65"/>`) },
  play:        { label: "再生",         svg: svgWrap(`<path d="M7 4l13 8-13 8z" fill="currentColor" stroke="none"/>`) },
  pause:       { label: "一時停止",     svg: svgWrap(`<rect x="6" y="4" width="4" height="16" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" fill="currentColor" stroke="none"/>`) },
  "skip-next": { label: "次へ",         svg: svgWrap(`<path d="M5 5v14l10-7z" fill="currentColor" stroke="none"/><rect x="17" y="5" width="2.5" height="14" fill="currentColor" stroke="none"/>`) },
  "skip-prev": { label: "前へ",         svg: svgWrap(`<path d="M19 5v14L9 12z" fill="currentColor" stroke="none"/><rect x="4.5" y="5" width="2.5" height="14" fill="currentColor" stroke="none"/>`) },
  "tab-close":   { label: "タブを閉じる",     svg: svgWrap(`<rect x="3" y="3.5" width="18" height="17" rx="2"/><path d="M3 7.5h18"/><path d="M9.5 11.5l5 5M14.5 11.5l-5 5"/>`) },
  "tab-restore": { label: "閉じたタブを復元", svg: svgWrap(`<rect x="3" y="3.5" width="18" height="17" rx="2"/><path d="M3 7.5h18"/><path d="M12.6 10.6A4.4 4.4 0 1 1 8.4 13.6"/><path d="M7.8 10.9v2.9h2.9"/>`) },
  "rotate-left":  { label: "回転（左）", svg: svgWrap(`<path d="M9 3.5A8.5 8.5 0 1 1 3.5 9"/><path d="M3 3v5.5h5.5"/>`) },
  "rotate-right": { label: "回転（右）", svg: svgWrap(`<path d="M15 3.5A8.5 8.5 0 1 0 20.5 9"/><path d="M21 3v5.5h-5.5"/>`) },
  camera:      { label: "カメラ",       svg: svgWrap(`<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7l1.4-2.2h5.2L16 7"/><circle cx="12" cy="13.5" r="3.4"/>`) },
  cross:       { label: "×",           svg: svgWrap(`<path d="M6 6l12 12M18 6L6 18"/>`) },
  circleMark:  { label: "○",           svg: svgWrap(`<circle cx="12" cy="12" r="8"/>`) },
  check:       { label: "チェック",     svg: svgWrap(`<path d="M5 13l4 4 10-10"/>`) },
  bulb:        { label: "電球",         svg: svgWrap(`<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/>`) },
  star:        { label: "星",           svg: svgWrap(`<path d="M12 3l2.6 5.8 6.2.6-4.7 4.2 1.4 6.2L12 16.9 6.5 19.8l1.4-6.2-4.7-4.2 6.2-.6z"/>`) },
  heart:       { label: "ハート",       svg: svgWrap(`<path d="M12 20s-7-4.5-9.3-9A5 5 0 0 1 12 6a5 5 0 0 1 9.3 5c-2.3 4.5-9.3 9-9.3 9z"/>`) },
  gear:        { label: "設定",         svg: svgWrap(`<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>`) },
  bell:        { label: "通知",         svg: svgWrap(`<path d="M6 10a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6z"/><path d="M10 20a2 2 0 0 0 4 0"/>`) },
  calendar:    { label: "カレンダー",   svg: svgWrap(`<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>`) },
  pc:          { label: "パソコン",     svg: svgWrap(`<rect x="3" y="4" width="18" height="11" rx="1.5"/><rect x="6" y="17" width="12" height="3" rx="1"/>`) },
  smartphone:  { label: "スマホ",       svg: svgWrap(`<rect x="7" y="2" width="10" height="20" rx="2.2"/><path d="M11 19h2"/>`) },
  usb:         { label: "USB",         svg: svgWrap(`<rect x="8" y="8" width="8" height="12" rx="1.5"/><path d="M12 8V3"/><path d="M9 3h1M14 3h1"/>`) },
  clock:       { label: "時計",         svg: svgWrap(`<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>`) },
  telephone:   { label: "電話",         svg: svgWrap(`<path d="M6 3c1 0 2 1 2 2l1 3c0 1 0 2-1 2l-1 1c1 3 3 5 6 6l1-1c0-1 1-1 2-1l3 1c1 0 2 1 2 2v2c0 1-1 2-2 2C10 20 4 14 4 5c0-1 1-2 2-2z"/>`) },
  trash:       { label: "ごみ箱",       svg: svgWrap(`<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13"/><path d="M10 11v6M14 11v6"/>`) },
  piano:       { label: "ピアノ",       svg: svgWrap(`<rect x="3" y="6" width="18" height="12" rx="1.5"/><path d="M6 6v12M9 6v8M12 6v12M15 6v8M18 6v12"/>`) },
  guitar:      { label: "ギター",       svg: svgWrap(`<circle cx="8" cy="16" r="5"/><path d="M11 13l7-9"/><path d="M16 6l2 2"/><path d="M6.5 15.5h3"/>`) },
  drum:        { label: "ドラム",       svg: svgWrap(`<ellipse cx="12" cy="7" rx="7" ry="3"/><path d="M5 7v8a7 3 0 0 0 14 0V7"/><path d="M5 11a7 3 0 0 0 14 0"/>`) },
  map:         { label: "地図",         svg: svgWrap(`<path d="M9 4L4 6v14l5-2 6 2 5-2V4l-5 2-6-2z"/><path d="M9 4v14M15 6v14"/>`) },
  photo:       { label: "写真",         svg: svgWrap(`<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-4 4-3-3-5 5"/>`) },
  book:        { label: "本",           svg: svgWrap(`<path d="M4 5a2 2 0 0 1 2-2h6v18H6a2 2 0 0 1-2-2z"/><path d="M20 5a2 2 0 0 0-2-2h-6v18h6a2 2 0 0 0 2-2z"/>`) },
  wallet:      { label: "財布",         svg: svgWrap(`<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18"/><circle cx="17" cy="14" r="1.3" fill="currentColor" stroke="none"/>`) },
  money:       { label: "お金",         svg: svgWrap(`<circle cx="12" cy="12" r="9"/><path d="M15 8.5h-4a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9"/><path d="M12 6.5v2M12 15.5v2"/>`) },
  headphones:  { label: "ヘッドフォン", svg: svgWrap(`<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/>`), toggle: true,
                 offSvg: svgWrap(`<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/><path d="M4 4l16 16" stroke="#FF6B5E"/>`) },
  earphones:   { label: "イヤホン",     svg: svgWrap(`<circle cx="7" cy="6" r="2"/><circle cx="17" cy="6" r="2"/><path d="M7 8v6a3 3 0 0 0 3 3M17 8v6a3 3 0 0 0-3 3"/>`), toggle: true,
                 offSvg: svgWrap(`<circle cx="7" cy="6" r="2"/><circle cx="17" cy="6" r="2"/><path d="M7 8v6a3 3 0 0 0 3 3M17 8v6a3 3 0 0 0-3 3"/><path d="M4 4l16 16" stroke="#FF6B5E"/>`) },
  tv:          { label: "テレビ",       svg: svgWrap(`<rect x="3" y="6" width="18" height="12" rx="1.5"/><path d="M9 20h6M12 18v2"/><path d="M8 3l2 3M16 3l-2 3"/>`) },
  speakers2:   { label: "外部スピーカー", svg: svgWrap(`<rect x="3" y="4" width="7" height="16" rx="1.5"/><circle cx="6.5" cy="9" r="1.6"/><circle cx="6.5" cy="15" r="1.6"/><rect x="14" y="4" width="7" height="16" rx="1.5"/><circle cx="17.5" cy="9" r="1.6"/><circle cx="17.5" cy="15" r="1.6"/>`) },
  car:         { label: "車",           svg: svgWrap(`<path d="M4 16l1.5-5A2 2 0 0 1 7.4 9.5h9.2a2 2 0 0 1 1.9 1.5L20 16"/><rect x="3" y="16" width="18" height="4" rx="1.5"/><circle cx="7.5" cy="20" r="1.5"/><circle cx="16.5" cy="20" r="1.5"/>`) },
  "zoom-in":   { label: "ズームイン",   svg: svgWrap(`<circle cx="10" cy="10" r="7"/><path d="M10 7v6M7 10h6"/><path d="M15 15l6 6"/>`) },
  "zoom-out":  { label: "ズームアウト", svg: svgWrap(`<circle cx="10" cy="10" r="7"/><path d="M7 10h6"/><path d="M15 15l6 6"/>`) },
  thumbsUp:    { label: "いいね",       svg: svgWrap(`<path d="M7 11v9H4v-9z"/><path d="M7 11l4.5-7.5c.5-.8 1.7-.5 1.7.4V9h5.3c1 0 1.7 1 1.4 1.9l-2 6.5a2 2 0 0 1-1.9 1.6H9.5c-.9 0-1.7-.4-2.2-1.1"/>`) },
  share:       { label: "共有",         svg: svgWrap(`<path d="M12 15V3"/><path d="M7.5 7.5L12 3l4.5 4.5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>`) },
  chatRound:   { label: "吹き出し（丸）", svg: svgWrap(`<ellipse cx="12" cy="10.5" rx="8" ry="6.5"/><path d="M8.3 16L6.5 20.5l5-3.6"/>`) },
  chatSquare:  { label: "吹き出し（四角）", svg: svgWrap(`<rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M8.3 16.5L6.5 21l5-4"/>`) },
  eraser:      { label: "消しゴム",     svg: svgWrap(`<path d="M9 20H6l-3-3a1.5 1.5 0 0 1 0-2.1l9-9a1.5 1.5 0 0 1 2.1 0l4 4a1.5 1.5 0 0 1 0 2.1L11 19"/><path d="M7 14l5 5"/><path d="M9 20h9"/>`) },
  pencil:      { label: "鉛筆",         svg: svgWrap(`<path d="M4 20l1-4.2L15.5 5.3a1.5 1.5 0 0 1 2.1 0l1.1 1.1a1.5 1.5 0 0 1 0 2.1L8.2 19z"/><path d="M13.5 7.3l3.2 3.2"/><path d="M4 20l4.2-1"/>`) },
  layers:      { label: "マルチ操作",   svg: svgWrap(`<path d="M12 3l8 4.5-8 4.5-8-4.5z"/><path d="M4 12l8 4.5 8-4.5"/><path d="M4 16.5l8 4.5 8-4.5"/>`) },
  screens:     { label: "画面切替",     svg: svgWrap(`<rect x="3" y="4" width="13" height="10" rx="1.5"/><rect x="8" y="10" width="13" height="10" rx="1.5"/>`) },
};
// ピッカー内で「オン/オフに対応」グループと、ジャンル別のグループに分けて表示するため
const CSS_ICON_TOGGLE_KEYS = Object.keys(CSS_ICONS).filter((k) => CSS_ICONS[k].toggle);
const CSS_ICON_GROUPS = [
  { title: "オン/オフに対応（状態に応じて自動で切り替わります）", keys: CSS_ICON_TOGGLE_KEYS },
  { title: "システム・操作", keys: ["power", "restart", "sleep", "sun", "moon", "volume-up", "volume-down", "zoom-in", "zoom-out", "snap-left", "snap-right", "snap-top-left", "snap-top-right", "snap-bottom-left", "snap-bottom-right", "play", "pause", "skip-next", "skip-prev", "gear", "bell", "calendar", "link", "app", "qr", "layers", "screens", "tab-close", "tab-restore"] },
  { title: "ファイル・書類", keys: ["file", "folder", "clipboard", "book", "wallet", "money"] },
  { title: "デバイス", keys: ["pc", "smartphone", "usb", "clock", "telephone", "tv", "headphones", "earphones", "speakers2", "car"] },
  { title: "音楽", keys: ["music", "piano", "guitar", "drum"] },
  { title: "その他", keys: ["cross", "circleMark", "check", "bulb", "star", "heart", "thumbsUp", "share", "chatRound", "chatSquare", "pencil", "eraser", "trash", "map", "photo"] },
];

// ---------- ミュート状態（スピーカー／マイク）----------
// アイコンの「ミュート中」表示は、押した回数からの推測ではなく、OSの実際の状態を読んで決める。
// （以前は、押すたびに保存済みの印を反転していたため、もともとミュートだった場合や、
//   キーボード・他のアプリ・Windowsの設定でミュートを切り替えた場合に、アイコンが実際と逆になっていた）
// true=ミュート中 / false=ミュートなし / null=まだ分からない（ミュートなしの見た目にしておく）。
const audioMuteState = { speaker: null, mic: null };
// タイマー画面が開いているか。開いている間は、タイマーを開くボタンを少し暗くする（押せるが、「すでに開いています」と知らせる）
let timerOpen = false;
function tileOpensTimer(tile) {
  return !!tile && (tile.type === "timer" || (tile.type === "multi" && Array.isArray(tile.subActions) && tile.subActions.some((x) => x && x.type === "timer")));
}
const MUTE_POLL_INTERVAL_MS = 2000; // 画面が見えている間、この間隔でOSの実際の状態を読み直す（2秒。koffiで直接読むので軽い）
const MUTE_POLL_SLOW_MS = 5000;     // PowerShell方式に戻っているときは、重いので5秒に間引く
let muteSlow = false;               // 直前の読み取りがPowerShell方式だったか
let lastMuteReadAt = 0;
let muteRefreshInFlight = false;
let muteRefreshTimer = null;
function isMicTile(t) { return !!t && (t.type === "mic" || t.type === "micdev"); }
function isMuteStateTile(t) {
  return !!t && ((t.type === "volume" && t.action === "mute") || isMicTile(t));
}
// ---------- マイクの状態（メインプロセスの専用スレッドが2秒ごとに読んだ最新を、ここで受け取る）----------
// null＝まだ一度も受け取っていない。受け取れていても ok=false／stale=true のときは「不明」（ミュート中とは表示しない）。
let micSnap = null;
function micSigOf(ms) {
  if (!ms) return "null";
  return (ms.ok ? "1" : "0") + (ms.stale ? "s" : "f") + (Array.isArray(ms.devices) ? ms.devices.map((d) => d.id + ":" + d.state + ":" + d.muted).join(",") : "") + "|" + JSON.stringify(ms.lastMuted || {});
}
// つながっていないマイクの、つながっていた最後のミュートの状態（記録から）。ミュート中だったときだけ true
function micLastMutedOf(tile) {
  return !!(tile && tile.type === "micdev" && tile.micDeviceId && micSnap && micSnap.lastMuted && micSnap.lastMuted[tile.micDeviceId] === true);
}
// このボタンのマイクの状態：muted / open / partial（一部だけミュート）/ none（未接続）/ unselected（マイク未選択）/ unknown（確認できない）/ loading（まだ読んでいない）
function micState(tile) {
  const C = window.MicCore;
  if (!tile || !C || !micSnap) return "loading";
  if (!micSnap.ok || micSnap.stale || !Array.isArray(micSnap.devices)) return "unknown";
  if (tile.type === "micdev") {
    if (!tile.micDeviceId) return "unselected";
    const d = micSnap.devices.find((x) => x.id === tile.micDeviceId);
    if (!d || !C.isActive(d)) return "none";
    return d.muted === true ? "muted" : d.muted === false ? "open" : "unknown";
  }
  return C.aggregate(C.allMicTargets(micSnap.devices, tile.micExcludeIds)).state;
}
// 押した直後などに、最新の状態をすぐ取り直して表示に反映する
async function refreshMicNow() {
  try {
    const ms = await window.api.micSnapshot();
    if (ms && micSigOf(ms) !== micSigOf(micSnap)) { micSnap = ms; renderGrid(); }
  } catch (e) { /* 表示はそのまま */ }
}
// 実際の状態を読み、変わっていたときだけ画面を描き直す。
// ミュート系のボタンが1つも無いときは、何も呼ばない（PowerShellを無駄に起動しない）。
const APP_STARTED_AT = Date.now();
const MUTE_READ_NOT_BEFORE_MS = 3000; // 起動直後の重い処理を避けるため、起動からこの時間は読まない（定期・フォーカス・再表示のどれからも）
async function refreshMuteStates() {
  if (muteRefreshInFlight || !tiles.some(isMuteStateTile)) return;
  const sinceStart = Date.now() - APP_STARTED_AT;
  if (sinceStart < MUTE_READ_NOT_BEFORE_MS) { scheduleMuteRefresh(MUTE_READ_NOT_BEFORE_MS - sinceStart + 50); return; }
  const hasMic = tiles.some(isMicTile);
  const hasSpk = tiles.some((t) => t && t.type === "volume" && t.action === "mute");
  muteRefreshInFlight = true;
  try {
    lastMuteReadAt = Date.now();
    let changed = false;
    if (hasSpk) {
      const r = await window.api.getMuteStates();
      if (r) {
        muteSlow = r.slow === true;
        // 取得できなかった（null）ときは、直前の表示をそのまま残す
        if (typeof r.speaker === "boolean" && audioMuteState.speaker !== r.speaker) { audioMuteState.speaker = r.speaker; changed = true; }
      }
    }
    if (hasMic) {
      const ms = await window.api.micSnapshot();
      if (ms && micSigOf(ms) !== micSigOf(micSnap)) { micSnap = ms; changed = true; }
    }
    if (changed) renderGrid();
  } catch (e) { /* 読み取りに失敗しても、表示はそのまま */ } finally {
    muteRefreshInFlight = false;
  }
}
function scheduleMuteRefresh(delayMs) {
  clearTimeout(muteRefreshTimer);
  muteRefreshTimer = setTimeout(refreshMuteStates, delayMs);
}
// このボタンが「今ミュート中か」（アイコンを「オフ」の見た目にするか）
function isTileMuted(tile) {
  if (tile.type === "volume" && tile.action === "mute") return audioMuteState.speaker === true;
  if (tile.type === "mic" || tile.type === "micdev") {
    const st = micState(tile);
    if (st === "muted") return true;
    if (st === "none") return micLastMutedOf(tile); // つながっていない間は、最後に確認した状態の絵（暗く）で見せる
    return false;
  }
  return false;
}
// ---------- サウンドボタンの再生状態 ----------
// ボタンごとに1つだけ再生できる（同じボタンの音は重ならない）。別のボタンの音は同時に鳴らせる。
// 鳴っている間に同じボタンを押すと一時停止、もう一度押すと続きから再生。最後まで鳴ると自動で止まり、次は最初から。
const soundPlayers = new Map(); // tileId -> { audio, state: "playing" | "paused", path }
function isSoundPlaying(tile) {
  const p = tile && soundPlayers.get(tile.id);
  return !!p && p.state === "playing";
}
function stopSoundFor(tileId) {
  const p = soundPlayers.get(tileId);
  if (!p) return;
  soundPlayers.delete(tileId);
  try { p.audio.pause(); p.audio.removeAttribute("src"); p.audio.load(); } catch (e) { /* 無視 */ }
}
// ボタンが削除された・別のファイルに変更された・種類が変わったときは、その音を止める
function reconcileSounds() {
  if (!soundPlayers.size) return;
  let changed = false;
  for (const [id, p] of Array.from(soundPlayers.entries())) {
    const t = Array.isArray(tiles) ? tiles.find((x) => x && x.id === id) : null;
    if (!t || t.type !== "sound" || t.filePath !== p.path) { stopSoundFor(id); changed = true; }
  }
  return changed;
}
// このボタンが「今オフ状態か」を判定する（オン/オフ対応アイコンのみ意味を持つ）
function isIconOff(tile) {
  if (tile && tile.type === "sound") return !isSoundPlaying(tile); // サウンド：再生中=オン／止まっている（停止・一時停止）=オフ
  return isTileMuted(tile);
}
// このタイルがそもそも「オン/オフ」の状態を持つ種類か（ミュート系ボタン）。
// これらは「CSS」アイコンを個別選択する場合、オン用・オフ用の2つを両方選ぶ必要がある。
function tileHasToggle(tile) {
  return (tile.type === "volume" && tile.action === "mute") || tile.type === "mic" || tile.type === "micdev";
}
// アイコンに斜線を足した「オフ」用の図柄を作る（オフ用の図柄を持たないアイコン用。サウンドが止まっているとき）
function svgWithSlash(svg) {
  const s = String(svg || "");
  const i = s.lastIndexOf("</svg>");
  return i < 0 ? s : s.slice(0, i) + `<path d="M4 4l16 16" stroke="#FF6B5E"/>` + s.slice(i);
}

// タイルの種類・動作から、CSSアイコンの初期値（デフォルト）を決める
function defaultCssIconFor(t) {
  switch (t.type) {
    case "link": return "link";
    case "app": return "app";
    case "sound": return "music";
    case "file": return "file";
    case "folder": return "folder";
    case "qr": return "qr";
    case "clipboard":
      if (t.action === "image") return "photo";
      if (t.action === "file") return "file";
      if (t.action === "folder") return "folder";
      return "clipboard";
    case "timer": return "clock";
    case "media":
      if (t.action === "next") return "skip-next";
      if (t.action === "prev") return "skip-prev";
      return "play";
    case "volume":
      if (t.action === "up") return "volume-up";
      if (t.action === "down") return "volume-down";
      return "speaker";
    case "power":
      if (t.action === "shutdown") return "power";
      if (t.action === "restart") return "restart";
      return "sleep";
    case "window":
      return { left: "snap-left", right: "snap-right", "top-left": "snap-top-left", "top-right": "snap-top-right", "bottom-left": "snap-bottom-left", "bottom-right": "snap-bottom-right" }[t.action] || "snap-left";
    case "pageswitch":
      return "screens";
    case "brightness":
      return t.action === "down" ? "moon" : "sun";
    case "mic":
    case "micdev":
      return "mic";
    case "zoom":
      return t.action === "out" ? "zoom-out" : "zoom-in";
    case "shortcutKeys":
      return { copy: "layers", cut: "eraser", paste: "clipboard", undo: "rotate-left", redo: "rotate-right", selectAll: "check", save: "file", find: "zoom-in", closeTab: "tab-close", reopenTab: "tab-restore" }[t.action] || "clipboard";
    case "screenshotFull":
      return "camera";
    case "multi":
      return "layers";
    default:
      return "circleMark";
  }
}
// アイコンが「css」以外（絵文字・画像を明示的に選んでいる場合）はそのまま尊重する。
// 「css」（ユーザーが個別にアイコンを選んだ状態）は、種類・動作を変えても上書きしない
// （＝一度選んだアイコンは維持される）。「default（既定）」は値を保存せず、常に
// defaultCssIconFor() で毎回その場で自動計算するので、ここでは何もしなくてよい。
// 後方互換のため、旧データ（kind未設定・"none"）だけは「default」に正規化する。
function normalizeIcon(t) {
  // 廃止した「CSSアイコンの上に重ねる絵文字」の保存済みデータが残っていれば取り除く
  if (t.icon && "overlayEmoji" in t.icon) delete t.icon.overlayEmoji;
  if (!t.icon || (t.icon.kind !== "emoji" && t.icon.kind !== "image" && t.icon.kind !== "css" && t.icon.kind !== "default")) {
    t.icon = { kind: "default", value: "" };
  } else if (t.icon.kind === "css" && !CSS_ICONS[t.icon.value]) {
    t.icon.value = defaultCssIconFor(t);
  }
}
// 現在のタイルに対して実際に描画すべきCSSアイコンのキーを決める
// （kindが"css"で有効な値があればそれを、それ以外（"default"など）は自動計算する）。
function resolveCssIconKey(t) {
  if (t.icon?.kind === "css" && CSS_ICONS[t.icon.value]) return t.icon.value;
  return defaultCssIconFor(t);
}

// タイルの種類・動作に応じた「おすすめの初期カラー」。
// あくまで新規追加時の初期値であり、カラー欄からいつでも個別に変更できる。
function suggestedColorFor(t) {
  if (t.type === "power") {
    if (t.action === "shutdown") return "#FFFFFF";
    if (t.action === "sleep") return "#7FD8F5";
    return null;
  }
  if (t.type === "brightness") return t.action === "down" ? "#FFDE59" : "#FF7A45";
  if (t.type === "mic" || t.type === "micdev") return "#3ED67A";
  if (t.type === "volume" && t.action === "mute") return "#5B8CFF";
  if (t.type === "timer") return "#FFDE59";
  return null;
}
// 追加モードで、まだ手動でカラーを触っていない場合にだけ、種類・動作に
// 合わせたおすすめカラーを自動で当てる（一度でも手で変更したら以後は上書きしない）。
function applySuggestedColorIfNeeded(t) {
  if (!modalData || modalData.mode !== "add" || modalData.colorTouched) return;
  const sc = suggestedColorFor(t);
  if (sc) t.color = sc;
}

const THEME_PRESETS = {
  black:   { bg1: "#14161B", bg2: "#111319", panel: "#1D2129", panelAlt: "#262B35", border: "#2B303A", text: "#EDEFF2", textMuted: "#8B92A0" },
  navy:    { bg1: "#0B1B3A", bg2: "#071328", panel: "#142C52", panelAlt: "#1A3563", border: "#24437A", text: "#EAF0FF", textMuted: "#8FAEDE" },
  gray:    { bg1: "#32353F", bg2: "#2B2D31", panel: "#3B3E44", panelAlt: "#444850", border: "#4C515A", text: "#EDEFF0", textMuted: "#9095A0" },
  white:   { bg1: "#FFFFFF", bg2: "#F5F6F8", panel: "#FFFFFF", panelAlt: "#F2F3F5", border: "#E2E4E8", text: "#1A1C20", textMuted: "#6B7178" },
  beige:   { bg1: "#F2E8DA", bg2: "#EBDFCC", panel: "#FAF4E9", panelAlt: "#EFE3D0", border: "#DDCBAE", text: "#4A3F2E", textMuted: "#8A7B60" },
  image:   { bg1: "transparent", bg2: "transparent", panel: "rgba(20,22,27,0.72)", panelAlt: "rgba(38,43,53,0.72)", border: "rgba(255,255,255,0.14)", text: "#EDEFF2", textMuted: "#C7CCD6" },
};
const THEME_LABELS = { black: "黒", navy: "紺", gray: "グレー", white: "白", beige: "ベージュ" };

// ボタン（タイル）アイコンが、枠に対してどれくらいの大きさを占めるかの比率。
// 「大」は既存の見た目そのまま、「小」はひとまわり控えめに表示する。
// ※ ハンバーガーメニュー／ロックボタン／サブページ切替ボタンは --icon-size を
//   まったく参照しない別サイズ（--top-btn-size, --pager-btn-size）で描画されるため、
//   ここを変えてもそれらのボタン同士の幅が干渉することはない。
const ICON_SIZE_RATIOS = {
  large:  { shown: 0.56, hidden: 0.82 },
  medium: { shown: 0.45, hidden: 0.62 },
  small:  { shown: 0.40, hidden: 0.54 },
};
const ICON_SIZE_KEYS = ["large", "medium", "small"];

// 画面（ページ）ごとに独立して持つ設定の保存領域。
// settings.pageThemes[pageIndex] に、テーマ系（背景・アイコンの大きさ）だけでなく、
// レイアウト（行数・列数）、名前／ショートカットキーの表示、影、アイコンボタン裏の枠の透明度、
// アクセントカラーも画面ごとに保存する。
// ※ 保存名は昔の互換性のため pageThemes のままにしている（main.jsの背景画像整理も参照している）。
const PAGE_SETTING_KEYS = [
  "themeMode", "customColor", "bgImagePath", "bgImageFit", "bgImageBrightness", "panelColorOverride", "iconSize",
  "accent", "gridColumns", "gridRows", "showNameLabel", "showHotkeyLabel", "showShadows", "panelOpacity",
  "iconRingEnabled", "iconRingBrightness", "gapZero", "showTooltip",
  "showTitle",
];
// 以前のバージョンでは全画面共通（settings直下）だったキー。
// 画面別の値がまだ無いときだけ、その共通値を引き継ぐ（＝更新しても見た目が変わらない）。
const LEGACY_GLOBAL_PAGE_KEYS = ["accent", "gridColumns", "gridRows", "showNameLabel", "showHotkeyLabel", "showShadows", "panelOpacity", "showTitle"];
const PANEL_OPACITY_DEFAULT = 0.7;
// 画面ごとの設定の初期値（「初期設定で新しい画面を作る」ときにも使う）。
function pageSettingDefaults() {
  const d = {};
  PAGE_SETTING_KEYS.forEach((k) => { d[k] = DEFAULT_SETTINGS[k]; });
  d.panelOpacity = PANEL_OPACITY_DEFAULT;
  return d;
}
// バックアップなど外部由来の値も入り得るため、形が壊れていれば初期値に戻す。
function sanitizePageSetting(key, value, fallback) {
  switch (key) {
    case "gridColumns":
    case "gridRows": {
      if (value === "auto") return "auto";
      const n = Number(value);
      return Number.isFinite(n) && n >= 1 && n <= 8 ? Math.round(n) : "auto";
    }
    case "showNameLabel":
    case "showHotkeyLabel":
    case "showShadows":
      return typeof value === "boolean" ? value : fallback;
    case "panelOpacity":
      return typeof value === "number" && value >= 0 && value <= 1 ? value : fallback;
    case "accent":
    case "customColor":
      return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
    case "themeMode":
      return ["black", "navy", "gray", "white", "beige", "image", "custom"].includes(value) ? value : fallback;
    case "bgImageFit":
      return ["cover", "contain", "repeat"].includes(value) ? value : fallback;
    case "bgImagePath":
      return typeof value === "string" ? value : fallback;
    case "bgImageBrightness":
      return typeof value === "number" && value >= 0.3 && value <= 1.7 ? value : fallback;
    case "panelColorOverride":
      return typeof value === "string" && (value === "" || /^#[0-9a-fA-F]{6}$/.test(value)) ? value : fallback;
    case "iconRingEnabled":
    case "gapZero":
    case "showTooltip":
    case "showTitle":
      return typeof value === "boolean" ? value : fallback;
    case "iconRingBrightness":
      return typeof value === "number" && value >= 0 && value <= 100 ? Math.round(value) : fallback;
    default:
      return value;
  }
}
function ensurePageThemes() {
  if (!Array.isArray(settings.pageThemes)) settings.pageThemes = [];
  const defaults = pageSettingDefaults();
  for (let i = 0; i < MAX_PAGE_COUNT; i++) {
    const cur = settings.pageThemes[i];
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) settings.pageThemes[i] = {};
    const p = settings.pageThemes[i];
    PAGE_SETTING_KEYS.forEach((key) => {
      let v = p[key];
      if (v === undefined) {
        v = LEGACY_GLOBAL_PAGE_KEYS.includes(key) && settings[key] !== undefined ? settings[key] : defaults[key];
      }
      p[key] = sanitizePageSetting(key, v, defaults[key]);
    });
    // 既存の保存データ（iconSize未保存、または旧バージョンの値）を読み込んだ場合の移行措置。デフォルトは「大」。
    if (!ICON_SIZE_KEYS.includes(p.iconSize)) p.iconSize = defaults.iconSize;
  }
}
// ある画面の設定を丸ごと複製する（新しい画面を「ほかの画面と同じ設定」で作るときに使う）。
function copyPageSettings(src) {
  const out = {};
  PAGE_SETTING_KEYS.forEach((k) => { out[k] = src[k]; });
  return out;
}
// このウィンドウが担当しているページ（WINDOW_PAGE_INDEX）の「画面ごとの設定」を返す。
// 設定パネルのテーマ・レイアウト・表示系の項目は、常にこのオブジェクトを直接書き換える＝
// 編集内容はこのウィンドウのページだけに反映され、他ページには影響しない。
// ※ persistSettings() は settings オブジェクト自体を作り直すため、返り値を長く持ち回らず、
//   書き込みのたびに currentPageTheme() を呼び直すこと。
function currentPageTheme() {
  ensurePageThemes();
  return settings.pageThemes[WINDOW_PAGE_INDEX];
}

// ※ themeMode〜showShadows のうち PAGE_SETTING_KEYS に入っているものは「画面ごとの設定」の初期値。
//   settings直下の値は、旧バージョンからの引き継ぎ用（画面別の値が無いときだけ参照）。
const DEFAULT_SETTINGS = {
  themeMode: "gray",
  customColor: "#3A3F4B",
  bgImagePath: "",
  bgImageFit: "cover",
  bgImageBrightness: 1,
  panelColorOverride: "",
  iconSize: "large",
  iconRingEnabled: false,
  iconRingBrightness: 55,
  gapZero: false, // ボタン間の距離を0にする（画面ごと）
  showTooltip: true, // ボタンにマウスを乗せたときのツールチップ表示（画面ごと）
  accent: "#FF6B5E",
  buttonShape: "square",
  gridColumns: "auto",
  gridRows: "auto",
  presets: [],
  showTitle: false, // 初期設定ではタイトルを非表示（ハンバーガーメニュー最上部で切替）
  showNameLabel: true,
  showHotkeyLabel: true,
  showShadows: true,
  alwaysOnTop: false,
  pageLocks: [], // 画面（ページ）ごとの「常に最前面」。画面番号順のtrue/false
  launchAtLogin: false,
  micNotifyOnStart: true, // 起動時にマイクのミュートを自動で解除したときの通知
  micNotifyOnConnect: true, // マイクがつながったときに、ミュートを自動で解除したときの通知
  pageCount: 1,
};

const BASE_TILE = 126; // 自動モードでの基準アイコンサイズ
const RECOMMENDED_PRESETS = [{ name: "おすすめ3×5", rows: 3, columns: 5 }];
const GRID_GAP = 11; // ボタン同士の左右の間隔（CSSの.gridのgap列側と必ず一致させること）
const GRID_ROW_GAP = 7.5; // ボタン同士の上下の間隔（CSSの.gridのgap行側と必ず一致させること）
const MIN_TILE = 30;   // 行数・列数を固定しているときの絶対的な下限
const MAX_TILE = 220;  // これより大きくはしない
const AUTO_MIN_TILE = 56; // 行数・列数が両方「自動」のときに縮小してよい下限（これより小さいと逆に見づらいため、MIN_TILEより少し大きめ）
const WINDOW_AREA_RATIO = 0.09; // 起動時・プリセット適用時のウィンドウ（内容領域）の広さ＝作業領域の9%
const EDIT_LOCK_AREA_RATIO = 1 / 12; // ウィンドウがこれ以下の広さなら編集・削除を出さない
const EDIT_LOCK_TILE = 36; // ボタンの大きさ（px）がこれ以下でも編集・削除を出さない
// 「ボタン間の距離を0にする」は画面ごとの設定。オンのときは左右・上下の間隔を0にする。
function gridGap() { return currentPageTheme().gapZero === true ? 0 : GRID_GAP; }
function gridRowGap() { return currentPageTheme().gapZero === true ? 0 : GRID_ROW_GAP; }
const MAX_PAGE_COUNT = 6; // ページの最大数（1ページ最大8×8=64個 × 最大6ページ＝合計最大384個）

// このウィンドウが担当する「ページ」番号。ページ0は常にメインウィンドウで、
// ページ1以降はURLのクエリ文字列（?page=N）で渡され、別画面（別ウィンドウ）として開く。
// 1つのウィンドウが担当するページは起動時に固定され、以後このウィンドウ内で
// 他のページへ切り替わることはない（切り替えたい場合は該当ページの別画面を開く）。
const WINDOW_PAGE_INDEX = Math.max(0, Math.min(MAX_PAGE_COUNT - 1, parseInt(new URLSearchParams(location.search).get("page"), 10) || 0));
// Launch-0（スマホ操作用の画面）として開かれたウィンドウかどうか。処理の本体は launch0.js。
const IS_LAUNCH0 = new URLSearchParams(location.search).get("mode") === "launch0";
let selfClosing = false; // ページ削除などでこのウィンドウを自動で閉じている最中の二重呼び出し防止

let tiles = [];
let settings = { ...DEFAULT_SETTINGS };
let modalData = null;
let confirmDeleteId = null;
let toastTimer = null;
let holdTimer = null;
let dragSourceId = null;
let dragGhostEl = null; // ドラッグ中だけ使う不透明な代役プレビュー要素（壁紙の焼き付き防止用）
let currentPage = 0;
let activePage = WINDOW_PAGE_INDEX;
let recordingHotkey = false;
let activeHotkeyKeydownHandler = null;

// OS標準の予約済みショートカット（重複登録を禁止）
const RESERVED_HOTKEYS = new Set([
  "Alt+Tab", "Alt+F4", "Alt+Escape", "Alt+Space",
  "Control+Alt+Delete", "Control+Shift+Escape", "Control+Escape",
  "Control+Alt+Tab",
  "Meta+L", "Meta+D", "Meta+E", "Meta+R", "Meta+I", "Meta+Tab", "Meta+M",
  "Meta+Up", "Meta+Down", "Meta+Left", "Meta+Right", "Meta+Space", "Meta+P",
  "Meta+Shift+S", "Meta+Control+Delete",
  "Control+Alt+Escape",
  // ほぼ全てのアプリで使われる共通の編集ショートカット（乗っ取り防止）
  "Control+A", "Control+C", "Control+V", "Control+X", "Control+Z", "Control+Y",
  "Control+S", "Control+F", "Control+P", "Control+N", "Control+O", "Control+W",
  "Control+T", "Control+Tab", "Control+PageUp", "Control+PageDown",
]);
function isReservedHotkey(combo) {
  return RESERVED_HOTKEYS.has(combo);
}

const gridEl = document.getElementById("grid");
gridEl.addEventListener("dragover", (e) => e.preventDefault());
gridEl.addEventListener("drop", (e) => {
  e.preventDefault();
  // 余白へのドロップが「外部ファイルの追加」処理まで伝わらないようにする
  if (dragSourceId) e.stopPropagation();
  if (!dragSourceId) return;
  const sourceId = dragSourceId;
  dragSourceId = null;
  moveTileToEndOfPage(sourceId);
});
const emptyHintEl = document.getElementById("emptyHint");
const overlayEl = document.getElementById("overlay");
const modalBodyEl = document.getElementById("modalBody");
const settingsOverlayEl = document.getElementById("settingsOverlay");
const settingsBodyEl = document.getElementById("settingsBody");
const typeSelectOverlayEl = document.getElementById("typeSelectOverlay");
const typeSelectListEl = document.getElementById("typeSelectList");
const typeSelectCancelBtn = document.getElementById("typeSelectCancelBtn");
const toastEl = document.getElementById("toast");
const hamburgerBtn = document.getElementById("hamburgerBtn");
const lockBtn = document.getElementById("lockBtn");

function uid() { return "t_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }

// 保存・登録用のアクセラレータ形式（"Control+Alt+Shift+K"）はそのまま保持しつつ、
// 画面表示のときだけ短く読みやすい表記（"Ctrl+Alt+Shift+K"）に変換する。
function formatHotkeyDisplay(hotkey) {
  if (!hotkey) return "";
  return hotkey.replace(/Control/g, "Ctrl");
}
// ツールチップ用のショートカット表示：「Ctrl Alt Sft G」のように、修飾キーを短くして空白で区切る
function formatHotkeyForTooltip(hotkey) {
  if (!hotkey) return "";
  const parts = String(hotkey).split("+").map((p) => p.trim());
  if (parts.length > 1 && parts[parts.length - 1] === "") { parts.pop(); parts.push("+"); } // 「+」キー自体（例：Ctrl++）
  const names = { Control: "Ctrl", CommandOrControl: "Ctrl", Ctrl: "Ctrl", Shift: "Sft", Alt: "Alt", Option: "Alt", Meta: "Win", Super: "Win", Command: "Win", Cmd: "Win" };
  return parts.filter((p) => p !== "").map((p) => names[p] || p).join(" ");
}
// ボタンの上に表示するショートカットキーは「英字または数字1文字」だけにする
// （例：Ctrl+Alt+Shift+K → K）。1文字でないもの（古いデータなど）は従来どおり全体を表示する。
function formatHotkeyKeyOnly(hotkey) {
  if (!hotkey) return "";
  const last = String(hotkey).split("+").pop();
  return /^[A-Za-z0-9]$/.test(last) ? last.toUpperCase() : formatHotkeyDisplay(hotkey);
}

// キー入力から「割り当てるキー1文字（A-Z / 0-9）」を取り出す。
// Shiftを押していると ev.key は "1"→"!"、"2"→"\""、"7"→"'" のように記号へ変わってしまうため、
// 押された物理キーを表す ev.code（"Digit1" / "KeyA"）から判定する。
// これによりShift併用でも 1〜0 が正しく数字として扱われ、キーボード配列（JIS/US）にも依存しない。
function hotkeyCharFromEvent(ev) {
  const code = ev.code || "";
  let m = /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1];
  return null;
}

function showToast(msg) {
  l0OnToast(msg); // Launch-0：スマホから押したボタンの結果メッセージをスマホにも返すため
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 3200);
}

function toFileUrl(p) {
  if (!p || typeof p !== "string") return ""; // 壊れたデータ（文字列でない値）でも、例外を出して画面全体の描画を止めない
  // アプリのアイコン自動取得ではdata URLをそのまま使うため、素通しする
  if (p.startsWith("data:")) return p;
  let clean = p.replace(/\\/g, "/");
  // UNC（\\server\share\...）は file://server/share/... にする
  let host = "";
  if (clean.startsWith("//")) {
    const rest = clean.slice(2);
    const i = rest.indexOf("/");
    host = i < 0 ? rest : rest.slice(0, i);
    clean = i < 0 ? "/" : rest.slice(i);
  } else if (!clean.startsWith("/")) {
    clean = "/" + clean;
  }
  // encodeURIは # ? を変換しない（ファイル名に含まれると途中で切れる）ため、区切りごとに変換する
  const enc = clean.split("/").map((seg, idx) => (idx === 1 && /^[A-Za-z]:$/.test(seg)) ? seg : encodeURIComponent(seg)).join("/");
  return "file://" + host + enc;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// tile.color はバックアップのインポート等、UIの色選択（<input type="color">）を
// 経由しない経路からも値が入り得る。HTML文字列（style属性等）にそのまま埋め込むと
// 不正な値（例："red\" onerror=\"..."）でタグ属性から抜け出されるおそれがあるため、
// テンプレート文字列に差し込む直前に必ずこれを通し、正規のCSSカラー表記
// （#RGB/#RGBA/#RRGGBB/#RRGGBBAA または既知のCSSキーワード程度）以外は
// 既定色にフォールバックする。
const SAFE_COLOR_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// 数値のつもりの値（バックアップのインポート等で文字列が混ざり得る）をHTML属性に埋め込む前に数値へそろえる
function numAttr(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : def;
}
function safeColor(c) {
  return typeof c === "string" && SAFE_COLOR_RE.test(c.trim()) ? c.trim() : "#FFB238";
}

// ---------- 色計算 ----------
function hexToRgb(hex) {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const num = parseInt(h, 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}
function clampByte(v) { return Math.max(0, Math.min(255, v)); }
function shade(hex, percent) {
  const { r, g, b } = hexToRgb(hex);
  const amt = Math.round(2.55 * percent);
  return "#" + [clampByte(r + amt), clampByte(g + amt), clampByte(b + amt)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
// 黒 or 白に向かって指定した割合だけ混ぜる。shade()（各チャンネルに一定量を加算）は
// 彩度の高い色だと途中でチャンネルが0や255に張り付いてしまい、十分な差が出ないことがあるため、
// カスタムテーマの背景・パネル色の差をはっきり付けたい箇所ではこちらを使う。
function mix(hex, towardHex, weight) {
  const a = hexToRgb(hex);
  const b = hexToRgb(towardHex);
  const r = Math.round(a.r + (b.r - a.r) * weight);
  const g = Math.round(a.g + (b.g - a.g) * weight);
  const bl = Math.round(a.b + (b.b - a.b) * weight);
  return "#" + [r, g, bl].map((x) => clampByte(x).toString(16).padStart(2, "0")).join("");
}
function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
// luminance()はhex専用だが、テーマプリセットの一部（imageテーマのpanel等）はrgba()文字列で
// 保持されているため、どちらの形式でも明るさを計算できるようにしたもの。
function luminanceOfAny(colorStr) {
  const s = String(colorStr || "");
  if (s.startsWith("rgba") || s.startsWith("rgb(")) {
    const nums = (s.match(/[\d.]+/g) || [0, 0, 0]).map(Number);
    return (0.299 * nums[0] + 0.587 * nums[1] + 0.114 * nums[2]) / 255;
  }
  return luminance(s);
}
// 画像背景テーマのときだけ、アイコンボタン裏の枠色をユーザーが指定した色に差し替えるための計算。
// カスタムテーマ（deriveThemeFromColor）と同じ考え方で、指定色から黒/白に混ぜてpanel/panelAlt/borderを作る。
function deriveTilePanelColors(hex) {
  const dark = luminance(hex) < 0.5;
  const toward = dark ? "#FFFFFF" : "#000000";
  return { panel: mix(hex, toward, 0.16), panelAlt: mix(hex, toward, 0.27), border: mix(hex, toward, 0.4) };
}
function deriveThemeFromColor(hex) {
  const dark = luminance(hex) < 0.5;
  // 彩度の高い色（原色の緑・青など）を選んでも、パネルやボタンが背景に埋もれて
  // 見分けづらくならないよう、黒／白へのブレンドで明確な差を作る。
  const toward = dark ? "#FFFFFF" : "#000000";
  return {
    bg1: hex, bg2: mix(hex, "#000000", dark ? 0.08 : 0.1),
    panel: mix(hex, toward, 0.16), panelAlt: mix(hex, toward, 0.27), border: mix(hex, toward, 0.4),
    text: dark ? "#EDEFF2" : "#1A1C20", textMuted: dark ? "#9BA2AF" : "#5B6270",
  };
}

// 選択済みのファイルパスなど「薄字で見づらい」情報表示用の色を、
// 実際に乗る背景（panel-alt）の明暗に応じて自動調整する。
// テーマカラーを変えても常に一定以上のコントラストを保てるようにする。
function readableDimColor(bgHex) {
  const isDarkBg = luminance(bgHex) < 0.5;
  return isDarkBg ? shade(bgHex, 62) : shade(bgHex, -62);
}

// hex("#RRGGBB")でもrgba("rgba(r,g,b,a)")でも受け取り、指定した不透明度(0〜1)を
// 上書きしたrgba文字列を返す。アイコンボタン裏などの枠色に、ユーザーが自由に
// 設定した透明度を反映させるために使う。
function colorWithAlpha(colorStr, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  if (colorStr.startsWith("rgba") || colorStr.startsWith("rgb(")) {
    const nums = colorStr.match(/[\d.]+/g) || [];
    const [r = 0, g = 0, b = 0] = nums;
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }
  const { r, g, b } = hexToRgb(colorStr);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

// この画面における「枠（アイコンボタン裏）」の実効透明度(0〜1)。画面ごとに独立している。
// ユーザーがスライダーで一度も変更していない場合は、初期設定として70%を返す。
function currentPanelOpacity() {
  const v = currentPageTheme().panelOpacity;
  return typeof v === "number" ? v : PANEL_OPACITY_DEFAULT;
}

// ハンバーガーメニュー最上部の「タイトルを表示」設定を反映する。
// 非表示のときは、サブページ切替（◀ 1 / 2 ▶）がタイトルの位置に来て、2段にならないようにする。
function applyTitleVisibility() {
  const hidden = currentPageTheme().showTitle !== true; // 画面ごとの設定（旧バージョンの共通設定は初回に引き継ぐ）
  const titleWrap = document.getElementById("appTitle") && document.getElementById("appTitle").parentElement;
  if (titleWrap) titleWrap.style.display = hidden ? "none" : "";
  const header = document.querySelector(".header");
  if (header) header.classList.toggle("no-title", hidden);
}

function applyTheme() {
  applyTitleVisibility();
  const pt = currentPageTheme();
  document.body.classList.toggle("no-btn-shadow", pt.showShadows === false);
  // 距離0は「表示上の上書き」だけ。保存済みの影・枠の設定は書き換えないので、オフに戻せば元の見た目に戻る。
  document.body.classList.toggle("gap-zero", pt.gapZero === true);
  const root = document.documentElement.style;
  const preset = pt.themeMode === "custom" ? deriveThemeFromColor(pt.customColor || "#3A3F4B") : (THEME_PRESETS[pt.themeMode] || THEME_PRESETS.black);
  // 画像背景のときだけ、アイコンボタン裏の枠色をユーザー指定の色に差し替えられる（透明度は既存のスライダーと共通）。
  // ただしこれは「アイコンボタン（.tile）だけ」の見た目にする。ハンバーガー・ロック・ページ切替ボタン等
  // （panel-solid系）や、モーダルなど全体で使うborderには影響させない（presetそのものは書き換えない）。
  const tilePanel = (pt.themeMode === "image" && pt.panelColorOverride) ? deriveTilePanelColors(pt.panelColorOverride) : preset;
  root.setProperty("--bg1", preset.bg1);
  root.setProperty("--bg2", preset.bg2);
  const panelAlpha = currentPanelOpacity();
  // --panel / --panel-alt はアイコンボタン（.tile）の背景専用。透明度スライダーの値を反映する。
  root.setProperty("--panel", colorWithAlpha(tilePanel.panel, panelAlpha));
  root.setProperty("--panel-alt", colorWithAlpha(tilePanel.panelAlt, panelAlpha));
  // --panel-solid / --panel-alt-solid はハンバーガーメニュー・ハンバーガーボタン・ロックボタン・
  // サブページ切替ボタンなど、アイコンボタン以外の背景用。アイコンボタン裏の透明度スライダーとは
  // 連動させず、常に固定76%の透明度にする（画像背景テーマのpanel/panelAltは元々rgba()に薄い
  // 透明度が付いているため、colorWithAlpha()で上書きして固定値にする）。ここは常にpreset（未上書き）
  // を使い、アイコンボタン裏の枠色の変更につられて色が変わらないようにする。
  const FIXED_PANEL_SOLID_ALPHA = 0.76;
  root.setProperty("--panel-solid", colorWithAlpha(preset.panel, FIXED_PANEL_SOLID_ALPHA));
  root.setProperty("--panel-alt-solid", colorWithAlpha(preset.panelAlt, FIXED_PANEL_SOLID_ALPHA));
  // --border は全体（モーダル・ページ切替ボタンなど）で使う共通の枠色なので、こちらもpreset（未上書き）を使う。
  root.setProperty("--border", preset.border);
  // --tile-border-color はアイコンボタン（.tile）専用の枠線色。ここだけtilePanel（上書き対応）を使い、
  // 透明度が0%のときはボタン本体が透明になっても枠線だけ残って見えてしまうため、一緒に消す。
  root.setProperty("--tile-border-color", panelAlpha <= 0 ? "transparent" : tilePanel.border);
  root.setProperty("--text", preset.text);
  root.setProperty("--text-muted", preset.textMuted);
  // ハンバーガーメニュー内の各項目を囲む枠の色。暗い背景は白っぽく、明るい背景は黒っぽくして、どのテーマでも見えるようにする。
  const menuDark = luminanceOfAny(preset.bg1) < 0.5;
  root.setProperty("--box-border", menuDark ? "rgba(255, 255, 255, 0.30)" : "rgba(0, 0, 0, 0.28)");
  root.setProperty("--box-bg", menuDark ? "rgba(255, 255, 255, 0.04)" : "rgba(0, 0, 0, 0.035)");
  root.setProperty("--text-dim", readableDimColor(preset.panelAlt));
  const accent = pt.accent || "#FFB238";
  root.setProperty("--accent", accent);
  root.setProperty("--accent-contrast", luminance(accent) > 0.6 ? "#14161B" : "#FFFFFF");
  if (settings.buttonShape === "circle") {
    root.setProperty("--tile-radius", "50%");
    root.setProperty("--icon-radius", "50%");
  } else {
    // タイルが小さくなっても角丸だけが大きいまま残って丸く見えないよう、タイルの大きさに比例させる
    // （最大は従来どおり20px／12px）。--tile-size はrenderGridで設定される。
    root.setProperty("--tile-radius", "clamp(4px, calc(var(--tile-size, 96px) * 0.18), 20px)");
    root.setProperty("--icon-radius", "clamp(3px, calc(var(--tile-size, 96px) * 0.11), 12px)");
  }
  if (pt.themeMode === "image" && pt.bgImagePath) {
    // 画像そのものはbody::before（専用の背景レイヤー）にCSS変数経由で渡す。
    // フィルター（明るさ）をこの層だけにかけるためで、タイルや文字には影響しない。
    root.setProperty("--bg-image", `url("${toFileUrl(pt.bgImagePath)}")`);
    if (pt.bgImageFit === "repeat") {
      root.setProperty("--bg-size", "256px");
      root.setProperty("--bg-repeat", "repeat");
    } else {
      root.setProperty("--bg-size", pt.bgImageFit === "contain" ? "contain" : "cover");
      root.setProperty("--bg-repeat", "no-repeat");
    }
    const brightness = typeof pt.bgImageBrightness === "number" ? pt.bgImageBrightness : 1;
    root.setProperty("--bg-brightness", brightness);
  } else {
    root.setProperty("--bg-image", "none");
    root.setProperty("--bg-brightness", "1");
  }
  // アイコン周りの囲み線（画像背景などでアイコンが見づらいときの差別化用）。
  // ハンバーガーメニュー→見た目でオン/オフと明暗度（黒〜白）を設定できる。
  if (pt.iconRingEnabled) {
    const v = Math.round(((typeof pt.iconRingBrightness === "number" ? pt.iconRingBrightness : 55) / 100) * 255);
    root.setProperty("--icon-ring-color", `rgba(${v}, ${v}, ${v}, 0.9)`);
  } else {
    root.setProperty("--icon-ring-color", "transparent");
  }
  // サブページ切替（◀ 1 / 2 ▶）の文字縁取り色。パネルが明るいテーマでは黒縁が汚く見えるため、
  // パネルの明るさに応じて縁取りを黒/白に切り替える。
  root.setProperty("--pager-outline-rgb", luminanceOfAny(preset.panel) > 0.5 ? "255, 255, 255" : "0, 0, 0");
}

// ---------- 左上のロックボタン（常に最前面に表示のショートカット）----------
// 画面ごとに独立したロック状態（pageLocksが空の古い設定では、従来のalwaysOnTopを全画面共通で使う）
function isPageLockedAt(idx) {
  const a = settings.pageLocks;
  if (Array.isArray(a) && a.length > 0) return !!a[idx];
  return !!settings.alwaysOnTop;
}
function updateLockButton() {
  if (IS_LAUNCH0) { l0UpdateLockBtn(); return; } // Launch-0は自分専用のロック（設定には保存しない）
  const active = isPageLockedAt(WINDOW_PAGE_INDEX);
  lockBtn.textContent = active ? "🔒" : "🔓";
  lockBtn.classList.toggle("active", active);
  lockBtn.title = active ? "この画面を常に最前面に表示：オン" : "この画面を常に最前面に表示：オフ";
}
lockBtn.addEventListener("click", async () => {
  if (IS_LAUNCH0) { l0ToggleLock(); return; }
  const count = Math.max(1, Number(settings.pageCount) || 1);
  const locks = [];
  for (let i = 0; i < count; i++) locks.push(isPageLockedAt(i));
  locks[WINDOW_PAGE_INDEX] = !locks[WINDOW_PAGE_INDEX];
  settings.pageLocks = locks;
  settings.alwaysOnTop = locks.some(Boolean);
  await persistSettings();
  updateLockButton();
});

function applyPresetWindowSize(preset) {
  // ウィンドウ（内容領域）の広さが作業領域の約9%になるように、行列の形に合わせてボタンの大きさを逆算する。
  const gap = gridGap();
  const rowGap = gridRowGap();
  const waW = window.screen.availWidth || window.screen.width;
  const waH = window.screen.availHeight || window.screen.height;
  const target = waW * waH * WINDOW_AREA_RATIO;
  // 実際に使う行数（ボタン数＋追加ボタン）だけで高さを決める。使わない行の空白は作らない。
  const presetUsedRows = Math.max(1, Math.min(preset.rows, Math.ceil((currentPageTiles().length + 1) / preset.columns)));
  const top = Math.max(0, gridEl.getBoundingClientRect().top) + 12; // 上の余白＋下の余白（computeLayoutと同じ）
  const dims = (t) => ({
    w: 24 + preset.columns * t + (preset.columns - 1) * gap,
    h: top + presetUsedRows * t + (presetUsedRows - 1) * rowGap,
  });
  let lo = MIN_TILE, hi = MAX_TILE;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const d = dims(mid);
    if (d.w * d.h > target) hi = mid; else lo = mid;
  }
  const t = Math.max(MIN_TILE, Math.min(MAX_TILE, Math.floor(lo)));
  const d = dims(t);
  const width = Math.min(Math.ceil(d.w) + 1, waW);
  const height = Math.min(Math.ceil(d.h) + 1, waH);
  window.api.resizeWindow({ width, height });
}

// 行列が途切れず収まる最小のウィンドウサイズ（内容領域）をメインプロセスに伝える。
// これ未満には縮められず、行列を増やして足りなくなったときは自動で広がる。
const PAGER_MIN_WIDTH = 16 * 1.9 * 2 + 16 * 0.33; // 「1 / 2」を消した◀▶だけの幅（下限サイズ時）
function syncWindowMinSize() {
  try {
    const pl = currentPageTheme();
    const cols = pl.gridColumns !== "auto" ? Math.max(1, Number(pl.gridColumns)) : 1;
    let rows = pl.gridRows !== "auto" ? Math.max(1, Number(pl.gridRows)) : 1;
    if (pl.gridColumns !== "auto" && pl.gridRows !== "auto") {
      rows = Math.max(1, Math.min(rows, Math.ceil((currentPageTiles().length + 1) / cols))); // 実際に使っている行数
    }
    const gap = gridGap();
    const rowGap = gridRowGap();
    const gridTop = gridEl.getBoundingClientRect().top;
    const gridW = 24 + cols * MIN_TILE + (cols - 1) * gap + 2;
    const gridH = Math.ceil(gridTop + 12 + rows * MIN_TILE + (rows - 1) * rowGap) + 1;
    // 上の操作列（◀▶・🔒・☰）が重ならない最小幅
    let topW = lastTotalPages > 1 ? Math.ceil(12 + PAGER_MIN_WIDTH + 74 + 6) : 96;
    if (currentPageTheme().showTitle === true) {
      const titleEl = document.getElementById("appTitle");
      if (titleEl) topW = Math.max(topW, Math.ceil(24 + 84 + titleEl.scrollWidth));
    }
    window.api.setMinContentSize({ width: Math.max(gridW, topW), height: gridH });
  } catch (e) {}
}

// ウィンドウが小さく編集できない状態かどうか（面積が作業領域の1/12以下、またはボタンが小さすぎる）
let lastEditLocked = null;
function isEditLocked(tileSize) {
  const areaWin = window.innerWidth * window.innerHeight;
  const areaScr = (window.screen.availWidth || window.screen.width) * (window.screen.availHeight || window.screen.height);
  return (areaScr > 0 && areaWin <= areaScr * EDIT_LOCK_AREA_RATIO) || tileSize <= EDIT_LOCK_TILE;
}

async function persistTiles() {
  await window.api.saveTiles(tiles);
  syncHotkeys(true);
  scheduleMuteRefresh(300); // ミュート系のボタンを追加・変更したときに、実際の状態をすぐ反映する
}
async function persistSettings() {
  settings = await window.api.saveSettings(settings);
  applyTheme();
}
// ---------- ショートカットキーの重複チェック ----------
// ボタンに登録して、どこからでも押せるキー（起動用）は、OSに登録するので、全ての画面を通して1か所にしか使えない。
// Ctrl+Shift+Alt+K は、Launch-0を開くキーとして予約済み（ボタンには登録できない）。
const LAUNCH0_HOTKEY = "Control+Alt+Shift+K";
// 比較用の形：大文字小文字・修飾キーの並び順・別名（Ctrl/Control/CommandOrControl など）の違いを同じものとして扱う（main.js と同じ規則）
function hotkeyNorm(combo) {
  const parts = String(combo || "").split("+").map((x) => x.trim().toLowerCase()).filter(Boolean);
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
function isLaunch0Hotkey(combo) { return !!combo && hotkeyNorm(combo) === hotkeyNorm(LAUNCH0_HOTKEY); }
// ボタン1つが使っているキーの一覧。slot はそのボタンの中で「どの欄か」を区別する名前
function hotkeyUsesOfTile(tile) {
  const uses = [];
  if (!tile || typeof tile !== "object") return uses;
  if (tile.hotkey) uses.push({ slot: "launch", kind: "launch", combo: tile.hotkey });
  return uses;
}
function hotkeyUseLabel() { return "起動用ショートカット"; }
function hotkeyOwnerLabel(tile) {
  return `画面${(Number(tile.pageIndex) || 0) + 1}の「${tile.name || "無題"}」`;
}
// 設定しようとしているキー（combo）が、すでに使われていないか調べる。
// editingTile は編集中のボタン（保存前の作業用コピー）、editingSlot はいま設定中の欄。
// 重複していれば { text: 画面に出す文章 } を返し、問題なければ null。
function findHotkeyClash(combo, kind, editingTile, editingSlot) {
  const key = hotkeyNorm(combo);
  if (!key) return null;
  if (isLaunch0Hotkey(combo)) return { text: "このキー（Ctrl+Shift+Alt+K）は、Launch-0を開くキーとして使われています。ボタンには設定できないので、別のキーを選んでください。" };
  const clashes = (use) => hotkeyNorm(use.combo) === key;
  // 同じボタンの中の他の欄
  for (const use of hotkeyUsesOfTile(editingTile)) {
    if (use.slot === editingSlot) continue;
    if (clashes(use)) return { text: `このボタンの${hotkeyUseLabel(use)}と同じキーです。` };
  }
  // 他のボタン（全ての画面）
  for (const other of tiles) {
    if (!other || other.id === editingTile.id) continue;
    for (const use of hotkeyUsesOfTile(other)) {
      if (clashes(use)) return { text: `このキーは、${hotkeyOwnerLabel(other)}の${hotkeyUseLabel(use)}で使われています。` };
    }
  }
  return null;
}
// 保存の直前の最終チェック（別の窓で同時に設定された場合などに備える）。
// 「今回新しく設定した・変更したキー」だけを調べる（すでに重複しているデータでも、名前の変更などは保存できるように）。
// 問題があれば画面に出す文章を、なければ null を返す。
function validateTileHotkeys(t) {
  const stored = tiles.find((x) => x.id === t.id);
  const storedUses = hotkeyUsesOfTile(stored);
  for (const use of hotkeyUsesOfTile(t)) {
    const unchanged = storedUses.some((u) => u.slot === use.slot && hotkeyNorm(u.combo) === hotkeyNorm(use.combo));
    if (unchanged) continue;
    const clash = findHotkeyClash(use.combo, use.kind, t, use.slot);
    if (clash) return `ショートカットキーが重複しています。${clash.text}`;
  }
  return null;
}
// 実際にOSへ登録する起動用ショートカットの一覧を作る。
// 先に登録済みの起動用と同じキー、またはLaunch-0を開くキーと同じものは、登録せず blocked に入れる
// （データはそのまま残し、どのボタンが無効かを画面でお知らせする）。
function computeActiveHotkeys() {
  const list = [];
  const blocked = [];
  const seen = new Set();
  tiles.forEach((t) => {
    if (!t || !t.hotkey) return;
    const key = hotkeyNorm(t.hotkey);
    if (isLaunch0Hotkey(t.hotkey) || seen.has(key)) {
      blocked.push(t);
      return;
    }
    seen.add(key);
    list.push({ id: t.id, accelerator: t.hotkey });
  });
  return { list, blocked };
}
// バックアップなどを読み込んだとき、被っている起動用ショートカット（先に出てきたものと同じ・Launch-0を開くキーと同じ）を未設定にする（件数を返す）。
function clearConflictingLaunchHotkeys(list) {
  const seen = new Set();
  let cleared = 0;
  list.forEach((t) => {
    if (!t || !t.hotkey) return;
    const key = hotkeyNorm(t.hotkey);
    if (isLaunch0Hotkey(t.hotkey) || seen.has(key)) {
      t.hotkey = "";
      cleared++;
    } else {
      seen.add(key);
    }
  });
  return cleared;
}
// notify=true のときだけ、登録できなかった・無効にしたショートカットを画面でお知らせする
// （全ての窓が同じ警告を出さないように、ボタンを変更した窓とメイン画面の起動時だけ true で呼ぶ）。
let lastHotkeyNoticeKey = "";
function syncHotkeys(notify = false) {
  const { list, blocked } = computeActiveHotkeys();
  window.api.registerHotkeys(list).then((failed) => {
    if (!notify) return;
    const messages = [];
    if (blocked.length) {
      const names = blocked.slice(0, 3).map((t) => hotkeyOwnerLabel(t)).join("、");
      messages.push(`ショートカットが重複しているため、${blocked.length}件の起動用ショートカットを無効にしています（${names}${blocked.length > 3 ? " ほか" : ""}）`);
    }
    if (failed && failed.length) {
      messages.push(`一部のショートカットを登録できませんでした（${failed.length}件・他アプリと重複の可能性）`);
    }
    // 同じ内容を、ボタンを並べ替えるたびなどに繰り返し出さない
    const key = messages.join("|") + "#" + blocked.map((t) => t.id).join(",") + "#" + (failed || []).join(",");
    if (messages.length && key !== lastHotkeyNoticeKey) showToast(messages.join(" ／ "));
    lastHotkeyNoticeKey = messages.length ? key : "";
  }).catch(() => {});
}

// OBS連携は廃止した。以前のバージョンで作ったOBS用のボタン（マルチ操作の中の動作を含む）と、
// 接続設定（ホスト・ポート・パスワード）を、読み込んだデータから取り除く（メモリ上の処理。保存は呼び出し側）。
function removeObsLeftovers() {
  const result = { removedTiles: 0, removedSubs: 0, removedDiscord: 0, settingsChanged: false };
  if (!Array.isArray(tiles)) tiles = [];
  const before = tiles.length;
  // Discord（キー送信）も廃止した。OBSと同じ扱いで、古いデータに残っていても取り除く
  const isGone = (x) => !!x && (x.type === "obs" || x.type === "discord");
  result.removedDiscord += tiles.filter((t) => t && t.type === "discord").length;
  tiles = tiles.filter((t) => !isGone(t));
  result.removedTiles = before - tiles.length;
  tiles.forEach((t) => {
    if (t && Array.isArray(t.subActions)) {
      const n = t.subActions.length;
      result.removedDiscord += t.subActions.filter((sub) => sub && sub.type === "discord").length;
      t.subActions = t.subActions.filter((sub) => !isGone(sub));
      result.removedSubs += n - t.subActions.length;
    }
  });
  if (settings && "l0BlockMicUnmute" in settings) { delete settings.l0BlockMicUnmute; result.settingsChanged = true; } // 「スマホからはミュートだけ」の設定は廃止した
  ["obsHost", "obsPort", "obsPassword"].forEach((key) => {
    if (settings && key in settings) {
      delete settings[key];
      result.settingsChanged = true;
    }
  });
  return result;
}

// マルチ操作にサウンドは入れられない。以前のバージョンで入れていた分は、読み込んだデータから取り除く（メモリ上の処理。保存は呼び出し側）。取り除いた数を返す。
function removeSoundFromMulti() {
  let removed = 0;
  if (!Array.isArray(tiles)) return 0;
  tiles.forEach((t) => {
    if (t && Array.isArray(t.subActions)) {
      const n = t.subActions.length;
      t.subActions = t.subActions.filter((sub) => !(sub && sub.type === "sound"));
      removed += n - t.subActions.length;
    }
  });
  return removed;
}

async function init() {
  tiles = (await window.api.loadTiles()) || [];
  if (!Array.isArray(tiles)) tiles = [];
  const loaded = await window.api.loadSettings();
  settings = { ...DEFAULT_SETTINGS, ...(loaded || {}) };
  tiles.forEach((t) => { if (t && t.type === "media") t.icon = { kind: "default", value: "" }; }); // メディアのアイコンは既定のみ
  // メディアキー（再生/一時停止・次の曲など）は、Launch-Kのサウンドボタンの再生には作用させない
  try {
    if (navigator.mediaSession) {
      ["play", "pause", "stop", "previoustrack", "nexttrack", "seekbackward", "seekforward", "seekto"].forEach((a) => { try { navigator.mediaSession.setActionHandler(a, () => {}); } catch (e) { /* 無視 */ } });
    }
  } catch (e) { /* 無視 */ }
  try { timerOpen = !!(await window.api.timerIsOpen()); } catch (e) { timerOpen = false; }
  window.api.onTimerState((open) => {
    timerOpen = !!open;
    try { renderGrid(); } catch (e) { /* 無視 */ }
    try { if (IS_LAUNCH0 && typeof l0PushState === "function") l0PushState(); } catch (e) { /* 無視 */ } // スマホのタイマーのボタンも、暗くする／戻す
  });
  const obsCleanup = removeObsLeftovers();
  const soundSubsRemoved = removeSoundFromMulti();
  ensurePageThemes();
  if (IS_LAUNCH0) { await initLaunch0(); return; } // Launch-0：ボタンの一覧やショートカットは扱わない（launch0.js）
  applyTheme();
  updateLockButton();
  renderGrid();
  syncHotkeys(WINDOW_PAGE_INDEX === 0);
  if (WINDOW_PAGE_INDEX === 0) {
    // 更新が終わって最初の起動のときだけ、「更新しました」と知らせる
    window.api.takeUpdatedNotice().then((n) => { if (n && n.to) showToast(`更新が完了しました（v${n.from} → v${n.to}）`); }).catch(() => {});
  }
  if (WINDOW_PAGE_INDEX === 0) window.api.onLaunch0Ended((reason) => { const m = l0EndMessage(reason); if (m) showToast(m); });
  // 取り除いたOBS関連のデータを保存する（メイン画面だけが行う。同時に複数の窓が保存して競合しないように）
  if (WINDOW_PAGE_INDEX === 0 && (obsCleanup.removedTiles || obsCleanup.removedSubs || obsCleanup.settingsChanged)) {
    try {
      if (obsCleanup.removedTiles || obsCleanup.removedSubs) await persistTiles();
      if (obsCleanup.settingsChanged) await persistSettings();
      const count = obsCleanup.removedTiles + obsCleanup.removedSubs;
      const obsCount = count - obsCleanup.removedDiscord;
      if (obsCleanup.removedDiscord) showToast(`Discord（キー送信）は廃止しました。Discord用のボタン・動作${obsCleanup.removedDiscord}個を取り除きました`);
      else if (obsCount > 0) showToast(`OBS連携は廃止しました。OBS用のボタン・動作${obsCount}個を取り除きました`);
    } catch (e) {
      console.warn("OBS cleanup save failed:", e && e.message);
    }
  }
  if (WINDOW_PAGE_INDEX === 0 && soundSubsRemoved) {
    try {
      await persistTiles();
      showToast(`マルチ操作から、サウンドの動作${soundSubsRemoved}個を取り除きました（サウンドはマルチ操作に入れられません）`);
    } catch (e) {
      console.warn("sound cleanup save failed:", e && e.message);
    }
  }
  // ミュート系のアイコンを、OSの実際の状態に合わせる。起動時に1回、その後は画面に戻ってきたとき
  // （フォーカス・再表示）と、見えている間の定期的な読み直し（2秒ごと）で最新に保つ。
  // 起動直後はPowerShellの起動・C#のコンパイルが重く、PC起動時の立ち上がりを遅くするため、起動から3秒は読まない（定期・フォーカス・再表示の読み直しも同様）。
  scheduleMuteRefresh(MUTE_READ_NOT_BEFORE_MS);
  window.addEventListener("focus", () => scheduleMuteRefresh(100));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") scheduleMuteRefresh(100); });
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (muteSlow && Date.now() - lastMuteReadAt < MUTE_POLL_SLOW_MS) return;
    refreshMuteStates();
  }, MUTE_POLL_INTERVAL_MS);
  window.api.onHotkeyTriggered((id) => {
    const tile = tiles.find((t) => t.id === id);
    if (tile) handleTileClick(tile);
  });
  // 他のウィンドウ（メイン／ページ別画面）でタイルや設定が変更されたときに、
  // このウィンドウにも反映する。
  window.api.onMicChanged(() => { scheduleMuteRefresh(0); refreshMicModalList(); });
  if (window.api.onMicNotice) window.api.onMicNotice((text) => { if (text) showToast(text); }); // マイクのミュートを自動で解除したときの通知（画面が開いているとき）
  // Windowsの「音声の機器が変わった」知らせ：すぐ読み直す（つないだ直後に、ボタン・自動解除・記録に反映するため）。届かなくても、定期確認が働く
  try { if (navigator.mediaDevices && window.api.micDeviceChanged) navigator.mediaDevices.addEventListener("devicechange", () => { window.api.micDeviceChanged(); }); } catch (e) { /* 無視 */ }
  window.addEventListener("focus", checkLegacyAllMicNotice);
  document.addEventListener("visibilitychange", checkLegacyAllMicNotice);
  setTimeout(checkLegacyAllMicNotice, 1500); // 起動して、画面が見えているときの、最初の確認
  window.api.onTilesChanged(async () => {
    tiles = (await window.api.loadTiles()) || [];
    renderGrid();
    syncHotkeys();
  });
  window.api.onSettingsChanged(async () => {
    const reloaded = await window.api.loadSettings();
    settings = { ...DEFAULT_SETTINGS, ...(reloaded || {}) };
    ensurePageThemes();
    applyTheme();
    updateLockButton();
    renderGrid();
    if (settingsOverlayEl.classList.contains("show")) renderSettingsPanel();
  });
  // マルチ操作の実行中は、このウィンドウ・他ページの別画面を問わず、
  // 全ボタンとページ切替をロックする。
  window.api.onBusyChange((isBusy) => {
    document.body.classList.toggle("global-busy", !!isBusy);
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderGrid, 120);
  });
}

// ---------- レイアウト計算（列数・ページング）----------
let lastClampNotice = null;

// レイアウトの優先順位：
// ・行数/列数が両方「自動」→ 画面幅に沿って列数・行数が変わる（アイコンサイズはほぼ一定）
// ・行数or列数を固定 → その数を絶対に保ち、代わりにアイコンサイズが自動で伸縮する（アイコンは常に最優先度が低い）
// 行数・列数を両方固定しているときは、実際に使っている行数（ボタン数＋追加ボタン）を基準に、
// ウィンドウの高さ・ボタンの大きさ・最小サイズを決める（使っていない行ぶんの空白を作らない）。
// 行が増えたときは、ボタンの大きさを保ったまま、ウィンドウを1行ぶんずつ下へ広げる。
let growHint = 0; // 広げている最中だけ、広がった後の高さで先に計算するための余裕（px）
let lastUsedRows = null, lastLayoutTile = 0, lastLayoutKey = "", lastLayoutInnerW = 0;
function computeLayout() {
  const containerWidth = gridEl.clientWidth || Math.max(300, window.innerWidth - 24);
  const gap = gridGap();
  const rowGap = gridRowGap();
  const gridTop = gridEl.getBoundingClientRect().top || 160;
  // 下端の無駄な余白をさらに詰めるため、安全マージンを最小限まで削っている
  // （#appのpadding-bottom=4pxと、行数計算の丸め誤差を防ぐための予備8pxの合計＝12px）。
  const availableHeight = Math.max(MIN_TILE, window.innerHeight + growHint - gridTop - 4 - 8);

  const pageLayout = currentPageTheme(); // 行数・列数はこのウィンドウの画面ごとの設定
  const colsFixed = pageLayout.gridColumns !== "auto";
  const rowsFixed = pageLayout.gridRows !== "auto";
  let columns, rows, tileSize, clamp = null;
  let usedRows = null; // 行列とも固定のときだけ使う「実際に使っている行数」

  if (colsFixed && rowsFixed) {
    columns = Math.max(1, Number(pageLayout.gridColumns));
    rows = Math.max(1, Number(pageLayout.gridRows));
    usedRows = Math.max(1, Math.min(rows, Math.ceil((currentPageTiles().length + 1) / columns)));
    const widthBased = (containerWidth - gap * (columns - 1)) / columns;
    const heightBased = (availableHeight - rowGap * (usedRows - 1)) / usedRows;
    tileSize = Math.floor(Math.min(widthBased, heightBased));
  } else if (colsFixed) {
    columns = Math.max(1, Number(pageLayout.gridColumns));
    tileSize = Math.floor((containerWidth - gap * (columns - 1)) / columns);
    rows = Math.max(1, Math.floor((availableHeight + rowGap) / (tileSize + rowGap)));
  } else if (rowsFixed) {
    rows = Math.max(1, Number(pageLayout.gridRows));
    tileSize = Math.floor((availableHeight - rowGap * (rows - 1)) / rows);
    columns = Math.max(1, Math.floor((containerWidth + gap) / (tileSize + gap)));
  } else {
    // 行数・列数が両方「自動」：列数を1つずつ試しながら、今のページの個数
    // （＋追加ボタン分）がちょうど収まる行数になったときにボタンが一番
    // 大きくなる組み合わせを探す。
    // 以前は基準サイズから決め打ちで列数を決めていたため、実際には画面に
    // もっと大きく収まる余地があってもそこまで使い切れず、最後の行の下などに
    // 無駄な余白が残ることがあった。
    const totalItems = currentPageTiles().length + 1;
    const maxColsByWidth = Math.max(1, Math.floor((containerWidth + gap) / (AUTO_MIN_TILE + gap)));
    const maxRowsByHeight = Math.max(1, Math.floor((availableHeight + rowGap) / (AUTO_MIN_TILE + rowGap)));
    let best = null;
    for (let cols = 1; cols <= maxColsByWidth; cols++) {
      const neededRows = Math.max(1, Math.ceil(totalItems / cols));
      // 縦に収まらない列数は基本除外するが、どの列数を試しても収まりきらない
      // ほど極端に狭い画面のための保険として、最後（最大列数）の候補だけは残す。
      if (neededRows > maxRowsByHeight && cols < maxColsByWidth) continue;
      const widthBased = Math.floor((containerWidth - gap * (cols - 1)) / cols);
      const heightBased = Math.floor((availableHeight - rowGap * (neededRows - 1)) / neededRows);
      const size = Math.min(widthBased, heightBased);
      if (size < AUTO_MIN_TILE) continue;
      if (!best || size > best.size) best = { cols, rows: neededRows, size };
    }
    if (best) {
      columns = best.cols;
      rows = best.rows;
      tileSize = best.size;
    } else {
      // 何を試しても収まらない極端に狭いケースのフォールバック
      columns = maxColsByWidth;
      // 縦に収まらない分はサブページへ送る（はみ出して途切れないようにする）
      rows = Math.max(1, Math.min(maxRowsByHeight, Math.ceil(totalItems / columns)));
      tileSize = AUTO_MIN_TILE;
    }
  }

  // どの指定でも、決めた行列がウィンドウの中に収まる大きさまで必ず縮める（途切れ防止。下限は MIN_TILE）。
  {
    const fitW = Math.floor((containerWidth - gap * (columns - 1)) / columns);
    const fitRows = usedRows || rows;
    const fitH = Math.floor((availableHeight - rowGap * (fitRows - 1)) / fitRows);
    tileSize = Math.min(tileSize, fitW, fitH);
  }
  if (tileSize < MIN_TILE) { tileSize = MIN_TILE; clamp = "min"; }
  if (tileSize > MAX_TILE) { tileSize = MAX_TILE; clamp = "max"; }

  if ((colsFixed || rowsFixed) && clamp !== lastClampNotice) {
    if (clamp === "min") showToast("指定した行数・列数だと、アイコンをこれ以上小さくできません");
    if (clamp === "max") showToast("指定した行数・列数だと、アイコンをこれ以上大きくできません");
  }
  lastClampNotice = clamp;

  return { columns, rows, perPage: columns * rows, tileSize, usedRows: usedRows || rows };
}

function currentPageTiles() {
  return tiles.filter((t) => (t.pageIndex || 0) === activePage);
}

// ページ切替UIはハンバーガーメニュー内（設定パネル）に移動したが、新しいモデルでは
// 1つのウィンドウが担当するページは固定（WINDOW_PAGE_INDEX）。設定でページ数が
// 減らされ、このウィンドウのページ自体が無くなった場合は、他ページの中身に
// 差し替えるのではなく、このウィンドウ（別画面）を自動的に閉じる。
function clampActivePage() {
  if (WINDOW_PAGE_INDEX > 0 && WINDOW_PAGE_INDEX > settings.pageCount - 1 && !selfClosing) {
    selfClosing = true;
    window.close();
  }
}

// PC画面（作業領域）の1/7以下の広さのときは、削除ボタンを出さない
function isSmallWindow() {
  const areaWin = window.innerWidth * window.innerHeight;
  const areaScr = (window.screen.availWidth || window.screen.width) * (window.screen.availHeight || window.screen.height);
  return areaScr > 0 && areaWin <= areaScr / 7;
}
let lastTotalPages = 1;
let gridRelayoutGuard = false;
function renderGrid() {
  reconcileSounds(); // 削除・変更されたサウンドボタンの音は止める
  if (IS_LAUNCH0) { l0OnGridRender(); return; } // Launch-0ではグリッドを描かない（ミュート状態などをスマホへ反映するだけ）
  window.api.hideTooltip(); // 再描画で消えるボタンのツールチップが残らないようにする
  clampActivePage();
  const gridTopUsed = gridEl.getBoundingClientRect().top; // この値でレイアウトを計算する（後でページ切替UIの有無でずれたら計算し直す）
  const pageTiles = currentPageTiles();
  emptyHintEl.style.display = pageTiles.length === 0 ? "block" : "none";
  let layout = computeLayout();
  {
    const plg = currentPageTheme();
    const fixedBoth = plg.gridColumns !== "auto" && plg.gridRows !== "auto";
    const key = `${layout.columns}x${layout.rows}x${gridGap()}`;
    // ボタンを増やして使う行が増えたときは、ボタンの大きさを保ったまま、ウィンドウを増えた行ぶんだけ下へ広げる。
    if (fixedBoth && lastUsedRows !== null && key === lastLayoutKey && layout.usedRows > lastUsedRows
        && lastLayoutTile > 0 && window.innerWidth === lastLayoutInnerW && growHint === 0) {
      const needH = Math.ceil(gridEl.getBoundingClientRect().top + 12 + layout.usedRows * lastLayoutTile + (layout.usedRows - 1) * gridRowGap()) + 1;
      if (needH > window.innerHeight) {
        growHint = needH - window.innerHeight;
        window.api.resizeWindow({ width: window.innerWidth, height: needH })
          .catch(() => {})
          .finally(() => { growHint = 0; renderGrid(); }); // 実際に広がれなかった場合は、ここで本来の大きさに計算し直す
        layout = computeLayout();
      }
    }
    lastUsedRows = fixedBoth ? layout.usedRows : null;
    lastLayoutTile = layout.tileSize;
    lastLayoutKey = key;
    lastLayoutInnerW = window.innerWidth;
  }
  const { columns, rows, perPage, tileSize, usedRows } = layout;
  gridEl.style.gridTemplateColumns = `repeat(${columns}, ${tileSize}px)`;
  // 実際に使っている行ぶんの高さを確保する（サブページがあるときは、1ページ分フルの行数になる）。
  gridEl.style.minHeight = Math.max(0, usedRows * tileSize + (usedRows - 1) * gridRowGap()) + "px";
  // ボタン下の名前・ショートカット表示は廃止したため、アイコンは常に枠のギリギリまで大きく表示する。
  const pageView = currentPageTheme();
  const labelsHidden = true; // ボタン下の名前・ショートカット表示は廃止（名前などはツールチップで確認できる）
  // アイコンの大中小（枠に対する占有率）はページごとのテーマ設定から取得する。
  const iconSizeKey = ICON_SIZE_KEYS.includes(pageView.iconSize) ? pageView.iconSize : "large";
  const iconSizeRatios = ICON_SIZE_RATIOS[iconSizeKey];
  document.documentElement.style.setProperty("--icon-size", Math.round(tileSize * (labelsHidden ? iconSizeRatios.hidden : iconSizeRatios.shown)) + "px");
  // 編集・削除ボタン（.icon-btn）を、ウィンドウサイズやタイル自体の大きさに応じて
  // 自動で小さくするための基準値。現状の固定サイズ（24px相当）を上限として、
  // タイルが小さいときはそれより縮小し、GUIとして破綻しない程度の下限（16px）で止める。
  document.documentElement.style.setProperty("--tile-size", tileSize + "px");
  // ボタンが小さいときは、編集・削除ボタンを横並びにするとアイコンの中央付近を覆ってしまうため、
  // 縦に並べて右端に寄せる（CSSの .grid.compact-tiles）。
  gridEl.classList.toggle("compact-tiles", tileSize < 110);
  gridEl.classList.toggle("small-window", isSmallWindow());
  const editLocked = isEditLocked(tileSize);
  gridEl.classList.toggle("edit-locked", editLocked);
  if (lastEditLocked === false && editLocked) showToast("ウィンドウが小さいため、編集・削除はできません。広げると使えます");
  lastEditLocked = editLocked;

  const combined = [...pageTiles, { __addTile: true }];
  const totalPages = Math.max(1, Math.ceil(combined.length / perPage));
  lastTotalPages = totalPages;
  if (currentPage >= totalPages) currentPage = totalPages - 1;
  if (currentPage < 0) currentPage = 0;
  const start = currentPage * perPage;
  const pageItems = combined.slice(start, start + perPage);

  gridEl.innerHTML = "";
  pageItems.forEach((item) => {
    if (item.__addTile) {
      const addBtn = document.createElement("button");
      addBtn.className = "add-tile";
      addBtn.innerHTML = `<span style="font-size:26px;">＋</span><span class="mono" style="font-size:11px;">追加</span>`;
      addBtn.addEventListener("click", openAddModal);
      gridEl.appendChild(addBtn);
      return;
    }
    gridEl.appendChild(buildTileElement(item));
  });

  renderPager(totalPages);

  // ページ切替（◀ 1 / 2 ▶）の表示・非表示でグリッドの上端がずれると、計算に使った上端との差で
  // アイコンの大きさがサブページ切替のたびに変わってしまう。ずれていたら、実際の上端で1回だけ計算し直す。
  if (!gridRelayoutGuard && Math.abs(gridEl.getBoundingClientRect().top - gridTopUsed) > 0.5) {
    gridRelayoutGuard = true;
    try { renderGrid(); } finally { gridRelayoutGuard = false; }
  }
  syncWindowMinSize();
}

// 並べ替えドラッグの直後、移動したボタンが今見えているサブページの外に
// 出てしまって「見切れて消えた」ように見えないよう、そのボタンを含む
// サブページへ自動的に移動してから再描画する。
function ensureTileVisibleThenRender(tileId) {
  const { perPage } = computeLayout();
  const idx = currentPageTiles().findIndex((x) => x.id === tileId);
  if (idx !== -1 && perPage > 0) currentPage = Math.floor(idx / perPage);
  renderGrid();
}

// ドラッグしたボタンを、そのページの一番最後（＋ボタンの直前）に移動する。
// 「＋」ボタンやグリッドの余白部分にドロップしたときの受け皿として使う
// （＝これが無いと、他のボタンにピッタリ重ねてドロップしないと反応せず、
// 「うまく位置を変えられない」と感じる原因になっていた）。
function moveTileToEndOfPage(tileId) {
  const fromIdx = tiles.findIndex((x) => x.id === tileId);
  if (fromIdx === -1) return;
  const [moved] = tiles.splice(fromIdx, 1);
  let insertAt = tiles.length;
  for (let i = tiles.length - 1; i >= 0; i--) {
    if ((tiles[i].pageIndex || 0) === (moved.pageIndex || 0)) { insertAt = i + 1; break; }
  }
  tiles.splice(insertAt, 0, moved);
  persistTiles();
  ensureTileVisibleThenRender(moved.id);
}

function renderPager(totalPages) {
  const pager = document.getElementById("headerPager");
  if (totalPages <= 1) {
    pager.style.display = "none";
    pager.innerHTML = "";
    return;
  }
  pager.style.display = "flex";
  pager.innerHTML = `
    <button class="btn default pager-btn" id="prevPage" title="前のページ">◀</button>
    <span class="mono pager-count">${currentPage + 1} / ${totalPages}</span>
    <button class="btn default pager-btn" id="nextPage" title="次のページ">▶</button>
  `;
  const prevBtn = document.getElementById("prevPage");
  const nextBtn = document.getElementById("nextPage");
  prevBtn.addEventListener("click", () => { currentPage = Math.max(0, currentPage - 1); renderGrid(); });
  nextBtn.addEventListener("click", () => { currentPage = currentPage + 1; renderGrid(); });
  // アイコンをドラッグしたまま◀/▶の上に0.7秒ホバーし続けると、掴んだままサブページを送れるようにする
  // （iOSのホーム画面編集などでおなじみの「エッジオートフリップ」）。
  attachPagerDragFlip(prevBtn, -1, totalPages);
  attachPagerDragFlip(nextBtn, 1, totalPages);
  fitPager();
}
// 右上の🔒と重なりそうなときだけ「1 / 2」の文字を消して◀▶だけにする（それ以上の省略はしない）。
function fitPager() {
  const pager = document.getElementById("headerPager");
  if (!pager || pager.style.display === "none") return;
  pager.classList.remove("no-count");
  const pr = pager.getBoundingClientRect();
  const lr = lockBtn.getBoundingClientRect();
  if (pr.height > 0 && pr.top < lr.bottom && pr.bottom > lr.top && pr.right > lr.left - 6) pager.classList.add("no-count");
}

const PAGER_DRAG_FLIP_DELAY_MS = 700;
function attachPagerDragFlip(btn, delta, totalPages) {
  let timer = null;
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
  btn.addEventListener("dragover", (e) => {
    if (!dragSourceId) return; // アイコンをドラッグ中でなければ何もしない（通常のクリックに影響させない）
    e.preventDefault();
    if (timer) return; // 既に予約済みなら何もしない（ホバーし続けている間は1回だけ発火させる）
    timer = setTimeout(() => {
      timer = null;
      if (!dragSourceId) return; // タイマー待ちの間にドラッグが終わっていたら何もしない
      currentPage = delta < 0 ? Math.max(0, currentPage - 1) : Math.min(totalPages - 1, currentPage + 1);
      renderGrid();
    }, PAGER_DRAG_FLIP_DELAY_MS);
  });
  btn.addEventListener("dragleave", clear);
  btn.addEventListener("drop", (e) => { e.preventDefault(); clear(); });
}

// マイクのボタンの見た目：未接続・未選択はグレー、一部だけミュート／確認できないときは右上に注意マーク
function applyMicTileLook(btn, tile) {
  const st = micState(tile);
  if (st === "none" || st === "unselected") {
    btn.style.opacity = "0.45";
    btn.setAttribute("aria-disabled", "true");
    btn.dataset.micState = st;
  } else if (st === "partial" || st === "unknown") {
    const b = document.createElement("span");
    b.textContent = "!";
    b.setAttribute("aria-label", st === "partial" ? "一部のマイクが開いています" : "マイクの状態を確認できません");
    b.style.cssText = "position:absolute;top:6px;right:6px;width:18px;height:18px;border-radius:50%;background:#FFB238;color:#14161B;font-size:12px;font-weight:800;display:flex;align-items:center;justify-content:center;pointer-events:none;";
    btn.style.position = "relative";
    btn.appendChild(b);
    btn.dataset.micState = st;
  }
}

function buildTileElement(tile) {
  const wrap = document.createElement("div");
  wrap.className = "tile-wrap";
  wrap.draggable = true;
  wrap.dataset.id = tile.id;

  wrap.addEventListener("dragstart", (e) => {
    dragSourceId = tile.id;
    cancelHold();
    // 壁紙モード（背景を画像にしている）だとタイルの背景が半透明になっており、
    // ブラウザ標準のドラッグ用サムネイルをそのまま使うと、dragstart時点の
    // 背後の壁紙が透けた状態が1枚絵として焼き付いてしまい、ドラッグ中その
    // 「壁紙の切れ端」だけがタイルにくっついて一緒に動くように見えてしまう。
    // これを防ぐため、ドラッグ中だけ使う不透明な代役（クローン）を画面外に
    // 用意し、setDragImageでそちらを使わせる。
    try {
      const rect = btn.getBoundingClientRect();
      const ghost = btn.cloneNode(true);
      ghost.style.position = "fixed";
      ghost.style.top = "-2000px";
      ghost.style.left = "-2000px";
      ghost.style.margin = "0";
      ghost.style.width = rect.width + "px";
      ghost.style.height = rect.height + "px";
      ghost.style.pointerEvents = "none";
      // テーマの半透明色に関わらず、ドラッグ画像だけは必ず不透明にする
      ghost.style.backgroundColor = "#262B35";
      ghost.style.backgroundImage = "linear-gradient(160deg, var(--panel-alt), var(--panel))";
      document.body.appendChild(ghost);
      dragGhostEl = ghost;
      e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
    } catch (err) {
      /* 代役の生成に失敗しても、通常のドラッグ動作自体は継続させる */
    }
  });
  wrap.addEventListener("dragend", () => {
    dragSourceId = null;
    if (dragGhostEl) { dragGhostEl.remove(); dragGhostEl = null; }
  });
  wrap.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); });
  wrap.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragSourceId || dragSourceId === tile.id) return;
    const fromIdx = tiles.findIndex((x) => x.id === dragSourceId);
    const toIdx = tiles.findIndex((x) => x.id === tile.id);
    if (fromIdx === -1 || toIdx === -1) { dragSourceId = null; return; }
    // 以前は「間に挟まっている他のボタンまで詰めて動く」挿入方式だったため、
    // 2つを入れ替えたつもりが、間のボタンまでズレて予想外の並びになっていた。
    // ドラッグしたボタンとドロップ先のボタンの位置だけを、他は動かさずそのまま入れ替える。
    const draggedTile = tiles[fromIdx];
    [tiles[fromIdx], tiles[toIdx]] = [tiles[toIdx], tiles[fromIdx]];
    dragSourceId = null;
    persistTiles();
    ensureTileVisibleThenRender(draggedTile.id);
  });

  const btn = document.createElement("button");
  btn.className = "tile" + (timerOpen && tileOpensTimer(tile) ? " timer-busy" : "");
  btn.innerHTML = `
    <div class="tile-icon-wrap">
      <div class="tile-icon${isCssIconTile(tile) ? " css-icon" : ""}" style="${iconBg(tile)}">${iconInner(tile)}</div>
    </div>
  `;

  if (isMicTile(tile)) applyMicTileLook(btn, tile);

  const isHoldType = (tile.type === "volume" || tile.type === "brightness" || tile.type === "zoom") && (tile.action === "up" || tile.action === "down" || tile.action === "in" || tile.action === "out");
  if (isHoldType) {
    btn.addEventListener("pointerdown", () => startHold(tile));
    btn.addEventListener("pointerup", () => releaseHold(tile));
    btn.addEventListener("pointerleave", cancelHold);
    btn.addEventListener("pointercancel", cancelHold);
    btn.addEventListener("dragstart", cancelHold);
  } else {
    btn.addEventListener("click", () => handleTileClick(tile));
  }

  const actions = document.createElement("div");
  actions.className = "tile-actions";
  actions.innerHTML = `<div class="icon-btn" data-act="edit">✎</div><div class="icon-btn danger" data-act="del">🗑</div>`;
  actions.querySelector('[data-act="edit"]').addEventListener("click", (e) => { e.stopPropagation(); openEditModal(tile); });
  actions.querySelector('[data-act="del"]').addEventListener("click", (e) => { e.stopPropagation(); openConfirmDelete(tile.id); });

  wrap.appendChild(btn);
  wrap.appendChild(actions);

  // ツールチップ（名前・ショートカット表示）は、アプリ画面の枠で見切れないよう、
  // 画面内のDOMではなく、メインプロセス側の専用ウィンドウに表示する（画面外にもはみ出せる）。
  wrap.addEventListener("mouseenter", () => {
    if (currentPageTheme().showTooltip === false) return; // 画面ごとの設定でツールチップをオフにできる
    // アイコン枠（ボタン裏の枠）が見えない設定（透明度0%）のときは、枠ではなくアイコンの下に出す
    const iconEl = btn.querySelector(".tile-icon");
    const r = (currentPanelOpacity() <= 0 && iconEl) ? iconEl.getBoundingClientRect() : btn.getBoundingClientRect();
    window.api.showTooltip({
      name: tile.name || "無題",
      key: tile.hotkey ? formatHotkeyForTooltip(tile.hotkey) : "",
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    });
  });
  wrap.addEventListener("mouseleave", () => window.api.hideTooltip());
  wrap.addEventListener("dragstart", () => window.api.hideTooltip());

  return wrap;
}

let holdStartTimer = null;
let holdFired = false; // 保留時間内に一度でも実行済みかどうか
let brightnessSessionActive = false; // 明るさ調整の連打中だけ、PowerShellのプロセス再起動コストを避けるためのセッションを張っておく
function startHold(tile) {
  cancelHold();
  // ドラッグ（並び替え）操作との判別のため、少しだけ待ってから連続実行を開始する。
  // この間に dragstart が発生した場合は cancelHold() で取り消される。
  holdStartTimer = setTimeout(() => {
    holdStartTimer = null;
    holdFired = true;
    // 明るさ調整は（マイクミュート等と同様に）実装が複雑なWMI経由のため、
    // koffiのネイティブ実装がなくPowerShellを都度起動している。220ms間隔の
    // 連打のたびに新しいPowerShellプロセスを起動すると反応が遅れがちになるため、
    // 「マルチ操作」と同じ常駐PowerShellセッションを流用し、押している間だけ
    // プロセスを使い回すことで体感速度を上げる（失敗時は従来通り都度起動にフォールバックする）。
    if (tile.type === "brightness" && !brightnessSessionActive) {
      brightnessSessionActive = true;
      window.api.startMultiSession?.({});
    }
    handleTileClick(tile);
    holdTimer = setInterval(() => handleTileClick(tile), 220);
  }, 140);
}
// 指を離したとき：保留タイマーがまだ発火していなければ「シングルタップ」とみなし、
// その場で1回だけ実行する（これがないと素早いタップ・連打が反応しなくなる）。
function releaseHold(tile) {
  if (holdStartTimer) {
    clearTimeout(holdStartTimer);
    holdStartTimer = null;
    if (!holdFired) handleTileClick(tile);
  }
  if (holdTimer) clearInterval(holdTimer);
  holdTimer = null;
  holdFired = false;
  endBrightnessSessionIfActive();
}
// ドラッグ開始・ポインタ消失など「クリックとして扱わない」ケース用。実行はしない。
function cancelHold() {
  if (holdStartTimer) clearTimeout(holdStartTimer);
  holdStartTimer = null;
  if (holdTimer) clearInterval(holdTimer);
  holdTimer = null;
  holdFired = false;
  endBrightnessSessionIfActive();
}
function endBrightnessSessionIfActive() {
  if (brightnessSessionActive) {
    brightnessSessionActive = false;
    window.api.endMultiSession?.();
  }
}

// アイコンが「CSS描画」（種類が既定・CSS。画像・絵文字が設定されていない場合を含む）かどうか。
// iconInner() が画像・絵文字として描画しない場合と同じ条件にしてある。
function isCssIconTile(tile) {
  const kind = tile && tile.icon ? tile.icon.kind : undefined;
  const value = tile && tile.icon ? tile.icon.value : undefined;
  if (kind === "image" && value) return false;
  if (kind === "emoji" && value) return false;
  return true;
}
// forceOff：編集モーダルで「オフのとき」のプレビューを見せるためだけの引数（省略時は実際の状態を使う）。
// オン用・オフ用のCSSアイコンを両方選んでいるボタンだけ、オフ（ミュート中）のときに別の色を使える。未設定なら、今までどおりの赤
function offColorFor(tile) {
  return tile && tile.icon?.kind === "css" && tileHasToggle(tile) && /^#[0-9a-fA-F]{6}$/.test(String(tile.offColor || "")) ? tile.offColor : null;
}
function iconBg(tile, forceOff) {
  if (tile.icon?.kind === "image" && tile.icon.value) return "";
  const muted = forceOff !== undefined ? forceOff : isTileMuted(tile);
  if (muted) {
    const oc = offColorFor(tile);
    if (oc) return tile.icon.filled ? `background:${oc};` : `background:${oc}26;`;
    return "background:#FF6B5E33;";
  }
  // 「CSS」アイコンは、背景を薄い着色（既定）ではなく、テーマカラーで塗りつぶすことができる。
  if (tile.icon?.kind === "css" && tile.icon.filled) return `background:${safeColor(tile.color)};`;
  return `background:${safeColor(tile.color)}26;`;
}
function iconInner(tile, forceOff) {
  const isOff = forceOff !== undefined ? forceOff : isIconOff(tile);
  const muteType = tileHasToggle(tile); // マイク・スピーカーのミュート系
  // サウンドは、オフ（止まっている）のとき、画像・絵文字を少し暗くする。ミュート系は、暗くせず、斜線（または、選んだオフ用の画像）で見分ける
  const dim = tile.type === "sound" && isOff ? "filter:brightness(0.6);" : "";
  if (tile.icon?.kind === "image" && tile.icon.value) {
    if (muteType && isOff) {
      if (tile.icon.offValue) return `<img src="${escapeHtml(toFileUrl(tile.icon.offValue))}" alt="" />`;
      return `<span class="icon-slash"><img src="${escapeHtml(toFileUrl(tile.icon.value))}" alt="" /></span>`;
    }
    return `<img src="${escapeHtml(toFileUrl(tile.icon.value))}" alt="" style="${dim}" />`;
  }
  if (tile.icon?.kind === "emoji" && tile.icon.value) {
    // 絵文字1文字ならこれまでと同じ大きさで表示。
    // 文字数が多い（例：日本語の略称テキスト）場合は、アイコン枠から
    // はみ出さないよう文字数に応じて縮小し、2行に折り返して中央に収める。
    const emojiHtml = (txt) => {
      const chars = Array.from(txt);
      const scale = chars.length <= 1 ? 0.64 : chars.length === 2 ? 0.46 : 0.4;
      return `<span class="tile-icon-emoji" style="font-size:calc(var(--icon-size) * ${scale});${dim}">${escapeHtml(txt)}</span>`;
    };
    if (muteType && isOff) {
      if (tile.icon.offValue) return emojiHtml(String(tile.icon.offValue));
      return `<span class="icon-slash">${emojiHtml(tile.icon.value)}</span>`;
    }
    return emojiHtml(tile.icon.value);
  }
  // css（自作アイコン・個別選択固定）または default（自動追従）はここで描画する。
  const off = forceOff !== undefined ? forceOff : isIconOff(tile);
  let svg;
  // オン/オフを持つタイル（ミュート系）でCSSアイコンを個別選択している場合は、
  // ユーザーがオン用・オフ用として選んだ2つのアイコンをそのまま出し分ける。
  if (tile.icon?.kind === "css" && tileHasToggle(tile) && tile.icon.offValue) {
    const key = off ? tile.icon.offValue : tile.icon.value;
    const def = CSS_ICONS[key] || CSS_ICONS.circleMark;
    // オフ用に、オン/オフ対応のアイコン（マイク・スピーカー・ヘッドホン・イヤホン）を選んでいるときは、斜線入りの図柄で表示する
    svg = off && def.toggle && def.offSvg ? def.offSvg : def.svg;
  } else {
    const iconKey = resolveCssIconKey(tile);
    const def = CSS_ICONS[iconKey] || CSS_ICONS.circleMark;
    if (off && tile.type === "sound") svg = def.offSvg || svgWithSlash(def.svg); // サウンドが止まっているとき：斜線入り
    else svg = off && def.toggle && def.offSvg ? def.offSvg : def.svg;
  }
  // ミュート系の赤い状態表示は、塗りつぶし設定より優先してそのまま見せる。
  // （サウンドの「オフ」は、本体の色はそのままで、斜線だけが赤い）
  const redBody = off && tileHasToggle(tile);
  const offColor = redBody ? offColorFor(tile) : null; // オフ用に色を選んでいるとき
  const mutedOverride = redBody && !offColor;
  const filled = tile.icon?.kind === "css" && tile.icon.filled && !mutedOverride;
  let color;
  if (offColor) {
    color = filled ? (luminance(safeColor(offColor)) < 0.5 ? "#FFFFFF" : "#14161B") : offColor;
  } else if (redBody) {
    color = "#FF6B5E";
  } else if (filled) {
    // 塗りつぶし背景の上でもアイコンがくっきり見えるよう、背景色の明るさに応じて白/黒を選ぶ。
    color = luminance(safeColor(tile.color)) < 0.5 ? "#FFFFFF" : "#14161B";
  } else {
    color = safeColor(tile.color);
  }
  return `<span style="color:${color};display:flex;align-items:center;justify-content:center;width:68%;height:68%;">${svg}</span>`;
}

// ---------- タイルを押したときの動作 ----------
let volumeCallInFlight = false;
let volumePendingTile = null;
// 音量操作はOS側の処理に少し時間がかかるため、実行中に連打された分は
// 取りこぼさず「実行中の分が終わったら直後にもう1回だけ」追いかけて実行する。
async function runVolumeAction(tile) {
  if (volumeCallInFlight) {
    volumePendingTile = tile;
    return;
  }
  volumeCallInFlight = true;
  try {
    const err = await window.api.setVolumeAction(tile.action, tile.repeatCount || 1);
    if (err) showToast(err);
    else if (tile.action === "mute") {
      // 押した直後は、いまの状態が分かっていれば反転して見た目にすぐ反映する。
      // そのあと、OSの実際の状態を読み直して正しい状態に合わせる（保存はしない）。
      if (audioMuteState.speaker !== null) { audioMuteState.speaker = !audioMuteState.speaker; renderGrid(); }
      scheduleMuteRefresh(250);
    }
  } finally {
    volumeCallInFlight = false;
    if (volumePendingTile) {
      const next = volumePendingTile;
      volumePendingTile = null;
      runVolumeAction(next);
    }
  }
}
async function runSoundTile(tile) {
  if (!tile.filePath) return showToast("音声ファイルが設定されていません");
  // 音声ファイル以外（動画・実行ファイルなど）は、サウンドボタンでは再生しない
  if (!isSoundFile(tile.filePath)) return showToast("再生できません：音声ファイル（" + SOUND_EXTS.join("・") + "）を選んでください");
  const volume = Math.max(0, Math.min(1, (tile.volume ?? 100) / 100));
  const cur = soundPlayers.get(tile.id);
  if (cur && cur.path !== tile.filePath) stopSoundFor(tile.id); // 別のファイルに変更されていたら、前の音は止める
  const player = soundPlayers.get(tile.id);
  if (player) {
    // 鳴っている間に同じボタン：一時停止。止まっている（一時停止中）なら、続きから再生。
    if (player.state === "playing") {
      player.audio.pause();
      player.state = "paused";
      renderGrid();
      return;
    }
    player.audio.volume = volume;
    player.state = "playing";
    renderGrid();
    try { await player.audio.play(); } catch (err) {
      if (err && err.name === "AbortError") return;
      stopSoundFor(tile.id);
      renderGrid();
      showToast("再生できませんでした" + (err && err.name ? "（" + err.name + "）" : ""));
    }
    return;
  }
  // 新しく再生する（同じボタンの音は、最初の1つだけ。連打しても重ならない）
  const audio = new Audio();
  const entry = { audio, state: "playing", path: tile.filePath };
  soundPlayers.set(tile.id, entry);
  const stillOurs = () => soundPlayers.get(tile.id) === entry;
  audio.addEventListener("ended", () => {
    // 最後まで鳴ったら自動で止まる（次に押すと、最初から）
    if (!stillOurs()) return;
    soundPlayers.delete(tile.id);
    renderGrid();
  });
  audio.addEventListener("error", () => {
    if (!stillOurs()) return;
    soundPlayers.delete(tile.id);
    renderGrid();
    const c = audio.error && audio.error.code;
    showToast(c === 4 ? "再生できませんでした：ファイルが見つからないか、形式が未対応です" : "再生できませんでした：読み込みエラー（" + (c || "?") + "）");
  });
  // 他のアプリ・キーボードのメディアキーなどで止められたり、再開されたりしたときも、表示を実際に合わせる
  audio.addEventListener("pause", () => {
    if (!stillOurs() || audio.ended || entry.state !== "playing") return;
    entry.state = "paused";
    renderGrid();
  });
  audio.addEventListener("playing", () => {
    if (!stillOurs() || entry.state === "playing") return;
    entry.state = "playing";
    renderGrid();
  });
  try {
    audio.preload = "auto";
    audio.src = toFileUrl(tile.filePath);
    audio.volume = volume;
    renderGrid();
    await audio.play();
  } catch (err) {
    if (err && err.name === "AbortError") return; // 読み込み中に一時停止された（連打）だけ
    if (stillOurs()) { soundPlayers.delete(tile.id); renderGrid(); }
    showToast("再生できませんでした" + (err && err.name ? "（" + err.name + "）" : ""));
  }
}
function confirmImportedLaunch(tile) {
  return new Promise((resolve) => {
    const targets = [tile, ...(Array.isArray(tile.subActions) ? tile.subActions : [])]
      .filter((x) => x && (x.type === "app" || x.type === "file" || x.type === "folder"))
      .map((x) => x.filePath || "(未設定)");
    modalBodyEl.innerHTML = `
      <p style="font-size:14px;color:var(--text);margin-bottom:10px;">このボタンは、バックアップから読み込んだものです。次を開きます。よろしいですか？</p>
      <div class="path-preview" style="margin:0 0 14px;word-break:break-all;line-height:1.7;">${targets.map((x) => escapeHtml(x)).join("<br>")}</div>
      <div class="modal-actions"><button class="btn default" id="cancelRunImported">やめる</button><button class="btn primary" id="okRunImported">開く（次からは確認しません）</button></div>
    `;
    document.getElementById("cancelRunImported").addEventListener("click", () => { closeModal(); resolve(false); });
    document.getElementById("okRunImported").addEventListener("click", () => { closeModal(); resolve(true); });
    overlayEl.classList.add("show");
  });
}
async function handleTileClick(tile, fromMulti) {
  // マルチ操作の実行中は、それ自身の内部処理（サブ動作の順次実行）以外からの
  // ボタン操作をすべて受け付けない。これを許すと、例えば「LINEを開いて応答待ち」の
  // 最中に別のマルチ操作や画面分割ボタンが動いてしまい、直前の動作を引き継ぐための
  // 共有情報（snapContextや、使用済みウィンドウの記録など）が2つの実行で混線し、
  // どちらか（または両方）の画面分割が誤ったウィンドウに効いてしまう恐れがあるため。
  if (!fromMulti && multiRunningIds.size > 0) {
    return showToast("マルチ操作の実行中は他のボタンを使用できません（完了までお待ちください）");
  }
  // バックアップ由来で、アプリ・ファイル・フォルダを開くボタンは、初めて押すときだけ確認する
  if (tile.needsConfirm && !fromMulti) {
    const ok = await confirmImportedLaunch(tile);
    if (!ok) return;
    delete tile.needsConfirm;
    try { await persistTiles(); } catch (e) { /* 無視 */ }
  }
  if (tile.type === "link") {
    if (!tile.url) return showToast("URLが設定されていません");
    const opts = {};
    if (snapContext && snapContext.newWindow) opts.newWindow = true;
    if (tile.browser && tile.browser !== "default") {
      opts.browser = tile.browser;
    }
    const err = await window.api.openExternal(tile.url, Object.keys(opts).length ? opts : undefined);
    if (err) showToast(err);
    return;
  }
  if (tile.type === "sound") {
    await runSoundTile(tile);
    return;
  }
  if (tile.type === "file" || tile.type === "app") {
    if (!tile.filePath) return showToast(tile.type === "app" ? "アプリが設定されていません" : "ファイルが設定されていません");
    if (tile.type === "app") await resolveNotepadShortcut(tile.filePath);
    if (tile.type === "app" && isNotepadPath(tile.filePath)) {
      const err = await window.api.memoAction(tile.memoMode || "open");
      if (err) showToast("開けませんでした：" + err);
      return;
    }
    const err = await window.api.openPath(tile.filePath, tile.type === "file" ? { maximize: tile.openMaximized === true } : undefined);
    if (err) showToast("開けませんでした：" + err);
    return;
  }
  if (tile.type === "folder") {
    if (!tile.filePath) return showToast("フォルダが設定されていません");
    const err = await window.api.openPath(tile.filePath, { maximize: tile.openMaximized === true });
    if (err) showToast("開けませんでした：" + err);
    return;
  }
  if (tile.type === "qr") {
    openQrModal(tile);
    return;
  }
  if (tile.type === "media") {
    if (!tile.action) return showToast("動作が設定されていません");
    const err = await window.api.setMediaAction(tile.action);
    if (err) showToast(err);
    return;
  }
  if (tile.type === "volume") {
    if (!tile.action) return showToast("動作が設定されていません");
    runVolumeAction(tile);
    return;
  }
  if (tile.type === "power") {
    if (!tile.action) return showToast("動作が設定されていません");
    openConfirmPower(tile.action);
    return;
  }
  if (tile.type === "mic" || tile.type === "micdev") {
    if (tile.type === "micdev" && !tile.micDeviceId) { showToast("マイクが選ばれていません。ボタンを編集して選んでください"); l0NoteFailure(); return; }
    const result = tile.type === "micdev" ? await window.api.micToggleDevice(tile.micDeviceId) : await window.api.setMicAction(tile.micExcludeIds);
    if (result && result.error) { showToast(result.error); l0NoteFailure(); await refreshMicNow(); return; }
    // 切り替え後の実際の状態（読み直した結果）を取り直して、そのまま表示に反映する（保存はしない）
    await refreshMicNow();
    return;
  }
  if (tile.type === "clipboard") {
    if (tile.action === "image") {
      if (!tile.filePath) return showToast("コピーする画像が設定されていません");
      const err = await window.api.copyImageToClipboard(tile.filePath);
      if (err) return showToast(err);
    } else if (tile.action === "file" || tile.action === "folder") {
      if (!tile.filePath) return showToast(tile.action === "folder" ? "コピーするフォルダが設定されていません" : "コピーするファイルが設定されていません");
      const err = await window.api.copyFileToClipboard(tile.filePath);
      if (err) return showToast(err);
    } else {
      if (!tile.text) return showToast("コピーする内容が設定されていません");
      await window.api.copyToClipboard(tile.text);
    }
    if (tile.autoPaste !== false) {
      const err = await window.api.pasteToActiveWindow();
      showToast(err ? err : "貼り付けました");
    } else {
      showToast("コピーしました");
    }
    return;
  }
  if (tile.type === "timer") {
    if (timerOpen) showToast("すでにタイマー画面は開いています");
    await window.api.openTimer(); // 開いているときは、その画面を前に出すだけ（2つ目は開かない）
    return;
  }
  if (tile.type === "window") {
    if (!tile.action) return showToast("動作が設定されていません");
    const err = await window.api.setSnapAction(tile.action, snapContext);
    if (err) showToast(err);
    return;
  }
  if (tile.type === "pageswitch") {
    if (tile.targetPage === undefined || tile.targetPage === null) return showToast("切り替え先の画面が設定されていません");
    window.api.openPage(tile.targetPage);
    // switchMode==="replace"のときだけ、切り替え先を開いたあとに今の画面を閉じる
    // （既定"add"は今まで通り、追加のウィンドウとして両方開いたままにする）。
    if (tile.switchMode === "replace") window.api.closeCurrentWindow();
    return;
  }
  if (tile.type === "brightness") {
    if (!tile.action) return showToast("動作が設定されていません");
    const delta = tile.action === "up" ? (tile.repeatCount || 3) : -(tile.repeatCount || 3);
    const err = await window.api.setBrightness(delta);
    if (err) showToast(err);
    return;
  }
  if (tile.type === "zoom") {
    if (!tile.action) return showToast("動作が設定されていません");
    const err = await window.api.setZoomAction(tile.action, tile.repeatCount || 1);
    if (err) showToast(err);
    return;
  }
  if (tile.type === "shortcutKeys") {
    if (!SHORTCUT_ACTIONS[tile.action]) return showToast("ショートカットが設定されていません");
    const err = await window.api.basicShortcut(tile.action);
    if (err) showToast(err);
    return;
  }
  if (tile.type === "screenshotFull") {
    const result = await window.api.captureFullScreenshot();
    if (result && result.error) showToast(result.error);
    else if (result && result.path) showToast("スクリーンショットを保存しました（ピクチャ → Launch-K Screenshots）");
    return;
  }
  if (tile.type === "multi") {
    await runMultiAction(tile);
    return;
  }
}

// 各動作の間隔。0にすると一部の動作（特にOS側の連続キー送信など）が
// 詰まって反応しないことがあるため、PCへの負担を抑えつつ「順番に実行されている」
// と体感できる程度の適度な間隔を空けて実行する。
const MULTI_ACTION_DELAY_MS = 300;
// アプリ・リンク・ファイルを「開く」動作の直後だけは、これより長めに待つ。
// 開いたウィンドウが実際に画面に現れて前面フォーカスを持つまでには、
// 通常の動作（音量やクリップボードなど）よりずっと時間がかかることがあり、
// ここが短いと「まだ前のウィンドウが前面にあるうちに次のスナップ動作が
// 実行されてしまい、開いたばかりのウィンドウではなく別のウィンドウに
// 効いてしまう」という順序のズレが起きる。
const MULTI_ACTION_OPEN_DELAY_MS = 500;
// 各動作の「このあとの待ち」を自動で決める。動作ごとに個別指定（waitAfter）があれば、そちらが優先される。
//  ・開く系の直後が画面分割のとき：画面分割側が新しいウィンドウの出現を30msごとに確認して待つ
//    （出現後は位置が落ち着くまで最大0.6秒待つ）ので、固定の待ちは不要。
//    ただし、最初の「開く→画面分割」で、実行を始めたときLaunch-K自身が前面にいない
//    （ショートカットキーで実行した）場合は、開く前の前面ウィンドウを新しいウィンドウと取り違えないよう、
//    これまで通り固定の待ちを残す。すでに1回画面分割したあとなら、配置済みウィンドウは
//    除外されるので取り違えない（canSkipOpenWait）。
//  ・画面分割の直後が「画面分割」または「開く系」のとき：配置は完了済みで、次の動作は
//    今配置したウィンドウの状態に依存しないので待たない。キー送信系（音量・ズームなど）の前は従来の待ちを残す。
function autoWaitAfterMs(type, nextType, canSkipOpenWait) {
  if (MULTI_ACTION_OPEN_TYPES.has(type)) {
    if (nextType === "window" && canSkipOpenWait) return 0;
    return MULTI_ACTION_OPEN_DELAY_MS;
  }
  if (type === "window" && (nextType === "window" || MULTI_ACTION_OPEN_TYPES.has(nextType))) return 0;
  return MULTI_ACTION_DELAY_MS;
}
const MULTI_ACTION_OPEN_TYPES = new Set(["app", "link", "file", "folder"]);
// 実行が終わった直後は、OS側のスナップ操作などがまだ裏で処理中のことがあるため、
// すぐに連打されても次の実行を受け付けないよう、完了後も少しだけ間を空ける。
const MULTI_ACTION_COOLDOWN_MS = 200;
const multiRunningIds = new Set();
// マルチ操作の実行中だけ使う、画面分割（スナップ）への引き継ぎ情報。
//  waitForNew: 直前の動作が「アプリ・リンク・ファイル・フォルダを開く」だったため、開いた新しいウィンドウが前面に出るまで待つ
//  newWindow: 次の動作が画面分割のとき、リンクを新しいブラウザウィンドウで開く
//  fresh: このマルチ操作の中で最初の画面分割（前回の実行で配置したウィンドウの記憶を使わない）
let snapContext = null;
async function runMultiAction(tile) {
  // 実行中〜クールダウン中は、同じボタンからの再実行を完全に無視する
  // （連打でマルチ操作が重なって走り、動作が混線するのを防ぐため）。
  if (multiRunningIds.has(tile.id)) return;
  // 「アプリ・リンクを開く」→「画面分割」という一連の流れは、前面に出てきたウィンドウを
  // 手がかりに判定しているため、別のマルチ操作が同時に動いて何かを開いてしまうと、
  // お互いの「新しいウィンドウ」を取り違えてしまう（例：LINEの応答待ち中に、別ボタンで
  // 先にブラウザが開くと、そのブラウザをLINEの分割先だと誤認してしまう）。
  // これを避けるため、マルチ操作は常にどれか1つだけが実行できるようにする。
  if (multiRunningIds.size > 0) {
    return showToast("ほかのマルチ操作の実行中です。終わってからお試しください");
  }
  const list = (Array.isArray(tile.subActions) ? tile.subActions : []).filter((s) => s && s.type && s.type !== "multi" && s.type !== "qr" && s.type !== "sound" && s.type !== "micdev");
  if (list.length < 2) return showToast("マルチ操作には動作を2つ以上設定してください");
  multiRunningIds.add(tile.id);
  // 実行を始めた時点でLaunch-K自身が前面にいるか（ボタンのクリックで実行したか）。
  // ショートカットキーで実行した場合は、他のアプリが前面にいる。
  const startedWithOwnFocus = document.hasFocus();
  const wrapEl = gridEl.querySelector(`.tile-wrap[data-id="${tile.id}"]`);
  if (wrapEl) wrapEl.classList.add("busy");
  // 実行中は、このウィンドウ内の他のボタンだけでなく、他ページの別画面のボタン・
  // ページ切替も一括でロックする（全ウィンドウへブロードキャストされる）。
  document.body.classList.add("global-busy");
  window.api.setBusy(true);
  // マルチ操作の間だけPowerShellプロセスを使い回し、動作ごとの起動コストを減らす。
  // あくまで高速化のための追加ルートなので、失敗しても致命的にならないよう
  // ベストエフォートで呼ぶ（await に失敗しても以降の処理は今まで通り進む）。
  try {
    // 画面分割を含むときは、PowerShell側で画面分割用C#の先読みも頼む（最初の画面分割を速くする）
    await window.api.startMultiSession?.({ preloadSnap: list.some((s) => s.type === "window") });
  } catch (e) {
    // 無視: セッションが使えなくても、各動作は個別に今まで通り動作する
  }
  try {
    let snappedInRun = false;
    for (let i = 0; i < list.length; i++) {
      const prevType = i > 0 ? list[i - 1].type : null;
      const nextType = i < list.length - 1 ? list[i + 1].type : null;
      const prevSub = i > 0 ? list[i - 1] : null;
      // 直前が「既存ウィンドウにタブとして追加する」設定のリンクだった場合、新しいウィンドウは
      // 作られない（＝待つ意味がない）ので、通常の「新規ウィンドウ待ち」ではなく、
      // 追加直後にすでに前面に来ているはずの既存ウィンドウをそのまま対象にする。
      const prevKeepsExistingWindow = !!(prevSub && prevSub.type === "link" && prevSub.keepInExistingWindow);
      snapContext = {
        waitForNew: !!prevType && MULTI_ACTION_OPEN_TYPES.has(prevType),
        // 「既存ウィンドウに追加」のときは、そのウィンドウ自体が新規ウィンドウ判定の
        // 除外リスト（＝待ち始める前から画面にあったもの）に載ってしまうため、
        // ここだけは例外的にその除外を無効にする。
        acceptExisting: prevKeepsExistingWindow,
        fresh: !snappedInRun,
        // 次の動作が画面分割で、かつこのリンク自身が「既存ウィンドウに追加」設定でなければ、
        // 新しいブラウザウィンドウで開く
        newWindow: nextType === "window" && !(list[i].type === "link" && list[i].keepInExistingWindow),
      };
      await handleTileClick(list[i], true);
      if (list[i].type === "window") snappedInRun = true;
      if (i < list.length - 1) {
        // 動作ごとの指定（秒）があればそれを使い、なければ状況に応じた自動の待ちにする
        const custom = list[i].waitAfter;
        const delay = typeof custom === "number" && isFinite(custom) && custom >= 0
          ? Math.round(custom * 1000)
          : autoWaitAfterMs(list[i].type, nextType, startedWithOwnFocus || snappedInRun);
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  } finally {
    snapContext = null;
    try {
      await window.api.endMultiSession?.();
    } catch (e) {
      // 無視: 通常は都度execにフォールバックされるため実害はない
    }
    setTimeout(() => {
      multiRunningIds.delete(tile.id);
      if (wrapEl) wrapEl.classList.remove("busy");
      document.body.classList.remove("global-busy");
      window.api.setBusy(false);
    }, MULTI_ACTION_COOLDOWN_MS);
  }
}

// ---------- QRコード表示 ----------
function openQrModal(tile) {
  if (!tile.url) return showToast("URLが設定されていません");
  let dataUrl = "";
  try {
    const qr = qrcode(0, "M");
    qr.addData(tile.url);
    qr.make();
    dataUrl = qr.createDataURL(6, 4);
  } catch (e) {
    showToast("QRコードの生成に失敗しました");
    return;
  }
  modalBodyEl.innerHTML = `
    <h2 style="font-size:17px;font-weight:700;margin-bottom:16px;">${escapeHtml(tile.name || "QRコード")}</h2>
    <div style="display:flex;justify-content:center;margin-bottom:14px;">
      <img src="${dataUrl}" style="width:220px;height:220px;border-radius:10px;background:#fff;padding:12px;" />
    </div>
    <div class="path-preview" style="word-break:break-all;text-align:center;">${escapeHtml(tile.url)}</div>
    <div class="modal-actions"><button class="btn default" id="closeQrBtn">閉じる</button></div>
  `;
  document.getElementById("closeQrBtn").addEventListener("click", closeModal);
  overlayEl.classList.add("show");
}

// ---------- 追加・編集モーダル ----------
function openAddModal() {
  modalData = {
    mode: "add",
    colorTouched: false,
    tile: {
      id: uid(), name: "", type: "link", url: "", filePath: "", volume: 100,
      action: "up", repeatCount: 1, text: "", hotkey: "", matchNameColor: false, pageIndex: activePage,
      icon: { kind: "default", value: "" }, color: COLORS[tiles.length % COLORS.length], subActions: [],
    },
  };
  modalBodyEl.scrollTop = 0;
  renderModal();
  overlayEl.classList.add("show", "edit-top");
}
function openEditModal(tile) {
  modalData = { mode: "edit", tile: { ...tile, icon: { ...tile.icon } } };
  modalBodyEl.scrollTop = 0;
  renderModal();
  overlayEl.classList.add("show", "edit-top");
}
function stopRecordingHotkey() {
  if (activeHotkeyKeydownHandler) {
    document.removeEventListener("keydown", activeHotkeyKeydownHandler, true);
    activeHotkeyKeydownHandler = null;
  }
  recordingHotkey = false;
}

function closeModal() {
  stopRecordingHotkey();
  modalData = null;
  overlayEl.classList.remove("show", "edit-top");
}

let multiSubDragIndex = null; // マルチ操作編集中、ドラッグで並び替え中の元インデックス

// ---------- マルチ操作：サブ動作リストの描画 ----------
// モーダル全体を再描画すると入力中の他フィールドやスクロール位置が崩れるため、
// サブ動作の追加・削除・並び替え・種類変更のときはこのリスト部分だけを再描画する。
function renderMultiSubList(t) {
  const listEl = document.getElementById("multiSubList");
  const countEl = document.getElementById("multiSubCount");
  const addBtn = document.getElementById("addMultiSubBtn");
  if (!listEl) return;
  listEl.innerHTML = "";
  t.subActions.forEach((sub, i) => {
    const row = document.createElement("div");
    row.className = "multi-sub-row";
    row.innerHTML = `
      <div class="multi-sub-head">
        <span class="drag-handle" draggable="true" title="ドラッグして並び替え">⠿</span>
        <span class="act-index">${i + 1}</span>
        <div class="type-row mini" id="multiTypeRow-${i}" style="flex:1;margin:0;"></div>
        <div class="icon-btn danger multi-sub-del" title="削除">✕</div>
      </div>
      <div class="multi-sub-fields" id="multiFields-${i}"></div>
    `;
    const typeRow = row.querySelector(`#multiTypeRow-${i}`);
    const typeTrigger = document.createElement("button");
    typeTrigger.type = "button";
    typeTrigger.className = "type-select-trigger mini";
    typeTrigger.innerHTML = `<span>${escapeHtml(TYPE_META[sub.type].label)}</span><span class="type-select-trigger-caret">▾</span>`;
    typeTrigger.addEventListener("click", () => {
      openTypeSelect(SUB_ACTION_TYPES, sub.type, (key) => {
        sub.type = key;
        if (key === "volume" && !VOLUME_ACTIONS[sub.action]) sub.action = "up";
        if (key === "power" && !POWER_ACTIONS[sub.action]) sub.action = "sleep";
        if (key === "window" && !WINDOW_ACTIONS[sub.action]) sub.action = "left";
        if (key === "pageswitch" && (sub.targetPage === undefined || sub.targetPage === null)) sub.targetPage = 0;
        if (key === "brightness" && !BRIGHTNESS_ACTIONS[sub.action]) sub.action = "up";
        if (key === "media" && !MEDIA_ACTIONS[sub.action]) sub.action = "playpause";
        if (key === "zoom" && !ZOOM_ACTIONS[sub.action]) sub.action = "in";
        if (key === "clipboard" && !CLIPBOARD_ACTIONS[sub.action]) sub.action = "text";
        if (key === "shortcutKeys" && !SHORTCUT_ACTIONS[sub.action]) sub.action = "copy";
        renderMultiSubList(t);
      });
    });
    typeRow.appendChild(typeTrigger);
    row.querySelector(".multi-sub-del").addEventListener("click", () => {
      if (t.subActions.length <= 2) { showToast("マルチ操作には動作を2つ以上残してください"); return; }
      t.subActions.splice(i, 1);
      renderMultiSubList(t);
    });
    // ドラッグ＆ドロップでの並び替え（タイマー画面のマルチタイマー編集と同じ操作感）
    const handle = row.querySelector(".drag-handle");
    handle.addEventListener("dragstart", () => { multiSubDragIndex = i; row.classList.add("dragging"); });
    handle.addEventListener("dragend", () => {
      multiSubDragIndex = null;
      listEl.querySelectorAll(".multi-sub-row").forEach((r) => r.classList.remove("dragging", "drag-over"));
    });
    row.addEventListener("dragover", (e) => {
      if (multiSubDragIndex === null || multiSubDragIndex === i) return;
      e.preventDefault();
      row.classList.add("drag-over");
    });
    row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      row.classList.remove("drag-over");
      if (multiSubDragIndex === null || multiSubDragIndex === i) return;
      const [moved] = t.subActions.splice(multiSubDragIndex, 1);
      t.subActions.splice(i, 0, moved);
      multiSubDragIndex = null;
      renderMultiSubList(t);
    });
    listEl.appendChild(row);
    renderSubFields(row.querySelector(`#multiFields-${i}`), sub, t);
    // 「このあとの待ち」：自動のほか、0〜2秒を選べる（最後の動作のあとは待たないので表示しない）
    if (i < t.subActions.length - 1) {
      const waitBox = document.createElement("div");
      waitBox.style.cssText = "margin-top:8px;padding-left:24px;";
      waitBox.innerHTML = `<div class="path-preview" style="margin:0 0 4px;">このあとの待ち</div><div class="type-row mini" style="margin:0;"></div>`;
      const waitRow = waitBox.querySelector(".type-row");
      [{ v: null, label: "自動" }, { v: 0, label: "0s" }, { v: 0.1, label: "0.1s" }, { v: 0.3, label: "0.3s" }, { v: 0.5, label: "0.5s" }, { v: 1, label: "1s" }, { v: 2, label: "2s" }].forEach((o) => {
        const isActive = typeof sub.waitAfter === "number" ? sub.waitAfter === o.v : o.v === null;
        const b = document.createElement("div");
        b.className = "opt-btn mini" + (isActive ? " active" : "");
        b.textContent = o.label;
        b.title = o.v === null ? "状況に応じて自動で最短の待ちにします（おすすめ）" : `この動作のあと ${o.v}秒 待ちます`;
        b.addEventListener("click", () => {
          if (o.v === null) delete sub.waitAfter; else sub.waitAfter = o.v;
          renderMultiSubList(t);
        });
        waitRow.appendChild(b);
      });
      row.appendChild(waitBox);
    }
  });
  countEl.textContent = `${t.subActions.length} / 15`;
  addBtn.classList.toggle("at-max", t.subActions.length >= 15);
  addBtn.disabled = t.subActions.length >= 15;
}

// ---------- マルチ操作：サブ動作1つ分の設定欄（種類に応じて出し分け）----------
function renderSubFields(fieldsEl, sub, t) {
  const pickBtn = (label, exts) => {
    fieldsEl.innerHTML = `
      <div class="file-pick-btn sub-pick" style="margin-bottom:4px;">${label}</div>
      <div class="path-preview" style="margin-bottom:0;">${sub.filePath ? escapeHtml(sub.filePath) : "未選択"}</div>
    `;
    fieldsEl.querySelector(".sub-pick").addEventListener("click", async () => {
      const picked = sub.type === "folder" ? await window.api.pickFolder() : await window.api.pickFile(exts || []);
      if (picked) {
        if (sub.type === "file" && isAudioOnlyFile(picked)) { showToast("音声ファイルは、「サウンド」ボタンに登録してください（マルチ操作には入れられません）"); return; }
        sub.filePath = picked;
        if (sub.type === "app") await resolveNotepadShortcut(picked); // ショートカット経由の「メモ」も判定
        renderMultiSubList(t);
      }
    });
  };
  const actionButtons = (metaMap, onPick) => {
    fieldsEl.innerHTML = `<div class="type-row" style="margin:0 0 6px;" id="sf-action"></div>`;
    const row = fieldsEl.querySelector("#sf-action");
    Object.entries(metaMap).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn mini" + (sub.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { sub.action = key; onPick && onPick(); renderMultiSubList(t); });
      row.appendChild(b);
    });
  };
  if (sub.type === "link") {
    fieldsEl.innerHTML = `
      <input type="text" class="sub-url" placeholder="https://example.com" value="${escapeHtml(sub.url || "")}" style="margin-bottom:8px;" />
      <div class="field-label" style="margin:0 0 6px;">開くブラウザ</div>
      <div class="type-row mini" id="sf-browserRow"></div>
      <label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;">
        <input type="checkbox" id="sf-keepExisting" ${sub.keepInExistingWindow ? "checked" : ""} />
        既存のブラウザウィンドウに追加
      </label>
    `;
    fieldsEl.querySelector(".sub-url").addEventListener("change", (e) => { sub.url = e.target.value.trim(); });
    fieldsEl.querySelector("#sf-keepExisting").addEventListener("change", (e) => { sub.keepInExistingWindow = !!e.target.checked; });
    const browserRow = fieldsEl.querySelector("#sf-browserRow");
    Object.entries(BROWSER_OPTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn mini" + ((sub.browser || "default") === key ? " active" : "");
      b.textContent = meta.label;
      b.addEventListener("click", () => { sub.browser = key; renderMultiSubList(t); });
      browserRow.appendChild(b);
    });
  } else if (sub.type === "app") {
    pickBtn("🖥 アプリ（.exe等）を選択", [{ name: "アプリケーション", extensions: ["exe", "lnk", "bat", "cmd"] }]);
    // 以前に設定済みの.lnk（まだリンク先を調べていないもの）は、裏で判定して、メモだった場合だけ描き直す
    if (needsNotepadResolve(sub.filePath)) {
      resolveNotepadShortcut(sub.filePath).then((isMemo) => { if (isMemo) renderMultiSubList(t); });
    }
    if (isNotepadPath(sub.filePath)) {
      if (!MEMO_MODES[sub.memoMode]) sub.memoMode = "open";
      fieldsEl.insertAdjacentHTML("beforeend", `<div class="field-label" style="margin:8px 0 6px;">メモの開き方</div><div class="type-row mini" id="sf-memoModeRow"></div>`);
      const memoModeRow = fieldsEl.querySelector("#sf-memoModeRow");
      Object.entries(MEMO_MODES).forEach(([key, meta]) => {
        const b = document.createElement("div");
        b.className = "opt-btn mini" + ((sub.memoMode || "open") === key ? " active" : "");
        b.textContent = meta.label;
        b.addEventListener("click", () => { sub.memoMode = key; renderMultiSubList(t); });
        memoModeRow.appendChild(b);
      });
    }
  } else if (sub.type === "file") {
    pickBtn("📄 ファイルを選択", []);
  } else if (sub.type === "folder") {
    pickBtn("📁 フォルダを選択", []);
  } else if (sub.type === "volume") {
    actionButtons(VOLUME_ACTIONS);
  } else if (sub.type === "power") {
    actionButtons(POWER_ACTIONS);
    fieldsEl.insertAdjacentHTML("beforeend", `<div class="path-preview" style="margin:6px 0 0;">実行前に確認画面が出ます。</div>`);
  } else if (sub.type === "mic") {
    fieldsEl.innerHTML = `<div class="path-preview" style="margin:0;">接続中のすべてのマイクを、まとめてミュート・解除します（仮想デバイス・ミキサーは除く）。</div>`;
  } else if (sub.type === "window") {
    actionButtons(WINDOW_ACTIONS);
  } else if (sub.type === "pageswitch") {
    const pageSwitchCount = Math.max(settings.pageCount, (sub.targetPage || 0) + 1);
    fieldsEl.innerHTML = `
      <div class="type-row mini" id="sf-pageSwitchRow"></div>
      <div class="type-row mini" id="sf-pageSwitchModeRow" style="margin-top:6px;"></div>
    `;
    const pageSwitchRow = fieldsEl.querySelector("#sf-pageSwitchRow");
    for (let i = 0; i < pageSwitchCount; i++) {
      const b = document.createElement("div");
      b.className = "opt-btn mini" + ((sub.targetPage || 0) === i ? " active" : "");
      b.textContent = `画面${i + 1}`;
      b.addEventListener("click", () => { sub.targetPage = i; renderMultiSubList(t); });
      pageSwitchRow.appendChild(b);
    }
    const subMode = sub.switchMode === "replace" ? "replace" : "add";
    const pageSwitchModeRow = fieldsEl.querySelector("#sf-pageSwitchModeRow");
    [
      { key: "add", label: "追加でウィンドウを開く" },
      { key: "replace", label: "今の画面を閉じてから開く" },
    ].forEach((opt) => {
      const b = document.createElement("div");
      b.className = "opt-btn mini" + (subMode === opt.key ? " active" : "");
      b.textContent = opt.label;
      b.addEventListener("click", () => { sub.switchMode = opt.key; renderMultiSubList(t); });
      pageSwitchModeRow.appendChild(b);
    });
  } else if (sub.type === "brightness") {
    actionButtons(BRIGHTNESS_ACTIONS);
    fieldsEl.insertAdjacentHTML("beforeend", `
      <div class="field-label" style="margin-top:8px;">変える量（<span id="sf-brightLabel">${numAttr(sub.repeatCount || 3, 3)}</span>%）</div>
      <input type="range" id="sf-brightInput" min="1" max="5" value="${numAttr(sub.repeatCount || 3, 3)}" style="width:100%;accent-color:var(--accent);margin-bottom:0;" />
    `);
    fieldsEl.querySelector("#sf-brightInput").addEventListener("input", (e) => {
      sub.repeatCount = Number(e.target.value);
      fieldsEl.querySelector("#sf-brightLabel").textContent = sub.repeatCount;
    });
  } else if (sub.type === "media") {
    actionButtons(MEDIA_ACTIONS);
  } else if (sub.type === "zoom") {
    if ((sub.repeatCount || 1) > 5) sub.repeatCount = 5;
    actionButtons(ZOOM_ACTIONS);
    fieldsEl.insertAdjacentHTML("beforeend", `
      <div class="field-label" style="margin-top:8px;">押す回数（<span id="sf-zoomLabel">${numAttr(sub.repeatCount || 1, 1)}</span>回・1回＝5%）</div>
      <input type="range" id="sf-zoomInput" min="1" max="5" value="${numAttr(sub.repeatCount || 1, 1)}" style="width:100%;accent-color:var(--accent);margin-bottom:0;" />
    `);
    fieldsEl.querySelector("#sf-zoomInput").addEventListener("input", (e) => {
      sub.repeatCount = Number(e.target.value);
      fieldsEl.querySelector("#sf-zoomLabel").textContent = sub.repeatCount;
    });
  } else if (sub.type === "timer") {
    fieldsEl.innerHTML = `<div class="path-preview" style="margin:0;">押すとタイマー画面を開きます。</div>`;
  } else if (sub.type === "clipboard") {
    if (sub.autoPaste === undefined) sub.autoPaste = true;
    fieldsEl.innerHTML = `<div class="type-row" style="margin:0 0 6px;" id="sf-clipAction"></div><div id="sf-clipContent"></div>`;
    const row = fieldsEl.querySelector("#sf-clipAction");
    Object.entries(CLIPBOARD_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn mini" + (sub.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { sub.action = key; renderMultiSubList(t); });
      row.appendChild(b);
    });
    const contentArea = fieldsEl.querySelector("#sf-clipContent");
    if (sub.action === "image") {
      contentArea.innerHTML = `
        <div class="file-pick-btn sub-pick" style="margin-bottom:4px;">🖼 コピーする画像を選択</div>
        <div class="path-preview" style="margin-bottom:6px;">${sub.filePath ? escapeHtml(sub.filePath) : "未選択"}</div>
      `;
      contentArea.querySelector(".sub-pick").addEventListener("click", async () => {
        const picked = await window.api.pickFile([{ name: "画像", extensions: ["png", "jpg", "jpeg", "gif", "bmp"] }]);
        if (picked) { sub.filePath = picked; renderMultiSubList(t); }
      });
    } else if (sub.action === "file") {
      contentArea.innerHTML = `
        <div class="file-pick-btn sub-pick" style="margin-bottom:4px;">📄 コピーするファイルを選択</div>
        <div class="path-preview" style="margin-bottom:6px;">${sub.filePath ? escapeHtml(sub.filePath) : "未選択"}</div>
      `;
      contentArea.querySelector(".sub-pick").addEventListener("click", async () => {
        const picked = await window.api.pickFile([]);
        if (picked) { sub.filePath = picked; renderMultiSubList(t); }
      });
    } else if (sub.action === "folder") {
      contentArea.innerHTML = `
        <div class="file-pick-btn sub-pick" style="margin-bottom:4px;">📁 コピーするフォルダを選択</div>
        <div class="path-preview" style="margin-bottom:6px;">${sub.filePath ? escapeHtml(sub.filePath) : "未選択"}</div>
      `;
      contentArea.querySelector(".sub-pick").addEventListener("click", async () => {
        const picked = await window.api.pickFolder();
        if (picked) { sub.filePath = picked; renderMultiSubList(t); }
      });
    } else {
      contentArea.innerHTML = `
        <textarea class="sub-clip-text" maxlength="500" placeholder="コピーする内容"
          style="width:100%;min-height:60px;max-height:140px;overflow-y:auto;resize:vertical;background:var(--panel-alt);border:1px solid var(--border);border-radius:10px;padding:8px 10px;color:var(--text);font-size:12.5px;margin-bottom:6px;outline:none;font-family:inherit;line-height:1.5;white-space:pre-wrap;">${escapeHtml(sub.text || "")}</textarea>
      `;
      contentArea.querySelector(".sub-clip-text").addEventListener("change", (e) => { sub.text = e.target.value; });
    }
    fieldsEl.insertAdjacentHTML("beforeend", `<label class="checkbox-row" style="margin:2px 0 0;"><input type="checkbox" class="sub-autopaste" ${sub.autoPaste ? "checked" : ""} />直前の入力欄に貼り付ける（Ctrl+V相当）</label>`);
    fieldsEl.querySelector(".sub-autopaste").addEventListener("change", (e) => { sub.autoPaste = e.target.checked; });
  } else if (sub.type === "shortcutKeys") {
    actionButtons(SHORTCUT_ACTIONS);
    fieldsEl.insertAdjacentHTML("beforeend", `<div class="path-preview" style="margin:6px 0 0;">基本的なショートカットをワンボタンで操作できます。</div>`);
  } else if (sub.type === "screenshotFull") {
    fieldsEl.innerHTML = `<div class="path-preview" style="margin:0;">画面全体を撮影して、ピクチャフォルダの「Launch-K Screenshots」に保存します。</div>`;
  }
}

// ---------- マイクボタンの設定欄 ----------
// 接続中の録音デバイスの一覧を、メインプロセスから受け取る。
// 手元の最新ですぐ表示し、設定画面を開いた直後に1回だけ、裏で最新に読み直す（一覧が変わっていたときだけ、表示を更新する）。
async function loadMicDevices(modal, onFresh) {
  let snap = null;
  try { snap = await window.api.micSnapshot(); } catch (e) { snap = null; }
  const usable = !!(snap && snap.ok && Array.isArray(snap.devices) && snap.devices.length);
  if (modal && !modal.micLoaded) {
    modal.micLoaded = true;
    if (usable) {
      Promise.resolve(window.api.micRefresh()).then((f) => { if (f && Array.isArray(f.devices) && onFresh) onFresh(f); }).catch(() => {});
    } else {
      try { const f = await window.api.micRefresh(); if (f) snap = f; } catch (e) { /* 手元の最新で続ける */ }
    }
  }
  return snap && Array.isArray(snap.devices) ? snap : { ok: false, devices: [] };
}
function micSnapSig(s) { return s && Array.isArray(s.devices) ? s.devices.map((d) => d.id + ":" + d.state + ":" + d.label).join("|") : ""; }
// 裏で読み直した一覧が、いま表示しているものと違うときだけ、描き直す
function micFreshUpdate(modal, fresh, redraw) {
  if (modalData !== modal || micSnapSig(fresh) === micSnapSig(modal.micSnapCache)) return;
  modal.micSnapCache = fresh;
  redraw();
}
// マイクの接続が変わったとき（挿した・抜いた）、開いている設定画面のマイク一覧も更新する（ミュートの切り替えだけのときは、描き直さない）
async function refreshMicModalList() {
  const modal = modalData;
  const host = document.getElementById("micHost");
  if (!modal || !host || !host.isConnected || !modal.micSnapCache) return;
  let snap = null;
  try { snap = await window.api.micSnapshot(); } catch (e) { return; }
  if (!snap || !snap.ok || !Array.isArray(snap.devices)) return;
  micFreshUpdate(modal, snap, () => {
    const h = document.getElementById("micHost");
    if (h && h.isConnected) (modal.tile.type === "mic" ? renderMicAllSettings : renderMicDevSettings)(modal.tile, h);
  });
}
// デバイス名の表示：画面に出す名前（内蔵マイクは「内蔵マイク」）と、違うときだけ元の名前を小さく添える
function micNameHtml(d) {
  const orig = d.name && d.name !== d.label ? `<div style="font-size:11px;color:var(--text-muted);font-weight:400;">${escapeHtml(d.name)}</div>` : "";
  return `<span style="flex:1;min-width:0;overflow-wrap:anywhere;"><div>${escapeHtml(d.label || d.name)}</div>${orig}</span>`;
}
// 「1台ずつ」：接続中のマイクから1台だけ選ぶ（他のボタンが使用中のマイクは選べない）
function renderMicDevSettings(t, host) {
  const C = window.MicCore;
  const modal = modalData;
  const build = (snap) => {
    const usedBy = C.usedByOthers(tiles, t.id);
    const showAll = !!modal.micShowAll;
    const all = snap.devices || [];
    const active = all.filter((d) => C.isActive(d));
    const shown = active.filter((d) => showAll || d.micLike || d.id === t.micDeviceId);
    const cur = t.micDeviceId ? all.find((d) => d.id === t.micDeviceId) : null;
    const curConnected = !!(cur && C.isActive(cur));
    let html = "";
    if (!snap.ok && !active.length) html += `<div class="path-preview" style="margin-top:0;color:#FFB238;">マイクの一覧を読み込めませんでした。少し待って、もう一度この画面を開いてください。</div>`;
    // 登録済みのマイクが接続されていないとき：選択したまま残す（グレー表示）
    if (t.micDeviceId && !curConnected) {
      const why = cur && cur.state === C.STATE.DISABLED ? "Windowsで無効になっています" : "いまは接続されていません";
      html += `<div style="display:flex;gap:8px;align-items:center;padding:6px 4px;opacity:.6;"><input type="radio" checked disabled><span style="flex:1;min-width:0;overflow-wrap:anywhere;">選択中：${escapeHtml(C.displayName({ name: t.micDeviceName }))}（${why}）</span></div>`;
      const cand = C.rematchByName(all, t.micDeviceName, Array.from(usedBy.keys()));
      if (cand) html += `<div class="path-preview" style="margin:0 0 6px;">同じ名前のマイクが見つかりました：<b>${escapeHtml(cand.label || cand.name)}</b>（${escapeHtml(cand.kind)}）　<button class="btn default" id="micRematchBtn" type="button">このマイクに切り替える</button></div>`;
    }
    shown.forEach((d, i) => {
      const owner = usedBy.get(d.id);
      const disabled = owner !== undefined;
      const checked = d.id === t.micDeviceId;
      const warn = d.virtual ? `<div class="path-preview" style="margin:0 0 4px 28px;color:#FFB238;">仮想デバイス・ミキサーです。ミュートすると、PCの音がOBSなどに届かなくなる場合があります。</div>` : "";
      html += `<label style="display:flex;gap:8px;align-items:center;padding:6px 4px;${disabled ? "opacity:.5;" : "cursor:pointer;"}"><input type="radio" name="micdevPick" data-i="${i}" ${checked ? "checked" : ""} ${disabled ? "disabled" : ""}>${micNameHtml(d)}<span class="path-preview" style="margin:0;padding:2px 8px;white-space:nowrap;">${escapeHtml(d.kind)}</span></label>`;
      if (disabled) html += `<div class="path-preview" style="margin:0 0 4px 28px;">「${escapeHtml(owner || "別のボタン")}」ボタンで使用中</div>`;
      else if (checked) html += warn;
    });
    if (!shown.length) html += `<div class="path-preview">接続中のマイクが見つかりません。${showAll ? "" : "「録音デバイスをすべて表示」を入れると、マイク以外の入力も表示します。"}</div>`;
    html += `<label style="display:flex;gap:8px;align-items:center;margin:8px 0;cursor:pointer;"><input type="checkbox" id="micShowAll" ${showAll ? "checked" : ""}><span>録音デバイスをすべて表示（ステレオミキサーなども出ます）</span></label>`;
    html += `<div class="field-label">元の名前</div><div style="display:flex;gap:8px;align-items:center;"><div class="path-preview" style="margin:0;flex:1;overflow-wrap:anywhere;">${t.micDeviceName ? escapeHtml(t.micDeviceName) : "（未選択）"}</div><button class="btn default" id="micOrigNameBtn" type="button" ${t.micDeviceName ? "" : "disabled"}>元の名前に戻す</button></div>`;
    host.innerHTML = html;
    host.querySelectorAll('input[name="micdevPick"]').forEach((el) => {
      el.addEventListener("change", () => {
        const d = shown[Number(el.dataset.i)];
        if (!d) return;
        const prevAuto = String(C.displayName({ name: t.micDeviceName })).slice(0, 20);
        t.micDeviceId = d.id;
        t.micDeviceName = d.name;
        // 名前が空、または前のマイクの標準の名前のままなら、新しいマイクの名前にそろえる（自分で付けた名前は変えない）
        if (!t.name.trim() || t.name === prevAuto) { t.name = String(d.label || d.name).slice(0, 20); const ni = document.getElementById("nameInput"); if (ni) ni.value = t.name; }
        renderMicDevSettings(t, host);
      });
    });
    const sa = host.querySelector("#micShowAll");
    if (sa) sa.addEventListener("change", () => { modal.micShowAll = sa.checked; renderMicDevSettings(t, host); });
    const ob = host.querySelector("#micOrigNameBtn");
    if (ob) ob.addEventListener("click", () => { t.name = String(C.displayName({ name: t.micDeviceName })).slice(0, 20); const ni = document.getElementById("nameInput"); if (ni) ni.value = t.name; });
    const rb = host.querySelector("#micRematchBtn");
    if (rb) rb.addEventListener("click", () => {
      const cand = C.rematchByName(all, t.micDeviceName, Array.from(usedBy.keys()));
      if (!cand) return;
      t.micDeviceId = cand.id; t.micDeviceName = cand.name;
      renderMicDevSettings(t, host);
    });
  };
  // 2回目以降（選ぶたび・色を変えたときなど）は、「読み込んでいます…」を挟まず、手元の一覧からその場で描き直す（画面がちらつかない）
  if (modal.micSnapCache) { build(modal.micSnapCache); return; }
  host.innerHTML = `<div class="path-preview" style="margin-top:0;">マイクを読み込んでいます…</div>`;
  loadMicDevices(modal, (fresh) => micFreshUpdate(modal, fresh, () => { const h = document.getElementById("micHost"); if (h && h.isConnected) renderMicDevSettings(modal.tile, h); })).then((snap) => {
    if (modalData !== modal || !host.isConnected) return;
    if (!modal.micSnapCache) modal.micSnapCache = snap;
    build(modal.micSnapCache);
  });
}
// 「すべてまとめて」：まとめてミュートから外すマイクを選ぶ（仮想・ミキサー・デジタル入力は自動で対象外）
function renderMicAllSettings(t, host) {
  const C = window.MicCore;
  const modal = modalData;
  if (!Array.isArray(t.micExcludeIds)) t.micExcludeIds = [];
  const build = (snap) => {
    const active = (snap.devices || []).filter((d) => C.isActive(d));
    const targets = C.allMicTargets(active, []);
    const autoEx = active.filter((d) => !targets.includes(d));
    let html = `<div class="path-preview" style="margin-top:0;">接続中のすべてのマイクを、まとめてミュート・解除します。1台でも開いているマイクがあればミュートし、すべてミュート済みのときだけ解除します。新しく挿したマイクも自動で対象になります。仮想デバイス・ミキサー・デジタル入力は、PCの音を止めてしまわないよう、自動で対象外です。</div>`;
    html += `<div class="field-label">まとめてミュートから外すマイク（チェックしたものは対象外）</div>`;
    if (!snap.ok && !active.length) html += `<div class="path-preview" style="color:#FFB238;">マイクの一覧を読み込めませんでした。少し待って、もう一度この画面を開いてください。</div>`;
    targets.forEach((d, i) => {
      html += `<label style="display:flex;gap:8px;align-items:center;padding:6px 4px;cursor:pointer;"><input type="checkbox" data-i="${i}" ${t.micExcludeIds.includes(d.id) ? "checked" : ""}>${micNameHtml(d)}<span class="path-preview" style="margin:0;padding:2px 8px;white-space:nowrap;">${escapeHtml(d.kind)}</span></label>`;
    });
    if (!targets.length) html += `<div class="path-preview">接続中のマイクが見つかりません。</div>`;
    if (autoEx.length) html += `<div class="path-preview">自動で対象外：${autoEx.map((d) => escapeHtml(d.label || d.name)).join("、")}</div>`;
    host.innerHTML = html;
    host.querySelectorAll('input[type="checkbox"]').forEach((el) => {
      el.addEventListener("change", () => {
        const d = targets[Number(el.dataset.i)];
        if (!d) return;
        const set = new Set(t.micExcludeIds);
        if (el.checked) set.add(d.id); else set.delete(d.id);
        t.micExcludeIds = Array.from(set);
      });
    });
  };
  if (modal.micSnapCache) { build(modal.micSnapCache); return; }
  host.innerHTML = `<div class="path-preview" style="margin-top:0;">マイクを読み込んでいます…</div>`;
  loadMicDevices(modal, (fresh) => micFreshUpdate(modal, fresh, () => { const h = document.getElementById("micHost"); if (h && h.isConnected) renderMicAllSettings(modal.tile, h); })).then((snap) => {
    if (modalData !== modal || !host.isConnected) return;
    if (!modal.micSnapCache) modal.micSnapCache = snap;
    build(modal.micSnapCache);
  });
}

// 設定画面の再描画。中身を全部作り直しても、スクロール位置が先頭に戻ったり、ずれたりしないようにする
function renderModal() {
  const top = modalBodyEl.scrollTop;
  renderModalCore();
  modalBodyEl.scrollTop = top;
}
function renderModalCore() {
  const t = modalData.tile;
  normalizeIcon(t);
  // 「ショートカット」ボタンはボタンを押して使うだけなので、起動用のショートカットキーは持たない
  const showHotkeyField = t.type !== "shortcutKeys";
  if (!showHotkeyField) t.hotkey = "";
  modalBodyEl.innerHTML = `
    <h2 style="font-size:17px;font-weight:700;margin-bottom:16px;">${modalData.mode === "edit" ? "ボタンを編集" : "追加"}</h2>
    <div class="field-label">種類</div>
    <div class="type-row" id="typeRow"></div>
    <div class="field-label">名前</div>
    <input type="text" id="nameInput" maxlength="20" placeholder="例：Gmail" value="${escapeHtml(t.name)}" />
    <div id="typeSpecific"></div>
    <div class="field-label">アイコン</div>
    <div class="icon-row" id="iconRow"></div>
    <div id="iconSpecific"></div>
    <div class="field-label">${t.icon?.kind === "css" && tileHasToggle(t) ? (modalData.iconEditTarget === "off" ? "カラー（オフのとき）" : "カラー（オンのとき）") : "カラー"}</div>
    <div class="color-row" id="colorRow"></div>
    ${settings.pageCount > 1 ? `
    <div class="field-label" style="margin-top:14px;">表示する画面</div>
    <div class="type-row" id="pageRow"></div>
    ` : ""}
    ${showHotkeyField ? `
    <div class="field-label" style="margin-top:14px;">ショートカットキー（任意）</div>
    <div class="path-preview" style="margin-top:0;">「Ctrl+Alt+Shift＋数字1文字 または 英字1文字」のみ設定できます。</div>
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:14px;">
      <div class="path-preview" id="hotkeyPreview" style="margin:0;flex:1;">${t.hotkey ? escapeHtml(formatHotkeyDisplay(t.hotkey)) : "未設定"}</div>
      <button class="btn default" id="recordHotkeyBtn">設定</button>
      ${t.hotkey ? '<button class="btn default" id="clearHotkeyBtn">解除</button>' : ""}
    </div>
    ` : `<div style="height:14px;"></div>`}
    <div class="modal-actions">
      <button class="btn default" id="cancelBtn">キャンセル</button>
      <button class="btn primary" id="saveBtn">保存</button>
    </div>
  `;

  const typeRow = document.getElementById("typeRow");
  const typeTrigger = document.createElement("button");
  typeTrigger.type = "button";
  typeTrigger.className = "type-select-trigger";
  typeTrigger.innerHTML = `<span>${escapeHtml(TYPE_META[t.type].label)}</span><span class="type-select-trigger-caret">▾</span>`;
  typeTrigger.addEventListener("click", () => {
    openTypeSelect(Object.keys(TYPE_META).filter((k) => k !== "mic"), t.type, (key) => { // 「マイク（すべてまとめて）」は廃止（選べない）
      t.type = key;
      if (key === "volume" && !VOLUME_ACTIONS[t.action]) t.action = "up";
      if (key === "power" && !POWER_ACTIONS[t.action]) t.action = "sleep";
      if (key === "window" && !WINDOW_ACTIONS[t.action]) t.action = "left";
      if (key === "pageswitch" && (t.targetPage === undefined || t.targetPage === null)) t.targetPage = 0;
      if (key === "brightness" && !BRIGHTNESS_ACTIONS[t.action]) t.action = "up";
      if (key === "media" && !MEDIA_ACTIONS[t.action]) t.action = "playpause";
      if (key === "zoom" && !ZOOM_ACTIONS[t.action]) t.action = "in";
      if (key === "clipboard" && !CLIPBOARD_ACTIONS[t.action]) t.action = "text";
      if (key === "shortcutKeys" && !SHORTCUT_ACTIONS[t.action]) t.action = "copy";
      if (key === "micdev") { if (typeof t.micDeviceId !== "string") t.micDeviceId = ""; if (typeof t.micDeviceName !== "string") t.micDeviceName = ""; delete t.autoMute; }
      if (key === "mic" && !Array.isArray(t.micExcludeIds)) t.micExcludeIds = [];
      if (key === "multi" && (!Array.isArray(t.subActions) || t.subActions.length < 2)) {
        t.subActions = [{ type: "link", url: "" }, { type: "link", url: "" }];
      }
      applySuggestedColorIfNeeded(t);
      normalizeIcon(t);
      renderModal();
    });
  });
  typeRow.appendChild(typeTrigger);

  const pageRow = document.getElementById("pageRow");
  if (pageRow) {
    const currentPageIdx = t.pageIndex || 0;
    for (let i = 0; i < settings.pageCount; i++) {
      const b = document.createElement("div");
      b.className = "opt-btn" + (currentPageIdx === i ? " active" : "");
      b.textContent = `画面${i + 1}`;
      b.addEventListener("click", () => { t.pageIndex = i; renderModal(); });
      pageRow.appendChild(b);
    }
  }

  const typeSpecific = document.getElementById("typeSpecific");
  if (t.type === "link" || t.type === "qr") {
    const label = t.type === "qr" ? "QRコードにするURL" : "リンク先URL";
    typeSpecific.innerHTML = `<div class="field-label">${label}</div><input type="text" id="urlInput" placeholder="https://example.com" value="${escapeHtml(t.url || "")}" />`;
    if (t.type === "link") {
      typeSpecific.innerHTML += `
        <div class="field-label" style="margin-top:14px;">開くブラウザ</div>
        <div class="type-row mini" id="browserRow"></div>
      `;
      const browserRow = document.getElementById("browserRow");
      Object.entries(BROWSER_OPTIONS).forEach(([key, meta]) => {
        const b = document.createElement("div");
        b.className = "opt-btn mini" + ((t.browser || "default") === key ? " active" : "");
        b.textContent = meta.label;
        b.addEventListener("click", () => { t.browser = key; renderModal(); });
        browserRow.appendChild(b);
      });
    }
  } else if (t.type === "sound") {
    typeSpecific.innerHTML = `
      <div class="path-preview" style="margin-top:0;">対応する形式：${SOUND_EXTS.join("・")}</div>
      <div class="file-pick-btn" id="pickSoundBtn">🎵 音声ファイルを選択</div>
      <div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>
      <div class="field-label">個別音量（<span id="volLabel">${numAttr(t.volume ?? 100, 100)}</span>）</div>
      <input type="range" id="volInput" min="0" max="100" value="${numAttr(t.volume ?? 100, 100)}" style="width:100%;accent-color:var(--accent);margin-bottom:14px;" />
    `;
    document.getElementById("pickSoundBtn").addEventListener("click", async () => {
      const picked = await window.api.pickFile([{ name: "音声ファイル", extensions: SOUND_EXTS }]);
      if (!picked) return;
      if (!isSoundFile(picked)) { showToast("音声ファイル（" + SOUND_EXTS.join("・") + "）を選んでください"); return; }
      t.filePath = picked; renderModal();
    });
  } else if (t.type === "app") {
    typeSpecific.innerHTML = `<div class="file-pick-btn" id="pickAppBtn">🖥 起動するアプリ（.exe等）を選択</div><div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>`;
    // 以前に設定済みの.lnk（まだリンク先を調べていないもの）は、裏で判定して、メモだった場合だけ描き直す
    if (needsNotepadResolve(t.filePath)) {
      const checkedPath = t.filePath;
      resolveNotepadShortcut(checkedPath).then((isMemo) => {
        if (isMemo && modalData && modalData.tile === t && t.filePath === checkedPath) renderModal();
      });
    }
    if (isNotepadPath(t.filePath)) {
      typeSpecific.innerHTML += `<div class="field-label" style="margin-top:14px;">メモの開き方</div><div class="type-row" id="memoModeRow"></div><div class="path-preview">既にメモが開いているときの動作です（開いていなければ、どれを選んでも新しく起動します）。</div>`;
    }
    document.getElementById("pickAppBtn").addEventListener("click", async () => {
      const picked = await window.api.pickFile([{ name: "アプリケーション", extensions: ["exe", "lnk", "bat", "cmd"] }]);
      if (!picked) return;
      t.filePath = picked;
      await resolveNotepadShortcut(picked); // ショートカット（.lnk）のリンク先がメモかどうかを先に判定
      if (isNotepadPath(picked) && !MEMO_MODES[t.memoMode]) t.memoMode = "open";
      // アイコンをまだ自分で選んでいない（「既定」のまま）場合は、
      // 選んだアプリ本体のアイコンを自動で拾ってきて使う。
      if (t.icon.kind === "default") {
        const iconDataUrl = await window.api.getFileIcon(picked);
        if (iconDataUrl) t.icon = { kind: "image", value: iconDataUrl };
      }
      renderModal();
    });
    const memoModeRow = document.getElementById("memoModeRow");
    if (memoModeRow) {
      Object.entries(MEMO_MODES).forEach(([key, meta]) => {
        const b = document.createElement("div");
        b.className = "opt-btn" + ((t.memoMode || "open") === key ? " active" : "");
        b.textContent = meta.label;
        b.addEventListener("click", () => { t.memoMode = key; renderModal(); });
        memoModeRow.appendChild(b);
      });
    }
  } else if (t.type === "file") {
    typeSpecific.innerHTML = `<div class="file-pick-btn" id="pickFileBtn">📄 開くファイルを選択</div><div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>${openMaximizedRowHtml(t)}`;
    bindOpenMaximizedRow(t);
    document.getElementById("pickFileBtn").addEventListener("click", async () => {
      const picked = await window.api.pickFile([]);
      if (!picked) return;
      if (isAudioOnlyFile(picked)) { showToast("音声ファイルは、「サウンド」ボタンに登録してください"); return; }
      t.filePath = picked; renderModal();
    });
  } else if (t.type === "folder") {
    typeSpecific.innerHTML = `<div class="file-pick-btn" id="pickFolderBtn">📁 開くフォルダを選択</div><div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>${openMaximizedRowHtml(t)}`;
    bindOpenMaximizedRow(t);
    document.getElementById("pickFolderBtn").addEventListener("click", async () => {
      const picked = await window.api.pickFolder();
      if (picked) { t.filePath = picked; renderModal(); }
    });
  } else if (t.type === "media") {
    typeSpecific.innerHTML = `<div class="field-label">動作</div><div class="type-row" id="mediaActionRow"></div><div class="path-preview">今使っている音楽・動画アプリに操作を送ります。アイコンは、既定のものだけ使えます。Launch-Kのサウンドボタンの再生には作用しません。</div>`;
    const row = document.getElementById("mediaActionRow");
    Object.entries(MEDIA_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; normalizeIcon(t); renderModal(); });
      row.appendChild(b);
    });
  } else if (t.type === "volume") {
    typeSpecific.innerHTML = `
      <div class="field-label">動作</div><div class="type-row" id="volumeActionRow"></div>
      <div id="repeatCountWrap"></div>
      <div class="path-preview">「上げる／下げる」は押し続けると連続実行されます。</div>
    `;
    const row = document.getElementById("volumeActionRow");
    Object.entries(VOLUME_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; applySuggestedColorIfNeeded(t); normalizeIcon(t); renderModal(); });
      row.appendChild(b);
    });
    const repeatWrap = document.getElementById("repeatCountWrap");
    if (t.action === "up" || t.action === "down") {
      repeatWrap.innerHTML = `<div class="field-label">1回のクリックで押す回数（<span id="repeatLabel">${numAttr(t.repeatCount || 1, 1)}</span>回）</div><input type="range" id="repeatInput" min="1" max="10" value="${numAttr(t.repeatCount || 1, 1)}" style="width:100%;accent-color:var(--accent);margin-bottom:14px;" />`;
      document.getElementById("repeatInput").addEventListener("input", (e) => {
        t.repeatCount = Number(e.target.value);
        document.getElementById("repeatLabel").textContent = t.repeatCount;
      });
    }
  } else if (t.type === "power") {
    typeSpecific.innerHTML = `<div class="field-label">動作</div><div class="type-row" id="powerActionRow"></div><div class="path-preview">実行前に確認画面が出ます。</div>`;
    const row = document.getElementById("powerActionRow");
    Object.entries(POWER_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; applySuggestedColorIfNeeded(t); normalizeIcon(t); renderModal(); });
      row.appendChild(b);
    });
  } else if (t.type === "mic") {
    typeSpecific.innerHTML = `<div id="micHost"></div>`;
    renderMicAllSettings(t, document.getElementById("micHost"));
  } else if (t.type === "micdev") {
    typeSpecific.innerHTML = `<div id="micHost"></div>`;
    renderMicDevSettings(t, document.getElementById("micHost"));
  } else if (t.type === "zoom") {
    if ((t.repeatCount || 1) > 5) t.repeatCount = 5;
    typeSpecific.innerHTML = `
      <div class="field-label" style="margin-top:0;">動作</div><div class="type-row" id="zoomActionRow"></div>
      <div class="field-label">1回のクリックで押す回数（<span id="zoomRepeatLabel">${numAttr(t.repeatCount || 1, 1)}</span>回・1回＝画面の5%）</div>
      <input type="range" id="zoomRepeatInput" min="1" max="5" value="${numAttr(t.repeatCount || 1, 1)}" style="width:100%;accent-color:var(--accent);margin-bottom:4px;" />
      <div class="path-preview">Windowsの「Ctrl + ／Ctrl −」相当（多くのアプリの画面拡大・縮小）を送ります。1回押すごとに画面が約5%拡大・縮小します。押し続けると連続実行されます。</div>
    `;
    const zoomRow = document.getElementById("zoomActionRow");
    Object.entries(ZOOM_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = (key === "in" ? "🔍＋" : "🔍－") + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; normalizeIcon(t); renderModal(); });
      zoomRow.appendChild(b);
    });
    document.getElementById("zoomRepeatInput").addEventListener("input", (e) => {
      t.repeatCount = Number(e.target.value);
      document.getElementById("zoomRepeatLabel").textContent = t.repeatCount;
    });
  } else if (t.type === "clipboard") {
    if (t.autoPaste === undefined) t.autoPaste = true;
    typeSpecific.innerHTML = `
      <div class="field-label">コピーする内容の種類</div>
      <div class="type-row" id="clipActionRow"></div>
      <div id="clipContentArea"></div>
      <label class="checkbox-row"><input type="checkbox" id="autoPasteInput" ${t.autoPaste ? "checked" : ""} />コピーだけでなく、直前まで使っていた画面の入力欄にそのまま貼り付ける（Ctrl+V相当）</label>
    `;
    const clipRow = document.getElementById("clipActionRow");
    Object.entries(CLIPBOARD_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; normalizeIcon(t); renderModal(); });
      clipRow.appendChild(b);
    });
    const contentArea = document.getElementById("clipContentArea");
    if (t.action === "image") {
      contentArea.innerHTML = `<div class="file-pick-btn" id="pickClipImageBtn">🖼 コピーする画像を選択</div><div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>`;
      document.getElementById("pickClipImageBtn").addEventListener("click", async () => {
        const picked = await window.api.pickFile([{ name: "画像", extensions: ["png", "jpg", "jpeg", "gif", "bmp"] }]);
        if (picked) { t.filePath = picked; renderModal(); }
      });
    } else if (t.action === "file") {
      contentArea.innerHTML = `<div class="file-pick-btn" id="pickClipFileBtn">📄 コピーするファイルを選択</div><div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>`;
      document.getElementById("pickClipFileBtn").addEventListener("click", async () => {
        const picked = await window.api.pickFile([]);
        if (picked) { t.filePath = picked; normalizeIcon(t); renderModal(); }
      });
    } else if (t.action === "folder") {
      contentArea.innerHTML = `<div class="file-pick-btn" id="pickClipFolderBtn">📁 コピーするフォルダを選択</div><div class="path-preview">${t.filePath ? escapeHtml(t.filePath) : "未選択"}</div>`;
      document.getElementById("pickClipFolderBtn").addEventListener("click", async () => {
        const picked = await window.api.pickFolder();
        if (picked) { t.filePath = picked; normalizeIcon(t); renderModal(); }
      });
    } else {
      contentArea.innerHTML = `
        <div class="field-label">コピーする内容（<span id="clipLenLabel">${(t.text || "").length}</span>/500文字）</div>
        <textarea id="clipTextInput" maxlength="500" placeholder="例：お世話になっております。&#10;株式会社かせき 田中太郎&#10;tanaka@kaseki-corp.co.jp"
          style="width:100%;min-height:110px;max-height:220px;overflow-y:auto;resize:vertical;background:var(--panel-alt);border:1px solid var(--border);border-radius:10px;padding:9px 12px;color:var(--text);font-size:13px;margin-bottom:14px;outline:none;font-family:inherit;line-height:1.5;white-space:pre-wrap;">${escapeHtml(t.text || "")}</textarea>
      `;
      document.getElementById("clipTextInput").addEventListener("input", (e) => {
        t.text = e.target.value;
        document.getElementById("clipLenLabel").textContent = t.text.length;
      });
    }
    document.getElementById("autoPasteInput").addEventListener("change", (e) => { t.autoPaste = e.target.checked; });
  } else if (t.type === "timer") {
    typeSpecific.innerHTML = `
      <div class="path-preview" style="margin-top:0;">押すと専用のタイマー画面が開きます。時間の編集やマルチタイマー（最大15個）の管理は、タイマー画面右上のメニュー（☰）から行えます。</div>
    `;
  } else if (t.type === "window") {
    typeSpecific.innerHTML = `<div class="field-label">動作</div><div class="type-row" id="windowActionRow"></div><div class="path-preview">今アクティブなウィンドウを画面の半分または1/4にスナップします。</div>`;
    const row = document.getElementById("windowActionRow");
    Object.entries(WINDOW_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; normalizeIcon(t); renderModal(); });
      row.appendChild(b);
    });
  } else if (t.type === "pageswitch") {
    const pageSwitchCount = Math.max(settings.pageCount, (t.targetPage || 0) + 1);
    typeSpecific.innerHTML = `
      <div class="field-label" style="margin-top:0;">切り替え先の画面</div><div class="type-row" id="pageSwitchRow"></div>
      <div class="field-label" style="margin-top:10px;">切り替え方</div><div class="type-row" id="pageSwitchModeRow"></div>
      <div class="path-preview" id="pageSwitchModeHint"></div>
    `;
    const pageSwitchRow = document.getElementById("pageSwitchRow");
    for (let i = 0; i < pageSwitchCount; i++) {
      const b = document.createElement("div");
      b.className = "opt-btn" + ((t.targetPage || 0) === i ? " active" : "");
      b.textContent = `画面${i + 1}`;
      b.addEventListener("click", () => { t.targetPage = i; renderModal(); });
      pageSwitchRow.appendChild(b);
    }
    const mode = t.switchMode === "replace" ? "replace" : "add";
    const pageSwitchModeRow = document.getElementById("pageSwitchModeRow");
    [
      { key: "add", label: "追加でウィンドウを開く" },
      { key: "replace", label: "今の画面を閉じてから開く" },
    ].forEach((opt) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (mode === opt.key ? " active" : "");
      b.textContent = opt.label;
      b.addEventListener("click", () => { t.switchMode = opt.key; renderModal(); });
      pageSwitchModeRow.appendChild(b);
    });
    document.getElementById("pageSwitchModeHint").textContent = mode === "replace"
      ? "選んだ画面を開いたあと、今の画面（このウィンドウ）を閉じます。メイン画面（画面1）はトレイに隠れるだけで、アプリ自体は終了しません。"
      : "選んだ画面を別ウィンドウとして開きます（既に開いていれば前面に表示）。今の画面はそのまま残ります。";
  } else if (t.type === "brightness") {
    typeSpecific.innerHTML = `
      <div class="field-label">動作</div><div class="type-row" id="brightnessActionRow"></div>
      <div class="field-label">1回のクリックで変える量（<span id="brightRepeatLabel">${numAttr(t.repeatCount || 3, 3)}</span>%）</div>
      <input type="range" id="brightRepeatInput" min="1" max="5" step="1" value="${numAttr(t.repeatCount || 3, 3)}" style="width:100%;accent-color:var(--accent);margin-bottom:4px;" />
      <div class="path-preview">対応しているノートPCの内蔵ディスプレイのみ対応です。押し続けると連続実行されます。</div>
    `;
    const row = document.getElementById("brightnessActionRow");
    Object.entries(BRIGHTNESS_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; applySuggestedColorIfNeeded(t); normalizeIcon(t); renderModal(); });
      row.appendChild(b);
    });
    document.getElementById("brightRepeatInput").addEventListener("input", (e) => {
      t.repeatCount = Number(e.target.value);
      document.getElementById("brightRepeatLabel").textContent = t.repeatCount;
    });
  } else if (t.type === "shortcutKeys") {
    typeSpecific.innerHTML = `
      <div class="field-label" style="margin-top:0;">ショートカット</div><div class="type-row" id="shortcutActionRow"></div>
      <div class="path-preview">基本的なショートカットをワンボタンで操作できます。</div>
    `;
    const shortcutRow = document.getElementById("shortcutActionRow");
    Object.entries(SHORTCUT_ACTIONS).forEach(([key, meta]) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (t.action === key ? " active" : "");
      b.textContent = meta.glyph + " " + meta.label;
      b.addEventListener("click", () => { t.action = key; normalizeIcon(t); renderModal(); });
      shortcutRow.appendChild(b);
    });
  } else if (t.type === "screenshotFull") {
    typeSpecific.innerHTML = `<div class="path-preview" style="margin-top:0;">押すと画面全体を撮影して、ピクチャフォルダの「Launch-K Screenshots」に保存します（Windowsのみ）。</div>`;
  } else if (t.type === "multi") {
    if (!Array.isArray(t.subActions)) t.subActions = [];
    typeSpecific.innerHTML = `
      <div class="path-preview" style="margin-top:0;">登録した動作を上から順に実行します（同時には実行されません）。動作の間の待ちは自動で最短になり、各動作の「このあとの待ち」で変えることもできます。マルチ操作以外の動作を2〜15個まで登録できます。</div>
      <div id="multiSubList"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <span class="path-preview" id="multiSubCount" style="margin:0;"></span>
        <button class="btn default" id="addMultiSubBtn">＋ 動作を追加</button>
      </div>
    `;
    document.getElementById("addMultiSubBtn").addEventListener("click", () => {
      if (t.subActions.length >= 15) return;
      t.subActions.push({ type: "link", url: "" });
      renderMultiSubList(t);
    });
    renderMultiSubList(t);
  }

  const iconRow = document.getElementById("iconRow");
  const ICON_KIND_OPTIONS = [
    { kind: "default", label: "既定", title: "種類・動作に合わせて自動でアイコンが選ばれます（おすすめ）" },
    { kind: "css", label: "CSS", title: "用意した約50種のアイコンから自分で選びます" },
    { kind: "emoji", label: "絵文字", title: "好きな絵文字を1つ入力します" },
    { kind: "image", label: "画像", title: "画像ファイルを選ぶか、画面をキャプチャして使います" },
  ];
  // メディアのボタンは、アイコンを既定のものにしか変えられない
  if (t.type === "media" && t.icon.kind !== "default") t.icon = { kind: "default", value: "" };
  ICON_KIND_OPTIONS.filter((o) => t.type !== "media" || o.kind === "default").forEach((opt) => {
    const b = document.createElement("div");
    b.className = "opt-btn" + (t.icon.kind === opt.kind ? " active" : "");
    b.textContent = opt.label;
    b.title = opt.title;
    b.addEventListener("click", async () => {
      if (opt.kind === "image") {
        // 「ファイルから選ぶ」か「画面を撮る」かを下の欄で選べるよう、ここではタブを切り替えるだけにする
        t.icon = { kind: "image", value: t.icon.kind === "image" ? t.icon.value : "", offValue: t.icon.kind === "image" ? t.icon.offValue : undefined };
        renderModal();
      } else if (opt.kind === "css") {
        // 「既定」から切り替えたときは、いま自動で表示されているアイコンから編集を始められるようにする
        // （塗りつぶしの設定・オフ用アイコンは、CSSタブ内での切り替えでは保持する）。
        t.icon = { kind: "css", value: resolveCssIconKey(t), filled: t.icon.filled, offValue: t.icon.kind === "css" ? t.icon.offValue : undefined };
        renderModal();
      } else if (opt.kind === "default") {
        t.icon = { kind: "default", value: "" };
        renderModal();
      } else {
        t.icon = { kind: opt.kind, value: opt.kind === t.icon.kind ? t.icon.value : "", offValue: opt.kind === t.icon.kind ? t.icon.offValue : undefined };
        renderModal();
      }
    });
    iconRow.appendChild(b);
  });

  const iconSpecific = document.getElementById("iconSpecific");
  if (t.icon.kind === "emoji") {
    const emojiOffRow = tileHasToggle(t)
      ? `<div style="font-size:12px;color:var(--text-muted);margin:8px 0 4px;">オフ（ミュート中）の絵文字（空欄なら、オン用の絵文字に赤い斜線を重ねます）</div>
         <input type="text" class="icon-emoji-input" id="emojiOffInput" maxlength="4" placeholder="空欄＝赤い斜線" value="${escapeHtml(t.icon.offValue || "")}" />`
      : "";
    iconSpecific.innerHTML = `<input type="text" class="icon-emoji-input" id="emojiInput" maxlength="4" placeholder="例：🚀" value="${escapeHtml(t.icon.value || "")}" />${emojiOffRow}`;
    document.getElementById("emojiInput").addEventListener("input", (e) => { t.icon.value = e.target.value.slice(0, 4); });
    const emojiOffInput = document.getElementById("emojiOffInput");
    if (emojiOffInput) emojiOffInput.addEventListener("input", (e) => { const v = e.target.value.slice(0, 4); if (v) t.icon.offValue = v; else delete t.icon.offValue; });
  } else if (t.icon.kind === "image") {
    // オン/オフを持つタイル（マイク・スピーカー）は、「オン用」「オフ用」それぞれにファイル選択・画面キャプチャのボタンを出す。
    // オフ用を選ばなかったときは、オン用の画像に赤い斜線を重ねて表示する。
    const toggle = tileHasToggle(t);
    const label = (txt) => (toggle ? `<div style="font-size:12px;font-weight:700;color:var(--text);margin:6px 0 4px;">${txt}</div>` : "");
    const imgStyle = "width:36px;height:36px;border-radius:10px;object-fit:cover;";
    const offPreview = t.icon.offValue
      ? `<img src="${toFileUrl(t.icon.offValue)}" style="${imgStyle}" />`
      : (t.icon.value ? `<span class="icon-slash" style="width:36px;height:36px;border-radius:10px;overflow:hidden;"><img src="${toFileUrl(t.icon.value)}" style="${imgStyle}" /></span>` : "");
    iconSpecific.innerHTML = `
      ${label("オン用")}
      ${t.icon.value ? `<div class="icon-preview-row"><img src="${toFileUrl(t.icon.value)}" style="${imgStyle}" /><span style="font-size:12px;color:var(--text-muted);">プレビュー</span></div>` : ""}
      <div style="display:flex;gap:8px;">
        <div class="file-pick-btn" id="iconPickFileBtn" style="flex:1;justify-content:center;margin-bottom:6px;">📁 ファイルから選ぶ</div>
        <div class="file-pick-btn" id="iconCaptureBtn" style="flex:1;justify-content:center;margin-bottom:6px;">📸 画面を撮る</div>
      </div>
      ${toggle ? `
      ${label("オフ用（ミュート中）")}
      <div class="icon-preview-row">
        ${offPreview}
        <span style="font-size:12px;color:var(--text-muted);line-height:1.6;">オフ（ミュート中）の表示：${t.icon.offValue ? "オフ用の画像" : "未選択<br>（未選択時にはオンの画像に赤い斜線を重ねます）"}</span>
      </div>
      <div style="display:flex;gap:8px;">
        <div class="file-pick-btn" id="iconOffPickBtn" style="flex:1;justify-content:center;margin-bottom:6px;">📁 ファイルから選ぶ</div>
        <div class="file-pick-btn" id="iconOffCaptureBtn" style="flex:1;justify-content:center;margin-bottom:6px;">📸 画面を撮る</div>
      </div>
      ${t.icon.offValue ? '<div class="file-pick-btn" id="iconOffClearBtn" style="justify-content:center;margin-bottom:6px;">赤い斜線にもどす</div>' : ""}` : ""}`;
    const offPickBtn = document.getElementById("iconOffPickBtn");
    if (offPickBtn) offPickBtn.addEventListener("click", async () => {
      const picked = await window.api.pickFile([{ name: "画像", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]);
      if (picked) { t.icon.offValue = picked; renderModal(); }
    });
    const offCaptureBtn = document.getElementById("iconOffCaptureBtn");
    if (offCaptureBtn) offCaptureBtn.addEventListener("click", async () => {
      const res = await window.api.captureScreen("icon");
      if (!res) return; // 範囲選択をキャンセル
      if (res.error) return showToast(res.error);
      t.icon.offValue = res.dataUrl;
      renderModal();
    });
    const offClearBtn = document.getElementById("iconOffClearBtn");
    if (offClearBtn) offClearBtn.addEventListener("click", () => { delete t.icon.offValue; renderModal(); });
    document.getElementById("iconPickFileBtn").addEventListener("click", async () => {
      const picked = await window.api.pickFile([{ name: "画像", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]);
      if (picked) { t.icon = { kind: "image", value: picked, offValue: t.icon.offValue }; renderModal(); }
    });
    document.getElementById("iconCaptureBtn").addEventListener("click", async () => {
      const res = await window.api.captureScreen("icon");
      if (!res) return; // 範囲選択をキャンセル
      if (res.error) return showToast(res.error);
      t.icon = { kind: "image", value: res.dataUrl, offValue: t.icon.offValue };
      renderModal();
    });
  } else if (t.icon.kind === "default") {
    // 「既定」は種類・動作に応じて毎回自動計算されるプレビューを見せるだけで、選択肢は出さない
    const autoKey = defaultCssIconFor(t);
    const def = CSS_ICONS[autoKey] || CSS_ICONS.circleMark;
    iconSpecific.innerHTML = `
      <div class="icon-preview-row">
        <span id="defaultIconPreviewSwatch" style="width:36px;height:36px;border-radius:10px;background:var(--panel-alt);display:flex;align-items:center;justify-content:center;color:${safeColor(t.color)};">${def.svg}</span>
        <span style="font-size:12px;color:var(--text-muted);">「${escapeHtml(def.label)}」が種類・動作に応じて自動で選ばれます</span>
      </div>`;
  } else if (t.icon.kind === "css") {
    // オン/オフを持つタイル（ミュート系）は、オン用・オフ用のアイコンを両方選ばないと
    // 見分けがつかなくなるため、どちらを編集中かをタブで切り替えられるようにする。
    const hasToggle = tileHasToggle(t);
    if (hasToggle && !modalData.iconEditTarget) modalData.iconEditTarget = "on";
    const editingOff = hasToggle && modalData.iconEditTarget === "off";
    const activeValueKey = editingOff ? "offValue" : "value";

    // カテゴリが多いと一覧が縦に長くなり見た目が悪いため、既定では折りたたんでおき、
    // クリックしたカテゴリだけ開閉できるようにする。今選択中のアイコンが入っている
    // カテゴリだけは、見失わないよう自動的に開いておく。
    if (!modalData.openIconGroups) modalData.openIconGroups = new Set();
    const activeGroup = CSS_ICON_GROUPS.find((g) => g.keys.includes(t.icon[activeValueKey]));
    if (activeGroup) modalData.openIconGroups.add(activeGroup.title);

    // 塗りつぶしは、実際のタイル描画と全く同じ関数（iconBg/iconInner）
    // を使ってプレビューするため、モーダル内の見た目と実際のタイルの見た目が食い違わない。
    const previewRow = `
      <div class="icon-preview-row">
        <div class="tile-icon-wrap" style="position:relative;width:36px;height:36px;--icon-size:36px;">
          <div class="tile-icon" style="width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;overflow:hidden;${iconBg(t, hasToggle ? editingOff : (t.type === "sound" ? false : undefined))}">${iconInner(t, hasToggle ? editingOff : (t.type === "sound" ? false : undefined))}</div>
        </div>
        <span style="font-size:12px;color:var(--text-muted);">プレビュー</span>
      </div>
      <label class="checkbox-row" style="margin-bottom:10px;">
        <input type="checkbox" id="cssIconFilledInput" ${t.icon.filled ? "checked" : ""} />
        CSSの塗りつぶし
      </label>
      ${hasToggle ? `
      <div class="type-row" id="iconOnOffTabs" style="margin-bottom:10px;">
        <div class="opt-btn${!editingOff ? " active" : ""}" data-target="on">オンのとき</div>
        <div class="opt-btn${editingOff ? " active" : ""}" data-target="off">オフ（ミュート中）のとき</div>
      </div>
      <div class="path-preview" style="margin-top:0;">オン・オフそれぞれで使うアイコンを選んでください。両方選ぶまで保存できません。${!t.icon.offValue ? "（オフ用のアイコンが未選択です）" : ""}</div>
      ` : ""}
    `;

    // 一覧のアイコンは、いま選んでいる色で表示する（選択中かどうかは、枠線だけで示す）。「オフのとき」のタブでは、オフ用の色と、斜線入りの図柄で表示する
    const swatchColor = editingOff ? (offColorFor(t) || "#FF6B5E") : safeColor(t.color);
    const swatchGrid = (keys) => `<div style="display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-bottom:10px;">${keys.map((k) => {
      const active = t.icon[activeValueKey] === k;
      const def = CSS_ICONS[k];
      const shown = editingOff && def.toggle && def.offSvg ? def.offSvg : def.svg;
      return `<div class="css-icon-swatch" data-key="${k}" title="${escapeHtml(def.label)}" style="aspect-ratio:1/1;border-radius:9px;display:flex;align-items:center;justify-content:center;padding:6px;cursor:pointer;background:var(--panel-alt);border:1px solid ${active ? "var(--accent)" : "var(--border)"};${active ? "box-shadow:0 0 0 1px var(--accent);" : ""}color:${swatchColor};">${shown}</div>`;
    }).join("")}</div>`;
    iconSpecific.innerHTML = previewRow + CSS_ICON_GROUPS.map((g) => {
      const isOpen = modalData.openIconGroups.has(g.title);
      return `
        <div class="icon-group-header" data-group="${escapeHtml(g.title)}">
          <span>${escapeHtml(g.title)}</span>
          <span class="icon-group-caret${isOpen ? " open" : ""}">▾</span>
        </div>
        <div class="icon-group-body" style="${isOpen ? "" : "display:none;"}">${swatchGrid(g.keys)}</div>
      `;
    }).join("");
    document.getElementById("cssIconFilledInput").addEventListener("change", (e) => {
      t.icon.filled = e.target.checked;
      renderModal();
    });
    const tabsEl = document.getElementById("iconOnOffTabs");
    if (tabsEl) {
      tabsEl.querySelectorAll(".opt-btn").forEach((el) => {
        el.addEventListener("click", () => {
          modalData.iconEditTarget = el.dataset.target;
          renderModal();
        });
      });
    }
    iconSpecific.querySelectorAll(".icon-group-header").forEach((el) => {
      el.addEventListener("click", () => {
        const title = el.dataset.group;
        if (modalData.openIconGroups.has(title)) modalData.openIconGroups.delete(title);
        else modalData.openIconGroups.add(title);
        renderModal();
      });
    });
    iconSpecific.querySelectorAll(".css-icon-swatch").forEach((el) => {
      el.addEventListener("click", () => {
        const next = { ...t.icon, [activeValueKey]: el.dataset.key };
        // オン用に、オン/オフ対応のアイコン（スピーカー・マイク・ヘッドフォン・イヤホン）を選んだとき、オフ用も、同じアイコン（オフのときは斜線入り）に合わせる（通知・説明は出さない）。
        // ただし、オフ用に、オン/オフ対応でない別のアイコンを自分で選んでいるときは、それを残す。オフ用の側で選んだときは、オフ用だけを変える。
        const picked = CSS_ICONS[el.dataset.key];
        const curOff = t.icon.offValue ? CSS_ICONS[t.icon.offValue] : null;
        if (hasToggle && !editingOff && picked && picked.toggle && (!t.icon.offValue || (curOff && curOff.toggle))) next.offValue = el.dataset.key;
        t.icon = next;
        renderModal();
      });
    });
  } else {
    iconSpecific.innerHTML = "";
  }

  const colorRow = document.getElementById("colorRow");
  // オン用・オフ用のCSSアイコンを選んでいるときは、「オフのとき」のタブでは、オフ用の色を選ぶ（未設定のときは、今までどおり赤）
  const editingOffColor = t.icon?.kind === "css" && tileHasToggle(t) && modalData.iconEditTarget === "off";
  buildColorRow(colorRow, editingOffColor ? (offColorFor(t) || "#FF6B5E") : t.color, (c, committed) => {
    if (editingOffColor) t.offColor = c;
    else { t.color = c; modalData.colorTouched = true; }
    if (committed) {
      renderModal();
    } else {
      // ドラッグ中はモーダル全体を再描画せず、影響する見た目だけをその場で更新する
      const swatch = document.getElementById("defaultIconPreviewSwatch");
      if (swatch) swatch.style.color = c;
    }
  });

  document.getElementById("nameInput").addEventListener("input", (e) => (t.name = e.target.value));
  const urlInput = document.getElementById("urlInput");
  if (urlInput) urlInput.addEventListener("input", (e) => (t.url = e.target.value));
  const volInput = document.getElementById("volInput");
  if (volInput) volInput.addEventListener("input", (e) => { t.volume = Number(e.target.value); document.getElementById("volLabel").textContent = t.volume; });

  const recordHotkeyBtn = document.getElementById("recordHotkeyBtn");
  if (recordHotkeyBtn) recordHotkeyBtn.addEventListener("click", (e) => {
    stopRecordingHotkey();
    e.target.textContent = "キーを押してください…（Escで取消）";
    recordingHotkey = true;
    const onKey = (ev) => {
      ev.preventDefault();
      if (["Control", "Alt", "Shift", "Meta"].includes(ev.key)) return;
      stopRecordingHotkey();
      if (ev.key === "Escape" && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
        renderModal();
        return;
      }
      // Ctrl+Alt+Shift＋英数字1文字のみ許可する
      const hotkeyChar = hotkeyCharFromEvent(ev);
      const isSingleAlnum = !!hotkeyChar;
      if (!(ev.ctrlKey && ev.altKey && ev.shiftKey) || !isSingleAlnum) {
        showToast("「Ctrl+Alt+Shift＋数字1文字 または 英字1文字」のみ設定できます。");
        renderModal();
        return;
      }
      const combo = `Control+Alt+Shift+${hotkeyChar}`;
      // 同じショートカットキーは、別の画面のボタンも含めて重複して設定できない（送信用のキーとも重複不可）
      const clash = findHotkeyClash(combo, "launch", t, "launch");
      if (clash) {
        showToast(clash.text);
        renderModal();
        return;
      }
      t.hotkey = combo;
      renderModal();
    };
    activeHotkeyKeydownHandler = onKey;
    document.addEventListener("keydown", onKey, true);
  });
  const clearBtn = document.getElementById("clearHotkeyBtn");
  if (clearBtn) clearBtn.addEventListener("click", () => { t.hotkey = ""; renderModal(); });

  document.getElementById("cancelBtn").addEventListener("click", closeModal);
  document.getElementById("saveBtn").addEventListener("click", saveModal);

  // 保存ボタンまでスクロールしなくても、Enterキーで保存できるようにする。
  // ただし、コピー内容のテキストエリアでは改行入力にEnterを使うため対象外にし、
  // ショートカットキー登録中（recordingHotkey）はEnterがキー割り当てとして
  // 扱われるべきなので、ここでは横取りしない。
  modalBodyEl.onkeydown = (e) => {
    if (e.key !== "Enter" || recordingHotkey) return;
    // 日本語入力の「変換の確定」のEnterでは保存しない（確定のつもりが保存・終了になってしまうため）
    if (e.isComposing || e.keyCode === 229) return;
    const tag = (e.target && e.target.tagName || "").toLowerCase();
    if (tag === "textarea") return;
    // マルチ操作の各動作欄（リンクのURLなど）でのEnterでは保存しない（入力の途中で閉じてしまわないように）
    if (e.target && e.target.closest && e.target.closest(".multi-sub-row")) return;
    e.preventDefault();
    saveModal();
  };
}

// ファイル・フォルダのボタンだけに付く「開くとき最大化」のチェック（ボタンごとの設定）
function openMaximizedRowHtml(t) {
  return `<label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;"><input type="checkbox" id="tileOpenMaxChk" ${t.openMaximized === true ? "checked" : ""} /> 開くとき最大化する</label>`;
}
function bindOpenMaximizedRow(t) {
  document.getElementById("tileOpenMaxChk").addEventListener("change", (e) => { t.openMaximized = e.target.checked; });
}

// Enterキーなどで保存処理が二重に呼ばれても、1回しか実行しないようにする
let savingModal = false;
async function saveModal() {
  if (savingModal || !modalData) return;
  savingModal = true;
  try {
    await saveModalImpl();
  } finally {
    savingModal = false;
  }
}
async function saveModalImpl() {
  const t = modalData.tile;
  if (!t.name.trim()) return showToast("名前を入力してください");
  if (t.icon?.kind === "css" && tileHasToggle(t) && !t.icon.offValue) {
    return showToast("オン用・オフ用のアイコンを両方選んでください");
  }
  if (t.type === "sound" && t.filePath && !isSoundFile(t.filePath)) return showToast("音声ファイル（" + SOUND_EXTS.join("・") + "）を選んでください");
  if (t.type === "file" && t.filePath && isAudioOnlyFile(t.filePath)) return showToast("音声ファイルは、「サウンド」ボタンに登録してください");
  if ((t.type === "link" || t.type === "qr") && !t.url.trim()) return showToast(t.type === "qr" ? "QRコードにするURLを入力してください" : "リンク先URLを入力してください");
  if ((t.type === "sound" || t.type === "file" || t.type === "folder" || t.type === "app") && !t.filePath) return showToast(t.type === "folder" ? "フォルダを選択してください" : t.type === "app" ? "起動するアプリを選択してください" : "ファイルを選択してください");
  if (t.type === "clipboard") {
    if (t.action === "image" || t.action === "file" || t.action === "folder") {
      if (!t.filePath) return showToast(t.action === "folder" ? "コピーするフォルダを選択してください" : t.action === "file" ? "コピーするファイルを選択してください" : "コピーする画像を選択してください");
    } else if (!t.text.trim()) return showToast("コピーする内容を入力してください");
  }
  if (t.type === "multi") {
    const subs = Array.isArray(t.subActions) ? t.subActions : [];
    if (subs.length < 2) return showToast("マルチ操作には動作を2つ以上登録してください");
    for (let i = 0; i < subs.length; i++) {
      const s = subs[i];
      const n = i + 1;
      if (s.type === "sound") return showToast(`${n}番目の動作：サウンドはマルチ操作に入れられません。削除してください`);
      if (s.type === "file" && s.filePath && isAudioOnlyFile(s.filePath)) return showToast(`${n}番目の動作：音声ファイルは「サウンド」ボタンに登録してください（マルチ操作には入れられません）`);
      if ((s.type === "link") && !(s.url || "").trim()) return showToast(`${n}番目の動作：リンク先URLを入力してください`);
      if ((s.type === "sound" || s.type === "file" || s.type === "folder" || s.type === "app") && !s.filePath) return showToast(`${n}番目の動作：ファイルまたはフォルダを選択してください`);
      if (s.type === "clipboard") {
        if (s.action === "image" || s.action === "file" || s.action === "folder") {
          if (!s.filePath) return showToast(`${n}番目の動作：コピーする${s.action === "folder" ? "フォルダ" : s.action === "file" ? "ファイル" : "画像"}を選択してください`);
        } else if (!(s.text || "").trim()) return showToast(`${n}番目の動作：コピーする内容を入力してください`);
      }
    }
    if (subs.some((s) => s.type === "link")) {
      subs.forEach((s) => { if (s.type === "link" && !/^https?:\/\//i.test(s.url)) s.url = "https://" + s.url.trim(); });
    }
    // 「このあとの待ち」は0〜10秒の数値だけを残す（それ以外は自動に戻す）
    subs.forEach((s) => {
      if (typeof s.waitAfter !== "number" || !isFinite(s.waitAfter) || s.waitAfter < 0) delete s.waitAfter;
      else s.waitAfter = Math.min(10, s.waitAfter);
    });
  }

  if (t.type === "micdev") {
    if (!t.micDeviceId) return showToast("マイクを選んでください");
    // 同じマイクは、1つのボタンにしか選べない（全画面を通して）
    const clash = tiles.find((x) => x && x.id !== t.id && x.type === "micdev" && x.micDeviceId === t.micDeviceId);
    if (clash) return showToast(`このマイクは「${clash.name}」ボタンで使われています`);
  }

  // ショートカットキーの重複（別の窓で同時に設定された場合を含む）の最終チェック
  const hotkeyProblem = validateTileHotkeys(t);
  if (hotkeyProblem) return showToast(hotkeyProblem);

  const cleaned = { ...t, name: t.name.trim() };
  // マイク用の設定は、その種類のボタンにだけ残す（種類を変えたあとに、デバイスの紐付けが残らないように）
  delete cleaned.autoMute; // 「つないだ瞬間に自動でミュート」は廃止
  if (cleaned.type !== "micdev") { delete cleaned.micDeviceId; delete cleaned.micDeviceName; }
  if (cleaned.type !== "mic") delete cleaned.micExcludeIds;
  // オフ用の色は、オン/オフ用のCSSアイコンを選んでいるボタンの、正しい色（#RRGGBB）だけ残す
  if (!offColorFor(cleaned)) delete cleaned.offColor;
  if ((cleaned.type === "link" || cleaned.type === "qr") && !/^https?:\/\//i.test(cleaned.url)) cleaned.url = "https://" + cleaned.url.trim();

  const exists = tiles.some((x) => x.id === cleaned.id);
  // マイクのボタンを保存するときは、最初の1回だけ、ミュートについての注意書き（赤枠）を出す。やめたときは、編集画面を開いたままにする。
  if (tileUsesMic(cleaned) && !(await ensureMicConsent())) return;
  // 既存のボタンを編集するとき、マイクの紐付けが外れる・変わる（別のマイクにする、種類を変える、マルチ操作から外すなど）と、
  // 元のマイクがミュートのまま取り残されないか確認する。やめたときは、編集画面を開いたままにする。
  let micOk = { reserve: [] };
  if (exists) {
    micOk = await prepareMicBeforeChange(
      tiles.filter((x) => x.id === cleaned.id),
      tiles.map((x) => (x.id === cleaned.id ? cleaned : x)),
      "save"
    );
    if (!micOk) return;
  }
  tiles = exists ? tiles.map((x) => (x.id === cleaned.id ? cleaned : x)) : [...tiles, cleaned];
  await persistTiles();
  renderGrid();
  closeModal();
  const reserveMsg = await reserveMicAfterChange(micOk); // 保存が行われたあとで、つながっていないマイクを予約に入れる
  if (reserveMsg) showToast(reserveMsg);
}

// ---------- ボタン・画面を削除するとき、ミュートのまま取り残されるマイクの確認 ----------
// マイクのボタンを消すと、ミュートしたままのマイクを、このアプリから戻せなくなる。
// そこで、削除する中にマイクのボタンがあり、そのマイクが「ミュート中」または「状態不明」なら、確認を出して、
// 「解除して削除」を選んだときだけ、ミュートを解除してから削除する（解除だけ。ミュートにする操作はしない）。
//  ・すでに開いている（ミュートでない）マイクは、聞かない。
//  ・残るボタンの中に、同じマイクを1台だけ操作するボタンがあるときは、聞かない（そのボタンで戻せるため）。
//  ・つながっていないマイクは、操作できないので、対象にしない。
//  ・マイクの状態を読めなかったときは、安全側に倒して聞く。
function micSpecOf(list) { return window.MicCore.micSpecOf(list); }
// removedTiles＝なくなる（または変わる前の）ボタン、remainingTiles＝そのあとに残る（または変わったあとの）ボタン。
// countAllTiles＝残る「全マイクまとめて」ボタンも「まだ操作できる」と数えるか（ボタンの編集・読み込みでは true。削除では数えず、安全側で確認する）
function micRemovalSpec(removedTiles, remainingTiles, countAllTiles) { return window.MicCore.micRemovalSpec(removedTiles, remainingTiles, countAllTiles); }
const MIC_CHANGE_TEXT = {
  remove: { will: "削除する", then: "削除します", btn: "解除して削除", not: "削除しませんでした" },
  save: { will: "保存する", then: "保存します", btn: "解除して保存", not: "保存しませんでした" },
  import: { will: "読み込む", then: "読み込みます", btn: "解除して読み込む", not: "読み込みませんでした" },
};
// 確認は、開いている画面（編集・削除確認など）を作り替えず、その手前に別の確認として重ねて出す。
// 「やめる」を選んでも、元の画面はそのまま残る（編集中の内容も消えない）。初期位置は「やめる」（Enterでは実行されない）。
function askMicUnmuteConfirm(targets, unreadable, kind) {
  return new Promise((resolve) => {
    const K = MIC_CHANGE_TEXT[kind] || MIC_CHANGE_TEXT.remove;
    const rows = (Array.isArray(targets) ? targets : []).map((t) => `${escapeHtml(String(t.name || "（名前なし）"))}（${t.muted === true ? "ミュート中" : "状態を確認できません"}）`).join("<br>");
    const lead = unreadable
      ? `マイクの状態を確認できませんでした。ミュート中のまま${K.will}と、あとからこのアプリでは戻せなくなるおそれがあります。`
      : `ミュート中のマイクがあります。このまま${K.will}と、このアプリからは戻せなくなります。`;
    const wrap = document.createElement("div");
    wrap.className = "overlay show";
    wrap.style.zIndex = "70"; // 確認・編集の画面（55）や設定パネルより手前
    wrap.innerHTML = `
      <div class="modal">
        <p style="font-size:14px;color:var(--text);margin-bottom:12px;line-height:1.7;">${lead}<br>ミュートを解除してから${K.then}。</p>
        ${rows ? `<div class="path-preview" style="margin:0 0 14px;word-break:break-all;line-height:1.7;">${rows}</div>` : ""}
        <div class="modal-actions"><button class="btn default" data-act="cancel">やめる</button><button class="btn danger" data-act="ok">${K.btn}</button></div>
      </div>`;
    document.body.appendChild(wrap);
    const cancelBtn = wrap.querySelector('[data-act="cancel"]');
    const okBtn = wrap.querySelector('[data-act="ok"]');
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      window.removeEventListener("keydown", onKey, true);
      wrap.remove();
      resolve(v);
    };
    // 他のEnter・Escの処理（編集画面の「Enterで保存」など）より先に受け取り、この確認の中だけで完結させる
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); finish(false); return; }
      if (e.key === "Enter") {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault(); e.stopImmediatePropagation();
        finish(document.activeElement === okBtn); // 「解除して…」にフォーカスがあるときだけ実行。それ以外は「やめる」
      }
    }
    window.addEventListener("keydown", onKey, true);
    cancelBtn.addEventListener("click", () => finish(false));
    okBtn.addEventListener("click", () => finish(true));
    try { cancelBtn.focus({ preventScroll: true }); } catch (e) { /* 無視 */ }
  });
}
// ボタンの削除・画面の削除・ボタンの編集の保存・バックアップの読み込みで、マイクのボタンがなくなる／変わるとき、
// ミュートのまま取り残されるマイクがないか確認し、必要なら「解除して…」を選んだときだけ、ミュートを解除する。
// 解除だけを行う（ミュートにする操作はしない）。
// 戻り値：false＝続けない（やめた・解除できなかった。元の画面は開いたまま）／オブジェクト＝続けてよい。
//   { reserve:[{id,name}] }＝操作が実際に行われたあとで「ミュート解除の予約」に入れるマイク（つながっていないため、いまは解除できないもの）。
//   予約は、やめたときや、解除に失敗して続けなかったときには、作らない（操作が実際に行われたときだけ）。
async function prepareMicBeforeChange(oldTiles, newTiles, kind) {
  let spec = null;
  try { spec = micRemovalSpec(oldTiles, newTiles, kind !== "remove"); } catch (e) { spec = null; }
  if (!spec) return { reserve: [] };
  const K = MIC_CHANGE_TEXT[kind] || MIC_CHANGE_TEXT.remove;
  // 名前は、Windowsの一覧にあればそれを、無ければボタンに残っている元の名前を使う
  const tileNames = new Map();
  for (const t of Array.isArray(oldTiles) ? oldTiles : []) { if (t && t.type === "micdev" && typeof t.micDeviceId === "string" && t.micDeviceId) tileNames.set(t.micDeviceId, String(t.micDeviceName || "")); }
  const reserveOf = (r) => (r && Array.isArray(r.notConnected) ? r.notConnected : []).map((x) => ({ id: x.id, name: x.name || tileNames.get(x.id) || "" }));
  let peek;
  try { peek = await window.api.micUnmuteForRemoval(spec, true); } catch (e) { peek = { ok: false, error: "failed" }; }
  if (peek && peek.ok && (!Array.isArray(peek.targets) || peek.targets.length === 0)) return { reserve: reserveOf(peek) }; // 取り残されるマイクは無い
  if (peek && !peek.ok && peek.error === "unavailable") return { reserve: [] }; // この環境ではマイクを操作できない（ミュートしていない）
  const unreadable = !(peek && peek.ok);
  const proceed = await askMicUnmuteConfirm(unreadable ? [] : peek.targets, unreadable, kind);
  if (!proceed) return false;
  let r;
  try { r = await window.api.micUnmuteForRemoval(spec, false); } catch (e) { r = null; }
  if (!r || !r.ok || (Array.isArray(r.failed) && r.failed.length)) {
    showToast(`マイクのミュートを解除できなかったため、${K.not}（タスクトレイのLaunch-Kから「すべてのマイクのミュートを解除」もできます）`);
    return false;
  }
  return { reserve: unreadable ? [] : reserveOf(peek) };
}
// 操作が実際に行われたあとで、つながっていないマイクを「ミュート解除の予約」に入れる。戻り値：その場に出す短い案内（無ければ空）
async function reserveMicAfterChange(mic) {
  const items = mic && Array.isArray(mic.reserve) ? mic.reserve : [];
  if (!items.length) return "";
  try {
    const res = await window.api.micReserve(items);
    const added = res && Array.isArray(res.added) ? res.added : [];
    if (!added.length) return "";
    if (added.length === 1) return `ミュート解除の予約に入れました：${added[0].name || "（名前なし）"}（接続されていないため。つながったときに解除します）`;
    return `接続されていないマイク${added.length}台を、ミュート解除の予約に入れました`;
  } catch (e) { return ""; }
}

// ---------- 確認の画面（開いている画面を作り替えず、その手前に重ねて出す）----------
// opts: { title, paragraphs:[文字列 or {text,strong}], buttons:[{label,value,danger,delayMs}], defaultIndex, cancelValue, red }
// ・初期位置は defaultIndex のボタン。Enterは、フォーカスのあるボタンを押す（編集画面の「Enterで保存」などには届かない）。Escは cancelValue。
// ・delayMs があるボタンは、表示から少しの間、押せない（連続で押して通り抜けないように）。
function askStandaloneChoice(opts) {
  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "overlay show";
    wrap.style.zIndex = "70"; // 確認・編集の画面（55）や設定パネルより手前
    const box = document.createElement("div");
    box.className = "modal";
    if (opts.red) box.style.cssText = "border:3px solid #E53935;box-shadow:0 0 0 3px rgba(229,57,53,.25);max-width:540px;";
    if (opts.title) {
      const h = document.createElement("div");
      h.textContent = opts.title;
      h.style.cssText = "font-size:16px;font-weight:800;margin-bottom:10px;" + (opts.red ? "color:#FF6B5E;" : "");
      box.appendChild(h);
    }
    const body = document.createElement("div");
    body.style.cssText = "font-size:13px;line-height:1.75;color:var(--text);margin-bottom:14px;max-height:60vh;overflow-y:auto;";
    for (const p of Array.isArray(opts.paragraphs) ? opts.paragraphs : []) {
      const d = document.createElement("div");
      const text = typeof p === "string" ? p : String((p && p.text) || "");
      d.textContent = text;
      d.style.marginBottom = "8px";
      d.style.whiteSpace = "pre-line"; // 本文の改行（「・」の箇条書き）を、そのまま出す
      if (p && typeof p === "object" && p.strong) d.style.fontWeight = "700";
      body.appendChild(d);
    }
    box.appendChild(body);
    const actions = document.createElement("div");
    actions.className = "modal-actions";
    let done = false;
    const timers = [];
    const finish = (v) => {
      if (done) return;
      done = true;
      timers.forEach((t) => clearTimeout(t));
      window.removeEventListener("keydown", onKey, true);
      wrap.remove();
      resolve(v);
    };
    const buttons = (Array.isArray(opts.buttons) ? opts.buttons : []).map((b) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn " + (b.danger ? "danger" : "default");
      btn.textContent = b.label;
      if (b.delayMs) {
        btn.disabled = true;
        btn.style.opacity = "0.5";
        timers.push(setTimeout(() => { btn.disabled = false; btn.style.opacity = ""; }, b.delayMs));
      }
      btn.addEventListener("click", () => { if (!btn.disabled) finish(b.value); });
      actions.appendChild(btn);
      return btn;
    });
    box.appendChild(actions);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); finish(opts.cancelValue); return; }
      if (e.key === "Enter") {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault(); e.stopImmediatePropagation();
        const i = buttons.indexOf(document.activeElement);
        if (i >= 0 && !buttons[i].disabled) buttons[i].click(); // フォーカスのあるボタンだけ押す。押せない状態のときは、何もしない
      }
    }
    window.addEventListener("keydown", onKey, true);
    const di = Number.isInteger(opts.defaultIndex) ? opts.defaultIndex : 0;
    try { (buttons[di] || buttons[0]).focus({ preventScroll: true }); } catch (e) { /* 無視 */ }
  });
}

// ---------- 最初のマイクボタンを保存するときの注意書き（赤枠・1回）----------
// 「確認しました」を押したことは、このPCの専用ファイルに残す（バックアップには含めない。すべて初期化すると消える）。
function tileUsesMic(t) {
  if (!t || typeof t !== "object") return false;
  if (t.type === "mic" || t.type === "micdev") return true;
  return Array.isArray(t.subActions) && t.subActions.some((x) => x && (x.type === "mic" || x.type === "micdev"));
}
async function ensureMicConsent() {
  let consented = false;
  try { const r = await window.api.micConsentGet(); consented = !!(r && r.consented); } catch (e) { consented = false; }
  if (consented) return true;
  const ok = await askStandaloneChoice({
    red: true,
    title: "⚠ マイクのミュートについて（必ずお読みください）",
    paragraphs: [
      "ミュートは Windows 側のマイク（録音デバイス）に保存されます。Launch-K を終了しても、ミュートが残ることがあります（マイクや Windows の版によって違います）。",
      { text: "ただし、Launch-K のアンインストールでは、ミュートは解除されません。アンインストールの前に、ミュートを解除してください。", strong: true },
      "そのため、Launch-K は、次のときに、ボタンで選んだマイクのミュートを自動で解除します。\n・起動したとき\n・マイクがつながったとき（解除したことを通知します）\n・終了するとき・ウィンドウを閉じるとき（確認が出ます）\nボタンを作っていないマイクは、解除しません。",
      "ボタンを消したとき、つながっていないマイクは「ミュート解除の予約」に入れます。次につながったときに、ミュートが残っていれば、解除します。つながったことのあるマイクの状態（最後の状態・日付・紐づけ先）は、設定の「🎤 マイクの記録」で見られます。",
      "ミュートのままで声が入らなくなったときは、タスクトレイの Launch-K を右クリックして、「すべてのマイクのミュートを解除」を押してください。",
    ],
    buttons: [
      { label: "やめる", value: false },
      { label: "確認しました", value: true, danger: true, delayMs: 2000 },
    ],
    defaultIndex: 0,
    cancelValue: false,
  });
  if (!ok) return false;
  try { await window.api.micConsentSet(); } catch (e) { /* 保存できなくても、先へ進む（次のときに、もう一度出る） */ }
  return true;
}
// 通知をOFFにするときの確認。戻り値：true＝OFFにする
function confirmMicNotifyOff() {
  return askStandaloneChoice({
    title: "通知をOFFにしますか？",
    paragraphs: [
      "ONのままがおすすめです。ミュートが自動で解除されたことに、気づけなくなるためです。",
      "通知をOFFにしても、解除そのものは行われます。",
    ],
    buttons: [
      { label: "ONのままにする（おすすめ）", value: false },
      { label: "OFFにする", value: true, danger: true },
    ],
    defaultIndex: 0,
    cancelValue: false,
  });
}

// ---------- 「マイク（すべてまとめて）」を廃止したことの案内（更新後・バックアップ読み込み後に、1回だけ）----------
// info: { tiles:変えたボタンの数, subs:取り除いたマルチ操作の動作の数, multi:[マルチ操作の名前] }
function showLegacyAllMicNotice(info) {
  const paragraphs = [];
  if (info && info.tiles > 0) paragraphs.push(`お使いの「マイク（すべてまとめて）」のボタン${info.tiles}個は、「マイク（1台ずつ）」でマイクを選んでいない状態（グレー表示）にしました。`);
  if (info && info.tiles > 0) paragraphs.push("お手数ですが、各ボタンを編集して、マイク（1台ずつ）で、マイクを選び直してください。名前・アイコン・ショートカットキー・場所は、そのまま残っています。");
  if (info && info.subs > 0) {
    const names = (Array.isArray(info.multi) ? info.multi : []).filter(Boolean).map((n) => `「${n}」`).join("");
    paragraphs.push(`マルチ操作の中の「マイク（すべてまとめて）」${info.subs}個は、取り除きました${names ? "（" + names + "）" : ""}。必要なら、マルチ操作の動作を作り直してください。`);
  }
  if (!paragraphs.length) return Promise.resolve(true);
  return askStandaloneChoice({
    title: "マイクボタン（すべて）は、この版でなくなりました",
    paragraphs,
    buttons: [{ label: "OK", value: true }],
    defaultIndex: 0,
    cancelValue: true,
  });
}
let legacyNoticeBusy = false;
async function checkLegacyAllMicNotice() {
  if (legacyNoticeBusy || document.visibilityState !== "visible" || !window.api.micLegacyNoticeTake) return; // 画面が見えていないとき（トレイに隠れているとき）は、取り出さない
  legacyNoticeBusy = true;
  try {
    const r = await window.api.micLegacyNoticeTake();
    if (r && r.notice) await showLegacyAllMicNotice(r.notice);
  } catch (e) { /* 案内を出せなくても、動作には影響しない */ } finally { legacyNoticeBusy = false; }
}

// ---------- 削除確認 ----------
function openConfirmDelete(id) {
  confirmDeleteId = id;
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:18px;">このボタンを削除しますか？この操作は取り消せません。</p>
    <div class="modal-actions"><button class="btn default" id="cancelDel">キャンセル</button><button class="btn danger" id="confirmDel">削除する</button></div>
  `;
  document.getElementById("cancelDel").addEventListener("click", closeModal);
  document.getElementById("confirmDel").addEventListener("click", async () => {
    const delId = confirmDeleteId;
    const delBtn = document.getElementById("confirmDel");
    delBtn.disabled = true; // 確認の待ち中に、二重に押されないようにする
    // マイクのボタンなら、ミュートのまま取り残されないか確認する（やめた・解除できなかったときは、削除せず、この画面に戻る）
    const micOk = await prepareMicBeforeChange(tiles.filter((x) => x.id === delId), tiles.filter((x) => x.id !== delId), "remove");
    if (!micOk) { delBtn.disabled = false; return; }
    tiles = tiles.filter((x) => x.id !== delId);
    await persistTiles();
    renderGrid();
    closeModal();
    const reserveMsg = await reserveMicAfterChange(micOk); // 削除が行われたあとで、つながっていないマイクを予約に入れる
    if (reserveMsg) showToast(reserveMsg);
  });
  overlayEl.classList.add("show");
}

// ---------- 電源操作の確認 ----------
function openConfirmPower(action) {
  const isShutdown = action === "shutdown";
  const isRestart = action === "restart";
  const message = isShutdown
    ? "本当にPCをシャットダウンしますか？保存していない作業は失われます。"
    : isRestart
    ? "本当にPCを再起動しますか？保存していない作業は失われます。"
    : "PCをスリープさせますか？";
  const btnLabel = isShutdown ? "シャットダウンする" : isRestart ? "再起動する" : "スリープする";
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:18px;">${message}</p>
    <div class="modal-actions"><button class="btn default" id="cancelPower">キャンセル</button><button class="btn danger" id="confirmPower">${btnLabel}</button></div>
  `;
  document.getElementById("cancelPower").addEventListener("click", closeModal);
  document.getElementById("confirmPower").addEventListener("click", async () => {
    closeModal();
    const err = await window.api.setPowerAction(action);
    if (err) showToast(err);
  });
  overlayEl.classList.add("show");
}

// 背景（暗い部分）をクリックしたときだけ閉じる。ただし「押した位置」も「離した位置」も背景のときだけ。
// 入力欄の文字をドラッグして選択し、背景側でマウスを離したときや、スクロールバーをドラッグして
// 背景側で離したときも、ブラウザは「背景のクリック」として扱うため、
// 編集中の画面が突然閉じてメイン画面に戻ってしまっていた。
function closeOnBackdropClick(overlay, closeFn) {
  let pressedOnBackdrop = false;
  overlay.addEventListener("mousedown", (e) => { pressedOnBackdrop = e.target === overlay; });
  overlay.addEventListener("click", (e) => {
    const shouldClose = e.target === overlay && pressedOnBackdrop;
    pressedOnBackdrop = false;
    if (shouldClose) closeFn();
  });
}
closeOnBackdropClick(overlayEl, closeModal);

// ---------- 「種類」選択ダイアログ ----------
// ボタンの種類が増えてきたため、一覧をボタン列で並べる代わりに、
// トリガーボタンを押すとこのダイアログが開き、リストから1つ選ぶ形にしている。
// 現在選択中の種類にはチェックマークを付ける。
let typeSelectOnPick = null;
function openTypeSelect(keys, currentKey, onPick) {
  typeSelectOnPick = onPick;
  typeSelectListEl.innerHTML = "";
  keys.forEach((key) => {
    const item = document.createElement("div");
    const isActive = key === currentKey;
    item.className = "type-select-item" + (isActive ? " active" : "");
    item.innerHTML = `<span class="type-select-check">${isActive ? "✓" : ""}</span><span>${escapeHtml(TYPE_META[key].label)}</span>`;
    item.addEventListener("click", () => {
      const pick = typeSelectOnPick;
      closeTypeSelect();
      if (!isActive && pick) pick(key);
    });
    typeSelectListEl.appendChild(item);
  });
  typeSelectOverlayEl.classList.add("show");
}
function closeTypeSelect() {
  typeSelectOverlayEl.classList.remove("show");
  typeSelectOnPick = null;
}
typeSelectCancelBtn.addEventListener("click", closeTypeSelect);
closeOnBackdropClick(typeSelectOverlayEl, closeTypeSelect);
// ボタンの追加・編集モーダルが開いているときは、Enterキーでも「保存」できるようにする。
// ・複数行入力中（テキストエリア）はEnterで改行できるよう対象から外す。
// ・ショートカットキー記録中は、記録用のキー入力（キャプチャフェーズで先に処理される）を
//   優先させるため、こちらは何もしない。
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey) return;
  // 日本語入力の「変換の確定」のEnterでは保存しない（確定のつもりが保存・終了になってしまうため）
  if (e.isComposing || e.keyCode === 229) return;
  if (!overlayEl.classList.contains("show")) return;
  if (recordingHotkey) return;
  if (e.target && e.target.tagName === "TEXTAREA") return;
  // マルチ操作の各動作欄（リンクのURLなど）でのEnterでは保存しない。
  // 動作を1つずつ入力している途中で、編集画面が閉じてしまわないようにするため。
  if (e.target && e.target.closest && e.target.closest(".multi-sub-row")) return;
  const saveBtn = document.getElementById("saveBtn");
  if (saveBtn) {
    e.preventDefault();
    e.stopPropagation(); // 編集欄側のEnter処理（modalBodyEl.onkeydown）にも届いて二重に保存されないようにする
    saveBtn.click();
  }
}, true);

// 確認ダイアログ（削除・初期化・電源操作・読み込みなど）が開いたとき、Enterで押される「初期位置のボタン」を決める。
//  ・「適用する」など安全な操作（青いボタン）がある → そのボタン。Enterで決定できる。
//  ・「削除する」など取り消せない操作（赤いボタン）しかない → キャンセル。うっかりEnterで実行されないようにするため。
//    実行するときは、Tabキーで赤いボタンに移ってからEnter（またはクリック）。
//  入力欄があるダイアログでは、入力の邪魔にならないよう何もしない。
function focusDialogDefaultButton() {
  if (!overlayEl.classList.contains("show")) return;
  if (document.getElementById("saveBtn")) return; // ボタンの追加・編集は、別のEnter処理（保存）がある
  if (modalBodyEl.querySelector("input, textarea, select")) return;
  const actions = modalBodyEl.querySelector(".modal-actions");
  if (!actions) return;
  let target = actions.querySelector(".btn.primary");
  if (!target && actions.querySelector(".btn.danger")) target = actions.querySelector(".btn:not(.danger)");
  if (target) {
    // Enterで押されるボタンが見えるよう、輪郭を付ける（キャンセルが初期位置のときも同じ）
    if (target.classList) target.classList.add("dialog-default");
    try { target.focus({ preventScroll: true }); } catch (e) { /* 無視 */ }
  }
}
new MutationObserver(focusDialogDefaultButton).observe(modalBodyEl, { childList: true });

// 設定パネル：チェックボックスにフォーカスがあるときのEnterで切り替え、プリセット名の入力欄のEnterで保存する。
// （ボタンは、フォーカスがあればEnterで押せる。日本語入力の変換確定のEnterは除く）
settingsOverlayEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.isComposing || e.keyCode === 229) return;
  const target = e.target;
  if (!target || !target.tagName) return;
  if (target.tagName === "INPUT" && target.type === "checkbox" && !target.disabled) {
    e.preventDefault();
    target.click();
    return;
  }
  if (target.id === "presetNameInput") {
    const saveBtn = document.getElementById("savePresetBtn");
    if (saveBtn) {
      e.preventDefault();
      saveBtn.click();
    }
  }
});

// ---------- 矢印キーでサブページ切り替え ----------
// ←/→ で前後のサブページへ。入力欄・ホットキー記録中・モーダル/設定が開いている間は何もしない。
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) return;
  if (recordingHotkey) return;
  if (overlayEl.classList.contains("show") || settingsOverlayEl.classList.contains("show")) return;
  if (document.body.classList.contains("global-busy")) return;
  const t = e.target;
  if (t && (t.isContentEditable || (t.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
  if (lastTotalPages <= 1) return;
  const next = e.key === "ArrowLeft" ? Math.max(0, currentPage - 1) : Math.min(lastTotalPages - 1, currentPage + 1);
  if (next === currentPage) return;
  e.preventDefault();
  currentPage = next;
  renderGrid();
});

// ---------- 設定パネル（ハンバーガーメニュー）：↑↓キーで上下にスクロール ----------
// ↑/↓で少しずつ、PageUp/PageDownで1画面ぶん、Home/Endで先頭・末尾へ。
// 入力欄・スライダー・選択欄・ラジオボタン（矢印キーで値が変わる部品）にフォーカスがあるときや、
// ホットキー記録中・確認ダイアログ表示中は何もしない（値を意図せず変えないため）。
document.addEventListener("keydown", (e) => {
  const k = e.key;
  if (k !== "ArrowUp" && k !== "ArrowDown" && k !== "PageUp" && k !== "PageDown" && k !== "Home" && k !== "End") return;
  if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) return;
  if (recordingHotkey) return;
  if (!settingsOverlayEl.classList.contains("show")) return;
  if (overlayEl.classList.contains("show")) return; // 設定の上に別のダイアログが開いているとき
  const t = e.target;
  if (t && (t.isContentEditable || (t.tagName && /^(TEXTAREA|SELECT)$/.test(t.tagName)))) return;
  if (t && t.tagName === "INPUT" && !/^(checkbox|button|submit)$/.test(t.type)) return; // 文字・数字・スライダー・ラジオ・色などは、矢印キーを本来の操作に使う
  const body = settingsBodyEl;
  if (!body || body.scrollHeight <= body.clientHeight) return;
  const step = 70;
  const page = Math.max(80, body.clientHeight - 60);
  let top = null;
  if (k === "ArrowUp") top = body.scrollTop - step;
  else if (k === "ArrowDown") top = body.scrollTop + step;
  else if (k === "PageUp") top = body.scrollTop - page;
  else if (k === "PageDown") top = body.scrollTop + page;
  else if (k === "Home") top = 0;
  else if (k === "End") top = body.scrollHeight;
  if (top === null) return;
  e.preventDefault();
  body.scrollTo({ top: Math.max(0, top), behavior: "auto" });
});

// ---------- インポート確認 ----------
// 読み込む内容の内訳（main.js の検査結果 report から作る）
function importSummaryHtml(report) {
  if (!report) return "";
  const s = report.summary;
  const lines = [];
  if (s) {
    const parts = [];
    if (s.launch) parts.push(`アプリ・ファイル・フォルダを開く ${s.launch}個`);
    if (s.urls) parts.push(`リンク ${s.urls}個`);
    lines.push(`内訳：ボタン${s.total}個${parts.length ? `（${parts.join("／")}）` : ""}`);
    if (s.launch && Array.isArray(s.targets) && s.targets.length) lines.push(`開く先：${s.targets.map((x) => escapeHtml(x)).join("、")}${s.launch > s.targets.length ? " ほか" : ""}`);
  }
  if (report.dropped) lines.push(`読み込めない形式のボタン${report.dropped}個は、取り除きます。`);
  if (!report.trusted && report.needsConfirm) lines.push(`このPCで書き出したバックアップではないため、アプリ・ファイル・フォルダを開くボタン（${report.needsConfirm}個）は、初めて押すときに確認します。`);
  lines.push("読み込む前の状態は、自動で保存します。");
  return `<div class="path-preview" style="margin:0 0 14px;line-height:1.7;">${lines.join("<br>")}</div>`;
}
// 読み込む前に、いまの状態を自動で保存する（失敗しても読み込みは続けるが、お知らせする）
async function autoSaveBeforeImport() {
  try {
    const r = await window.api.autoSaveBackup();
    return r && !r.error ? r.path : null;
  } catch (e) { return null; }
}
function openConfirmImport(data, report) {
  const count = Array.isArray(data.tiles) ? data.tiles.length : null;
  const tilesText = count === null ? "ボタンは今のまま、" : `現在登録されているボタン（${tiles.length}個）を、バックアップの内容（${count}個）で上書きし、`;
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:12px;">${tilesText}${data.settings ? "設定も上書きします" : "設定は今のままにします"}。よろしいですか？</p>
    ${importSummaryHtml(report)}
    <div class="modal-actions"><button class="btn default" id="cancelImport">キャンセル</button><button class="btn danger" id="confirmImport">上書きする</button></div>
  `;
  document.getElementById("cancelImport").addEventListener("click", closeModal);
  document.getElementById("confirmImport").addEventListener("click", async () => {
    const importBtn = document.getElementById("confirmImport");
    importBtn.disabled = true; // 確認の待ち中に、二重に押されないようにする
    // 上書きでマイクのボタンがなくなる／変わるとき、ミュートのまま取り残されないか確認する（やめたときは、この画面に戻る）
    let micOk = { reserve: [] };
    if (Array.isArray(data.tiles)) {
      // 読み込むバックアップにマイクのボタンがあるときは、最初の1回だけ、ミュートについての注意書き（赤枠）を出す
      if (data.tiles.some(tileUsesMic) && !(await ensureMicConsent())) { importBtn.disabled = false; return; }
      micOk = await prepareMicBeforeChange(tiles, data.tiles, "import");
      if (!micOk) { importBtn.disabled = false; return; }
    }
    const savedPath = await autoSaveBeforeImport();
    if (Array.isArray(data.tiles)) tiles = data.tiles;
    // 同じショートカットキーは1つのボタンにしか設定できないため、バックアップ内で重なっている場合は後のものを未設定にする
    let clearedDup = clearConflictingLaunchHotkeys(tiles);
    // 「Windows起動時に自動起動」は、このPCの設定なので、バックアップでは変えない（自動起動が勝手にOFFになると、起動時のミュート解除が働かなくなるため）
    if (data.settings) settings = { ...DEFAULT_SETTINGS, ...data.settings, launchAtLogin: settings.launchAtLogin };
    removeObsLeftovers(); // 廃止したOBS連携・Discordのボタンや設定が古いバックアップに入っていても取り除く
    removeSoundFromMulti(); // マルチ操作に入れたサウンドの動作も、古いバックアップに入っていれば取り除く
    await persistTiles();
    await persistSettings();
    currentPage = 0;
    activePage = WINDOW_PAGE_INDEX; // このページ自体がインポート後に無くなっていればclampActivePage()で自動的に閉じる
    closeModal();
    renderGrid();
    renderSettingsPanel();
    let msg = clearedDup ? `バックアップを読み込みました（重なっていたショートカットキー${clearedDup}個は未設定にしました）` : "バックアップを読み込みました";
    if (!savedPath) msg += "（読み込み前の自動保存はできませんでした）";
    const reserveMsg = await reserveMicAfterChange(micOk); // 読み込みが行われたあとで、つながっていないマイクを予約に入れる
    showToast(msg + (reserveMsg ? "　" + reserveMsg : ""));
    if (report && report.legacyAllMic) await showLegacyAllMicNotice(report.legacyAllMic); // 古いバックアップの「マイク（すべて）」を変えたことの案内
  });
  overlayEl.classList.add("show");
}

// ---------- 画面単体のバックアップの読み込み ----------
// 読み込んだボタンを「いま開いている画面」に入れるための整形（他の画面のボタンは触らない）。
// ・IDが他の画面のボタンと重なるものは振り直す（同じ端末の別画面のバックアップを読み込んだ場合など）
// ・ショートカットキーが他の画面のボタンと重なるものは未設定にする（同じキーは2つ登録できないため）
// ・存在しない画面を指す「画面切り替え」は未設定にする
function buildImportedPageTiles(incoming, otherTiles, pageIndex, pageCount) {
  // 廃止したOBS連携のボタンは、古いバックアップに入っていても読み込まない
  incoming = incoming.filter((raw) => !(raw && (raw.type === "obs" || raw.type === "discord")));
  const usedIds = new Set(otherTiles.map((t) => t.id));
  // 他の画面が使っているキーは、読み込む起動用ショートカットに使えない
  const usedHotkeys = new Set();
  otherTiles.forEach((o) => hotkeyUsesOfTile(o).forEach((u) => usedHotkeys.add(hotkeyNorm(u.combo))));
  const fixTarget = (p) => (typeof p === "number" && p >= pageCount ? null : p);
  let clearedHotkeys = 0;
  const list = incoming.slice(0, 64).map((raw) => {
    const t = { ...raw, pageIndex };
    if (typeof t.id !== "string" || !t.id || usedIds.has(t.id)) t.id = uid();
    usedIds.add(t.id);
    if ("targetPage" in t) t.targetPage = fixTarget(t.targetPage);
    if (Array.isArray(t.subActions)) {
      t.subActions = t.subActions
        .filter((sub) => !(sub && (sub.type === "obs" || sub.type === "discord" || sub.type === "sound")))
        .map((sub) => (sub && typeof sub === "object" && "targetPage" in sub ? { ...sub, targetPage: fixTarget(sub.targetPage) } : sub));
    }
    return t;
  });
  // 他の画面と同じ起動用ショートカット、読み込んだ中で重なる起動用ショートカット、Launch-0を開くキーと同じものを、未設定にする
  list.forEach((t) => {
    if (!t.hotkey) return;
    const key = hotkeyNorm(t.hotkey);
    if (usedHotkeys.has(key) || isLaunch0Hotkey(t.hotkey)) { t.hotkey = ""; clearedHotkeys++; }
    else usedHotkeys.add(key);
  });
  return { tiles: list, clearedHotkeys, cutOff: Math.max(0, incoming.length - 64) };
}
function openConfirmImportPage(data, report) {
  const incoming = (Array.isArray(data.tiles) ? data.tiles : []).filter((t) => t && typeof t === "object");
  const currentCount = tiles.filter((t) => (t.pageIndex || 0) === WINDOW_PAGE_INDEX).length;
  const label = settings.pageCount > 1 ? `画面${WINDOW_PAGE_INDEX + 1}` : "この画面";
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:18px;">${label}の現在のボタン（${currentCount}個）と設定を、バックアップの内容（ボタン${incoming.length}個）で上書きします。他の画面は変わりません。よろしいですか？</p>
    ${importSummaryHtml(report)}
    <div class="modal-actions"><button class="btn default" id="cancelImportPage">キャンセル</button><button class="btn danger" id="confirmImportPage">上書きする</button></div>
  `;
  document.getElementById("cancelImportPage").addEventListener("click", closeModal);
  document.getElementById("confirmImportPage").addEventListener("click", async () => {
    const importPageBtn = document.getElementById("confirmImportPage");
    importPageBtn.disabled = true; // 確認の待ち中に、二重に押されないようにする
    // この画面のマイクのボタンがなくなる／変わるとき、ミュートのまま取り残されないか確認する（やめたときは、この画面に戻る）
    if (incoming.some(tileUsesMic) && !(await ensureMicConsent())) { importPageBtn.disabled = false; return; } // 最初の1回だけ、ミュートについての注意書き（赤枠）
    const micOk = await prepareMicBeforeChange(
      tiles.filter((t) => (t.pageIndex || 0) === WINDOW_PAGE_INDEX),
      [...tiles.filter((t) => (t.pageIndex || 0) !== WINDOW_PAGE_INDEX), ...incoming],
      "import"
    );
    if (!micOk) { importPageBtn.disabled = false; return; }
    const savedPath = await autoSaveBeforeImport();
    const otherTiles = tiles.filter((t) => (t.pageIndex || 0) !== WINDOW_PAGE_INDEX);
    const built = buildImportedPageTiles(incoming, otherTiles, WINDOW_PAGE_INDEX, settings.pageCount);
    tiles = [...otherTiles, ...built.tiles];
    // 画面ごとの設定（バックアップに含まれているものだけ）を、この画面へ反映する
    const pt = currentPageTheme();
    const defaults = pageSettingDefaults();
    const ps = data.pageSettings && typeof data.pageSettings === "object" ? data.pageSettings : {};
    PAGE_SETTING_KEYS.forEach((k) => { if (ps[k] !== undefined) pt[k] = sanitizePageSetting(k, ps[k], defaults[k]); });
    if (!ICON_SIZE_KEYS.includes(pt.iconSize)) pt.iconSize = defaults.iconSize;
    currentPage = 0;
    lastClampNotice = null;
    await persistTiles();
    await persistSettings();
    closeModal();
    renderGrid();
    renderSettingsPanel();
    let msg = `${label}のバックアップを読み込みました`;
    if (built.clearedHotkeys) msg += `（他の画面と重なるショートカットキー${built.clearedHotkeys}個は未設定にしました）`;
    if (built.cutOff) msg += `（1画面の上限64個を超えた${built.cutOff}個は読み込んでいません）`;
    if (!savedPath) msg += "（読み込み前の自動保存はできませんでした）";
    const reserveMsg = await reserveMicAfterChange(micOk); // 読み込みが行われたあとで、つながっていないマイクを予約に入れる
    showToast(msg + (reserveMsg ? "　" + reserveMsg : ""));
    if (report && report.legacyAllMic) await showLegacyAllMicNotice(report.legacyAllMic); // 古いバックアップの「マイク（すべて）」を変えたことの案内
  });
  overlayEl.classList.add("show");
}

// ---------- プリセット適用確認 ----------
function openConfirmPreset(preset) {
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:18px;">プリセット「${escapeHtml(preset.name)}」（${preset.rows}行×${preset.columns}列）を${settings.pageCount > 1 ? `画面${WINDOW_PAGE_INDEX + 1}に` : ""}適用しますか？ウィンドウのサイズが自動的に変更されます。</p>
    <div class="modal-actions"><button class="btn default" id="cancelPreset">キャンセル</button><button class="btn primary" id="confirmPreset">適用する</button></div>
  `;
  document.getElementById("cancelPreset").addEventListener("click", closeModal);
  document.getElementById("confirmPreset").addEventListener("click", async () => {
    const pgLayout = currentPageTheme();
    pgLayout.gridColumns = preset.columns;
    pgLayout.gridRows = preset.rows;
    currentPage = 0;
    lastClampNotice = null;
    await persistSettings();
    applyPresetWindowSize(preset);
    closeModal();
    renderGrid();
    renderSettingsPanel();
  });
  overlayEl.classList.add("show");
}

// ---------- 設定パネル ----------
function openSettingsPanel() { renderSettingsPanel(); settingsOverlayEl.classList.add("show"); }
function closeSettingsPanel() { settingsOverlayEl.classList.remove("show"); }
closeOnBackdropClick(settingsOverlayEl, closeSettingsPanel);
hamburgerBtn.addEventListener("click", openSettingsPanel);
document.getElementById("closeSettingsBtn").addEventListener("click", closeSettingsPanel);

// 「画像背景」を押したがまだ画像が決まっていない間、ファイル/画面キャプチャの選択欄を出しておくためのフラグ
let bgPickerOpen = false;
// 設定パネルの「挙動」「見た目」セクションの開閉状態（既定は開いた状態。
// アプリ再起動でリセットされる程度の一時的な状態なので設定ファイルには保存しない）
function renderSettingsPanel() {
  // 複数画面あるときは、画面ごとに独立している項目の見出しに「（画面Nのみ）」を付ける。
  const scope = settings.pageCount > 1 ? `（画面${WINDOW_PAGE_INDEX + 1}のみ）` : "";
  const pt = currentPageTheme();
  settingsBodyEl.innerHTML = `
    <h2 style="font-size:17px;font-weight:700;margin-bottom:10px;">設定</h2>
    <div class="settings-section boxed">
      <h3>📱 スマホから操作</h3>
      <button class="btn default" id="launch0OpenBtn" style="width:100%;">📱 Launch-0（スマホから操作する）</button>
      <div class="path-preview" style="margin-top:8px;margin-bottom:0;line-height:1.7;">ショートカットキー Ctrl+Shift+Alt+K で開くことが可能。</div>
      <button class="btn default" id="setupGuideBtn" style="width:100%;margin-top:10px;line-height:1.5;">📶 スマホから操作の手順<br>（Tailscaleの導入手順）</button>
    </div>
    <div class="settings-section boxed">
      <h3>⌨ ショートカット</h3>
      <div class="link-row" id="shortcutsLink">⌨ ショートカットの一覧</div>
    </div>
    <div class="settings-section boxed">
      <h3>🎤 マイクの記録</h3>
      <div class="link-row" id="micRecordsLink">🎤 マイクの記録を開く</div>
      <div class="toggle-row" style="margin-top:8px;"><span>起動時 : ミュート解除時に通知する</span><input type="checkbox" id="micNotifyStartChk" ${settings.micNotifyOnStart !== false ? "checked" : ""} /></div>
      <div class="toggle-row" style="margin-bottom:0;"><span>接続されたとき : ミュート解除時に通知する</span><input type="checkbox" id="micNotifyConnectChk" ${settings.micNotifyOnConnect !== false ? "checked" : ""} /></div>
    </div>
    <div class="settings-section boxed">
      <h3>画面切替</h3>
      <div class="page-tabs" id="settingsPageTabs" style="${settings.pageCount <= 1 ? "display:none;" : ""}"></div>
      <div class="path-preview" style="margin-top:${settings.pageCount <= 1 ? "0" : "8px"};margin-bottom:8px;">現在 ${settings.pageCount} / 最大${MAX_PAGE_COUNT}画面（1画面max64ボタン）。</div>
      <div style="display:flex;gap:8px;">
        <button class="btn default${settings.pageCount >= MAX_PAGE_COUNT ? " at-max" : ""}" id="addPageBtn">＋画面を追加</button>
        <button class="btn default" id="removePageBtn" ${settings.pageCount <= 1 ? "disabled" : ""}>－画面を削除</button>
      </div>
    </div>
    <div class="settings-section boxed">
      <h3>レイアウト${scope}</h3>
      <div class="dim-pair">
        <div><div class="field-label">行数</div><div class="type-row" id="rowsRow"></div></div>
        <div><div class="field-label">列数</div><div class="type-row" id="columnsRow"></div></div>
      </div>
      <div class="path-preview" style="margin-top:0;">行列数は、1ページにつきそれぞれ最大8まで設定できます。</div>
      <div class="field-label" style="margin-top:8px;">プリセット</div>
      <div style="display:flex;gap:8px;margin-bottom:6px;">
        <input type="text" id="presetNameInput" placeholder="プリセット名" style="flex:1;background:var(--panel-alt);border:1px solid var(--border);border-radius:10px;padding:8px 10px;color:var(--text);font-size:12px;margin-bottom:0;" />
        <button class="btn default" id="savePresetBtn">現在の形で保存</button>
      </div>
      <div class="type-row" id="presetRow"></div>
      <div class="path-preview" id="presetHint"></div>
    </div>
    <div class="settings-section boxed">
      <h3>ボタンの見た目${scope}</h3>
      <div class="field-label">ボタンのアイコンの大きさ</div>
      <div class="type-row" id="iconSizeRow"></div>
      <div class="toggle-row"><span>ボタン間の距離を0にする</span><input type="checkbox" id="gapZeroChk" ${pt.gapZero === true ? "checked" : ""} /></div>
      <div class="toggle-row${pt.gapZero === true ? " is-disabled" : ""}"><span>ボタンに影を付ける${pt.gapZero === true ? "（距離0の間は無効）" : ""}</span><input type="checkbox" id="showShadowsChk" ${pt.showShadows !== false ? "checked" : ""} ${pt.gapZero === true ? "disabled" : ""} /></div>
      <div class="toggle-row"><span>アイコンの周りに囲み線を表示</span><input type="checkbox" id="iconRingChk" ${pt.iconRingEnabled ? "checked" : ""} /></div>
      <div id="iconRingBrightnessWrap" style="${pt.iconRingEnabled ? "" : "display:none;"}">
        <div class="field-label" style="margin-top:2px;">囲み線の明暗度（黒〜白）</div>
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
          <input type="range" id="iconRingBrightnessSlider" min="0" max="100" step="1" value="${typeof pt.iconRingBrightness === "number" ? pt.iconRingBrightness : 55}" style="flex:1;" />
          <span id="iconRingBrightnessValue" class="path-preview" style="margin:0;width:44px;text-align:right;">${typeof pt.iconRingBrightness === "number" ? pt.iconRingBrightness : 55}%</span>
        </div>
      </div>
      <div class="field-label">アイコンボタン裏の枠の透明度</div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
        <input type="range" id="panelOpacitySlider" min="0" max="100" step="1" value="${Math.round(currentPanelOpacity() * 100)}" style="flex:1;" />
        <span id="panelOpacityValue" class="path-preview" style="margin:0;width:44px;text-align:right;">${Math.round(currentPanelOpacity() * 100)}%</span>
      </div>
      <div class="toggle-row" style="margin-bottom:0;"><span>ツールチップ（名前・ショートカット）を表示</span><input type="checkbox" id="showTooltipChk" ${pt.showTooltip !== false ? "checked" : ""} /></div>
    </div>
    <div class="settings-section boxed"><h3>テーマ${settings.pageCount > 1 ? `（画面${WINDOW_PAGE_INDEX + 1}のみ）` : ""}</h3><div class="theme-row" id="themeRow"></div><div id="themeExtra"></div></div>
    <div class="settings-section boxed"><h3>アクセントカラー${scope}</h3><div class="color-row" id="accentRow"></div></div>
    <div class="settings-section boxed">
      <h3>バックアップ</h3>
      <div class="field-label">全体（すべてのLaunch-K画面）</div>
      <div style="display:flex;gap:8px;margin-bottom:12px;">
        <button class="btn default" id="exportBtn">エクスポート</button>
        <button class="btn default" id="importBtn">インポート</button>
      </div>
      <div class="field-label">${settings.pageCount > 1 ? `画面${WINDOW_PAGE_INDEX + 1}` : "この画面"}だけ</div>
      <div style="display:flex;gap:8px;">
        <button class="btn default" id="exportPageBtn">エクスポート</button>
        <button class="btn default" id="importPageBtn">インポート</button>
      </div>
    </div>
    <div class="settings-section boxed">
      <h3>起動と表示</h3>
      <div class="toggle-row"><span>タイトル（Launch-K）を表示${scope}</span><input type="checkbox" id="showTitleChk" ${pt.showTitle === true ? "checked" : ""} /></div>
      <div class="toggle-row" style="margin-bottom:4px;"><span>Windows起動時に自動起動</span><input type="checkbox" id="loginChk" ${settings.launchAtLogin ? "checked" : ""} /></div>
      <div class="path-preview" style="margin:0;line-height:1.7;">ONにすると、PCの起動時にミュートが残っていれば自動で解除します。</div>
    </div>
    <div id="linksSection"></div>
    <div class="settings-section boxed">
      <h3 style="color:#FF6B5E;">危険な操作</h3>
      <button class="btn danger" id="resetAllBtn" style="width:100%;">すべて初期化する</button>
      <div class="path-preview" style="margin-top:8px;margin-bottom:0;">追加したすべてのボタン・操作・ショートカットキー・見た目の設定を、すべて設定前の初期状態に戻します。元に戻せません。</div>
    </div>
  `;

  const themeRow = document.getElementById("themeRow");
  Object.keys(THEME_LABELS).forEach((key) => {
    const preset = THEME_PRESETS[key];
    const sw = document.createElement("div");
    sw.className = "theme-swatch" + (pt.themeMode === key ? " active" : "");
    sw.style.background = preset.bg1;
    sw.title = THEME_LABELS[key];
    sw.addEventListener("click", async () => { bgPickerOpen = false; currentPageTheme().themeMode = key; await persistSettings(); renderSettingsPanel(); });
    themeRow.appendChild(sw);
  });
  const customBtn = document.createElement("div");
  customBtn.className = "theme-swatch" + (pt.themeMode === "custom" ? " active" : "");
  customBtn.title = "カスタム";
  customBtn.style.background = pt.themeMode === "custom" && pt.customColor
    ? pt.customColor
    : "conic-gradient(red, orange, yellow, green, blue, violet, red)";
  customBtn.addEventListener("click", async () => { bgPickerOpen = false; currentPageTheme().themeMode = "custom"; await persistSettings(); renderSettingsPanel(); });
  const imageBtn = document.createElement("div");
  imageBtn.className = "opt-btn" + (pt.themeMode === "image" ? " active" : "");
  imageBtn.textContent = "画像背景";
  imageBtn.addEventListener("click", async () => {
    // すでに背景画像があればそのまま画像背景に切り替える。まだなければ、下に
    // 「ファイルから選ぶ／画面を撮る」を出す（画像が決まるまでテーマは変えない）。
    if (pt.bgImagePath) { currentPageTheme().themeMode = "image"; await persistSettings(); }
    else bgPickerOpen = true;
    renderSettingsPanel();
  });
  const extraRow = document.createElement("div");
  extraRow.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:6px;";
  extraRow.appendChild(customBtn);
  extraRow.appendChild(imageBtn);
  themeRow.after(extraRow);

  const themeExtra = document.getElementById("themeExtra");
  if (pt.themeMode === "custom") {
    themeExtra.innerHTML = `<div style="margin-top:6px;"><input type="color" id="customColorInput" value="${safeColor(pt.customColor)}" style="width:60px;height:32px;border:none;background:none;cursor:pointer;" /></div>`;
    document.getElementById("customColorInput").addEventListener("mousedown", () => window.api.suspendAlwaysOnTop());
    document.getElementById("customColorInput").addEventListener("input", (e) => {
      // ドラッグ中に毎回保存すると、その都度メインプロセスへ設定が送られてロック
      // （常に最前面）が再適用され、まだ開いているポップアップが裏に隠れてしまうため、
      // ドラッグ中は画面だけその場でプレビュー更新し、保存は確定時（change）にまとめて行う。
      currentPageTheme().customColor = e.target.value;
      applyTheme();
    });
    document.getElementById("customColorInput").addEventListener("change", async (e) => {
      currentPageTheme().customColor = e.target.value;
      await persistSettings();
    });
  } else if (pt.themeMode === "image" || bgPickerOpen) {
    const hasBg = !!pt.bgImagePath;
    const brightnessPct = Math.round(((typeof pt.bgImageBrightness === "number" ? pt.bgImageBrightness : 1)) * 100);
    themeExtra.innerHTML = `
      ${hasBg ? `<div class="path-preview" style="margin-top:10px;">背景：${escapeHtml(pt.bgImagePath)}</div>` : ""}
      <div style="display:flex;gap:8px;margin-top:${hasBg ? 0 : 10}px;">
        <div class="file-pick-btn" id="bgPickFileBtn" style="flex:1;justify-content:center;margin-bottom:6px;">📁 ${hasBg ? "別のファイルを選ぶ" : "ファイルから選ぶ"}</div>
        <div class="file-pick-btn" id="bgCaptureBtn" style="flex:1;justify-content:center;margin-bottom:6px;">📸 ${hasBg ? "画面を撮り直す" : "画面を撮る"}</div>
      </div>
      ${hasBg ? `<div class="field-label" style="margin-top:8px;">表示方法</div><div class="type-row" id="bgFitRow"></div>` : ""}
      ${hasBg ? `
      <div class="field-label" style="margin-top:10px;">背景画像の明るさ（標準100%）</div>
      <div style="display:flex;align-items:center;gap:10px;">
        <input type="range" id="bgBrightnessSlider" min="30" max="170" step="1" value="${brightnessPct}" style="flex:1;" />
        <span id="bgBrightnessValue" class="path-preview" style="margin:0;width:44px;text-align:right;">${brightnessPct}%</span>
      </div>
      <div class="field-label" style="margin-top:10px;">アイコンボタン裏の枠の色（背景が画像時のみ）</div>
      <div style="display:flex;align-items:center;gap:8px;">
        <input type="color" id="panelColorOverrideInput" value="${pt.panelColorOverride || "#262B35"}" style="width:44px;height:32px;border:none;background:none;cursor:pointer;" />
        <button class="btn default" id="panelColorOverrideResetBtn">既定に戻す</button>
      </div>
      <div class="path-preview" style="margin-top:0;">透明度は上の「見た目」欄の「アイコンボタン裏の枠の透明度」と共通です。</div>
      ` : ""}
    `;
    const applyBg = async (path) => {
      currentPageTheme().bgImagePath = path; currentPageTheme().themeMode = "image"; bgPickerOpen = false;
      await persistSettings(); renderSettingsPanel();
    };
    document.getElementById("bgPickFileBtn").addEventListener("click", async () => {
      const picked = await window.api.pickFile([{ name: "画像", extensions: ["png", "jpg", "jpeg", "webp"] }]);
      if (picked) await applyBg(picked);
    });
    document.getElementById("bgCaptureBtn").addEventListener("click", async () => {
      const res = await window.api.captureScreen("background");
      if (!res) return; // 範囲選択をキャンセル
      if (res.error) return showToast(res.error);
      await applyBg(res.path);
    });
    if (hasBg) {
      const bgFitRow = document.getElementById("bgFitRow");
      [{ key: "cover", label: "画面に合わせる" }, { key: "contain", label: "全体を表示" }, { key: "repeat", label: "タイル状に繰り返す" }].forEach((opt) => {
        const b = document.createElement("div");
        b.className = "opt-btn" + (pt.bgImageFit === opt.key ? " active" : "");
        b.textContent = opt.label;
        b.addEventListener("click", async () => { currentPageTheme().bgImageFit = opt.key; await persistSettings(); renderSettingsPanel(); });
        bgFitRow.appendChild(b);
      });
      const bgBrightnessSlider = document.getElementById("bgBrightnessSlider");
      bgBrightnessSlider.addEventListener("mousedown", () => window.api.suspendAlwaysOnTop());
      bgBrightnessSlider.addEventListener("input", (e) => {
        const v = Number(e.target.value);
        document.getElementById("bgBrightnessValue").textContent = v + "%";
        currentPageTheme().bgImageBrightness = v / 100;
        applyTheme();
      });
      bgBrightnessSlider.addEventListener("change", async (e) => {
        currentPageTheme().bgImageBrightness = Number(e.target.value) / 100;
        await persistSettings();
      });
      document.getElementById("panelColorOverrideInput").addEventListener("mousedown", () => window.api.suspendAlwaysOnTop());
      document.getElementById("panelColorOverrideInput").addEventListener("input", (e) => {
        currentPageTheme().panelColorOverride = e.target.value;
        applyTheme();
      });
      document.getElementById("panelColorOverrideInput").addEventListener("change", async (e) => {
        currentPageTheme().panelColorOverride = e.target.value;
        await persistSettings();
      });
      document.getElementById("panelColorOverrideResetBtn").addEventListener("click", async () => {
        currentPageTheme().panelColorOverride = "";
        await persistSettings();
        renderSettingsPanel();
      });
    }
  }

  const iconSizeRow = document.getElementById("iconSizeRow");
  const currentIconSize = ICON_SIZE_KEYS.includes(pt.iconSize) ? pt.iconSize : "large";
  [{ key: "large", label: "大" }, { key: "medium", label: "中" }, { key: "small", label: "小" }].forEach((opt) => {
    const b = document.createElement("div");
    b.className = "opt-btn" + (currentIconSize === opt.key ? " active" : "");
    b.textContent = opt.label;
    b.addEventListener("click", async () => {
      if (pt.iconSize === opt.key) return;
      currentPageTheme().iconSize = opt.key;
      await persistSettings();
      renderGrid();
      renderSettingsPanel();
    });
    iconSizeRow.appendChild(b);
  });

  const accentRow = document.getElementById("accentRow");
  buildColorRow(accentRow, pt.accent, (c, committed) => {
    currentPageTheme().accent = c;
    if (committed) {
      persistSettings().then(() => renderSettingsPanel());
    } else {
      // ドラッグ中に毎回保存すると、その都度ロック（常に最前面）が再適用され、
      // まだ開いているネイティブの色選択ポップアップが裏に隠れてしまうため、
      // ドラッグ中は画面だけその場でプレビュー更新し、保存は確定時（change）にまとめて行う。
      applyTheme();
    }
  });

  const rowsRow = document.getElementById("rowsRow");
  buildDimensionSpinner(rowsRow, "gridRows", 1, 8);

  const columnsRow = document.getElementById("columnsRow");
  buildDimensionSpinner(columnsRow, "gridColumns", 1, 8);

  // ---- プリセット ----
  const presetRow = document.getElementById("presetRow");
  const presetHint = document.getElementById("presetHint");
  const isFixedLayout = pt.gridColumns !== "auto" && pt.gridRows !== "auto";
  presetHint.textContent = isFixedLayout
    ? ""
    : "※ 行数・列数を「自動」以外に固定すると、プリセットとして保存できます。";

  RECOMMENDED_PRESETS.filter((preset) => !(settings.dismissedPresetNames || []).includes(preset.name)).forEach((preset) => {
    const b = document.createElement("div");
    b.className = "opt-btn";
    b.style.position = "relative";
    b.style.paddingRight = "22px";
    b.textContent = `⭐ ${preset.name}（${preset.rows}×${preset.columns}）`;
    b.addEventListener("click", () => openConfirmPreset(preset));
    const del = document.createElement("span");
    del.textContent = "×";
    del.style.cssText = "position:absolute;right:6px;top:50%;transform:translateY(-50%);color:#FF6B5E;cursor:pointer;";
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.dismissedPresetNames = [...(settings.dismissedPresetNames || []), preset.name];
      await persistSettings();
      renderSettingsPanel();
    });
    b.appendChild(del);
    presetRow.appendChild(b);
  });

  (settings.presets || []).forEach((preset, idx) => {
    const b = document.createElement("div");
    b.className = "opt-btn";
    b.style.position = "relative";
    b.style.paddingRight = "22px";
    b.textContent = `${preset.name}（${preset.rows}×${preset.columns}）`;
    b.addEventListener("click", () => openConfirmPreset(preset));
    const del = document.createElement("span");
    del.textContent = "×";
    del.style.cssText = "position:absolute;right:6px;top:50%;transform:translateY(-50%);color:#FF6B5E;cursor:pointer;";
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      settings.presets = settings.presets.filter((_, i) => i !== idx);
      await persistSettings();
      renderSettingsPanel();
    });
    b.appendChild(del);
    presetRow.appendChild(b);
  });

  document.getElementById("savePresetBtn").addEventListener("click", async () => {
    if (!isFixedLayout) { showToast("先に行数・列数を固定してください"); return; }
    const nameInput = document.getElementById("presetNameInput");
    const layoutNow = currentPageTheme();
    const name = nameInput.value.trim() || `${layoutNow.gridRows}×${layoutNow.gridColumns}`;
    settings.presets = [...(settings.presets || []), { name, rows: layoutNow.gridRows, columns: layoutNow.gridColumns }];
    await persistSettings();
    renderSettingsPanel();
  });

  // タイトル表示は画面ごとの設定（この窓の画面だけに反映）
  document.getElementById("showTitleChk").addEventListener("change", async (e) => { currentPageTheme().showTitle = e.target.checked; await persistSettings(); renderGrid(); });
  document.getElementById("shortcutsLink").addEventListener("click", () => window.api.openShortcuts());
  document.getElementById("micRecordsLink").addEventListener("click", () => window.api.openMicRecords());
  // 通知のON/OFF（起動時・つながったとき）。OFFにするときだけ、毎回確認する。OFFでも、ミュートの解除そのものは行われる。
  [["micNotifyStartChk", "micNotifyOnStart"], ["micNotifyConnectChk", "micNotifyOnConnect"]].forEach(([id, key]) => {
    const chk = document.getElementById(id);
    chk.addEventListener("change", async (e) => {
      if (e.target.checked) { settings[key] = true; await persistSettings(); return; }
      e.target.checked = true; // 確認の結果が出るまでは、ONのまま
      const off = await confirmMicNotifyOff();
      if (!off) return;
      e.target.checked = false;
      settings[key] = false;
      await persistSettings();
    });
  });
  document.getElementById("gapZeroChk").addEventListener("change", async (e) => {
    currentPageTheme().gapZero = e.target.checked;
    currentPage = 0;
    await persistSettings();
    renderGrid();
    renderSettingsPanel();
  });
  document.getElementById("showTooltipChk").addEventListener("change", async (e) => {
    currentPageTheme().showTooltip = e.target.checked;
    window.api.hideTooltip();
    await persistSettings();
  });
  document.getElementById("loginChk").addEventListener("change", async (e) => { settings.launchAtLogin = e.target.checked; await persistSettings(); });
  document.getElementById("showShadowsChk").addEventListener("change", async (e) => { currentPageTheme().showShadows = e.target.checked; await persistSettings(); });
  document.getElementById("iconRingChk").addEventListener("change", async (e) => {
    currentPageTheme().iconRingEnabled = e.target.checked;
    await persistSettings();
    renderSettingsPanel();
  });
  const iconRingBrightnessSlider = document.getElementById("iconRingBrightnessSlider");
  if (iconRingBrightnessSlider) {
    iconRingBrightnessSlider.addEventListener("mousedown", () => window.api.suspendAlwaysOnTop());
    iconRingBrightnessSlider.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      document.getElementById("iconRingBrightnessValue").textContent = v + "%";
      currentPageTheme().iconRingBrightness = v;
      applyTheme();
    });
    iconRingBrightnessSlider.addEventListener("change", async (e) => {
      currentPageTheme().iconRingBrightness = Number(e.target.value);
      await persistSettings();
    });
  }
  document.getElementById("panelOpacitySlider").addEventListener("mousedown", () => window.api.suspendAlwaysOnTop());
  document.getElementById("panelOpacitySlider").addEventListener("input", (e) => {
    // ドラッグ中に毎回保存すると常に最前面設定が再適用されてしまうため、ドラッグ中は
    // プレビューのみ更新し、確定時（change）にまとめて保存する。
    const v = Number(e.target.value);
    document.getElementById("panelOpacityValue").textContent = v + "%";
    currentPageTheme().panelOpacity = v / 100;
    applyTheme();
  });
  document.getElementById("panelOpacitySlider").addEventListener("change", async (e) => {
    currentPageTheme().panelOpacity = Number(e.target.value) / 100;
    await persistSettings();
  });

  const settingsPageTabsEl = document.getElementById("settingsPageTabs");
  if (settings.pageCount > 1) {
    for (let i = 0; i < settings.pageCount; i++) {
      const b = document.createElement("button");
      b.className = "page-tab" + (WINDOW_PAGE_INDEX === i ? " active" : "");
      b.title = WINDOW_PAGE_INDEX === i ? "このウィンドウが表示中の画面です" : "別画面で開く（既に開いていれば前面に表示）";
      b.textContent = String(i + 1);
      b.addEventListener("click", () => {
        if (WINDOW_PAGE_INDEX === i) return; // 自分自身のページ：何もしない
        // ページの切替は「今のウィンドウの中身を差し替える」のではなく、
        // 対象ページを別画面（別ウィンドウ）として開く（既に開いていれば前面に出すだけ）。
        window.api.openPage(i);
      });
      settingsPageTabsEl.appendChild(b);
    }
  }

  document.getElementById("addPageBtn").addEventListener("click", async () => {
    if (settings.pageCount >= MAX_PAGE_COUNT) {
      showToast("これ以上画面を追加できません");
      return;
    }
    openNewPageModal();
  });
  document.getElementById("removePageBtn").addEventListener("click", () => {
    if (settings.pageCount <= 1) return;
    openRemovePageModal();
  });

  document.getElementById("exportBtn").addEventListener("click", async () => {
    const err = await window.api.exportBackup({ tiles, settings });
    if (err) showToast(err === "キャンセルされました" ? err : "書き出しに失敗しました：" + err);
    else showToast("バックアップを保存しました");
  });
  document.getElementById("importBtn").addEventListener("click", async () => {
    const result = await window.api.importBackup();
    if (result.error) { if (result.error !== "キャンセルされました") showToast(result.error); return; }
    // 画面単体のバックアップを選んだ場合は、全体を上書きせず、いま開いている画面への読み込みとして確認する
    if (result.data && result.data.kind === "page") { openConfirmImportPage(result.data, result.report); return; }
    openConfirmImport(result.data || {}, result.report);
  });
  document.getElementById("exportPageBtn").addEventListener("click", async () => {
    const pageTiles = tiles.filter((t) => (t.pageIndex || 0) === WINDOW_PAGE_INDEX).map((t) => ({ ...t, pageIndex: 0 }));
    const err = await window.api.exportBackup(
      { kind: "page", tiles: pageTiles, pageSettings: copyPageSettings(currentPageTheme()) },
      `mission-deck-screen${WINDOW_PAGE_INDEX + 1}.json`
    );
    if (err) showToast(err === "キャンセルされました" ? err : "書き出しに失敗しました：" + err);
    else showToast(`画面${WINDOW_PAGE_INDEX + 1}のバックアップを保存しました`);
  });
  document.getElementById("importPageBtn").addEventListener("click", async () => {
    const result = await window.api.importBackup();
    if (result.error) { if (result.error !== "キャンセルされました") showToast(result.error); return; }
    if (!result.data || result.data.kind !== "page") {
      showToast("これは全体のバックアップです。「全体」のインポートから読み込んでください");
      return;
    }
    openConfirmImportPage(result.data, result.report);
  });


  const linksSection = document.getElementById("linksSection");
  linksSection.innerHTML = `<div class="link-row" id="guideLink">📖 使い方</div><div class="link-row" id="homepageLink">🏠 かせき-Homepage</div><div class="link-row" id="updateLink">🔄 更新を確認</div><div class="link-row" id="updateLogLink">📝 更新ログを開く</div><div class="link-row" id="tosLink">📄 利用規約</div>`;
  document.getElementById("guideLink").addEventListener("click", () => window.api.openGuide());
  document.getElementById("homepageLink").addEventListener("click", () => window.api.openExternal("https://kaseki-homepage.kaseki.workers.dev/"));
  document.getElementById("tosLink").addEventListener("click", renderTosPanel);
  // 更新の経過を書き残したログ（update.log）の場所を開く。更新がうまくいかないときの原因調べ用。
  document.getElementById("updateLogLink").addEventListener("click", async () => {
    let err = null;
    try { err = await window.api.showUpdateLog(); } catch (e) { err = "error"; }
    if (err) showToast("更新ログを開けませんでした");
  });

  const updateLink = document.getElementById("updateLink");
  const updateLinkLabel = "🔄 更新を確認";
  window.api.getAppVersion().then((v) => { updateLink.textContent = `${updateLinkLabel}（現在 v${v}）`; }).catch(() => {});
  updateLink.addEventListener("click", async () => {
    if (updateLink.dataset.busy) return;
    updateLink.dataset.busy = "1";
    const shownLabel = updateLink.textContent;
    updateLink.textContent = "🔄 確認中…";
    let res;
    try { res = await window.api.checkForUpdates(); } catch (e) { res = { status: "error" }; }
    updateLink.textContent = shownLabel;
    delete updateLink.dataset.busy;
    const messages = {
      latest: `最新のバージョンです（v${res && res.version}）`,
      available: `新しいバージョン v${res && res.version} をダウンロードしています。完了したらお知らせします`,
      downloading: "新しいバージョンをダウンロード中です",
      downloaded: "更新の準備ができています",
      checking: "確認中です",
      dev: "更新の確認はインストール版でのみ使えます",
      unavailable: "更新の確認はいまは使えません",
      error: "更新を確認できませんでした。ネットワーク接続をご確認ください",
    };
    showToast(messages[res && res.status] || messages.error);
  });

  document.getElementById("resetAllBtn").addEventListener("click", openConfirmReset);
  document.getElementById("launch0OpenBtn").addEventListener("click", () => { closeSettingsPanel(); openLaunch0Confirm(); });
  document.getElementById("setupGuideBtn").addEventListener("click", () => window.api.openSetupGuide());
}

// ---------- 画面追加：新しい画面の設定の作り方を選ぶ ----------
// 「初期設定」か「既存のいずれかの画面と同じ設定」を選べる。コピーするのは画面ごとの設定
// （レイアウト・表示・影・枠の透明度・アイコンの大きさ・テーマ・アクセントカラー）で、ボタン自体はコピーしない。
function openNewPageModal() {
  let source = String(WINDOW_PAGE_INDEX); // 初期選択は「今開いている画面と同じ」
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:12px;">画面${settings.pageCount + 1}を追加します。設定をどうしますか？</p>
    <div class="type-row" id="newPageSourceRow" style="margin-bottom:8px;"></div>
    <div class="path-preview" style="margin-top:0;margin-bottom:16px;">登録したボタン以外は、すべて同じ設定になります<br>（ボタン自体はコピーされません）。</div>
    <div class="modal-actions"><button class="btn default" id="cancelNewPage">キャンセル</button><button class="btn primary" id="confirmNewPage">追加する</button></div>
  `;
  const row = document.getElementById("newPageSourceRow");
  const renderOptions = () => {
    row.innerHTML = "";
    const options = [{ key: "default", label: "初期設定" }];
    for (let i = 0; i < settings.pageCount; i++) options.push({ key: String(i), label: `画面${i + 1}と同じ` });
    options.forEach((opt) => {
      const b = document.createElement("div");
      b.className = "opt-btn" + (source === opt.key ? " active" : "");
      b.textContent = opt.label;
      b.addEventListener("click", () => { source = opt.key; renderOptions(); });
      row.appendChild(b);
    });
  };
  renderOptions();
  document.getElementById("cancelNewPage").addEventListener("click", closeModal);
  document.getElementById("confirmNewPage").addEventListener("click", async () => {
    if (settings.pageCount >= MAX_PAGE_COUNT) { closeModal(); showToast("これ以上画面を追加できません"); return; }
    ensurePageThemes();
    const newIndex = settings.pageCount;
    // 以前に減らした画面の古い設定が残っていても引き継がないよう、追加のたびに作り直す
    settings.pageThemes[newIndex] = source === "default"
      ? pageSettingDefaults()
      : copyPageSettings(settings.pageThemes[Math.max(0, Math.min(settings.pageCount - 1, Number(source) || 0))]);
    settings.pageCount += 1;
    await persistSettings();
    closeModal();
    renderSettingsPanel();
    renderGrid();
    showToast(`画面${settings.pageCount}を追加しました`);
  });
  overlayEl.classList.add("show");
}

// ---------- 画面の削除（どの画面でも選んで削除できる。確認つき） ----------
// 削除した画面より後ろの画面は番号が繰り上がる（例：1〜3の2を削除 → 旧3が新2）。
// 実際の削除・繰り上げ処理はmain.jsの pages:remove で一括して行う。
function openRemovePageModal() {
  let target = WINDOW_PAGE_INDEX; // 初期選択は今開いている画面
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:12px;">削除する画面を選んでください。</p>
    <div class="type-row" id="removePageRow" style="margin-bottom:8px;"></div>
    <div class="path-preview" id="removePageNote" style="margin-top:0;margin-bottom:16px;"></div>
    <div class="modal-actions"><button class="btn default" id="cancelRemovePage">キャンセル</button><button class="btn danger" id="confirmRemovePage">削除する</button></div>
  `;
  const row = document.getElementById("removePageRow");
  const note = document.getElementById("removePageNote");
  const render = () => {
    row.innerHTML = "";
    for (let i = 0; i < settings.pageCount; i++) {
      const b = document.createElement("div");
      b.className = "opt-btn" + (target === i ? " active" : "");
      b.textContent = `画面${i + 1}` + (i === WINDOW_PAGE_INDEX ? "（いま）" : "");
      b.addEventListener("click", () => { target = i; render(); });
      row.appendChild(b);
    }
    const count = tiles.filter((t) => (t.pageIndex || 0) === target).length;
    note.textContent = `画面${target + 1}と、その画面の設定・登録済みのボタン（${count}個）を削除します。元に戻せません。`;
  };
  render();
  document.getElementById("cancelRemovePage").addEventListener("click", closeModal);
  // 1回目の「削除する」では消さず、「本当に消しますか？」の2回目の確認を出す
  document.getElementById("confirmRemovePage").addEventListener("click", () => openRemovePageFinalConfirm(target));
  overlayEl.classList.add("show");
}

// 画面の削除：2回目の確認（ここで「削除する」を押したときだけ、実際に削除する）
function openRemovePageFinalConfirm(target) {
  const count = tiles.filter((t) => (t.pageIndex || 0) === target).length;
  const here = target === WINDOW_PAGE_INDEX ? "（いま開いているこの画面です）" : "";
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:18px;line-height:1.7;">本当に画面${target + 1}${here}を削除しますか？<br>画面${target + 1}の設定と、登録済みのボタン（${count}個）がすべて消え、元に戻せません。</p>
    <div class="modal-actions"><button class="btn default" id="cancelRemovePage2">キャンセル</button><button class="btn danger" id="confirmRemovePage2">削除する</button></div>
  `;
  document.getElementById("cancelRemovePage2").addEventListener("click", closeModal);
  document.getElementById("confirmRemovePage2").addEventListener("click", async () => {
    const rmBtn = document.getElementById("confirmRemovePage2");
    rmBtn.disabled = true; // 確認の待ち中に、二重に押されないようにする
    // その画面にマイクのボタンがあるときは、ミュートのまま取り残されないか確認する
    const micOk = await prepareMicBeforeChange(
      tiles.filter((t) => (t.pageIndex || 0) === target),
      tiles.filter((t) => (t.pageIndex || 0) !== target),
      "remove"
    );
    if (!micOk) { rmBtn.disabled = false; return; }
    const res = await window.api.removePage(target);
    closeModal();
    if (res && res.error) { showToast(res.error); return; }
    const reserveMsg = await reserveMicAfterChange(micOk); // 削除が行われたあとで、つながっていないマイクを予約に入れる
    showToast(`画面${target + 1}を削除しました` + (reserveMsg ? "　" + reserveMsg : ""));
  });
  overlayEl.classList.add("show");
}

// ---------- 初期化（リセット）確認 ----------
function openConfirmReset() {
  modalBodyEl.innerHTML = `
    <p style="font-size:14px;color:var(--text);margin-bottom:18px;">本当にすべて初期化しますか？<br>追加したボタン・ショートカットキー・見た目の設定がすべて消え、元に戻せません。<br>ボタンにひもづくマイクのミュートも解除します。</p>
    <div class="modal-actions"><button class="btn default" id="cancelReset">キャンセル</button><button class="btn danger" id="confirmReset">初期化する</button></div>
  `;
  document.getElementById("cancelReset").addEventListener("click", closeModal);
  document.getElementById("confirmReset").addEventListener("click", async () => {
    const resetResult = await window.api.resetAll();
    tiles = [];
    settings = { ...DEFAULT_SETTINGS, launchAtLogin: true }; // 初期化したときは、自動起動もONに戻る（本体側と同じ）
    currentPage = 0;
    activePage = WINDOW_PAGE_INDEX; // 初期化でページが1つに戻るため、メイン以外はclampActivePage()で自動的に閉じる
    lastClampNotice = null;
    applyTheme();
    updateLockButton();
    closeModal();
    closeSettingsPanel();
    renderGrid();
    let resetMsg = "初期化しました";
    if (resetResult && resetResult.micFailed) resetMsg += "。マイクのミュートを解除できなかったため、タスクトレイのLaunch-Kから「すべてのマイクのミュートを解除」を押してください";
    if (resetResult && Array.isArray(resetResult.reserved) && resetResult.reserved.length) {
      resetMsg += resetResult.reserved.length === 1
        ? `。接続されていないマイク（${resetResult.reserved[0] || "名前なし"}）を、ミュート解除の予約に入れました`
        : `。接続されていないマイク${resetResult.reserved.length}台を、ミュート解除の予約に入れました`;
    }
    showToast(resetMsg);
  });
  overlayEl.classList.add("show");
}

function renderTosPanel() {
  settingsBodyEl.innerHTML = `
    <div class="back-btn" id="backToSettings">← 戻る</div>
    <h2 style="font-size:17px;font-weight:700;margin-bottom:14px;">利用規約</h2>
    <div class="tos-scroll">
      <h4>1. サービスの内容</h4>
      このアプリは、ユーザーが自由にリンク・サウンド・ファイル・音量操作・電源操作・クリップボードコピーのショートカットを登録し、ワンクリックまたはショートカットキーで実行できる個人用ランチャーツールです。また、スマートフォンのブラウザからパソコンのボタンを押せる「Launch-0」（スマホ操作）の機能を備えています。
      <h4>2. リンク先コンテンツについて</h4>
      登録したリンク先ウェブサイトの内容、安全性、合法性、可用性について、運営者は一切の保証をせず、責任を負いません。リンク先で生じたいかなる損害についても自己責任でご対応ください。
      <h4>3. ファイル・電源操作について</h4>
      ファイルを開く機能、および音量・スリープ・シャットダウンなどの操作は、ユーザー自身が設定した内容に基づいて実行されます。誤操作による作業内容の損失等について運営者は責任を負いません。また、サウンドで再生する音声ファイルの内容・音量・利用（著作権を含みます）は、ユーザー自身の責任で管理してください。
      <h4>4. データの保存について</h4>
      登録した設定はお使いのパソコン内に保存されます。パソコンの初期化や設定変更等によりデータが消失する可能性があるため、重要な設定はバックアップ機能で別途保管してください。
      <h4>5. 自己責任でのご利用</h4>
      本アプリには、ウィンドウの配置・移動、キー操作の送信、音量・マイクのミュート切替、画面のキャプチャ、複数の動作の自動連続実行など、お使いのパソコンを操作する機能が含まれます。本アプリの利用（設定の誤りや操作ミス、他のソフトウェアとの組み合わせ、パソコンの環境による動作の違いを含みます）により生じた、データの損失、機器の不具合、第三者への損害、情報の漏えい、その他一切の損害・不利益は、すべてユーザー自身の責任とします。ユーザーは、ご自身の判断と責任において本アプリを利用するものとします。ただし、法令により運営者が責任を負う場合は除きます。
      また、画面キャプチャで取得した画像には、個人情報や機密情報が写り込むことがあります。取得・保存・共有は、ご自身の責任で行ってください。
      <h4>6. スマホ操作（Launch-0）について</h4>
      Launch-0は、スマートフォンのブラウザからパソコンのボタンを押せるようにする機能です。接続には、パソコンに表示されるQRコードと6文字のパスワード（英小文字4文字と数字2文字）、およびパソコン側での許可（Enterキーでも行えます）が必要で、同時に接続できるのは1台までです。スマホから実行できるのは、あらかじめ登録したボタンの操作に限られ、画面の切り替え・タイマー・QRコード・電源操作などは実行できません。パソコン側からいつでも一時停止・切断でき、通信の途切れ、無操作、最長接続時間、スリープや画面ロックなどの場合には自動的に切断されます。QRコードとパスワードの取り扱い、接続を許可するかどうかの判断、スマホやパソコンの管理は、ご自身の責任で行ってください。心当たりのない接続要求は許可しないでください。
      <h4>7. 通信方法とTailscaleについて</h4>
      Launch-0の接続方法はTailscaleだけです。Tailscaleは第三者が提供する別のサービスで、その利用にはTailscale自身の利用規約・プライバシーポリシーが適用されます。本アプリはTailscaleの提供元とは関係がなく、Tailscaleの動作・安全性・可用性を保証しません。本アプリは、接続してきた端末がこのパソコンと同じアカウントのものかを確認するため、Tailscaleの状態（端末名・アカウント名・接続経路など）を読み取りますが、Tailscaleのパスワードは扱いません。アカウント名は、画面に表示するかどうかを切り替えられます。Windowsファイアウォールの許可を追加する場合は、管理者の確認が表示され、Tailscaleの番号帯からの通信だけを許可する規則が1つ追加されます。
      <h4>8. アップデートについて</h4>
      本アプリは、新しいバージョンがあると自動で確認・ダウンロードし、終了時にインストールすることがあります。更新により、機能や動作が変わる場合があります。
      <h4>9. 免責事項</h4>
      本アプリは現状有姿で提供され、内容の正確性・完全性・特定目的への適合性についていかなる保証も行いません。本アプリの利用により生じたいかなる損害についても、運営者は責任を負いません。これには、スマホ操作（Launch-0）や外部サービス（Tailscaleなど）の利用・障害に起因する損害を含みます。
      <div class="tos-copy">最終更新：2026年11月6日<br>© kaseki</div>
    </div>
  `;
  document.getElementById("backToSettings").addEventListener("click", renderSettingsPanel);
}

init();

// ---------- 外部からのドラッグ&ドロップで即タイル化 ----------
// ブラウザのURLやエクスプローラーのファイルをウィンドウにドロップすると、
// 内容を汲み取った状態で追加モーダルを開く（内部の並べ替えドラッグとは
// dragSourceId の有無で区別する）
document.addEventListener("dragover", (e) => {
  if (dragSourceId) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});

document.addEventListener("drop", async (e) => {
  if (dragSourceId) return;
  e.preventDefault();
  const dt = e.dataTransfer;
  if (!dt) return;

  if (dt.files && dt.files.length > 0) {
    const file = dt.files[0];
    const filePath = window.api.getPathForFile(file);
    if (!filePath) { showToast("ファイルのパスを取得できませんでした"); return; }
    const guessedName = file.name.replace(/\.[^./\\]+$/, "").slice(0, 20) || "無題";
    // 音声ファイルは「サウンド」ボタンにする（「ファイル」ボタンには登録しない）。サウンドで再生できない形式の音声は登録しない。
    if (isAudioOnlyFile(filePath) && !isSoundFile(filePath)) { showToast("この形式の音声は登録できません（対応：" + SOUND_EXTS.join("・") + "）"); return; }
    openAddModal();
    modalData.tile.type = isSoundFile(filePath) ? "sound" : "file";
    modalData.tile.filePath = filePath;
    modalData.tile.name = guessedName;
    renderModal();
    return;
  }

  const uri = (dt.getData("text/uri-list") || dt.getData("text/plain") || "").trim();
  if (uri && /^https?:\/\//i.test(uri)) {
    openAddModal();
    modalData.tile.type = "link";
    modalData.tile.url = uri;
    try { modalData.tile.name = new URL(uri).hostname.replace(/^www\./, "").slice(0, 20); } catch (e) {}
    renderModal();
    return;
  }
});
