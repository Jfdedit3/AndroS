const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const extract = require('extract-zip');

const COMMAND_LINE_TOOLS_URL = 'https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip';
const JDK_URL = 'https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip';
const API_LEVEL = '35';
const IMAGE_PACKAGE = `system-images;android-${API_LEVEL};google_apis;x86_64`;

function emit(onLog, message) {
  if (onLog) onLog(message);
}

async function download(url, destination, label, onLog) {
  emit(onLog, `Téléchargement de ${label}…`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Téléchargement impossible (${response.status}) : ${label}`);
  const total = Number(response.headers.get('content-length')) || 0;
  let received = 0;
  let lastPercent = -1;
  const meter = new (require('node:stream').Transform)({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      const percent = total ? Math.floor(received * 100 / total) : -1;
      if (percent >= 0 && percent !== lastPercent && (percent % 10 === 0 || percent === 100)) {
        lastPercent = percent;
        emit(onLog, `${label} : ${percent} %`);
      }
      callback(null, chunk);
    }
  });
  await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(destination));
}

function runJava(java, classpath, mainClass, args, { input = '', timeout = 30 * 60 * 1000, onLog, jvmArgs = [], env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(java, [...jvmArgs, '-classpath', classpath, mainClass, ...args], {
      windowsHide: true,
      env: { ...process.env, ...env, JAVA_HOME: path.dirname(path.dirname(java)) }
    });
    let stdout = '';
    let stderr = '';
    const forward = chunk => {
      const value = chunk.toString();
      for (const line of value.split(/\r?\n/)) {
        const cleaned = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (cleaned) emit(onLog, cleaned);
      }
    };
    child.stdout.on('data', data => { stdout += data.toString(); forward(data); });
    child.stderr.on('data', data => { stderr += data.toString(); forward(data); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Le téléchargement ou l’installation a dépassé le délai autorisé.'));
    }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `L’outil Android a échoué (code ${code}).`));
    });
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

function runAndroidCli(cli, sdk, args, { timeout = 90 * 60 * 1000, onLog } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cli, [`--sdk=${sdk}`, 'sdk', ...args], {
      windowsHide: true,
      env: { ...process.env, ANDROID_SDK_ROOT: sdk, ANDROID_HOME: sdk }
    });
    let stdout = '';
    let stderr = '';
    const forward = chunk => {
      const value = chunk.toString();
      for (const line of value.split(/\r?\n/)) {
        const cleaned = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (cleaned) emit(onLog, cleaned);
      }
    };
    child.stdout.on('data', data => { stdout += data.toString(); forward(data); });
    child.stderr.on('data', data => { stderr += data.toString(); forward(data); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Le téléchargement ou l’installation a dépassé le délai autorisé.'));
    }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `Android CLI a échoué (code ${code}).`));
    });
    child.stdin.end();
  });
}

async function provision({ root, onLog }) {
  if (process.platform !== 'win32') throw new Error('L’installation automatique est actuellement prévue pour Windows.');
  const sdk = path.join(root, 'android-sdk');
  const runtime = path.join(root, 'runtime');
  const temp = path.join(root, 'downloads');
  await fs.promises.mkdir(sdk, { recursive: true });
  await fs.promises.mkdir(runtime, { recursive: true });
  await fs.promises.mkdir(temp, { recursive: true });

  let java = path.join(runtime, 'bin', 'java.exe');
  if (!fs.existsSync(java)) {
    const archive = path.join(temp, 'jdk17.zip');
    await download(JDK_URL, archive, 'Java 17 de Microsoft (environ 190 Mo)', onLog);
    const unpacked = path.join(temp, 'jdk-unpacked');
    await fs.promises.rm(unpacked, { recursive: true, force: true });
    await extract(archive, { dir: unpacked });
    const [folder] = await fs.promises.readdir(unpacked);
    const extractedRuntime = path.join(unpacked, folder);
    await fs.promises.rm(runtime, { recursive: true, force: true });
    await fs.promises.rename(extractedRuntime, runtime);
    java = path.join(runtime, 'bin', 'java.exe');
    await fs.promises.rm(archive, { force: true });
    await fs.promises.rm(unpacked, { recursive: true, force: true });
  }

  const androidCli = path.join(sdk, 'cmdline-tools', 'latest', 'bin', 'android.exe');
  const avdmanager = path.join(sdk, 'cmdline-tools', 'latest', 'lib', 'avdmanager-classpath.jar');
  if (!fs.existsSync(androidCli) || !fs.existsSync(avdmanager)) {
    const archive = path.join(temp, 'android-cli.zip');
    await download(COMMAND_LINE_TOOLS_URL, archive, 'outils Android officiels', onLog);
    const unpacked = path.join(temp, 'tools-unpacked');
    await fs.promises.rm(unpacked, { recursive: true, force: true });
    await extract(archive, { dir: unpacked });
    const source = path.join(unpacked, 'cmdline-tools');
    const target = path.join(sdk, 'cmdline-tools', 'latest');
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.rm(target, { recursive: true, force: true });
    await fs.promises.rename(source, target);
    await fs.promises.rm(archive, { force: true });
    await fs.promises.rm(unpacked, { recursive: true, force: true });
  }

  emit(onLog, 'Consentement aux licences Android confirmé dans AndroS…');
  emit(onLog, 'Installation de l’émulateur et de l’image Android 15 (plusieurs Go)…');
  await runAndroidCli(androidCli, sdk, [
    'install', '--no-downgrade', 'emulator', 'platform-tools', `platforms/android-${API_LEVEL}`,
    IMAGE_PACKAGE.replaceAll(';', '/')
  ], { timeout: 90 * 60 * 1000, onLog });

  const avdName = 'AndroS_API35';
  const avdHome = process.env.ANDROID_AVD_HOME || path.join(process.env.USERPROFILE, '.android', 'avd');
  if (!fs.existsSync(path.join(avdHome, `${avdName}.ini`))) {
    emit(onLog, 'Création de l’appareil virtuel AndroS…');
    await runJava(java, avdmanager, 'com.android.sdklib.tool.AvdManagerCli', [
      'create', 'avd', '--name', avdName, '--package', IMAGE_PACKAGE, '--force'
    ], {
      input: 'no\n',
      onLog,
      jvmArgs: [`-Dcom.android.sdkmanager.toolsdir=${path.join(sdk, 'cmdline-tools', 'latest')}`],
      env: { ANDROID_SDK_ROOT: sdk, ANDROID_HOME: sdk, ANDROID_AVD_HOME: avdHome }
    });
  }
  emit(onLog, 'La VM Android est prête.');
  return sdk;
}

module.exports = { provision };
