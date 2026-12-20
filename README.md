# ATLAS — Simulated Vision-Guided Insect Tracker

**AIE401 · Simulation 04 · v1.0.0**

A dependency-free, bilingual (English / French) field-lab console that detects, tracks and
centres flying insects with a simulated pan-tilt camera. The world is rendered procedurally into
a simulated sensor; the detector reads the rendered pixels, never the simulator's ground truth.
Every number shown in the interface is measured online by the same code that drives the station.

[English](#english) · [Français](#français)

![ATLAS station](media/poster-en.png)

---

## English

### At a glance

| Result | Value | Conditions |
| --- | --- | --- |
| Detection precision / recall | **0.922 / 0.879** | 20 s reference meadow run, IoU 0.5 |
| Detection F1 / mAP@0.5 | **0.900 / 0.868** | same run |
| Tracking MOTA / MOTP | **0.837 / 0.128°** | same run, all in-frame subjects |
| Identity switches | **0** | same run |
| Target lock ratio | **92.2 %** | within 5 % of field width on both axes |
| Mean centre error | **31.0 px** | 1440 × 810 display |
| Settle time / overshoot | **500 ms / 5.8 %** | first sustained lock after acquisition |
| Detector processing | **≈ 27–34 ms** | 480 × 270 working image, CPU only |
| Display rate | **≈ 16 fps headed / 9 fps headless** | 1280 × 720 sensor, 1440 × 810 canvas |

### Quick start

Requirements: **Node.js 20 or newer**. There are no runtime dependencies and no build step.

```bash
cd C:\Insect_Tracker
npm start
```

Open <http://127.0.0.1:4173>. The splash screen builds the background plate for about one second,
then the station starts tracking. Press **Enter** or click **Enter the station**.

Deterministic entry points:

- `http://127.0.0.1:4173/?lang=en` — force English
- `http://127.0.0.1:4173/?lang=fr` — force French
- `http://127.0.0.1:4173/?source=camera` — start with the live webcam (permission prompt after clicking **Enter the station**)
- `http://127.0.0.1:4173/dossier.html` — project dossier (13 sections, bilingual, printable)

Recorded walkthroughs: [English demo](media/demo-en.webm) · [French demo](media/demo-fr.webm).
Both are 1–2 minutes at 1440 × 900 and are embedded in the dossier.

The server is a small built-in static server. Any static file server works, but the app must be
served over HTTP because it uses ES modules; opening `index.html` from `file://` will not run.

### What the station does

1. **Renders a world.** A 4096 × 2048 equirectangular field is generated from a scenario seed:
   sky gradient, terrain, foliage, flowers, structure and moving foreground occluders.
2. **Simulates a camera.** Pan and tilt are constrained, rate-limited and latency-aware. Insects
   are projected from world angles into the current field of view, with perspective, wing motion,
   motion blur, depth, lighting gain, noise and vignetting. Low light changes gain, contrast and
   noise; the night scenario switches to an IR-style presentation.
3. **Detects in image space.** The sensor is re-rendered at 480 × 270. An exact background plate is
   subtracted, the maximum colour residual is thresholded (threshold depends on light level),
   morphology cleans the mask, connected components become boxes, and shape / area / confidence
   gates plus NMS reject clutter. Modes: **Hybrid**, **Motion** and an explicitly labelled
   **Oracle** reference mode. Hybrid is the default and the only mode used for reported results.
4. **Tracks multiple subjects.** Constant-velocity Kalman filters in azimuth/elevation, Hungarian
   assignment with colour and size costs, and a SORT-style lifecycle (`tentative → confirmed →
   coasting → lost`). Process noise is an acceleration spectral density, which lets tracks turn
   between frames instead of locking onto stale velocity.
5. **Controls the mount.** Separate pan and tilt PID loops with filtered derivative, conditional
   anti-windup, deadband, velocity feed-forward and latency-aware prediction. The actuator enforces
   speed, acceleration and travel limits, so commands cannot teleport the camera.
6. **Measures itself.** Precision, recall, F1, AP@0.5, mean IoU, MOTA, MOTP, ID switches, lock
   ratio, centre error, settle time, overshoot, processing latency and display/detection rates are
   computed online against the simulator's ground truth, which is used only as a referee.

With **Live camera** selected in panel 02, steps 3 to 6 run unchanged on real webcam frames:
the background is learned from the camera during calibration, and the virtual pan-tilt drives a
digital crop inside the live frame so the selected object stays centred. See
[Live camera](#live-camera-real-webcam) below.

### Interface tour

The desktop console is organised into six numbered panels:

| Panel | What it controls |
| --- | --- |
| **01 Scene** | Scenario, seed, insect population, wind, occlusion, regenerate/reset |
| **02 Sensor** | Image source (simulation / live camera), capture resolution, sensor rate, field of view, exposure/light, gain, IR |
| **03 Target** | Target policy, selected subject, lock state, predicted kinematics, manual pick |
| **04 Control** | PID preset and gains, feed-forward, deadband, actuator limits, mount state |
| **05 Detector** | Detection mode, sensitivity, area gates, background model, track list |
| **06 Telemetry** | Live metric cards, trend charts, event log, latency and frame rate |

The viewport shows the simulated sensor with amber ground-truth boxes, cyan tracks, the selected
target, the lock box, the pan-tilt reticle and a heads-up telemetry strip. **Focus mode** hides the
side rails for a clean demonstration view. **Snapshot** downloads a PNG; **Record** captures the
viewport canvas to WebM through `MediaRecorder`.

### Scenarios

| Scenario | Light | Occlusion | Subjects | Purpose |
| --- | --- | --- | --- | --- |
| Wildflower meadow | 0.88 | 0.18 | 3 | Reference daylight, small fast subjects |
| Hedge | 0.52 | 0.46 | 5 | Heavy occlusion and clutter |
| Dusk | 0.32 | 0.24 | 3 | Low contrast and long shadows |
| Night bloom | 0.09 | 0.16 | 2 | Low light / IR presentation |
| Greenhouse row | 0.72 | 0.10 | 4 | Structured repetitive clutter |
| Lab bench | 0.96 | 0.00 | 2 | Clean control condition |

Species differ in size, speed, agility, wing beat and colour: bee, moth, fly, butterfly and
hoverfly. Their rendered wing extents are matched by the ground-truth boxes, so detection scores
are not inflated by a mismatch between drawing and annotation.

### Detector modes

- **Hybrid** (default) — background-plate residual plus motion support. Used for all reported
  detection and tracking metrics.
- **Motion** — frame-difference support with a decaying background model; useful to show the cost
  of a weaker detector.
- **Oracle** — boxes taken from the simulation. Clearly labelled in the UI; useful only to isolate
  tracker and controller behaviour. Never used for reported performance.

### Live camera (real webcam)

- Panel **02 Sensor → Image source** switches between the simulated world and your webcam
  (`getUserMedia`, user gesture required, everything stays local — no upload).
- The same Hybrid/Motion detector, Kalman tracker and PID controller then run on live frames at
  480 × 270: the background is learned from the camera itself during calibration (hold still for
  ~1 s), and a larger blob profile accepts hands, toys or a person close to the lens.
- The webcam cannot physically pan, so the virtual pan-tilt drives a **digital crop** inside the
  full frame (120° × 67.5° world, cropped to the selected field of view) — the view recentres on
  the selected object exactly as in simulation. Click a box to follow that object.
- There is no ground-truth referee on a real camera, so F1 / mAP / MOTA cards show "—" while
  centre-error and lock metrics keep measuring the tracked object. Oracle mode is unavailable live.
- HTTPS or `localhost` is required for camera access; on refusal the station stays in simulation.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Pause / resume |
| `R` | Reset the current run |
| `T` | Select the next confirmed target |
| `G` | Toggle ground-truth overlay |
| `D` | Toggle detection overlay |
| `O` | Toggle all overlays |
| `F` | Focus mode |
| `S` | PNG snapshot |
| `L` | Switch English / French |
| `1`–`6` | Switch scenario |
| `?` | Open the operator guide |

### Results

Per-scenario sweep, 16 s each, hybrid detector, IoU 0.5:

| Scenario | Precision | Recall | F1 | mAP@0.5 | MOTA | IDSW |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Meadow | 0.916 | 0.869 | 0.892 | 0.859 | 0.792 | 0 |
| Hedge | 0.990 | 0.963 | 0.976 | 0.960 | 0.922 | 0 |
| Dusk | 1.000 | 0.882 | 0.937 | 0.881 | 0.924 | 0 |
| Night | 1.000 | 0.965 | 0.982 | 0.960 | 0.946 | 0 |
| Greenhouse | 0.971 | 0.914 | 0.942 | 0.899 | 0.882 | 1 |

The stricter 20 s reference meadow run gives precision 0.922, recall 0.879, F1 0.900,
mAP@0.5 0.868, mean matched IoU 0.701, MOTA 0.837, MOTP 0.128° and zero identity switches.
The gap between the two views is explained by the meadow seed and by the fact that tracking is
scored against every in-frame subject, including occluded ones, while detection is scored against
visible subjects at the detector timestamp.

Control reference: lock 92.2 %, mean centre error 31.0 px, RMSE 59.7 px, settle 500 ms,
overshoot 5.8 %, mean horizontal bias −16.2 px and zero losses. `Settle` is the time from
acquisition to the first sustained lock; `overshoot` is the peak excursion beyond centre after the
first crossing, relative to the initial error.

### Tests

```bash
npm test              # 67 Node unit tests, no browser required
npm run test:e2e      # 48 Playwright acceptance checks
```

The browser suite (26 tests) runs inside the app: click **Self-tests** in the header or press the
tests button. It covers geometry, Kalman filters, Hungarian assignment, PID behaviour, tracker
lifecycle, detector pipeline, metrics, i18n parity and rendering smoke paths. The Node suite adds
brute-force assignment checks, scene determinism and dictionary parity. The end-to-end suite drives
the real interface through splash, calibration, live metrics, language switching, scenario changes,
help, all 26 self-tests, PNG snapshot, WebM recording, focus mode and the dossier.

For the E2E suite, install Playwright once:

```bash
pip install playwright
python -m playwright install chromium
```

The E2E runner starts `server.js` automatically when port 4173 is free and stops it afterwards.

The recorded demos can be regenerated with `npm run demo:en` and `npm run demo:fr`. Those two
scripts are the only optional tooling: they need Playwright, Chromium and ffmpeg. They are not
required to run the application or the test suites.

### Performance notes

Measured in Chromium on the development machine with a 1440 × 900 viewport:

| Sensor | Headed display | Headless display | Detector processing |
| --- | ---: | ---: | ---: |
| 1280 × 720 | ≈ 16 fps | ≈ 9 fps | ≈ 27 ms |
| 960 × 540 | ≈ 20 fps | ≈ 13 fps | ≈ 21–32 ms |
| 640 × 360 | ≈ 21 fps | ≈ 12 fps | ≈ 30 ms |

The simulation is CPU-bound: every frame renders the world, the sensor, the detector image and the
display canvas in JavaScript. The default is 1280 × 720 for quality; choose 960 × 540 or 640 × 360
for smoother motion on slower machines. Headless browsers are slower because they do not use the
same compositor path as a visible window.

### Project structure

```
Insect_Tracker/
├─ index.html               Application shell and controls
├─ dossier.html             13-section bilingual project dossier
├─ server.js                Zero-dependency static server
├─ package.json             start / test / test:e2e scripts
├─ css/
│  ├─ app.css               Console design system
│  └─ dossier.css           Dossier layout, print and responsive rules
├─ js/
│  ├─ main.js               UI bootstrap, dialogs, recording, locale switching
│  ├─ core/
│  │  ├─ constants.js       Scenarios, species, PID, detector/tracker defaults
│  │  ├─ geometry.js        Angles, projection, boxes, IoU
│  │  ├─ utils.js           Math, formatting, seeded random
│  │  ├─ kalman.js          Constant-velocity Kalman filter
│  │  ├─ hungarian.js       Assignment solver
│  │  ├─ tracker.js         Multi-object tracker and lifecycle
│  │  ├─ pid.js             PID with anti-windup and derivative filter
│  │  ├─ camera.js          Pan-tilt actuator with latency and limits
│  │  ├─ liveCamera.js      Webcam feed (getUserMedia) and digital pan-tilt crop
│  │  ├─ scene.js           Procedural insects, wind, occlusion
│  │  ├─ detector.js        Background plate, residual, components, NMS
│  │  ├─ controller.js      Target prediction and pan/tilt control
│  │  ├─ metrics.js         Detection, tracking and control metrics
│  │  ├─ engine.js          Frame loop and system integration
│  │  └─ selftest.js        26 in-browser tests
│  ├─ render/
│  │  ├─ background.js      Procedural world themes
│  │  └─ renderer.js        Sensor, display, detector and plate rendering
│  ├─ i18n/
│  │  ├─ en.js              English dictionary (597 keys)
│  │  ├─ fr.js              French dictionary (597 keys)
│  │  └─ index.js           Locale selection and translation helpers
│  └─ ui/
│     └─ charts.js          Trend charts
├─ tests/
│  ├─ core.test.js          67 Node unit tests
│  ├─ i18n.test.js          Dictionary parity and locale tests
│  ├─ e2e.py                Playwright acceptance suite
│  └─ record_demo.py        Optional screencast demo recorder
└─ media/
   ├─ poster-en.png         English station poster
   ├─ poster-fr.png         French station poster
   ├─ demo-en.webm          English demo (1–2 min)
   └─ demo-fr.webm          French demo (1–2 min)
```

### Design decisions

- **No frameworks, no build, no dependencies.** The project must run immediately on a clean
  machine. Vanilla ES modules and Canvas 2D keep the whole system inspectable.
- **Pixel-truth detection.** The detector receives its own 480 × 270 render and an exact background
  plate. It never reads simulator coordinates. Reported detection quality therefore reflects image
  processing, not annotation lookup.
- **Physics before decoration.** Camera latency, rate limits, acceleration limits, PID anti-windup
  and process-noise modelling are part of the control path, not visual effects.
- **Online evaluation.** Metrics accumulate while the station runs, using Hungarian matching
  against visible ground truth. Nothing is pre-computed for the demo.
- **Bilingual by construction.** Every visible string is a dictionary key; the two dictionaries are
  kept at exact parity by tests. French uses a decimal comma for numeric metrics.

### Limitations

- The world is a 2D equirectangular projection with painted insects, not a physical optical model.
  Depth, lens distortion and real sensor noise are approximated.
- Exact background-plate subtraction is a simulation advantage. A real deployment would need
  robust background modelling, camera motion compensation and a learned detector.
- The detector is classical (residual, morphology, components). It is not a neural network and
  does not generalise to arbitrary natural video.
- Tracking assumes smooth constant-velocity motion between frames; highly manoeuvring subjects
  rely on the acceleration spectral density and may still coast.
- The controller tracks one selected subject at a time. Multi-target scheduling is a policy, not a
  simultaneous control problem.
- Performance is CPU-bound; frame rate depends on sensor resolution, browser and machine.
- Metrics are computed over a rolling 20 s window, so short runs are indicative rather than
  exhaustive benchmarks.
- Live camera mode needs a still webcam: moving the camera floods the detector until the next
  recalibration, and objects that stop moving are absorbed into the learned background. The
  digital crop follows objects inside the frame but cannot see beyond the webcam's field of view.

### Reproducing the reported numbers

1. Start the server and open `?lang=en`.
2. Enter the station and wait for calibration.
3. Select **Meadow**, **Hybrid**, 1280 × 720, 30 fps.
4. Let the run reach at least 20 s of simulated time without changing scenarios.
5. Read precision, recall, mAP, MOTA, MOTP, ID switches and control metrics from panel 06.
6. For the per-scenario sweep, repeat with each scenario and a 16 s run.

The reference probe used for the published table is deterministic given the scenario seed; minor
differences can occur with frame timing because the metrics are online and the sensor is
re-rendered every frame.

### Academic context

This project was built for **AIE401**, sprint 04. It demonstrates the full perception–tracking–
control loop in a form that can be run, inspected and evaluated in a browser: a simulated sensor
whose pixels are the only detector input, a multi-object tracker with identity management, a
latency-aware pan-tilt controller, and an evaluation layer that reports the standard detection,
tracking and control metrics.

---

## Français

### En bref

| Résultat | Valeur | Conditions |
| --- | --- | --- |
| Précision / rappel de détection | **0,922 / 0,879** | prairie, exécution de référence de 20 s, IoU 0,5 |
| F1 / mAP@0,5 | **0,900 / 0,868** | même exécution |
| MOTA / MOTP de suivi | **0,837 / 0,128°** | même exécution, tous les sujets dans le champ |
| Changements d'identité | **0** | même exécution |
| Taux de verrouillage | **92,2 %** | à moins de 5 % de la largeur du champ sur les deux axes |
| Erreur de centrage moyenne | **31,0 px** | affichage 1440 × 810 |
| Stabilisation / dépassement | **500 ms / 5,8 %** | premier verrouillage soutenu |
| Traitement du détecteur | **≈ 27–34 ms** | image de travail 480 × 270, CPU seulement |
| Cadence d'affichage | **≈ 16 i/s avec interface / 9 sans** | capteur 1280 × 720, canvas 1440 × 810 |

### Démarrage rapide

Prérequis : **Node.js 20 ou plus récent**. Aucune dépendance d'exécution, aucune compilation.

```bash
cd C:\Insect_Tracker
npm start
```

Ouvrez <http://127.0.0.1:4173>. L'écran d'accueil construit la plaque de fond pendant environ une
seconde, puis la station commence à suivre. Appuyez sur **Entrée** ou cliquez sur
**Entrer dans la station**.

Points d'entrée déterministes :

- `http://127.0.0.1:4173/?lang=en` — force l'anglais
- `http://127.0.0.1:4173/?lang=fr` — force le français
- `http://127.0.0.1:4173/?source=camera` — démarrer avec la webcam en direct (demande d'accord après le clic sur **Entrer dans la station**)
- `http://127.0.0.1:4173/dossier.html` — dossier de projet (13 sections, bilingue, imprimable)

Le serveur est un petit serveur statique intégré. Tout serveur statique convient, mais l'application
doit être servie en HTTP car elle utilise des modules ES ; ouvrir `index.html` en `file://` ne
fonctionnera pas.

### Ce que fait la station

1. **Génère un monde.** Un champ équirectangulaire de 4096 × 2048 est produit à partir d'une graine :
   ciel, terrain, feuillage, fleurs, structures et occultants mobiles au premier plan.
2. **Simule une caméra.** Le panoramique et l'inclinaison sont limités, soumis à des vitesses et
   accélérations maximales et à un modèle de latence. Les insectes sont projetés dans le champ avec
   perspective, battement d'ailes, flou de mouvement, profondeur, gain, bruit et vignettage. La
   faible luminosité modifie le gain, le contraste et le bruit ; le scénario nocturne passe à une
   présentation de style infrarouge.
3. **Détecte dans l'image.** Le capteur est rendu à 480 × 270. Une plaque de fond exacte est
   soustraite, le résidu de couleur maximal est seuillé (le seuil dépend de la lumière), une
   morphologie nettoie le masque, les composantes connexes deviennent des boîtes, puis des filtres
   de forme, de surface et de confiance avec NMS rejettent le bruit. Modes : **Hybride**,
   **Mouvement** et **Oracle** (clairement étiqueté). L'hybride est le mode par défaut et le seul
   utilisé pour les résultats publiés.
4. **Suit plusieurs sujets.** Filtres de Kalman à vitesse constante en azimut/élévation, affectation
   hongroise avec coûts de couleur et de taille, cycle de vie de type SORT
   (`tentative → confirmée → dérive → perdue`). Le bruit de procédé est une densité spectrale
   d'accélération, ce qui permet aux pistes de changer de cap entre les images.
5. **Commande le support.** Boucles PID distinctes pour le panoramique et l'inclinaison, dérivée
   filtrée, anti-emballement conditionnel, zone morte, anticipation de vitesse et prédiction de la
   latence. L'actionneur applique les limites de vitesse, d'accélération et de débattement.
6. **Se mesure.** Précision, rappel, F1, AP@0,5, IoU moyen, MOTA, MOTP, changements d'identité,
   taux de verrouillage, erreur de centrage, temps de stabilisation, dépassement, latence et cadences
   sont calculés en ligne. La vérité terrain du simulateur sert uniquement d'arbitre.

Avec **Caméra en direct** sélectionnée dans le panneau 02, les étapes 3 à 6 tournent à l'identique
sur les images réelles de la webcam : le fond est appris depuis la caméra pendant le calibrage, et
le panoramique virtuel pilote un recadrage numérique dans l'image en direct pour garder l'objet
sélectionné au centre. Voir [Caméra en direct](#caméra-en-direct-vraie-webcam) ci-dessous.

### Visite de l'interface

| Panneau | Contenu |
| --- | --- |
| **01 Scène** | Scénario, graine, population, vent, occlusion, régénération |
| **02 Capteur** | Source de l'image (simulation / caméra en direct), résolution, cadence, champ de vision, exposition/lumière, gain, IR |
| **03 Cible** | Politique de cible, sujet sélectionné, verrouillage, cinématique, choix manuel |
| **04 Commande** | Préréglages PID, gains, anticipation, zone morte, limites, état du support |
| **05 Détecteur** | Mode, sensibilité, surfaces, modèle de fond, liste des pistes |
| **06 Télémétrie** | Cartes de métriques, graphiques, journal d'événements, latence et cadence |

Le viseur affiche le capteur simulé avec les boîtes de vérité terrain (ambre), les pistes (cyan), la
cible sélectionnée, la boîte de verrouillage, le réticule pan-tilt et un bandeau de télémétrie. Le
**mode focus** masque les panneaux latéraux. **Capture** télécharge un PNG ; **Enregistrer** capture
le canvas du viseur en WebM via `MediaRecorder`.

### Scénarios

| Scénario | Lumière | Occlusion | Sujets | Objectif |
| --- | --- | --- | --- | --- |
| Prairie fleurie | 0,88 | 0,18 | 3 | Référence diurne, petits sujets rapides |
| Haie | 0,52 | 0,46 | 5 | Occlusion forte et encombrement |
| Crépuscule | 0,32 | 0,24 | 3 | Faible contraste et ombres longues |
| Nuit en fleurs | 0,09 | 0,16 | 2 | Faible luminosité / IR |
| Rang de serre | 0,72 | 0,10 | 4 | Encombrement structuré et répétitif |
| Banc de laboratoire | 0,96 | 0,00 | 2 | Condition de contrôle propre |

Cinq espèces diffèrent par la taille, la vitesse, l'agilité, le battement d'ailes et la couleur :
abeille, papillon de nuit, mouche, papillon et syrphe. Les boîtes de vérité terrain correspondent
aux ailes rendues, afin que les scores ne soient pas gonflés par un décalage d'annotation.

### Modes du détecteur

- **Hybride** (défaut) — résidu de plaque de fond et support de mouvement. Utilisé pour toutes les
  métriques publiées.
- **Mouvement** — différence entre images avec modèle de fond à décroissance ; montre le coût d'un
  détecteur plus faible.
- **Oracle** — boîtes issues de la simulation. Claironné dans l'interface ; sert seulement à isoler
  le suiveur et le contrôleur. Jamais utilisé pour les performances publiées.

### Caméra en direct (vraie webcam)

- Le panneau **02 Capteur → Source de l'image** bascule entre le monde simulé et votre webcam
  (`getUserMedia`, geste de l'utilisateur requis, tout reste local — aucun envoi sur Internet).
- Le même détecteur Hybride/Mouvement, le même suiveur de Kalman et les mêmes régulateurs PID
  tournent alors sur les images réelles en 480 × 270 : le fond est appris depuis la caméra pendant
  le calibrage (restez immobile ~1 s), et un profil de taches plus grand accepte une main, un jouet
  ou une personne près de l'objectif.
- La webcam ne peut pas pivoter physiquement : le panoramique virtuel pilote un **recadrage
  numérique** dans l'image complète (monde 120° × 67,5°, recadré au champ de vision choisi) — la
  vue se recentre sur l'objet suivi exactement comme dans la simulation. Cliquez une boîte pour
  suivre cet objet.
- Il n'y a pas d'arbitre « vérité terrain » sur une vraie caméra : les cartes F1 / mAP / MOTA
  affichent « — », tandis que l'erreur au centre et le verrouillage continuent de mesurer l'objet
  suivi. Le mode Oracle est indisponible en direct.
- Un accès HTTPS ou `localhost` est requis pour la caméra ; en cas de refus, la station reste en simulation.

### Raccourcis clavier

| Touche | Action |
| --- | --- |
| `Espace` | Pause / reprise |
| `R` | Réinitialiser l'exécution |
| `T` | Cible confirmée suivante |
| `G` | Afficher / masquer la vérité terrain |
| `D` | Afficher / masquer les détections |
| `O` | Afficher / masquer toutes les couches |
| `F` | Mode focus |
| `S` | Capture PNG |
| `L` | Anglais / français |
| `1`–`6` | Changer de scénario |
| `?` | Guide de l'opérateur |

### Résultats

Campagne par scénario, 16 s chacun, détecteur hybride, IoU 0,5 :

| Scénario | Précision | Rappel | F1 | mAP@0,5 | MOTA | IDSW |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Prairie | 0,916 | 0,869 | 0,892 | 0,859 | 0,792 | 0 |
| Haie | 0,990 | 0,963 | 0,976 | 0,960 | 0,922 | 0 |
| Crépuscule | 1,000 | 0,882 | 0,937 | 0,881 | 0,924 | 0 |
| Nuit | 1,000 | 0,965 | 0,982 | 0,960 | 0,946 | 0 |
| Serre | 0,971 | 0,914 | 0,942 | 0,899 | 0,882 | 1 |

L'exécution de référence de 20 s dans la prairie donne précision 0,922, rappel 0,879, F1 0,900,
mAP@0,5 0,868, IoU moyen apparié 0,701, MOTA 0,837, MOTP 0,128° et zéro changement d'identité.
L'écart entre les deux vues s'explique par la graine de la prairie et par le fait que le suivi est
évalué sur tous les sujets dans le champ, y compris occultés, alors que la détection est évaluée sur
les sujets visibles à l'horodatage du détecteur.

Commande de référence : verrouillage 92,2 %, erreur de centrage moyenne 31,0 px, RMSE 59,7 px,
stabilisation 500 ms, dépassement 5,8 %, biais horizontal moyen −16,2 px et zéro perte.
La stabilisation est le temps entre l'acquisition et le premier verrouillage soutenu ; le
dépassement est l'excursion maximale au-delà du centre après le premier franchissement, par rapport
à l'erreur initiale.

### Tests

```bash
npm test              # 67 tests unitaires Node, sans navigateur
npm run test:e2e      # 48 vérifications d'acceptation Playwright
```

La suite navigateur (26 tests) s'exécute dans l'application : cliquez sur **Autotests** dans
l'en-tête. Elle couvre la géométrie, les filtres de Kalman, l'affectation hongroise, le PID, le cycle
de vie des pistes, le détecteur, les métriques, la parité i18n et les chemins de rendu. La suite Node
ajoute des vérifications d'affectation par force brute, le déterminisme de la scène et la parité des
dictionnaires. La suite de bout en bout pilote la vraie interface : accueil, calibrage, métriques en
direct, changement de langue, changement de scénario, aide, 26 autotests, capture PNG,
enregistrement WebM, mode focus et dossier.

Pour la suite E2E, installez Playwright une fois :

```bash
pip install playwright
python -m playwright install chromium
```

Le lanceur E2E démarre `server.js` automatiquement si le port 4173 est libre, puis l'arrête.

Les démonstrations enregistrées peuvent être régénérées avec `npm run demo:en` et
`npm run demo:fr`. Ces deux scripts sont le seul outillage optionnel : ils nécessitent Playwright,
Chromium et ffmpeg. Ils ne sont pas requis pour exécuter l'application ni les suites de tests.

### Performances

Mesurées dans Chromium sur la machine de développement, viseur 1440 × 900 :

| Capteur | Avec interface | Sans interface | Traitement détecteur |
| --- | ---: | ---: | ---: |
| 1280 × 720 | ≈ 16 i/s | ≈ 9 i/s | ≈ 27 ms |
| 960 × 540 | ≈ 20 i/s | ≈ 13 i/s | ≈ 21–32 ms |
| 640 × 360 | ≈ 21 i/s | ≈ 12 i/s | ≈ 30 ms |

La simulation est limitée par le CPU : chaque image rend le monde, le capteur, l'image du détecteur
et le canvas d'affichage en JavaScript. Le réglage par défaut est 1280 × 720 pour la qualité ;
choisissez 960 × 540 ou 640 × 360 pour un mouvement plus fluide sur une machine plus lente. Les
navigateurs sans interface sont plus lents car ils n'utilisent pas le même chemin de composition
qu'une fenêtre visible.

### Structure du projet

La structure détaillée figure dans la section anglaise. Les points principaux sont :

```
index.html / dossier.html      Application et dossier
server.js / package.json       Serveur statique et scripts
css/app.css / dossier.css      Design du console et du dossier
js/core/                       Détection, suivi, commande, métriques, moteur
js/render/                     Monde procédural et rendu capteur/affichage
js/i18n/                       Dictionnaires anglais et français (597 clés chacun)
tests/                         67 tests Node + 26 autotests + suite E2E
media/                         Affiches et démonstrations WebM
```

### Décisions de conception

- **Aucun framework, aucune compilation, aucune dépendance.** Le projet doit fonctionner
  immédiatement sur une machine propre. Les modules ES natifs et Canvas 2D gardent tout le système
  inspectable.
- **Détection sur les pixels réels.** Le détecteur reçoit son propre rendu 480 × 270 et une plaque de
  fond exacte. Il ne lit jamais les coordonnées du simulateur.
- **La physique avant la décoration.** Latence, limites de vitesse et d'accélération, anti-emballement
  et modèle de bruit de procédé font partie de la boucle de commande.
- **Évaluation en ligne.** Les métriques s'accumulent pendant l'exécution, avec appariement hongrois
  contre la vérité terrain visible. Rien n'est précalculé pour la démonstration.
- **Bilingue par construction.** Chaque chaîne visible est une clé de dictionnaire ; les deux
  dictionnaires sont maintenus à parité exacte par les tests. Le français utilise la virgule décimale.

### Limites

- Le monde est une projection équirectangulaire 2D avec des insectes peints, pas un modèle optique
  physique. Profondeur, distorsion et bruit de capteur réel sont approximés.
- La soustraction d'une plaque de fond exacte est un avantage de simulation. Un déploiement réel
  exigerait une modélisation robuste du fond, une compensation du mouvement de caméra et un
  détecteur appris.
- Le détecteur est classique (résidu, morphologie, composantes). Ce n'est pas un réseau de neurones
  et il ne généralise pas à une vidéo naturelle arbitraire.
- Le suivi suppose un mouvement lisse à vitesse constante entre les images ; les sujets très
  manœuvrants reposent sur la densité spectrale d'accélération et peuvent dériver.
- Le contrôleur suit une seule cible à la fois. L'ordonnancement multi-cibles est une politique, pas
  un problème de commande simultanée.
- Les performances sont limitées par le CPU et dépendent de la résolution, du navigateur et de la
  machine.
- Les métriques utilisent une fenêtre glissante de 20 s ; les courtes exécutions sont indicatives.
- Le mode caméra en direct exige une webcam immobile : bouger la caméra inonde le détecteur
  jusqu'au prochain calibrage, et un objet immobile finit absorbé dans le fond appris. Le
  recadrage numérique suit les objets dans l'image, mais ne voit pas au-delà du champ de la webcam.

### Contexte académique

Projet réalisé pour **AIE401**, sprint 04. Il démontre la boucle complète perception–suivi–commande
sous une forme exécutable, inspectable et évaluable dans un navigateur : un capteur simulé dont les
pixels sont la seule entrée du détecteur, un suiveur multi-objets avec gestion d'identité, un
contrôleur pan-tilt conscient de la latence et une couche d'évaluation qui rapporte les métriques
standard de détection, de suivi et de commande.

---

### License / Licence

Educational project for AIE401. No third-party code or assets are included. All graphics are
generated procedurally at runtime. / Projet pédagogique pour AIE401. Aucun code ni ressource tiers.
Tous les graphiques sont générés procéduralement à l'exécution.
