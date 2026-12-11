# AndroS

AndroS est une application Windows native écrite en Rust. Elle installe le moteur Android officiel, gère les AVD et permet d’y installer des APK. Android Studio n’est pas requis.

## Utilisation

1. Télécharger `AndroS-Setup.exe` depuis l’artefact du workflow GitHub Actions.
2. Lancer le setup et suivre l’assistant d’installation. L’installation se fait dans le profil utilisateur, sans droits administrateur; le raccourci Bureau est optionnel.
3. Ouvrir AndroS, accepter les licences Android et cliquer sur **Installer la VM**.
4. Attendre le téléchargement du JDK 17 de Microsoft, des outils Android, de l’émulateur et de l’image Android 15 x86_64. Prévoir plusieurs Go d’espace libre.
5. Démarrer l’AVD depuis AndroS, puis installer un APK.

Les outils et l’image Android sont téléchargés dans `%APPDATA%\andros-vm`. Les données de la machine virtuelle sont stockées dans `Documents\AndroS\avd`.

Les paramètres comprennent la RAM, les cœurs CPU, la résolution, le stockage et le rendu GPU. Le profil Jeux applique un réglage de départ modifiable. La détection du PC lit le processeur, la RAM et les GPU sous Windows et applique des paramètres adaptés à l’AVD sélectionné. Le diagnostic d’accélération lance `emulator -accel-check`.

Le profil initial privilégie la stabilité : 2 Go de RAM, 2 cœurs, 720p et rendu GPU automatique. Au démarrage, AndroS borne aussi la RAM et les cœurs alloués afin de laisser des ressources à Windows.

L’accélération dépend de la virtualisation CPU activée dans l’UEFI, d’un hyperviseur Windows compatible et des pilotes graphiques. Le GPU hôte peut être remplacé par Automatique ou le rendu logiciel en cas d’incompatibilité.

## Développement

Installer Rust stable, puis lancer :

```powershell
cargo run
cargo build --release
```

Le binaire est produit dans `target\release\andros.exe`; Inno Setup génère `dist\AndroS-Setup.exe`. GitHub Actions construit le setup Windows sur chaque push vers `main`, pull request vers `main` et lancement manuel. Pour publier une version, pousser un tag `v*`.

## Notes

- L’image créée automatiquement est Android 15 officiel (Google APIs, x86_64).
- Les ROM LineageOS officielles visent des appareils précis; le démarrage d’une image PC communautaire nécessiterait un moteur distinct.
- La connexion Google au Play Store ou à un APK se fait dans Android. Une session Google du navigateur Windows ne peut pas être transférée au système Android invité.
