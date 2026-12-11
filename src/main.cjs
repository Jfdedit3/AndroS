const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { provision } = require('./provisioner.cjs');
const avdConfig = require('./avd-config.cjs');

let window;
let emulatorProcess;
let sdkPath = '';
let adbPath = '';
let provisioning = false;

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function run(executable, args, timeout = 15000, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, env });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Délai dépassé pendant l’exécution de la commande.'));
    }, timeout);
    child.stdout.on('data', data => { stdout += data.toString(); });
    child.stderr.on('data', data => { stderr += data.toString(); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `La commande a échoué (code ${code}).`));
    });
  });
}

function findSdk() {
  const candidates = [
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_HOME,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk')
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(path.join(candidate, 'platform-tools', 'adb.exe'))
    && fs.existsSync(path.join(candidate, 'emulator', 'emulator.exe'))) || '';
}

function managedSdkPath() {
  return path.join(app.getPath('userData'), 'android-sdk');
}

function tools() {
  if (!sdkPath) throw new Error('Le moteur Android n’est pas encore installé. Lance l’installation depuis AndroS.');
  adbPath = path.join(sdkPath, 'platform-tools', 'adb.exe');
  return {
    adb: adbPath,
    emulator: path.join(sdkPath, 'emulator', 'emulator.exe')
  };
}

function createWindow() {
  window = new BrowserWindow({
    width: 940,
    height: 700,
    minWidth: 760,
    minHeight: 580,
    backgroundColor: '#101318',
    title: 'AndroS',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  window.loadFile(path.join(__dirname, 'index.html'));
}

ipcMain.handle('get-state', async (_event, selectedAvd) => {
  const managed = managedSdkPath();
  sdkPath = fs.existsSync(path.join(managed, 'emulator', 'emulator.exe')) ? managed : findSdk();
  const limits = avdConfig.getLimits();
  if (!sdkPath) return { sdkPath: '', avds: [], running: false, limits };
  try {
    const { emulator } = tools();
    const output = await run(emulator, ['-list-avds'], 15000, { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath });
    const avds = output ? output.split(/\r?\n/).filter(Boolean) : [];
    let config = null;
    if (selectedAvd && avds.includes(selectedAvd)) {
      try { config = avdConfig.read(selectedAvd); } catch { /* The AVD may be incomplete while being provisioned. */ }
    }
    return { sdkPath, avds, running: !!emulatorProcess, limits, config };
  } catch (error) {
    return { sdkPath, avds: [], running: !!emulatorProcess, limits, error: error.message };
  }
});

ipcMain.handle('get-avd-config', (_event, name) => avdConfig.read(name));

ipcMain.handle('save-avd-config', (_event, name, config) => {
  if (emulatorProcess) throw new Error('Arrête la VM avant de modifier ses paramètres.');
  return avdConfig.save(name, config);
});

ipcMain.handle('install-vm', async (_event, acceptedLicenses) => {
  if (acceptedLicenses !== true) throw new Error('Accepte les licences Android pour lancer le téléchargement.');
  if (provisioning) throw new Error('L’installation est déjà en cours.');
  provisioning = true;
  try {
    sdkPath = await provision({
      root: app.getPath('userData'),
      onLog: message => send('log', message)
    });
    avdConfig.save('AndroS_API35', { ramMb: 4096, cores: 4, resolution: '1080x1920@420', storageGb: 8 });
    return true;
  } finally {
    provisioning = false;
  }
});

ipcMain.handle('open-license', () => shell.openExternal('https://developer.android.com/studio/terms'));

ipcMain.handle('choose-sdk', async () => {
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'], title: 'Choisir le dossier du SDK Android' });
  if (result.canceled) return null;
  const candidate = result.filePaths[0];
  if (!fs.existsSync(path.join(candidate, 'platform-tools', 'adb.exe')) || !fs.existsSync(path.join(candidate, 'emulator', 'emulator.exe'))) {
    throw new Error('Ce dossier ne contient pas platform-tools\\adb.exe et emulator\\emulator.exe.');
  }
  sdkPath = candidate;
  return {
    sdkPath,
    avds: (await run(path.join(sdkPath, 'emulator', 'emulator.exe'), ['-list-avds'], 15000,
      { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath })).split(/\r?\n/).filter(Boolean)
  };
});

ipcMain.handle('start-vm', async (_event, avd) => {
  if (!avd || typeof avd !== 'string') throw new Error('Choisis un appareil virtuel.');
  if (emulatorProcess) throw new Error('Une machine virtuelle est déjà démarrée.');
  const { emulator } = tools();
  const child = spawn(emulator, ['-avd', avd], {
    windowsHide: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath }
  });
  emulatorProcess = child;
  let output = '';
  let spawnError = '';
  const capture = (stream, chunk) => {
    const text = chunk.toString().trimEnd();
    if (text) output = `${output}[${stream}] ${text}\n`.slice(-12000);
  };
  child.stdout.on('data', chunk => capture('stdout', chunk));
  child.stderr.on('data', chunk => capture('stderr', chunk));
  child.once('error', error => { spawnError = error.message; });
  child.once('close', (code, signal) => {
    if (emulatorProcess === child) emulatorProcess = null;
    const reason = spawnError || (code !== 0 ? `code de sortie ${code}` : signal ? `signal ${signal}` : '');
    if (reason) {
      const details = output.trim() || 'Aucun détail fourni par Android Emulator.';
      send('log', `Échec de démarrage de la VM (${reason}).\n${details}`);
    }
    send('vm-exit', { code, signal, error: reason || null });
  });
  send('log', `Démarrage de ${avd}…`);
  return true;
});

ipcMain.handle('stop-vm', async () => {
  if (!emulatorProcess) return false;
  try {
    const { adb } = tools();
    await run(adb, ['-e', 'emu', 'kill'], 5000, { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath });
  } catch {
    emulatorProcess.kill();
  }
  return true;
});

ipcMain.handle('install-apk', async () => {
  const result = await dialog.showOpenDialog(window, {
    properties: ['openFile'], title: 'Choisir un fichier APK', filters: [{ name: 'Applications Android', extensions: ['apk'] }]
  });
  if (result.canceled) return false;
  const { adb } = tools();
  send('log', `Installation de ${path.basename(result.filePaths[0])}…`);
  const env = { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath };
  await run(adb, ['-e', 'wait-for-device'], 120000, env);
  const output = await run(adb, ['-e', 'install', '-r', result.filePaths[0]], 180000, env);
  send('log', output || 'APK installé.');
  return true;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
