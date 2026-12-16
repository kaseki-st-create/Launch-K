// 廃止した「マイク（すべてまとめて）」の変換の自己テスト：node tools/mic-legacy-selftest.js
const core = require("../mic-core");
const R = require("../mic-records");
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log("  ok  " + name); } else { fail++; console.log("  NG  " + name); } }
const A = "{0.0.1.00000000}.{AAAAAAAA-0000-0000-0000-000000000001}";

console.log("保存してあるボタンの変換");
{
  const tiles = [
    { id: "t1", name: "全部ミュート", type: "mic", micExcludeIds: [A], autoMute: true, hotkey: "Control+Alt+Shift+M", pageIndex: 1, color: "#FF6B5E", icon: { kind: "css", value: "mic", offValue: "mic" } },
    { id: "t2", name: "1台", type: "micdev", micDeviceId: A, micDeviceName: "Mic A", pageIndex: 0 },
    { id: "t3", name: "まとめ", type: "multi", subActions: [{ type: "mic" }, { type: "volume", action: "mute" }, { type: "mic", micExcludeIds: [A] }] },
    { id: "t4", name: "ふつう", type: "link", url: "https://example.com/" },
    null,
  ];
  const r = core.convertLegacyAllMic(tiles);
  const t1 = r.tiles[0];
  ok(r.changed && r.convertedTiles === 1 && r.removedSubs === 2 && r.multiNames.join() === "まとめ", "変えた数・取り除いた数・マルチ操作の名前が数えられる");
  ok(t1.type === "micdev" && t1.micDeviceId === "" && t1.micDeviceName === "", "「すべて」は、マイク未選択の「1台ずつ」になる");
  ok(t1.name === "全部ミュート" && t1.hotkey === "Control+Alt+Shift+M" && t1.pageIndex === 1 && t1.color === "#FF6B5E" && t1.icon.value === "mic" && t1.micExcludeIds === undefined && t1.autoMute === undefined, "名前・ショートカットキー・場所・色・アイコンは残り、除外リストと自動ミュートは無くなる");
  ok(r.tiles[1] === tiles[1] && r.tiles[3] === tiles[3] && r.tiles[4] === null, "ほかのボタンは、そのまま（同じもの）");
  ok(r.tiles[2].subActions.length === 1 && r.tiles[2].subActions[0].type === "volume", "マルチ操作の中の「すべて」だけが取り除かれる");
  ok(tiles[0].type === "mic" && tiles[2].subActions.length === 3, "元のデータは書き換えない");
  ok(core.convertLegacyAllMic([tiles[1], tiles[3]]).changed === false, "「すべて」が無ければ、何も変えない");
  ok(core.convertLegacyAllMic("x").changed === false && core.convertLegacyAllMic(null).tiles.length === 0, "配列でなくても、落ちない");
}

console.log("保存のときの検査でも変換される");
{
  const r = core.sanitizeMicTiles([{ id: "t1", type: "mic", name: "x", micExcludeIds: [] }, { id: "t2", type: "micdev", micDeviceId: A, micDeviceName: "A" }]);
  ok(r.changed && r.legacy && r.legacy.tiles === 1 && r.tiles[0].type === "micdev" && r.tiles[0].micDeviceId === "", "古い画面から「すべて」が送られてきても、保存のとき変わる");
  ok(r.tiles[1].micDeviceId === A, "選んであるマイクのボタンは、そのまま");
  ok(core.sanitizeMicTiles([{ id: "t2", type: "micdev", micDeviceId: A, micDeviceName: "A" }]).legacy === null, "「すべて」が無ければ、案内の情報は空");
}

console.log("案内の保留（専用ファイル）");
{
  const s = R.sanitizeStore({ ui: { legacyAllNotice: { tiles: 2, subs: 1, multi: ["a", "b\u0000"] } } });
  ok(s.ui.legacyAllNotice && s.ui.legacyAllNotice.tiles === 2 && s.ui.legacyAllNotice.subs === 1 && s.ui.legacyAllNotice.multi.join() === "a,b", "案内の保留が読み込める（制御文字は取り除く）");
  ok(R.sanitizeStore({ ui: { legacyAllNotice: { tiles: 0, subs: 0 } } }).ui.legacyAllNotice === null, "数が0なら、案内は無い");
  ok(R.sanitizeStore({ ui: { legacyAllNotice: "x" } }).ui.legacyAllNotice === null && R.emptyStore().ui.legacyAllNotice === null, "不正な値・初期状態は、案内なし");
}

console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
process.exit(fail ? 1 : 0);
