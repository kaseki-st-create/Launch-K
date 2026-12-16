// 本体（main.js）を、Electronとマイクのワーカーの「ダミー」の上で、通しで動かす確認：node tools/main-smoke-selftest.js
// 起動処理・新しい通信・初期化・自動解除・通知・終了の確認・予約を、実際に動かす（実機のWindowsでの確認の代わりではない）。
const { spawnSync } = require("child_process");
const path = require("path");
const runs = [
  ["smoke1.js", []], ["smoke2.js", []], ["smoke3.js", ["none"]], ["smoke3.js", ["reserved"]], ["smoke4.js", []],
];
let pass = 0, fail = 0;
for (const [file, args] of runs) {
  const r = spawnSync(process.execPath, [path.join(__dirname, "smoke", file), ...args], { encoding: "utf-8", timeout: 120000 });
  const out = (r.stdout || "") + (r.stderr || "");
  const m = out.match(/(\d+) 件成功 \/ (\d+) 件失敗/);
  const p = m ? Number(m[1]) : 0, f = m ? Number(m[2]) : 1;
  pass += p; fail += f + (r.status === 0 ? 0 : (m && f === 0 ? 1 : 0));
  console.log((f === 0 && r.status === 0 ? "  ok  " : "  NG  ") + file + (args.length ? " " + args.join(" ") : "") + "：" + p + " 件成功 / " + f + " 件失敗");
  if (f !== 0 || r.status !== 0) console.log(out.split("\n").filter((l) => /NG|例外|Error/.test(l)).slice(0, 8).join("\n"));
}
console.log("\n" + pass + " 件成功 / " + fail + " 件失敗");
process.exit(fail ? 1 : 0);
