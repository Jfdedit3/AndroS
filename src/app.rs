use crate::{
    avd::{self, AvdConfig},
    process::hidden_command,
    provision,
};
use eframe::egui;
use std::{
    path::PathBuf,
    process::{Child, Stdio},
    sync::mpsc::{self, Receiver, Sender},
    thread,
    time::Duration,
};

pub(crate) enum Event {
    Log(String),
    Error(String),
    Refreshed(Option<PathBuf>, Vec<String>),
    Saved(AvdConfig),
    Installed(PathBuf, Vec<String>),
    Started(Child),
    HardwareApplied(Hardware, AvdConfig),
    Acceleration(bool, String),
    Done,
}

#[derive(Clone, Debug)]
pub(crate) struct Hardware {
    cpu: String,
    logical_cores: u32,
    ram_mb: u32,
    gpus: Vec<String>,
}

pub struct AndroSApp {
    tx: Sender<Event>,
    rx: Receiver<Event>,
    sdk: Option<PathBuf>,
    avds: Vec<String>,
    selected_avd: String,
    config: AvdConfig,
    license_accepted: bool,
    busy: bool,
    vm: Option<Child>,
    logs: Vec<String>,
}

impl AndroSApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        cc.egui_ctx.set_visuals(egui::Visuals::dark());
        let (tx, rx) = mpsc::channel();
        let mut app = Self {
            tx,
            rx,
            sdk: provision::find_sdk(),
            avds: Vec::new(),
            selected_avd: String::new(),
            config: AvdConfig::default(),
            license_accepted: false,
            busy: false,
            vm: None,
            logs: vec!["Prêt. Configure le SDK et démarre un AVD.".into()],
        };
        app.refresh();
        app
    }

    fn log(&mut self, message: impl Into<String>) {
        let message = message.into();
        let line = format!("{}  {message}", chrono_like_time());
        self.logs.push(line);
        if self.logs.len() > 500 {
            self.logs.drain(..100);
        }
    }

    fn spawn_job(&self, job: impl FnOnce(Sender<Event>) + Send + 'static) {
        let tx = self.tx.clone();
        thread::spawn(move || job(tx));
    }

    fn refresh(&mut self) {
        if self.busy {
            return;
        }
        self.busy = true;
        let sdk = self.sdk.clone().or_else(provision::find_sdk);
        self.spawn_job(move |tx| {
            let names = if let Some(ref path) = sdk {
                let mut cmd = hidden_command(path.join("emulator").join("emulator.exe"));
                cmd.arg("-list-avds");
                for (k, v) in provision::avd_environment(path) {
                    cmd.env(k, v);
                }
                cmd.output()
                    .ok()
                    .filter(|o| o.status.success())
                    .and_then(|o| String::from_utf8(o.stdout).ok())
                    .map(|s| {
                        s.lines()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                avd::list().unwrap_or_default()
            };
            let _ = tx.send(Event::Refreshed(sdk, names));
            let _ = tx.send(Event::Done);
        });
    }

    fn load_config(&mut self) {
        if self.selected_avd.is_empty() {
            return;
        }
        match avd::read(&self.selected_avd) {
            Ok(config) => self.config = config,
            Err(error) => self.log(format!(
                "Lecture de la configuration AVD impossible : {error}"
            )),
        }
    }

    fn install_engine(&mut self) {
        if !self.license_accepted {
            self.log("Coche la case d’acceptation des licences Android avant l’installation.");
            return;
        }
        if self.busy {
            return;
        }
        self.busy = true;
        self.log("Installation du moteur Android…");
        self.spawn_job(move |tx| {
            match provision::provision(&tx) {
                Ok(sdk) => {
                    let avds = list_avds(&sdk).unwrap_or_default();
                    let _ = tx.send(Event::Installed(sdk, avds));
                }
                Err(error) => {
                    let _ = tx.send(Event::Error(error));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn save_settings(&mut self) {
        if self.busy || self.selected_avd.is_empty() {
            return;
        }
        self.busy = true;
        let name = self.selected_avd.clone();
        let config = self.config.clone();
        self.spawn_job(move |tx| {
            match avd::save(&name, &config) {
                Ok(config) => {
                    let _ = tx.send(Event::Saved(config));
                }
                Err(error) => {
                    let _ = tx.send(Event::Error(error));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn detect_and_configure(&mut self) {
        if self.busy || self.sdk.is_none() || self.selected_avd.is_empty() {
            return;
        }
        self.busy = true;
        let name = self.selected_avd.clone();
        let storage = self.config.storage_gb;
        self.spawn_job(move |tx| {
            let hardware = detect_hardware();
            let mut config = recommend(&hardware);
            config.storage_gb = storage;
            match avd::save(&name, &config) {
                Ok(saved) => {
                    let _ = tx.send(Event::HardwareApplied(hardware, saved));
                }
                Err(error) => {
                    let _ = tx.send(Event::Error(error));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn check_acceleration(&mut self) {
        if self.busy {
            return;
        }
        let Some(sdk) = self.sdk.clone() else {
            self.log("Installe le SDK Android ou choisis un SDK existant.");
            return;
        };
        self.busy = true;
        self.spawn_job(move |tx| {
            let emulator = sdk.join("emulator").join("emulator.exe");
            match hidden_command(emulator).arg("-accel-check").output() {
                Ok(output) => {
                    let text = format!(
                        "{} {}",
                        String::from_utf8_lossy(&output.stdout),
                        String::from_utf8_lossy(&output.stderr)
                    )
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                    let ready = text.to_lowercase().contains("installed and usable")
                        || text.to_lowercase().contains("is usable");
                    let _ = tx.send(Event::Acceleration(
                        ready,
                        if text.is_empty() {
                            format!("Commande terminée avec le code {}.", output.status)
                        } else {
                            text
                        },
                    ));
                }
                Err(error) => {
                    let _ = tx.send(Event::Acceleration(false, error.to_string()));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn start_vm(&mut self) {
        if self.busy || self.vm.is_some() || self.selected_avd.is_empty() {
            return;
        }
        let Some(sdk) = self.sdk.clone() else {
            self.log("Le SDK Android est introuvable.");
            return;
        };
        self.busy = true;
        let name = self.selected_avd.clone();
        let config = self.config.clone();
        let sdk = resolve_sdk_for_avd(&name, sdk);
        self.log(format!("Démarrage de {name}…"));
        self.spawn_job(move |tx| {
            let requested = config.clone();
            let config = match avd::prepare_for_start(&name, &config) {
                Ok(config) => config,
                Err(error) => {
                    let _ = tx.send(Event::Error(error));
                    let _ = tx.send(Event::Done);
                    return;
                }
            };
            if config.ram_mb != requested.ram_mb
                || config.cores != requested.cores
                || config.gpu_mode != requested.gpu_mode
            {
                let _ = tx.send(Event::Log(format!(
                    "Réglages limités pour préserver Windows : {} Mo RAM, {} cœurs, GPU {}.",
                    config.ram_mb, config.cores, config.gpu_mode
                )));
            }
            let emulator = sdk.join("emulator").join("emulator.exe");
            let mut cmd = hidden_command(emulator);
            cmd.arg("-avd").arg(&name).arg("-gpu").arg(&config.gpu_mode);
            for (k, v) in provision::avd_environment(&sdk) {
                cmd.env(k, v);
            }
            match cmd.spawn() {
                Ok(child) => {
                    let _ = tx.send(Event::Started(child));
                    let _ = tx.send(Event::Log(format!(
                        "AVD démarré avec le moteur graphique {}.",
                        config.gpu_mode
                    )));
                    report_data_size(&sdk, config.storage_gb, tx.clone());
                }
                Err(error) => {
                    let _ = tx.send(Event::Error(format!(
                        "Démarrage de l’émulateur impossible : {error}"
                    )));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn stop_vm(&mut self) {
        if self.busy || self.vm.is_none() {
            return;
        }
        let Some(sdk) = self.sdk.clone() else {
            return;
        };
        self.busy = true;
        self.spawn_job(move |tx| {
            let adb = sdk.join("platform-tools").join("adb.exe");
            let mut cmd = hidden_command(adb);
            cmd.args(["-e", "emu", "kill"]);
            for (k, v) in provision::avd_environment(&sdk) {
                cmd.env(k, v);
            }
            match cmd.output() {
                Ok(out) if out.status.success() => {
                    let _ = tx.send(Event::Log("Arrêt demandé à l’émulateur.".into()));
                }
                Ok(out) => {
                    let _ = tx.send(Event::Error(format!(
                        "ADB n’a pas arrêté l’émulateur : {}",
                        String::from_utf8_lossy(&out.stderr)
                    )));
                }
                Err(e) => {
                    let _ = tx.send(Event::Error(e.to_string()));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn install_apk(&mut self) {
        if self.busy || self.vm.is_none() {
            return;
        }
        let Some(file) = rfd::FileDialog::new()
            .add_filter("Application Android", &["apk"])
            .pick_file()
        else {
            return;
        };
        let Some(sdk) = self.sdk.clone() else {
            return;
        };
        self.busy = true;
        self.spawn_job(move |tx| {
            let mut cmd = hidden_command(sdk.join("platform-tools").join("adb.exe"));
            cmd.args(["-e", "install", "-r"]).arg(&file);
            for (k, v) in provision::avd_environment(&sdk) {
                cmd.env(k, v);
            }
            match cmd.output() {
                Ok(out) if out.status.success() => {
                    let _ = tx.send(Event::Log(format!(
                        "APK installé : {}",
                        file.file_name().unwrap_or_default().to_string_lossy()
                    )));
                }
                Ok(out) => {
                    let _ = tx.send(Event::Error(format!(
                        "Installation APK échouée : {}",
                        String::from_utf8_lossy(&out.stderr)
                    )));
                }
                Err(error) => {
                    let _ = tx.send(Event::Error(error.to_string()));
                }
            }
            let _ = tx.send(Event::Done);
        });
    }

    fn process_events(&mut self) {
        while let Ok(event) = self.rx.try_recv() {
            match event {
                Event::Log(message) => self.log(message),
                Event::Error(message) => self.log(format!("Erreur : {message}")),
                Event::Refreshed(sdk, avds) => {
                    self.sdk = sdk;
                    if !avds.contains(&self.selected_avd) {
                        self.selected_avd = avds.first().cloned().unwrap_or_default();
                    }
                    self.avds = avds;
                    if !self.selected_avd.is_empty() {
                        self.load_config();
                    }
                }
                Event::Saved(config) => {
                    self.config = config;
                    self.log("Paramètres de la VM enregistrés.");
                }
                Event::Installed(sdk, avds) => {
                    self.sdk = Some(sdk);
                    self.avds = avds;
                    self.selected_avd = self.avds.first().cloned().unwrap_or_default();
                    if !self.selected_avd.is_empty() {
                        self.load_config();
                    }
                }
                Event::Started(child) => {
                    self.vm = Some(child);
                    self.log("Fenêtre de la VM Android lancée.");
                }
                Event::HardwareApplied(hw, config) => {
                    self.config = config;
                    self.log(format!("PC détecté : {} | {} threads | {:.1} Go RAM | GPU : {}. Profil enregistré : {} Mo, {} cœurs, {}x{}, rendu {}.",
                        hw.cpu, hw.logical_cores, hw.ram_mb as f32 / 1024.0,
                        if hw.gpus.is_empty() { "non identifié".into() } else { hw.gpus.join(", ") },
                        self.config.ram_mb, self.config.cores, self.config.width, self.config.height, self.config.gpu_mode));
                }
                Event::Acceleration(ready, details) => {
                    if ready {
                        self.log(format!("Virtualisation matérielle prête : {details}"));
                    } else {
                        self.log(format!("Virtualisation matérielle indisponible : {details}. Vérifie VT-x/AMD-V dans l’UEFI et Windows Hypervisor Platform."));
                    }
                }
                Event::Done => self.busy = false,
            }
        }
    }

    fn draw_setup(&mut self, ui: &mut egui::Ui) {
        card(ui, |ui| {
            ui.horizontal(|ui| {
                ui.vertical(|ui| { ui.small("PREMIÈRE INSTALLATION"); ui.heading("Moteur de VM Android"); });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.add_enabled(!self.busy, egui::Button::new("Choisir SDK")).clicked() {
                        if let Some(path) = rfd::FileDialog::new().pick_folder() {
                            if path.join("platform-tools/adb.exe").exists() && path.join("emulator/emulator.exe").exists() {
                                self.sdk = Some(path); self.refresh();
                            } else { self.log("Ce dossier ne contient pas platform-tools\\adb.exe et emulator\\emulator.exe."); }
                        }
                    }
                });
            });
            ui.label("AndroS télécharge les outils Android officiels, Java et une image Android 15 (x86_64). Prévois plusieurs Go d’espace libre.");
            ui.add_space(6.0);
            ui.label(
                egui::RichText::new(
                    self.sdk
                        .as_ref()
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|| "Moteur non installé".into()),
                )
                .monospace()
                .color(egui::Color32::LIGHT_BLUE),
            );
            ui.horizontal(|ui| {
                ui.checkbox(
                    &mut self.license_accepted,
                    "J’accepte les licences Google des outils et de l’image Android.",
                );
                if ui.small_button("Lire les conditions").clicked() {
                    let _ = open::that("https://developer.android.com/studio/terms");
                }
            });
            if ui
                .add_enabled(
                    !self.busy,
                    egui::Button::new(if self.sdk.is_some() {
                        "Installer / réparer le moteur"
                    } else {
                        "Installer la VM"
                    }),
                )
                .clicked()
            {
                self.install_engine();
            }
        });
    }

    fn draw_vm(&mut self, ui: &mut egui::Ui) {
        card(ui, |ui| {
            ui.horizontal(|ui| {
                ui.vertical(|ui| {
                    ui.small("MACHINE VIRTUELLE");
                    ui.heading("Appareil Android");
                });
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(if self.vm.is_some() {
                        "En marche"
                    } else {
                        "Arrêtée"
                    });
                });
            });
            ui.horizontal(|ui| {
                ui.label("Appareil virtuel");
                let old = self.selected_avd.clone();
                egui::ComboBox::from_id_salt("avd-picker")
                    .selected_text(if self.selected_avd.is_empty() {
                        "Aucun AVD"
                    } else {
                        &self.selected_avd
                    })
                    .show_ui(ui, |ui| {
                        for avd in &self.avds {
                            ui.selectable_value(&mut self.selected_avd, avd.clone(), avd);
                        }
                    });
                if ui
                    .add_enabled(!self.busy, egui::Button::new("Actualiser"))
                    .clicked()
                {
                    self.refresh();
                }
                if old != self.selected_avd {
                    self.load_config();
                }
            });
            ui.label(
                egui::RichText::new(format!("Données de la VM : {}", avd::home().display()))
                    .small()
                    .weak(),
            );
            ui.horizontal(|ui| {
                if ui
                    .add_enabled(
                        !self.busy && !self.selected_avd.is_empty(),
                        egui::Button::new("Vérifier la virtualisation"),
                    )
                    .clicked()
                {
                    self.check_acceleration();
                }
                if ui
                    .add_enabled(
                        !self.busy && self.sdk.is_some() && !self.selected_avd.is_empty(),
                        egui::Button::new("Détecter et régler le PC"),
                    )
                    .clicked()
                {
                    self.detect_and_configure();
                }
            });
            ui.horizontal(|ui| {
                if ui
                    .add_enabled(
                        !self.busy && self.vm.is_none() && !self.selected_avd.is_empty(),
                        egui::Button::new("Démarrer la VM"),
                    )
                    .clicked()
                {
                    self.start_vm();
                }
                if ui
                    .add_enabled(
                        !self.busy && self.vm.is_some(),
                        egui::Button::new("Arrêter"),
                    )
                    .clicked()
                {
                    self.stop_vm();
                }
                if ui
                    .add_enabled(
                        !self.busy && self.vm.is_some(),
                        egui::Button::new("Installer un APK"),
                    )
                    .clicked()
                {
                    self.install_apk();
                }
            });
            ui.separator();
            ui.collapsing("Paramètres Android", |ui| self.draw_settings(ui));
        });
    }

    fn draw_settings(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label("Profil");
            egui::ComboBox::from_id_salt("profile")
                .selected_text(if self.config.performance_profile == "games" {
                    "Jeux"
                } else {
                    "Personnalisé"
                })
                .show_ui(ui, |ui| {
                    if ui
                        .selectable_label(
                            self.config.performance_profile == "custom",
                            "Personnalisé",
                        )
                        .clicked()
                    {
                        self.config.performance_profile = "custom".into();
                    }
                    if ui
                        .selectable_label(
                            self.config.performance_profile == "games",
                            "Jeux (GPU automatique)",
                        )
                        .clicked()
                    {
                        let (max_ram, max_cores) = avd::limits();
                        self.config.performance_profile = "games".into();
                        self.config.ram_mb = 4096.min(max_ram);
                        self.config.cores = 4.min(max_cores);
                        self.config.width = 720;
                        self.config.height = 1280;
                        self.config.density = 320;
                        self.config.gpu_mode = "auto".into();
                    }
                });
        });
        egui::Grid::new("settings-grid")
            .num_columns(2)
            .spacing([20.0, 9.0])
            .show(ui, |ui| {
                ui.label("RAM (Mo)");
                ui.add(
                    egui::DragValue::new(&mut self.config.ram_mb)
                        .range(1024..=65536)
                        .speed(512),
                );
                ui.end_row();
                ui.label("Cœurs CPU");
                ui.add(egui::DragValue::new(&mut self.config.cores).range(1..=64));
                ui.end_row();
                ui.label("Résolution");
                egui::ComboBox::from_id_salt("resolution")
                    .selected_text(format!("{} × {}", self.config.width, self.config.height))
                    .show_ui(ui, |ui| {
                        for (w, h, d) in [(720, 1280, 320), (1080, 1920, 420), (1440, 2560, 560)] {
                            if ui
                                .selectable_label(
                                    (self.config.width, self.config.height, self.config.density)
                                        == (w, h, d),
                                    format!("{w} × {h}"),
                                )
                                .clicked()
                            {
                                self.config.width = w;
                                self.config.height = h;
                                self.config.density = d;
                                self.config.performance_profile = "custom".into();
                            }
                        }
                    });
                ui.end_row();
                ui.label("Stockage maximum");
                egui::ComboBox::from_id_salt("storage")
                    .selected_text(format!("{} Go", self.config.storage_gb))
                    .show_ui(ui, |ui| {
                        for size in [8, 16, 32, 64] {
                            if ui
                                .selectable_value(
                                    &mut self.config.storage_gb,
                                    size,
                                    format!("{size} Go"),
                                )
                                .clicked()
                            {
                                self.config.performance_profile = "custom".into();
                            }
                        }
                    });
                ui.end_row();
                ui.label("Rendu graphique");
                egui::ComboBox::from_id_salt("gpu-mode")
                    .selected_text(gpu_label(&self.config.gpu_mode))
                    .show_ui(ui, |ui| {
                        for (mode, label) in [
                            ("auto", "Automatique"),
                            ("host", "GPU du PC"),
                            ("swiftshader_indirect", "Logiciel (compatibilité)"),
                        ] {
                            if ui
                                .selectable_label(self.config.gpu_mode == mode, label)
                                .clicked()
                            {
                                self.config.gpu_mode = mode.into();
                                self.config.performance_profile = "custom".into();
                            }
                        }
                    });
                ui.end_row();
            });
        ui.horizontal(|ui| {
            if ui
                .add_enabled(
                    !self.busy && self.vm.is_none() && !self.selected_avd.is_empty(),
                    egui::Button::new("Appliquer les paramètres"),
                )
                .clicked()
            {
                self.save_settings();
            }
            ui.label("Les modifications s’appliquent au prochain démarrage.");
        });
    }

    fn draw_logs(&mut self, ui: &mut egui::Ui) {
        card(ui, |ui| {
            ui.horizontal(|ui| {
                ui.heading("Journal");
                if ui.small_button("Effacer").clicked() {
                    self.logs.clear();
                }
            });
            egui::ScrollArea::vertical()
                .max_height(155.0)
                .stick_to_bottom(true)
                .show(ui, |ui| {
                    for line in &self.logs {
                        ui.label(
                            egui::RichText::new(line)
                                .monospace()
                                .size(11.0)
                                .color(egui::Color32::from_rgb(185, 195, 207)),
                        );
                    }
                });
        });
    }
}

impl eframe::App for AndroSApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.process_events();
        if let Some(vm) = self.vm.as_mut() {
            match vm.try_wait() {
                Ok(Some(status)) => {
                    let _ = self.vm.take();
                    self.log(if status.success() {
                        "La machine virtuelle est arrêtée.".into()
                    } else {
                        format!("L’émulateur a quitté avec le code {status}.")
                    });
                }
                Err(error) => {
                    let _ = self.vm.take();
                    self.log(format!(
                        "Lecture de l’état de l’émulateur impossible : {error}"
                    ));
                }
                _ => {}
            }
        }
        egui::CentralPanel::default().show(ctx, |ui| {
            egui::ScrollArea::vertical().show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(
                        egui::RichText::new("A")
                            .size(30.0)
                            .strong()
                            .color(egui::Color32::from_rgb(165, 240, 92)),
                    );
                    ui.vertical(|ui| {
                        ui.small("ANDROID VIRTUAL DEVICE");
                        ui.heading("AndroS");
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.label("WINDOWS · RUST");
                    });
                });
                ui.add_space(10.0);
                self.draw_setup(ui);
                self.draw_vm(ui);
                self.draw_logs(ui);
                ui.vertical_centered(|ui| {
                    ui.small("Les images Android et APK restent sur cet ordinateur.")
                });
            });
        });
        ctx.request_repaint_after(Duration::from_millis(250));
    }
}

impl Drop for AndroSApp {
    fn drop(&mut self) {
        if let Some(child) = self.vm.as_mut() {
            let _ = child.kill();
        }
    }
}

fn card(ui: &mut egui::Ui, content: impl FnOnce(&mut egui::Ui)) {
    egui::Frame::group(ui.style())
        .inner_margin(egui::Margin::same(14))
        .show(ui, |ui| content(ui));
    ui.add_space(8.0);
}

fn gpu_label(mode: &str) -> &'static str {
    match mode {
        "host" => "GPU du PC",
        "swiftshader_indirect" => "Logiciel (compatibilité)",
        _ => "Automatique",
    }
}

fn chrono_like_time() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!(
        "{:02}:{:02}:{:02}",
        (seconds / 3600) % 24,
        (seconds / 60) % 60,
        seconds % 60
    )
}

fn list_avds(sdk: &PathBuf) -> Result<Vec<String>, String> {
    let mut command = hidden_command(sdk.join("emulator").join("emulator.exe"));
    command.arg("-list-avds");
    for (k, v) in provision::avd_environment(sdk) {
        command.env(k, v);
    }
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect())
}

fn resolve_sdk_for_avd(name: &str, fallback: PathBuf) -> PathBuf {
    let Ok(sysdir) = avd::image_sysdir(name) else {
        return fallback;
    };
    let mut candidates = vec![fallback.clone()];
    if let Some(path) = provision::find_sdk() {
        candidates.push(path);
    }
    if let Some(home) = std::env::var_os("ANDROID_HOME") {
        candidates.push(PathBuf::from(home));
    }
    if let Some(root) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(root).join("Android").join("Sdk"));
    }
    for candidate in candidates {
        let image = PathBuf::from(&sysdir);
        let path = if image.is_absolute() {
            image
        } else {
            candidate.join(image)
        };
        if path.exists() {
            return candidate;
        }
    }
    fallback
}

fn run_powershell(command: &str) -> String {
    hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", command])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .unwrap_or_default()
}

fn detect_hardware() -> Hardware {
    let cpu = run_powershell(
        "Get-CimInstance Win32_Processor | Select-Object -First 1 -ExpandProperty Name",
    );
    let ram = run_powershell(
        "[math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB)",
    )
    .parse()
    .unwrap_or(8192);
    let gpu_text =
        run_powershell("Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }");
    let gpus = gpu_text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    Hardware {
        cpu: if cpu.is_empty() {
            "Processeur inconnu".into()
        } else {
            cpu
        },
        logical_cores: std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(1),
        ram_mb: ram,
        gpus,
    }
}

fn recommend(hw: &Hardware) -> AvdConfig {
    let max_ram = avd::limits().0;
    let desired_ram = if hw.ram_mb >= 12 * 1024 {
        6144
    } else if hw.ram_mb >= 8 * 1024 {
        4096
    } else if hw.ram_mb >= 6 * 1024 {
        3072
    } else {
        2048
    };
    let dedicated = hw.gpus.iter().any(|g| {
        let gpu = g.to_lowercase();
        gpu.contains("nvidia geforce") || gpu.contains("radeon rx") || gpu.contains("intel arc")
    });
    AvdConfig {
        ram_mb: desired_ram.min(max_ram).max(1024),
        cores: 4.min(hw.logical_cores.saturating_sub(2).max(1)),
        width: if dedicated { 1080 } else { 720 },
        height: if dedicated { 1920 } else { 1280 },
        density: if dedicated { 420 } else { 320 },
        storage_gb: 8,
        gpu_mode: "auto".into(),
        performance_profile: "games".into(),
    }
}

fn report_data_size(sdk: &PathBuf, expected: u32, tx: Sender<Event>) {
    let adb = sdk.join("platform-tools").join("adb.exe");
    let env = provision::avd_environment(sdk);
    for _ in 0..60 {
        let mut command = hidden_command(&adb);
        command.args(["-e", "shell", "getprop", "sys.boot_completed"]);
        for (k, v) in &env {
            command.env(k, v);
        }
        if command
            .output()
            .ok()
            .filter(|o| String::from_utf8_lossy(&o.stdout).trim() == "1")
            .is_some()
        {
            break;
        }
        thread::sleep(Duration::from_secs(2));
    }
    let mut command = hidden_command(&adb);
    command.args(["-e", "shell", "df", "-k", "/data"]);
    for (k, v) in env {
        command.env(k, v);
    }
    let output = command
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let row = output
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>())
        .find(|cols| {
            cols.last()
                .is_some_and(|p| *p == "/data" || p.starts_with("/data/"))
        });
    if let Some(cols) = row {
        if let Some(kb) = cols.get(1).and_then(|v| v.parse::<f64>().ok()) {
            let actual = kb / 1024.0 / 1024.0;
            let _ = tx.send(Event::Log(format!(
                "Android indique {actual:.1} Go pour /data (profil AVD : {expected} Go)."
            )));
            return;
        }
    }
    let _ = tx.send(Event::Log(format!(
        "Impossible de lire la taille de /data : {}",
        output.trim()
    )));
}
