#[cfg(target_os = "windows")]
use crate::process::hidden_command;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

const RESOLUTIONS: [(u32, u32, u32); 3] = [(720, 1280, 320), (1080, 1920, 420), (1440, 2560, 560)];

#[derive(Clone, Debug)]
pub struct AvdConfig {
    pub ram_mb: u32,
    pub cores: u32,
    pub width: u32,
    pub height: u32,
    pub density: u32,
    pub storage_gb: u32,
    pub gpu_mode: String,
    pub performance_profile: String,
}

impl Default for AvdConfig {
    fn default() -> Self {
        Self {
            ram_mb: 2048,
            cores: 2,
            width: 720,
            height: 1280,
            density: 320,
            storage_gb: 8,
            gpu_mode: "auto".into(),
            performance_profile: "custom".into(),
        }
    }
}

pub fn home() -> PathBuf {
    dirs::document_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
        .join("AndroS")
        .join("avd")
}

pub fn list() -> Result<Vec<String>, String> {
    let root = home();
    fs::create_dir_all(&root).map_err(|e| format!("Dossier AVD inaccessible : {e}"))?;
    let mut names = fs::read_dir(root)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            (path.extension().and_then(|x| x.to_str()) == Some("ini"))
                .then(|| path.file_stem()?.to_str().map(str::to_owned))
                .flatten()
        })
        .collect::<Vec<_>>();
    names.sort();
    Ok(names)
}

fn config_path(name: &str) -> Result<PathBuf, String> {
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
    {
        return Err("Nom AVD invalide.".into());
    }
    let root = home();
    let ini = fs::read_to_string(root.join(format!("{name}.ini")))
        .map_err(|_| format!("Configuration introuvable pour {name}."))?;
    let avd_dir = if let Some(path) = ini.lines().find_map(|line| line.strip_prefix("path=")) {
        PathBuf::from(path)
    } else if let Some(path) = ini.lines().find_map(|line| line.strip_prefix("path.rel=")) {
        root.join(path)
    } else {
        root.join(format!("{name}.avd"))
    };
    let config = avd_dir.join("config.ini");
    if !config.exists() {
        return Err(format!(
            "Fichier de configuration AVD absent : {}",
            config.display()
        ));
    }
    Ok(config)
}

fn read_properties(path: &Path) -> Result<BTreeMap<String, String>, String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    Ok(text
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            Some((key.trim().to_owned(), value.trim().to_owned()))
        })
        .collect())
}

pub fn image_sysdir(name: &str) -> Result<String, String> {
    Ok(read_properties(&config_path(name)?)?
        .get("image.sysdir.1")
        .cloned()
        .unwrap_or_default())
}

pub fn read(name: &str) -> Result<AvdConfig, String> {
    let props = read_properties(&config_path(name)?)?;
    let mut cfg = AvdConfig::default();
    cfg.ram_mb = props
        .get("hw.ramSize")
        .and_then(|v| v.parse().ok())
        .unwrap_or(cfg.ram_mb);
    cfg.cores = props
        .get("hw.cpu.ncore")
        .and_then(|v| v.parse().ok())
        .unwrap_or(cfg.cores);
    cfg.width = props
        .get("hw.lcd.width")
        .and_then(|v| v.parse().ok())
        .unwrap_or(cfg.width);
    cfg.height = props
        .get("hw.lcd.height")
        .and_then(|v| v.parse().ok())
        .unwrap_or(cfg.height);
    cfg.density = props
        .get("hw.lcd.density")
        .and_then(|v| v.parse().ok())
        .unwrap_or(cfg.density);
    cfg.storage_gb = props
        .get("disk.dataPartition.size")
        .and_then(|v| v.trim_end_matches(['G', 'g']).parse().ok())
        .unwrap_or(cfg.storage_gb);
    cfg.gpu_mode = props
        .get("hw.gpu.mode")
        .cloned()
        .unwrap_or_else(|| "auto".into());
    cfg.performance_profile = props
        .get("andros.performanceProfile")
        .cloned()
        .unwrap_or_else(|| "custom".into());
    Ok(cfg)
}

pub fn save(name: &str, cfg: &AvdConfig) -> Result<AvdConfig, String> {
    let path = config_path(name)?;
    let (max_ram, max_cores) = limits();
    if cfg.ram_mb < 1024 || cfg.ram_mb > max_ram || cfg.ram_mb % 512 != 0 {
        return Err(format!(
            "RAM invalide. Choisis entre 1 024 et {max_ram} Mo, par pas de 512 Mo."
        ));
    }
    if cfg.cores == 0 || cfg.cores > max_cores {
        return Err(format!(
            "Nombre de cœurs invalide. Maximum sur ce PC : {max_cores}."
        ));
    }
    if ![8, 16, 32, 64].contains(&cfg.storage_gb) {
        return Err("Capacité de stockage non prise en charge.".into());
    }
    if !RESOLUTIONS.contains(&(cfg.width, cfg.height, cfg.density)) {
        return Err("Résolution non prise en charge.".into());
    }
    if !["auto", "host", "swiftshader_indirect"].contains(&cfg.gpu_mode.as_str()) {
        return Err("Mode graphique non pris en charge.".into());
    }
    if !["custom", "games"].contains(&cfg.performance_profile.as_str()) {
        return Err("Profil de performance non pris en charge.".into());
    }

    let settings = BTreeMap::from([
        ("hw.ramSize", cfg.ram_mb.to_string()),
        ("hw.cpu.ncore", cfg.cores.to_string()),
        ("hw.lcd.width", cfg.width.to_string()),
        ("hw.lcd.height", cfg.height.to_string()),
        ("hw.lcd.density", cfg.density.to_string()),
        ("disk.dataPartition.size", format!("{}G", cfg.storage_gb)),
        ("hw.gpu.enabled", "yes".to_owned()),
        ("hw.gpu.mode", cfg.gpu_mode.clone()),
        ("andros.performanceProfile", cfg.performance_profile.clone()),
        ("hw.keyboard", "yes".to_owned()),
        ("hw.keyboard.charmap", "qwerty2".to_owned()),
    ]);
    let old = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut written = HashSet::new();
    let mut result = Vec::new();
    for line in old.lines() {
        if let Some((key, _)) = line.split_once('=') {
            let key = key.trim();
            if key == "skin.name" || key == "skin.path" {
                continue;
            }
            if let Some(value) = settings.get(key) {
                result.push(format!("{key}={value}"));
                written.insert(key.to_owned());
                continue;
            }
        }
        result.push(line.to_owned());
    }
    for (key, value) in settings {
        if !written.contains(key) {
            result.push(format!("{key}={value}"));
        }
    }
    fs::write(path, format!("{}\n", result.join("\n"))).map_err(|e| e.to_string())?;
    read(name)
}

pub fn limits() -> (u32, u32) {
    let total_ram = system_memory_mb();
    let reserved_ram = if total_ram >= 16 * 1024 {
        8 * 1024
    } else if total_ram >= 8 * 1024 {
        5 * 1024
    } else if total_ram >= 6 * 1024 {
        3 * 1024
    } else {
        total_ram / 2
    };
    let max_ram = (total_ram.saturating_sub(reserved_ram) / 512) * 512;
    let cores = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(1)
        .saturating_sub(1)
        .max(1);
    (max_ram.max(1024), cores.max(1))
}

fn system_memory_mb() -> u32 {
    #[cfg(target_os = "windows")]
    if let Ok(out) = hidden_command("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "[math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB)",
        ])
        .output()
    {
        if let Ok(s) = String::from_utf8(out.stdout) {
            if let Ok(n) = s.trim().parse::<u32>() {
                return n;
            }
        }
    }
    #[cfg(target_os = "linux")]
    if let Ok(text) = fs::read_to_string("/proc/meminfo") {
        if let Some(n) = text.lines().find_map(|l| {
            l.strip_prefix("MemTotal:")?
                .split_whitespace()
                .next()?
                .parse::<u32>()
                .ok()
        }) {
            return n / 1024;
        }
    }
    8192
}

pub fn prepare_for_start(name: &str, cfg: &AvdConfig) -> Result<AvdConfig, String> {
    let (max_ram, max_cores) = limits();
    let mut safe = cfg.clone();
    safe.ram_mb = safe.ram_mb.min(max_ram).max(1024);
    safe.cores = safe.cores.min(max_cores).max(1);
    if safe.performance_profile == "games" && safe.gpu_mode == "host" {
        safe.gpu_mode = "auto".into();
    }
    save(name, &safe)
}
