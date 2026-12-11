# AndroS

AndroS est une application de bureau Windows qui installe son moteur Android au premier lancement, démarre une machine virtuelle et installe des APK dedans. Android Studio n’est pas requis pour l’utilisateur.

## Installation côté utilisateur

1. Télécharger puis lancer l’installeur Windows d’AndroS.
2. Cocher l’acceptation des licences Android et cliquer sur **Installer la VM**.
3. Attendre le téléchargement du JDK 17 de Microsoft, des outils Android officiels, de l’émulateur et de l’image système Android 15 x86_64. Prévoir plusieurs Go d’espace libre.
4. Démarrer la VM dans AndroS, puis choisir un APK à installer.

Les outils et l’image Android sont téléchargés dans le dossier de données utilisateur AndroS. Les composants Android restent distribués par Google via le SDK Manager; AndroS ne les intègre pas à son installeur. Les licences Android doivent être acceptées avant leur installation. Le JDK est téléchargé séparément auprès de Microsoft pour que l’utilisateur n’ait pas à installer Java ou Android Studio.

Les machines virtuelles et leurs données sont conservées dans `Documents\AndroS\avd`. Au premier lancement de cette version, AndroS déplace les AVD déjà présents dans le dossier Android habituel vers ce dossier Documents, afin de garder leur état sans les recréer.

Pour démarrer un AVD, AndroS recherche automatiquement l’image système dans les SDK Android installés et utilise le SDK correspondant.

## Développement et création de l’installeur

Sur un poste de développement Windows avec Node.js 20 ou plus récent :

```powershell
npm install
npm start
```

Pour générer l’installeur NSIS :

```powershell
npm run dist:win
```

L’installeur de l’application est léger; les fichiers Android, téléchargés au premier démarrage, peuvent dépasser plusieurs Go.

GitHub Actions construit aussi l’installeur sur chaque push vers `main`, pull request vers `main` et lancement manuel. L’artefact Windows est disponible dans les résultats du workflow pendant 14 jours. Pour publier une version, pousser un tag au format `v*` (par exemple `v0.1.0`) : le workflow joint alors l’installeur à une GitHub Release.

## Périmètre actuel

- L’installation automatique crée un AVD Android 15 officiel (Google APIs, x86_64). Elle ne permet pas encore de choisir une ROM personnalisée.
- Les paramètres de la VM comprennent la RAM, le nombre de cœurs CPU, la résolution, la capacité de stockage et le moteur graphique. Le profil Jeux applique un préréglage ajustable en 720p avec le GPU hôte.
- La détection du PC lit le processeur, la RAM et le nom des cartes graphiques sous Windows, puis sélectionne et enregistre des réglages AVD en fonction des ressources détectées.
- Le bouton de vérification lance le diagnostic officiel `emulator -accel-check`; la virtualisation CPU doit être activée dans l’UEFI et un hyperviseur Windows compatible doit être disponible.
- Le profil Jeux peut améliorer le rendu lorsque l’accélération graphique fonctionne, mais les performances restent tributaires du GPU, du pilote et du jeu. L’option Automatique ou le moteur logiciel restent disponibles en cas de problème avec le GPU hôte.
- ADB installe les APK sur l’émulateur actif.
- L’image Android, l’émulateur et le JDK sont téléchargés séparément de l’installeur AndroS.
- Une connexion Google dans le navigateur AndroS ne peut pas ouvrir une session Google dans le système Android invité. Google ne fournit pas d’API publique pour convertir une connexion OAuth du PC en compte système Android; la connexion au Play Store ou à un APK reste à faire dans la VM.
- Les ROM LineageOS officielles sont publiées pour des modèles d’appareils précis, pas comme images génériques pour l’AVD x86_64. Il existe un build communautaire LineageOS 24 pour PC x86_64 au format ISO; son démarrage demanderait un moteur QEMU distinct de l’émulateur Android actuel.
