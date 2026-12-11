const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { provision } = require('./provisioner.cjs');
const avdConfig = require('./avd-config.cjs');

let window;
let emulatorProcess;
let sdkPath = '';
let preferredSdkPath = '';
let adbPath = '';
let provisioning = false;
let avdStorageMessage = '';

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

function checkAcceleration(emulator, env) {
  return new Promise(resolve => {
    const child = spawn(emulator, ['-accel-check'], { windowsHide: true, env });
    let output = '';
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ available: false, details: 'Délai dépassé pendant la vérification.' });
    }, 15000);
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    child.once('error', error => finish({ available: false, details: error.message }));
    child.once('close', code => {
      const details = output.trim().replace(/\s+/g, ' ') || `La commande s’est terminée avec le code ${code}.`;
      finish({ available: /installed and usable|is usable/i.test(details), details });
    });
  });
}

async function detectHardware() {
  const cpuModel = os.cpus()[0]?.model?.trim() || 'Processeur inconnu';
  const logicalCores = Math.max(1, os.availableParallelism());
  const totalRamMb = Math.floor(os.totalmem() / (1024 * 1024));
  let gpuModels = [];
  if (process.platform === 'win32') {
    try {
      const output = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }'
      ], 15000);
      gpuModels = output.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    } catch { /* GPU details are optional; retain CPU/RAM detection. */ }
  }
  const limits = avdConfig.getLimits();
  const desiredRam = totalRamMb >= 12 * 1024 ? 6144 : totalRamMb >= 8 * 1024 ? 4096 : totalRamMb >= 6 * 1024 ? 3072 : 2048;
  const ramMb = Math.max(1024, Math.min(desiredRam, limits.maxRamMb));
  const cores = Math.max(1, Math.min(4, logicalCores - 2));
  const hasDedicatedGpu = gpuModels.some(name => /NVIDIA GeForce|Radeon RX|Intel Arc/i.test(name));
  const recommendation = {
    ramMb,
    cores,
    resolution: hasDedicatedGpu ? '1080x1920@420' : '720x1280@320',
    gpuMode: gpuModels.length ? 'host' : 'auto',
    performanceProfile: 'games'
  };
  return { cpuModel, logicalCores, totalRamMb, gpuModels, recommendation };
}

async function reportGuestDataSize(adb, expectedGb, env) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (!emulatorProcess) return;
    const booted = await run(adb, ['-e', 'shell', 'getprop', 'sys.boot_completed'], 5000, env).catch(() => '');
    if (booted === '1') break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!emulatorProcess) return;
  const output = await run(adb, ['-e', 'shell', 'df', '-k', '/data'], 10000, env);
  const rows = output.split(/\r?\n/).map(line => line.trim().split(/\s+/));
  // Toybox may report the userdata filesystem as mounted at /data/user/0.
  const row = rows.find(columns => columns.at(-1) === '/data')
    || rows.find(columns => columns.at(-1)?.startsWith('/data/'));
  const sizeValue = row && row.slice(1).find(column => /^\d+(?:\.\d+)?(?:[KMGT])?$/i.test(column));
  const sizeMatch = sizeValue && sizeValue.match(/^(\d+(?:\.\d+)?)([KMGT])?$/i);
  const sizeUnits = { K: 1, M: 1024, G: 1024 ** 2, T: 1024 ** 3 };
  const totalKb = sizeMatch
    ? Number(sizeMatch[1]) * (sizeUnits[(sizeMatch[2] || 'K').toUpperCase()] || 1)
    : 0;
  if (!totalKb) {
    send('log', `Impossible de lire la taille de /data dans Android. Taille demandée : ${expectedGb} Go. Sortie df : ${output.slice(-1200)}`);
    return;
  }
  const actualGb = totalKb / (1024 * 1024);
  send('log', `Android indique ${actualGb.toFixed(1)} Go pour /data (profil AVD : ${expectedGb} Go).`);
}

function sdkCandidates() {
  const candidates = [
    preferredSdkPath,
    sdkPath,
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_HOME,
    managedSdkPath(),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    process.env.USERPROFILE && path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk')
  ].filter(Boolean);
  return [...new Set(candidates.map(candidate => path.resolve(candidate)))].filter(candidate =>
    fs.existsSync(path.join(candidate, 'platform-tools', 'adb.exe'))
    && fs.existsSync(path.join(candidate, 'emulator', 'emulator.exe')));
}

function findSdk() {
  return sdkCandidates()[0] || '';
}

function findSdkForAvd(avd) {
  const imageSysdir = avdConfig.imageSysdir(avd);
  const candidates = sdkCandidates();
  if (!imageSysdir) return candidates[0] || '';
  for (const candidate of candidates) {
    const imagePath = path.isAbsolute(imageSysdir)
      ? path.resolve(imageSysdir)
      : path.resolve(candidate, imageSysdir.replace(/^[/\\]+/, ''));
    const relative = path.relative(candidate, imagePath);
    const isInsideSdk = relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    if (isInsideSdk && fs.existsSync(imagePath)) return candidate;
  }
  return '';
}

function managedSdkPath() {
  return path.join(app.getPath('userData'), 'android-sdk');
}

function rewriteAvdIni(content, avdName, destination) {
  const values = new Map([
    ['path', destination],
    ['path.rel', `${avdName}.avd`]
  ]);
  const seen = new Set();
  const lines = content.split(/\r?\n/).map(line => {
    const split = line.indexOf('=');
    if (split < 1) return line;
    const key = line.slice(0, split).trim();
    if (!values.has(key)) return line;
    seen.add(key);
    return `${key}=${values.get(key)}`;
  });
  for (const [key, value] of values) if (!seen.has(key)) lines.push(`${key}=${value}`);
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

async function moveAvd(source, destination) {
  try {
    await fs.promises.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.promises.cp(source, destination, { recursive: true, errorOnExist: true, force: false });
    await fs.promises.rm(source, { recursive: true, force: true });
  }
}

async function useDocumentsForAvds() {
  const configuredHome = process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android', 'avd');
  const documentsHome = path.join(app.getPath('documents'), 'AndroS', 'avd');
  await fs.promises.mkdir(documentsHome, { recursive: true });
  if (path.resolve(configuredHome).toLowerCase() === path.resolve(documentsHome).toLowerCase()) {
    process.env.ANDROID_AVD_HOME = documentsHome;
    return '';
  }
  let migrated = [];
  if (fs.existsSync(configuredHome)) {
    const iniFiles = (await fs.promises.readdir(configuredHome)).filter(file => file.endsWith('.ini'));
    for (const iniName of iniFiles) {
      const avdName = path.basename(iniName, '.ini');
      if (!/^[\w.-]+$/.test(avdName)) continue;
      const sourceIni = path.join(configuredHome, iniName);
      const targetIni = path.join(documentsHome, iniName);
      if (fs.existsSync(targetIni)) continue;
      const iniText = await fs.promises.readFile(sourceIni, 'utf8');
      const storedPath = iniText.match(/^path=(.*)$/m)?.[1]?.trim();
      const sourceAvd = storedPath || path.join(configuredHome, `${avdName}.avd`);
      const targetAvd = path.join(documentsHome, `${avdName}.avd`);
      if (fs.existsSync(sourceAvd)) {
        if (!fs.existsSync(targetAvd)) await moveAvd(sourceAvd, targetAvd);
        const configFile = path.join(targetAvd, 'config.ini');
        if (fs.existsSync(configFile)) {
          let config = await fs.promises.readFile(configFile, 'utf8');
          config = config.replace(/^sdcard\.path=.*$/m, `sdcard.path=${path.join(targetAvd, 'sdcard.img')}`);
          await fs.promises.writeFile(configFile, config, 'utf8');
        }
      }
      await fs.promises.writeFile(targetIni, rewriteAvdIni(iniText, avdName, targetAvd), 'utf8');
      await fs.promises.rm(sourceIni, { force: true });
      migrated.push(avdName);
    }
  }
  process.env.ANDROID_AVD_HOME = documentsHome;
  return migrated.length ? `Machines déplacées dans Documents\\AndroS\\avd : ${migrated.join(', ')}.` : '';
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
  if (!sdkPath) return { sdkPath: '', avds: [], running: false, limits, avdHome: process.env.ANDROID_AVD_HOME, avdStorageMessage };
  try {
    const { emulator } = tools();
    const output = await run(emulator, ['-list-avds'], 15000, { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath });
    const avds = output ? output.split(/\r?\n/).filter(Boolean) : [];
    let config = null;
    if (selectedAvd && avds.includes(selectedAvd)) {
      const selectedSdk = findSdkForAvd(selectedAvd);
      if (selectedSdk) sdkPath = selectedSdk;
      try { config = avdConfig.read(selectedAvd); } catch { /* The AVD may be incomplete while being provisioned. */ }
    }
    return { sdkPath, avds, running: !!emulatorProcess, limits, config, avdHome: process.env.ANDROID_AVD_HOME, avdStorageMessage };
  } catch (error) {
    return { sdkPath, avds: [], running: !!emulatorProcess, limits, error: error.message, avdHome: process.env.ANDROID_AVD_HOME, avdStorageMessage };
  }
});

ipcMain.handle('get-avd-config', (_event, name) => avdConfig.read(name));

ipcMain.handle('check-acceleration', async () => {
  const { emulator } = tools();
  return checkAcceleration(emulator, { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath });
});

ipcMain.handle('detect-hardware', () => detectHardware());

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
  preferredSdkPath = candidate;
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
  const avdSdk = findSdkForAvd(avd);
  if (!avdSdk) throw new Error(`L’image système de ${avd} est introuvable dans les SDK Android connus. Choisis le SDK qui contient cette image.`);
  sdkPath = avdSdk;
  if (avdConfig.repairDisplay(avd)) send('log', 'Profil d’écran corrigé : les anciennes lignes skin.name et skin.path ont été retirées.');
  if (avdConfig.repairKeyboard(avd)) send('log', 'Clavier physique du PC activé pour cet AVD. Clique dans la fenêtre Android avant de saisir.');
  const config = avdConfig.read(avd);
  const { emulator } = tools();
  const child = spawn(emulator, ['-avd', avd, '-gpu', config.gpuMode], {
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
  send('log', `Démarrage de ${avd} depuis ${sdkPath} (taille /data configurée : ${config.storageGb} Go)…`);
  reportGuestDataSize(path.join(sdkPath, 'platform-tools', 'adb.exe'), config.storageGb,
    { ...process.env, ANDROID_SDK_ROOT: sdkPath, ANDROID_HOME: sdkPath }).catch(error => {
    send('log', `Vérification de la capacité Android impossible : ${error.message}`);
  });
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

app.whenReady().then(async () => {
  const originalAvdHome = process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android', 'avd');
  try {
    avdStorageMessage = await useDocumentsForAvds();
  } catch (error) {
    process.env.ANDROID_AVD_HOME = originalAvdHome;
    avdStorageMessage = `Migration vers Documents impossible; les machines restent dans ${originalAvdHome}. ${error.message}`;
  }
  createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
