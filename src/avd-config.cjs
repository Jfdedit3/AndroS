const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RESOLUTIONS = new Set(['720x1280@320', '1080x1920@420', '1440x2560@560']);
const STORAGE_GB = new Set([8, 16, 32, 64]);
const GPU_MODES = new Set(['auto', 'host', 'swiftshader_indirect']);
const PERFORMANCE_PROFILES = new Set(['custom', 'games']);

function avdHome() {
  return process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android', 'avd');
}

function readIni(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/);
}

function avdConfigPath(name) {
  if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) throw new Error('Nom AVD invalide.');
  const iniFile = path.join(avdHome(), `${name}.ini`);
  if (!fs.existsSync(iniFile)) throw new Error(`Configuration introuvable pour ${name}.`);
  const ini = readIni(iniFile);
  const absolute = ini.find(line => line.startsWith('path='))?.slice(5);
  const relative = ini.find(line => line.startsWith('path.rel='))?.slice(9);
  const folder = absolute || (relative ? path.resolve(avdHome(), relative) : path.join(avdHome(), `${name}.avd`));
  const config = path.join(folder, 'config.ini');
  if (!fs.existsSync(config)) throw new Error(`Fichier de configuration AVD absent : ${config}`);
  return config;
}

function parseIni(lines) {
  const properties = new Map();
  for (const line of lines) {
    const split = line.indexOf('=');
    if (split > 0) properties.set(line.slice(0, split).trim(), line.slice(split + 1).trim());
  }
  return properties;
}

function getLimits() {
  const totalMb = Math.floor(os.totalmem() / (1024 * 1024));
  const maxRamMb = Math.max(1024, Math.floor(totalMb * 0.75 / 512) * 512);
  const maxCores = Math.max(1, os.availableParallelism());
  return { maxRamMb, maxCores };
}

function read(name) {
  const props = parseIni(readIni(avdConfigPath(name)));
  const width = props.get('hw.lcd.width') || '1080';
  const height = props.get('hw.lcd.height') || '1920';
  const density = props.get('hw.lcd.density') || '420';
  const disk = props.get('disk.dataPartition.size') || '8G';
  const diskGb = Number.parseInt(disk, 10) || 8;
  return {
    ramMb: Number.parseInt(props.get('hw.ramSize'), 10) || 4096,
    cores: Number.parseInt(props.get('hw.cpu.ncore'), 10) || 4,
    resolution: `${width}x${height}@${density}`,
    storageGb: diskGb,
    gpuMode: props.get('hw.gpu.mode') || 'auto',
    performanceProfile: props.get('andros.performanceProfile') || 'custom'
  };
}

function imageSysdir(name) {
  return parseIni(readIni(avdConfigPath(name))).get('image.sysdir.1') || '';
}

function save(name, value) {
  const config = avdConfigPath(name);
  const limits = getLimits();
  const ramMb = Number(value.ramMb);
  const cores = Number(value.cores);
  const storageGb = Number(value.storageGb);
  const gpuMode = value.gpuMode || 'auto';
  const performanceProfile = value.performanceProfile || 'custom';
  const resolution = value.resolution;
  if (!Number.isInteger(ramMb) || ramMb < 1024 || ramMb > limits.maxRamMb || ramMb % 512 !== 0) {
    throw new Error(`RAM invalide. Choisis une valeur entre 1 024 et ${limits.maxRamMb} Mo, par pas de 512 Mo.`);
  }
  if (!Number.isInteger(cores) || cores < 1 || cores > limits.maxCores) {
    throw new Error(`Nombre de cœurs invalide. Valeur maximale sur ce PC : ${limits.maxCores}.`);
  }
  if (!STORAGE_GB.has(storageGb)) throw new Error('Capacité de stockage non prise en charge.');
  if (!RESOLUTIONS.has(resolution)) throw new Error('Résolution non prise en charge.');
  if (!GPU_MODES.has(gpuMode)) throw new Error('Mode graphique non pris en charge.');
  if (!PERFORMANCE_PROFILES.has(performanceProfile)) throw new Error('Profil de performance non pris en charge.');

  const [dimensions, density] = resolution.split('@');
  const [width, height] = dimensions.split('x');
  const settings = new Map([
    ['hw.ramSize', String(ramMb)],
    ['hw.cpu.ncore', String(cores)],
    ['hw.lcd.width', width],
    ['hw.lcd.height', height],
    ['hw.lcd.density', density],
    ['disk.dataPartition.size', `${storageGb}G`],
    ['hw.gpu.enabled', 'yes'],
    ['hw.gpu.mode', gpuMode],
    ['andros.performanceProfile', performanceProfile]
  ]);
  const lines = readIni(config);
  const written = new Set();
  const result = lines.flatMap(line => {
    const split = line.indexOf('=');
    if (split < 1) return [line];
    const key = line.slice(0, split).trim();
    if (key === 'skin.name' || key === 'skin.path') return [];
    if (!settings.has(key)) return [line];
    written.add(key);
    return [`${key}=${settings.get(key)}`];
  });
  for (const [key, setting] of settings) {
    if (!written.has(key)) result.push(`${key}=${setting}`);
  }
  fs.writeFileSync(config, `${result.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  return read(name);
}

function repairDisplay(name) {
  const config = avdConfigPath(name);
  const lines = readIni(config);
  const properties = parseIni(lines);
  const skinName = properties.get('skin.name');
  const expected = `${properties.get('hw.lcd.width') || '1080'}x${properties.get('hw.lcd.height') || '1920'}`;
  if (!skinName || !/^\d+x\d+$/.test(skinName) || skinName === expected) return false;
  const repaired = lines.filter(line => !/^(skin\.name|skin\.path)=/.test(line));
  fs.writeFileSync(config, `${repaired.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  return true;
}

function repairKeyboard(name) {
  const config = avdConfigPath(name);
  const lines = readIni(config);
  const properties = parseIni(lines);
  const settings = new Map([
    ['hw.keyboard', 'yes'],
    ['hw.keyboard.charmap', 'qwerty2']
  ]);
  if ([...settings].every(([key, value]) => properties.get(key) === value)) return false;
  const written = new Set();
  const result = lines.map(line => {
    const split = line.indexOf('=');
    if (split < 1) return line;
    const key = line.slice(0, split).trim();
    if (!settings.has(key)) return line;
    written.add(key);
    return `${key}=${settings.get(key)}`;
  });
  for (const [key, value] of settings) if (!written.has(key)) result.push(`${key}=${value}`);
  fs.writeFileSync(config, `${result.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  return true;
}

module.exports = { getLimits, imageSysdir, read, repairDisplay, repairKeyboard, save };
