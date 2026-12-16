// Electron のダミー：何を呼んでも落ちない。ipcMain.handle の登録だけ記録する。
const handlers = new Map(); const listeners = new Map();
function deep(name) {
  const f = function () { return deep(name + "()"); };
  return new Proxy(f, {
    get(t, p) {
      if (p === "then") return undefined;
      if (p === Symbol.toPrimitive) return () => name;
      if (p === "isDestroyed") return () => false;
      if (p === "isVisible") return () => false;
      if (p === "isPackaged") return false;
      return deep(name + "." + String(p));
    },
    apply() { return deep(name + "()"); },
    construct() { return deep("new " + name); },
  });
}
let readyCb = [];
const app = new Proxy({}, {
  get(t, p) {
    if (p === "getPath") return () => process.env.SMOKE_UD;
    if (p === "isPackaged") return false;
    if (p === "isQuitting") return t.isQuitting || false;
    if (p === "requestSingleInstanceLock") return () => true;
    if (p === "whenReady") return () => ({ then: (cb) => { readyCb.push(cb); return { catch() {} }; } });
    if (p === "isReady") return () => true;
    if (p === "getVersion") return () => "1.2.9";
    if (p === "on" || p === "once") return () => {};
    if (p === "setLoginItemSettings") return (o) => { global.__loginItem = o; };
    if (p === "quit") return () => { global.__quit = true; };
    if (p === "commandLine") return deep("commandLine");
    return deep("app." + String(p));
  },
  set(t, p, v) { t[p] = v; return true; },
});
const ipcMain = { handle: (n, f) => handlers.set(n, f), on: (n, f) => listeners.set(n, f), removeHandler() {} };
class Tray { constructor() { global.__tray = this; this.tip = ""; } setToolTip(t) { this.tip = t; } setContextMenu() {} on() {} destroy() {} isDestroyed() { return false; } displayBalloon(o) { (global.__balloons = global.__balloons || []).push(o); } }
class BrowserWindow { constructor() { this.__idx = (global.__winCount = (global.__winCount || 0) + 1); global.__wins = (global.__wins || []).concat(this); this.webContents = { send() {}, on() {}, once() {}, setWindowOpenHandler() {}, setZoomFactor() {}, executeJavaScript: async () => null }; return new Proxy(this, { get(t, p) { if (p in t) return t[p]; if (p === 'then') return undefined; return () => false; } }); } loadFile() {} on(ev, fn) { (global.__winHandlers = global.__winHandlers || []).push({ idx: this.__idx, ev, fn }); } once() {} show() {} hide() { global.__hideCount = (global.__hideCount || 0) + 1; } focus() {} close() {} destroy() {} isDestroyed() { return false; } isVisible() { return true; } setMenuBarVisibility() {} setAlwaysOnTop(v, lvl) { (global.__aotLog = global.__aotLog || []).push({ idx: this.__idx, v, lvl, seq: (global.__seq = (global.__seq || 0) + 1) }); } getBounds() { return { x: 0, y: 0, width: 800, height: 600 }; } getContentSize() { return [800, 600]; } getPosition() { return [0, 0]; } getNativeWindowHandle() { return Buffer.alloc(8); } isMinimized() { return false; } static fromWebContents() { return null; } static getAllWindows() { return []; } }
const dialog = { showMessageBox: async (a, b) => { const o = b || a; const parent = b ? a : null; (global.__dialogs = global.__dialogs || []).push(o); (global.__dialogMeta = global.__dialogMeta || []).push({ parentIdx: parent && parent.__idx, seq: (global.__seq = (global.__seq || 0) + 1) }); await new Promise((r) => setImmediate(r)); (global.__dialogEnds = global.__dialogEnds || []).push({ seq: (global.__seq = (global.__seq || 0) + 1) }); return { response: global.__dialogAnswer === undefined ? 1 : global.__dialogAnswer }; }, showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) };
module.exports = { app, BrowserWindow, ipcMain, dialog, shell: deep("shell"), Tray, Menu: { buildFromTemplate: (t) => { global.__menuTemplate = t; return {}; }, setApplicationMenu() {} }, globalShortcut: deep("globalShortcut"), clipboard: deep("clipboard"), nativeImage: deep("nativeImage"), screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getDisplayMatching: () => ({ bounds: {} }) }, desktopCapturer: deep("desktopCapturer"), powerMonitor: deep("powerMonitor"), __handlers: handlers, __listeners: listeners, __ready: () => readyCb, __deep: deep };
