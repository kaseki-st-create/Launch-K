const { contextBridge, ipcRenderer } = require("electron");

// 「マイクの記録」ウィンドウ用。一覧を読む・予約の取り消し・一覧から消す・期限をのばす、だけができる。
// マイクのミュートを変える操作（ミュートにする・解除する）は、ここからはできない。
contextBridge.exposeInMainWorld("micRecordsApi", {
  getData: () => ipcRenderer.invoke("micRecords:get"),
  remove: (id) => ipcRenderer.invoke("micRecords:remove", String(id || "")),
  cancelReserve: (id) => ipcRenderer.invoke("micRecords:cancelReserve", String(id || "")),
  extend: (id) => ipcRenderer.invoke("micRecords:extend", String(id || "")),
  setGuideOpen: (open) => ipcRenderer.invoke("micRecords:setGuideOpen", !!open),
  onChanged: (cb) => ipcRenderer.on("micRecords:changed", () => cb()),
  minimize: () => ipcRenderer.send("micRecords:minimize"),
  setAlwaysOnTop: (val) => ipcRenderer.send("micRecords:setAlwaysOnTop", !!val),
  close: () => ipcRenderer.send("micRecords:close"),
});
