const sdkPath = document.querySelector('#sdk-path');
const indicator = document.querySelector('#sdk-indicator');
const avdSelect = document.querySelector('#avd-select');
const vmStatus = document.querySelector('#vm-status');
const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const installButton = document.querySelector('#install');
const engineButton = document.querySelector('#install-engine');
const licenseConsent = document.querySelector('#license-consent');
const ramInput = document.querySelector('#ram-mb');
const coresInput = document.querySelector('#cpu-cores');
const resolutionSelect = document.querySelector('#resolution');
const storageSelect = document.querySelector('#storage-gb');
const saveSettingsButton = document.querySelector('#save-settings');
const profileSelect = document.querySelector('#performance-profile');
const gpuModeSelect = document.querySelector('#gpu-mode');
const detectHardwareButton = document.querySelector('#detect-hardware');
const avdHome = document.querySelector('#avd-home');
const log = document.querySelector('#log');
let sdkReady = false;
let running = false;
let lastStorageMessage = '';
let deviceLimits = { maxRamMb: 4096, maxCores: 4 };

function addLog(message) {
  const line = document.createElement('p');
  line.className = 'log-line';
  line.textContent = `${new Date().toLocaleTimeString()}  ${message}`;
  log.append(line);
  log.scrollTop = log.scrollHeight;
}

function refreshButtons() {
  startButton.disabled = !sdkReady || running || !avdSelect.value;
  stopButton.disabled = !running;
  installButton.disabled = !sdkReady || !running;
  saveSettingsButton.disabled = !sdkReady || running || !avdSelect.value;
  detectHardwareButton.disabled = !sdkReady || running || !avdSelect.value;
  vmStatus.textContent = running ? 'En marche' : 'Arrêtée';
  vmStatus.classList.toggle('online', running);
}

function showState(state) {
  const previousAvd = avdSelect.value;
  sdkReady = !!state.sdkPath;
  sdkPath.textContent = state.sdkPath || 'SDK Android introuvable';
  sdkPath.title = state.sdkPath || '';
  indicator.classList.toggle('ready', sdkReady);
  avdSelect.replaceChildren();
  const avds = state.avds || [];
  if (!avds.length) {
    const option = new Option(sdkReady ? 'Aucun AVD créé' : 'SDK requis', '');
    avdSelect.add(option);
  } else {
    avds.forEach(avd => avdSelect.add(new Option(avd, avd)));
    if (avds.includes(previousAvd)) avdSelect.value = previousAvd;
  }
  running = !!state.running;
  if (state.avdHome) {
    avdHome.textContent = state.avdHome;
    avdHome.title = state.avdHome;
  }
  if (state.avdStorageMessage && state.avdStorageMessage !== lastStorageMessage) {
    addLog(state.avdStorageMessage);
    lastStorageMessage = state.avdStorageMessage;
  }
  if (state.limits) {
    deviceLimits = state.limits;
    ramInput.max = state.limits.maxRamMb;
    coresInput.max = state.limits.maxCores;
  }
  if (state.config) setAvdConfig(state.config);
  if (state.error) addLog(state.error);
  refreshButtons();
}

async function loadState() {
  try {
    showState(await window.andros.getState(avdSelect.value));
    if (avdSelect.value) await loadAvdConfig();
  }
  catch (error) { addLog(error.message); }
}

function setAvdConfig(config) {
  ramInput.value = config.ramMb;
  coresInput.value = config.cores;
  if ([...resolutionSelect.options].some(option => option.value === config.resolution)) resolutionSelect.value = config.resolution;
  if ([...storageSelect.options].some(option => Number(option.value) === config.storageGb)) storageSelect.value = String(config.storageGb);
  if ([...gpuModeSelect.options].some(option => option.value === config.gpuMode)) gpuModeSelect.value = config.gpuMode;
  profileSelect.value = config.performanceProfile || 'custom';
}

async function loadAvdConfig() {
  try { setAvdConfig(await window.andros.getAvdConfig(avdSelect.value)); }
  catch (error) { addLog(error.message); }
}

document.querySelector('#choose-sdk').addEventListener('click', async () => {
  try {
    const state = await window.andros.chooseSdk();
    if (state) showState(state);
  } catch (error) { addLog(error.message); }
});
engineButton.addEventListener('click', async () => {
  if (!licenseConsent.checked) {
    addLog('Coche la case d’acceptation des licences Android avant l’installation.');
    return;
  }
  engineButton.disabled = true;
  engineButton.textContent = 'Installation en cours…';
  try {
    await window.andros.installVm(true);
    await loadState();
  } catch (error) {
    addLog(error.message);
  } finally {
    engineButton.disabled = false;
    engineButton.textContent = sdkReady ? 'Réinstaller la VM' : 'Installer la VM';
  }
});
document.querySelector('#license-link').addEventListener('click', () => window.andros.openLicense());
document.querySelector('#refresh').addEventListener('click', loadState);
avdSelect.addEventListener('change', async () => { refreshButtons(); await loadAvdConfig(); });
saveSettingsButton.addEventListener('click', async () => {
  try {
    const config = await window.andros.saveAvdConfig(avdSelect.value, {
      ramMb: Number(ramInput.value),
      cores: Number(coresInput.value),
      resolution: resolutionSelect.value,
      storageGb: Number(storageSelect.value),
      gpuMode: gpuModeSelect.value,
      performanceProfile: profileSelect.value
    });
    setAvdConfig(config);
    addLog('Paramètres de la VM enregistrés.');
  } catch (error) { addLog(error.message); }
});
profileSelect.addEventListener('change', () => {
  if (profileSelect.value !== 'games') return;
  ramInput.value = Math.min(4096, deviceLimits.maxRamMb);
  coresInput.value = Math.min(4, deviceLimits.maxCores);
  resolutionSelect.value = '720x1280@320';
  gpuModeSelect.value = 'host';
});
for (const input of [ramInput, coresInput, resolutionSelect, storageSelect, gpuModeSelect]) {
  input.addEventListener(input.tagName === 'INPUT' ? 'input' : 'change', () => {
    profileSelect.value = 'custom';
  });
}
document.querySelector('#check-acceleration').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await window.andros.checkAcceleration();
    addLog(result.available
      ? `Virtualisation matérielle disponible : ${result.details}`
      : `Virtualisation matérielle indisponible : ${result.details} Vérifie VT-x/AMD-V dans l’UEFI et la fonctionnalité Windows Hypervisor Platform.`);
  } catch (error) { addLog(error.message); }
  finally { button.disabled = false; }
});
detectHardwareButton.addEventListener('click', async () => {
  detectHardwareButton.disabled = true;
  detectHardwareButton.textContent = 'Analyse du PC…';
  try {
    const hardware = await window.andros.detectHardware();
    const config = await window.andros.saveAvdConfig(avdSelect.value, {
      ...hardware.recommendation,
      storageGb: Number(storageSelect.value)
    });
    setAvdConfig(config);
    const graphics = hardware.gpuModels.length ? hardware.gpuModels.join(', ') : 'GPU non identifié';
    addLog(`PC détecté : ${hardware.cpuModel}, ${hardware.logicalCores} threads, ${(hardware.totalRamMb / 1024).toFixed(1)} Go RAM, ${graphics}. Profil appliqué : ${config.ramMb} Mo, ${config.cores} cœurs, ${config.resolution.startsWith('720') ? '720p' : '1080p'}, GPU ${config.gpuMode}.`);
  } catch (error) { addLog(error.message); }
  finally {
    detectHardwareButton.textContent = 'Détecter et régler';
    refreshButtons();
  }
});
startButton.addEventListener('click', async () => {
  try {
    await window.andros.startVm(avdSelect.value);
    running = true;
    refreshButtons();
  } catch (error) { addLog(error.message); }
});
stopButton.addEventListener('click', async () => {
  try { await window.andros.stopVm(); running = false; refreshButtons(); }
  catch (error) { addLog(error.message); }
});
installButton.addEventListener('click', async () => {
  try { await window.andros.installApk(); }
  catch (error) { addLog(error.message); }
});
document.querySelector('#clear').addEventListener('click', () => log.replaceChildren());
window.andros.onLog(addLog);
window.andros.onVmExit(status => {
  running = false;
  refreshButtons();
  if (status.error) addLog(`L’émulateur a quitté avec une erreur : ${status.error}`);
  else addLog('La machine virtuelle est arrêtée.');
});
loadState();
