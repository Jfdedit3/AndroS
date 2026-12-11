const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('andros', {
  getState: avd => ipcRenderer.invoke('get-state', avd),
  getAvdConfig: avd => ipcRenderer.invoke('get-avd-config', avd),
  saveAvdConfig: (avd, config) => ipcRenderer.invoke('save-avd-config', avd, config),
  installVm: accepted => ipcRenderer.invoke('install-vm', accepted),
  openLicense: () => ipcRenderer.invoke('open-license'),
  chooseSdk: () => ipcRenderer.invoke('choose-sdk'),
  startVm: avd => ipcRenderer.invoke('start-vm', avd),
  stopVm: () => ipcRenderer.invoke('stop-vm'),
  checkAcceleration: () => ipcRenderer.invoke('check-acceleration'),
  detectHardware: () => ipcRenderer.invoke('detect-hardware'),
  installApk: () => ipcRenderer.invoke('install-apk'),
  onLog: callback => ipcRenderer.on('log', (_event, message) => callback(message)),
  onVmExit: callback => ipcRenderer.on('vm-exit', (_event, status) => callback(status))
});
