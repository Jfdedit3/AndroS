use crate::app::Event;
use crate::process::{hidden_command, hide_command_window};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc::Sender,
    thread,
};

const COMMAND_LINE_TOOLS_URL: &str =
    "https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip";
const JDK_URL: &str = "https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip";
const API_LEVEL: &str = "35";
const IMAGE_PACKAGE: &str = "system-images;android-35;google_apis;x86_64";

fn log(tx: &Sender<Event>, text: impl Into<String>) {
    let _ = tx.send(Event::Log(text.into()));
}

fn download(url: &str, destination: &Path, label: &str, tx: &Sender<Event>) -> Result<(), String> {
    log(tx, format!("Téléchargement de {label}…"));
    let response = reqwest::blocking::get(url)
        .map_err(|e| format!("Téléchargement impossible : {e}"))?
        .error_for_status()
        .map_err(|e| format!("Téléchargement impossible : {e}"))?;
    let total = response.content_length().unwrap_or(0);
    let mut response = response;
    let mut file = File::create(destination).map_err(|e| e.to_string())?;
    let mut buffer = vec![0u8; 1024 * 1024];
    let mut received = 0u64;
    let mut last_percent = 0u64;
    loop {
        let count = response.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        file.write_all(&buffer[..count])
            .map_err(|e| e.to_string())?;
        received += count as u64;
        if total > 0 {
            let percent = received.saturating_mul(100) / total;
            if percent >= last_percent + 10 || percent == 100 {
                last_percent = percent;
                log(tx, format!("{label} : {percent} %"));
            }
        }
    }
    Ok(())
}

fn extract_zip(archive_path: &Path, destination: &Path) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|e| e.to_string())?;
    let file = File::open(archive_path).map_err(|e| e.to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Archive ZIP invalide : {e}"))?;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        let relative = entry
            .enclosed_name()
            .ok_or_else(|| "Chemin invalide dans l’archive ZIP.".to_owned())?
            .to_owned();
        let target = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(target).map_err(|e| e.to_string())?;
        } else {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out = File::create(target).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn run_streaming(
    command: &mut Command,
    input: Option<&str>,
    tx: &Sender<Event>,
) -> Result<String, String> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_command_window(command);
    if input.is_some() {
        command.stdin(Stdio::piped());
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Impossible de lancer l’outil Android : {e}"))?;
    let stdout = child.stdout.take().map(|stream| {
        let tx = tx.clone();
        thread::spawn(move || {
            let mut text = String::new();
            for line in std::io::BufRead::lines(std::io::BufReader::new(stream)).flatten() {
                if !line.trim().is_empty() {
                    let _ = tx.send(Event::Log(line.clone()));
                    text.push_str(&line);
                    text.push('\n');
                }
            }
            text
        })
    });
    let stderr = child.stderr.take().map(|stream| {
        let tx = tx.clone();
        thread::spawn(move || {
            let mut text = String::new();
            for line in std::io::BufRead::lines(std::io::BufReader::new(stream)).flatten() {
                if !line.trim().is_empty() {
                    let _ = tx.send(Event::Log(line.clone()));
                    text.push_str(&line);
                    text.push('\n');
                }
            }
            text
        })
    });
    if let Some(value) = input {
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(value.as_bytes())
                .map_err(|e| e.to_string())?;
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let stdout = stdout.and_then(|h| h.join().ok()).unwrap_or_default();
    let stderr = stderr.and_then(|h| h.join().ok()).unwrap_or_default();
    if !status.success() {
        return Err(if stderr.trim().is_empty() {
            format!("L’outil a échoué : {status}")
        } else {
            stderr.trim().to_owned()
        });
    }
    Ok(stdout)
}

fn managed_root() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
        .join("andros-vm")
}

pub fn provision(tx: &Sender<Event>) -> Result<PathBuf, String> {
    if !cfg!(target_os = "windows") {
        return Err("L’installation automatique est actuellement prévue pour Windows.".into());
    }
    let root = managed_root();
    let sdk = root.join("android-sdk");
    let runtime = root.join("runtime");
    let temp = root.join("downloads");
    for dir in [&sdk, &runtime, &temp] {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }

    let mut java = runtime.join("bin").join("java.exe");
    if !java.exists() {
        let archive = temp.join("jdk17.zip");
        download(
            JDK_URL,
            &archive,
            "Java 17 de Microsoft (environ 190 Mo)",
            tx,
        )?;
        let unpacked = temp.join("jdk-unpacked");
        if unpacked.exists() {
            fs::remove_dir_all(&unpacked).map_err(|e| e.to_string())?;
        }
        extract_zip(&archive, &unpacked)?;
        let extracted = fs::read_dir(&unpacked)
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .find(|entry| entry.path().is_dir())
            .ok_or("Dossier Java absent de l’archive.")?
            .path();
        if runtime.exists() {
            fs::remove_dir_all(&runtime).map_err(|e| e.to_string())?;
        }
        fs::rename(extracted, &runtime).map_err(|e| e.to_string())?;
        java = runtime.join("bin").join("java.exe");
        fs::remove_file(archive).ok();
        fs::remove_dir_all(unpacked).ok();
    }

    let android_cli = sdk
        .join("cmdline-tools")
        .join("latest")
        .join("bin")
        .join("android.exe");
    let avdmanager = sdk
        .join("cmdline-tools")
        .join("latest")
        .join("lib")
        .join("avdmanager-classpath.jar");
    if !android_cli.exists() || !avdmanager.exists() {
        let archive = temp.join("android-cli.zip");
        download(
            COMMAND_LINE_TOOLS_URL,
            &archive,
            "outils Android officiels",
            tx,
        )?;
        let unpacked = temp.join("tools-unpacked");
        if unpacked.exists() {
            fs::remove_dir_all(&unpacked).map_err(|e| e.to_string())?;
        }
        extract_zip(&archive, &unpacked)?;
        let source = unpacked.join("cmdline-tools");
        let target = sdk.join("cmdline-tools").join("latest");
        fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
        if target.exists() {
            fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
        }
        fs::rename(source, target).map_err(|e| e.to_string())?;
        fs::remove_file(archive).ok();
        fs::remove_dir_all(unpacked).ok();
    }

    log(
        tx,
        "Consentement aux licences Android confirmé dans AndroS…",
    );
    log(
        tx,
        "Installation de l’émulateur et de l’image Android 15 (plusieurs Go)…",
    );
    let mut install = hidden_command(&android_cli);
    install
        .args([
            format!("--sdk={}", sdk.display()),
            "sdk".into(),
            "install".into(),
            "--no-downgrade".into(),
            "emulator".into(),
            "platform-tools".into(),
            format!("platforms/android-{API_LEVEL}"),
            IMAGE_PACKAGE.replace(';', "/"),
        ])
        .env("ANDROID_SDK_ROOT", &sdk)
        .env("ANDROID_HOME", &sdk);
    run_streaming(&mut install, None, tx)?;

    let avd_name = "AndroS_API35";
    let avd_home = crate::avd::home();
    fs::create_dir_all(&avd_home).map_err(|e| e.to_string())?;
    if !avd_home.join(format!("{avd_name}.ini")).exists() {
        log(tx, "Création de l’appareil virtuel AndroS…");
        let classpath = sdk
            .join("cmdline-tools")
            .join("latest")
            .join("lib")
            .join("avdmanager-classpath.jar");
        let mut create = hidden_command(&java);
        create
            .args([
                format!(
                    "-Dcom.android.sdkmanager.toolsdir={}",
                    sdk.join("cmdline-tools").join("latest").display()
                ),
                "-classpath".into(),
                classpath.display().to_string(),
                "com.android.sdklib.tool.AvdManagerCli".into(),
                "create".into(),
                "avd".into(),
                "--name".into(),
                avd_name.into(),
                "--package".into(),
                IMAGE_PACKAGE.into(),
                "--force".into(),
            ])
            .env("ANDROID_SDK_ROOT", &sdk)
            .env("ANDROID_HOME", &sdk)
            .env("ANDROID_AVD_HOME", &avd_home);
        run_streaming(&mut create, Some("no\n"), tx)?;
    }
    let defaults = crate::avd::AvdConfig::default();
    let _ = crate::avd::save(avd_name, &defaults);
    log(tx, "La VM Android est prête.");
    Ok(sdk)
}

pub fn find_sdk() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(root) = std::env::var_os("ANDROID_SDK_ROOT") {
        candidates.push(PathBuf::from(root));
    }
    if let Some(root) = std::env::var_os("ANDROID_HOME") {
        candidates.push(PathBuf::from(root));
    }
    candidates.push(managed_root().join("android-sdk"));
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("Android").join("Sdk"));
    }
    candidates.into_iter().find(|p| {
        p.join("platform-tools/adb.exe").exists() && p.join("emulator/emulator.exe").exists()
    })
}

pub fn avd_environment(sdk: &Path) -> Vec<(String, String)> {
    vec![
        ("ANDROID_SDK_ROOT".into(), sdk.to_string_lossy().to_string()),
        ("ANDROID_HOME".into(), sdk.to_string_lossy().to_string()),
        (
            "ANDROID_AVD_HOME".into(),
            crate::avd::home().to_string_lossy().to_string(),
        ),
    ]
}
