const sdkPath = document.querySelector('#sdk-path');
const indicator = document.querySelector('#sdk-indicator');
const avdSelect = document.querySelector('#avd-select');
const vmStatus = document.querySelector('#vm-status');
const startButton = document.querySelector('#start');
const stopButton = document.querySelector('#stop');
const installButton = document.querySelector('#install');
const engineButton = document.querySelector('#install-engine');
const licenseConsent = document.querySelector('#license-consent');
const log = document.querySelector('#log');
let sdkReady = false;
let running = false;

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
  vmStatus.textContent = running ? 'En marche' : 'Arrêtée';
  vmStatus.classList.toggle('online', running);
}

function showState(state) {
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
  }
  running = !!state.running;
  if (state.error) addLog(state.error);
  refreshButtons();
}

async function loadState() {
  try { showState(await window.andros.getState()); }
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
avdSelect.addEventListener('change', refreshButtons);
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
  if (status.error) addLog(status.error);
  else addLog('La machine virtuelle est arrêtée.');
});
loadState();
