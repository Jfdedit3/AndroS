const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('andros', {
  getState: () => ipcRenderer.invoke('get-state'),
  installVm: accepted => ipcRenderer.invoke('install-vm', accepted),
  openLicense: () => ipcRenderer.invoke('open-license'),
  chooseSdk: () => ipcRenderer.invoke('choose-sdk'),
  startVm: avd => ipcRenderer.invoke('start-vm', avd),
  stopVm: () => ipcRenderer.invoke('stop-vm'),
  installApk: () => ipcRenderer.invoke('install-apk'),
  onLog: callback => ipcRenderer.on('log', (_event, message) => callback(message)),
  onVmExit: callback => ipcRenderer.on('vm-exit', (_event, status) => callback(status))
});
