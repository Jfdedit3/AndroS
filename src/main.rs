#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod avd;
mod process;
mod provision;

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_inner_size([980.0, 780.0])
            .with_min_inner_size([760.0, 620.0]),
        ..Default::default()
    };
    eframe::run_native(
        "AndroS",
        options,
        Box::new(|cc| Ok(Box::new(app::AndroSApp::new(cc)))),
    )
}
