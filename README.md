# Twitch Ad Block Directs & VOD

**[Installer le script](https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js)** · [Dernière version](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/releases/latest) · [Signaler un problème](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues/new/choose)

Ce script pour [Violentmonkey](https://violentmonkey.github.io/get-it/) filtre les publicités sur Twitch. En direct, il cherche un autre flux de la même chaîne pendant la coupure. En rediffusion, il bloque les demandes publicitaires reconnues et retire les segments de pub identifiés dans la vidéo.

**Version 40.1.0** · [Licence MIT](LICENSE) · [![Tests du script sur main](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/actions/workflows/check.yml)

## Installation

1. Installe [Violentmonkey](https://violentmonkey.github.io/get-it/) dans ton navigateur.
2. **Sur Edge, Chrome ou Brave**, ouvre la page des extensions (`edge://extensions` ou `chrome://extensions`). Sous Violentmonkey, clique sur **Détails** et active **Autoriser les scripts utilisateur**. Sans ce réglage, le script est installé mais ne fait rien.
3. Ouvre **[vaft.user.js](https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js)** et confirme l’installation.
4. Recharge [Twitch](https://www.twitch.tv/). Dans le menu de Violentmonkey, vérifie que **TwitchAD VAFT MATTEO12SA** est activé. Si ce menu demande d’activer les scripts utilisateur, refais l’étape 2.

Les essais sont faits sur Edge et Chrome. Firefox n’a pas besoin de l’étape 2, mais le script n’y a pas été testé.

**Déjà installé ?** Lance la recherche de mises à jour dans Violentmonkey. Le fichier `vaft.user.js` suffit. Les [versions publiées depuis la 40.0.21](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/releases) sont aussi disponibles, avec leurs empreintes SHA-256.

> [!IMPORTANT]
> Garde un seul bloqueur dédié à Twitch actif. D’autres scripts vaft, TwitchAdSolutions, VOD VAST ou des extensions comme TTV-AB et Purple AdBlock peuvent se gêner.

<details>
<summary>Le lien affiche seulement du code ?</summary>

Vérifie que Violentmonkey est activé et que le navigateur l’autorise à exécuter des scripts utilisateur. Ouvre à nouveau le lien. Si le code s’affiche toujours, copie tout le fichier dans l’éditeur de Violentmonkey, enregistre et recharge Twitch. Si tu as déjà le script, remplace le contenu de la copie existante.

</details>

## Nouveautés

- **La vidéo continue pendant une pub en plein direct.** Quand tous les flux de secours ont une pub, le lecteur recule d’une dizaine de secondes, puis lit l’enregistrement public du même direct. La chaîne doit en avoir un.
- **Le 1440p gardé pendant une pub.** Si tu es connecté, le script demande aussi un secours dans la qualité du lecteur. Vérifié sur trois vraies coupures de deux chaînes, la dernière le 2 janvier 2027.
- **Moins de pubs au lancement.** Le script demande le direct à Twitch d’une façon qui évite souvent la pub d’ouverture. Si Twitch refuse, il reprend la demande habituelle.
- **Départ plus rapide après un clic.** La vidéo passe avant les panneaux et le chat de la page, et l’image risque moins de rester fixe au démarrage. Le titre n’attend pas.
- **Départ plus rapide sur Edge.** Le lecteur de Twitch peut recevoir la vidéo sans attendre la page, souvent occupée juste après le clic. Chrome utilise déjà ce mode.
- **Console plus claire.** Elle indique le type de pub (pré-roll ou mid-roll), si la pub a été bloquée et si l’image a pu attendre.
- **Écran noir au démarrage.** Le script peut retirer l’affiche « hors ligne » restée devant le direct et relancer une image figée après une pub.
- **Retour en HD.** Le lecteur peut démarrer en 360p si cette piste revient en premier. Le script continue de chercher la HD et préserve ta préférence de qualité.

[Historique des versions](.github/CHANGELOG.md)

## Pendant une pub

| Situation | Comportement possible |
|---|---|
| Lancement d’un direct | Le script demande une lecture sans pub d’ouverture. Twitch peut quand même en ajouter une. Le flux de secours prend alors le relais. |
| Pub en plein direct | Le lecteur utilise un flux de secours, en mode Auto comme avec une qualité choisie. Le bandeau « Pub bloquée » peut apparaître pendant la lecture. |
| Toutes les sources sont en pub | Le différé public de la même émission peut prendre le relais. En plein direct, le lecteur recule d’abord d’une dizaine de secondes. Le retour au direct saute quelques secondes. **Si la chaîne n’a pas de différé public, l’attente peut durer toute la pub.** |
| Rediffusion (VOD) | Si Twitch ne fournit que des pubs, le script demande la suite de la même vidéo. En dernier recours, il rend la main à Twitch pour préserver la lecture. Une pub peut alors passer. |
| Rediffusion d’un direct en cours | La vidéo ne repart plus toute seule à la fin. L’ouverture et les clics dans la barre de temps n’attendent plus la prochaine mise à jour de la liste, jusqu’à 12 secondes. |
| Pub à la pause ou vidéo réduite | Le script demande à Twitch de désactiver les pubs fixes et tente de conserver la vidéo en plein format. |

<details>
<summary>Autorisations, qualité et limites</summary>

Violentmonkey utilise `unsafeWindow` pour accéder au lecteur et `GM_xmlhttpRequest` pour demander le flux mobile à `gql.twitch.tv` et `ttvnw.net` sans les cookies du compte. Le diagnostic reste dans la console du navigateur.

Si tu es connecté, le script peut aussi demander un flux de secours à `gql.twitch.tv` avec la connexion de la page. Il le fait pendant une pub en plein direct, et quand Twitch refuse la demande sans compte, par exemple pour un direct réservé aux abonnés. Cette connexion n’est envoyée qu’à Twitch et n’apparaît pas dans la console. Le réglage « Ne plus demander de secours avec ton compte » coupe ces deux demandes.

- La préparation du secours peut demander une liste de lecture supplémentaire, même sans pub. Elle ne télécharge aucun morceau vidéo à l’avance.
- En HEVC ou AV1, souvent en 1440p, le script cherche d’abord un secours dans le même format. S’il n’en trouve pas, le lecteur passe en AVC pendant la pub. Chaque changement de format peut interrompre brièvement la lecture.
- Les formats de pub évoluent. Les longues sessions, certaines chaînes en 1440p et les pubs en cours de VOD nécessitent encore des vérifications sur Twitch.

</details>

## Réglages et dépannage

Aucun réglage n’est nécessaire pour commencer.

<details>
<summary>Modifier les réglages avancés</summary>

Sur Twitch, ouvre **F12 → Console**. Copie uniquement la commande correspondant au réglage souhaité, colle-la, appuie sur Entrée et recharge la page. La première fois, Edge et Chrome peuvent bloquer le collage. Tape alors dans la console la phrase demandée, appuie sur Entrée, puis colle la commande. Le navigateur conserve ce choix.

**Ne plus rechercher la HD pendant un secours en 360p**

```js
localStorage.setItem(
  'matteo12sa_' +
  'fullQualityFirst',
  'false'
)
```

**Attendre le direct sans utiliser le différé**

```js
localStorage.setItem(
  'matteo12sa_' +
  'archiveStart',
  'false'
)
```

Ce réglage concerne le lancement d’un direct. Pour une pub en plein direct, utilise celui-ci :

```js
localStorage.setItem(
  'matteo12sa_' +
  'archiveMidroll',
  'false'
)
```

**Recharger le lecteur à la fin de la pub après un secours**

```js
localStorage.setItem(
  'matteo12sa_' +
  'nativeAdEnd',
  'false'
)
```

**Revenir à la demande habituelle au lancement d’un direct**

```js
localStorage.setItem(
  'matteo12sa_' +
  'openingWithoutAd',
  'false'
)
```

**Couper le départ rapide sur Edge**

Avec le départ rapide, la vidéo est plus proche du direct et garde moins d’avance. Le couper peut aider si ta connexion est instable.

```js
localStorage.setItem(
  'matteo12sa_' +
  'videoOutsidePage',
  'false'
)
```

**Ne plus demander de secours avec ton compte**

```js
localStorage.setItem(
  'matteo12sa_' +
  'accountBackup',
  'false'
)
```

Un direct réservé aux abonnés peut alors rester sans flux de secours pendant une pub.

**Laisser Twitch réduire la qualité des onglets en arrière-plan**

```js
localStorage.setItem(
  'matteo12sa_' +
  'backgroundQuality',
  'false'
)
```

**Autoriser la pub qui réduit la taille de la vidéo**

```js
localStorage.setItem(
  'matteo12sa_' +
  'blockShrinkAds',
  'false'
)
```

**Autoriser les pubs fixes et les pubs à la pause**

```js
localStorage.setItem(
  'matteo12sa_' +
  'blockDisplayAds',
  'false'
)
```

**Rétablir un réglage**

Utilise `removeItem` avec le nom du réglage, puis recharge Twitch. Par exemple, pour réactiver la recherche de la HD, exécute cette commande.

```js
localStorage.removeItem(
  'matteo12sa_' +
  'fullQualityFirst'
)
```

Le [journal des versions](.github/CHANGELOG.md) décrit les autres réglages. Ceux de l’ancien moteur, comme `matteo12sa_liveTable`, n’ont plus d’effet depuis la 40.0.0.

</details>

<details>
<summary>Comprendre les messages de la console</summary>

Sur Twitch, appuie sur **F12**, ouvre **Console** et saisis **`TAB40`** dans le champ de filtre. Le nom du fichier contient aussi MATTEO12SA et peut apparaître dans les erreurs d’autres services.

Si un pré-roll retarde le direct, laisse l’onglet visible. Copie les lignes **Démarrage lent** et **Vidéo en mouvement** avec la version du script. En cas d’écran noir persistant, la première alerte suffit. Le diagnostic reste dans ta console.

**Exemple de démarrage lent.** Si le flux est trouvé à 30 099 ms et que la vidéo avance à 30 444 ms, le lecteur a mis 345 ms à afficher le direct après la recherche. L’essentiel des 30 secondes s’est écoulé avant qu’un flux soit disponible. Si l’image se fige ensuite, précise aussi quand et pendant combien de temps.

**Les types de pub.** Un **pré-roll** passe au lancement du direct ou de la rediffusion. Un **mid-roll** passe au milieu. Un **post-roll** passe à la fin d’une rediffusion.

| Ligne | Ce que ça veut dire |
|---|---|
| `Twitch Ad Block 40.1.0 chargé` | La version 40.1.0 est active. |
| `Aucun pré-roll détecté sur …` | La première liste vidéo envoyée par Twitch ne contient que du direct. |
| `Lancement sans pré-roll impossible sur …` | Twitch a refusé, mal répondu ou trop tardé. Le script a envoyé la demande habituelle. Un pré-roll peut arriver. Il cherche alors un flux de secours. |
| `Erreur du lecteur : retour au mode vidéo habituel demandé pour 24 h` | Le script coupe le départ rapide sur Edge pendant une journée. Si le lecteur refuse la vidéo, la page se recharge une fois. |
| `Flux de secours mobile_feed : liste vidéo reçue pour …` | Violentmonkey a reçu la liste vidéo mobile. Celle-ci peut encore contenir une pub. |
| `Différé temporaire` | Le lecteur a reçu une vidéo récente de la même émission. |
| `Tous les secours ont une pub : retour de 11,5 s en arrière en attendant le différé` | Le lecteur repasse les dernières secondes qu’il a gardées. L’image continue pendant que le différé arrive. |
| `Pub bloquée (mid-roll), différé de Twitch en 1080p…` | Aucun secours n’est sans pub. Le lecteur reçoit le différé public, avec quelques secondes de retard. |
| `Fin de la pub … différé de Twitch envoyé au lecteur` | La pub a été remplacée par le différé. Le script ramène ensuite le lecteur au direct. |
| `Retour au direct … flux disponible` | Le direct est disponible. La lecture peut mettre un instant à le rejoindre. |
| `Démarrage lent … recherche des secours en cours` | Après trois secondes, la recherche d’un flux du direct continue. |
| `Démarrage lent … aucun secours utilisable au premier essai` | La première recherche a échoué. Si le script a observé une pub sur le flux mobile, il l’indique. |
| `Démarrage lent … flux trouvé … mouvement non confirmé` | Le lecteur a reçu une liste de vidéos. Le script précise si des données manquent, si les images se figent ou si le navigateur signale une erreur. |
| `Aucun flux de secours sans pub pour l'instant…` | Tous les secours essayés sont indisponibles ou en pub. La pub reste bloquée et l’image peut attendre le retour du direct. |
| `Pub détectée sur … (pré-roll)` ou `(mid-roll)` | Twitch envoie une pub. Sans type indiqué par Twitch, une pub arrivée en plein direct s’affiche sans parenthèses. |
| `Pub bloquée (mid-roll), flux de secours : mobile_feed en 1080p` | Le script a transmis des segments du direct au lecteur, ici en 1080p. L’affichage de la vidéo reste à confirmer. |
| `Pub bloquée … flux de secours : site-account en 1440p` | Le secours a été demandé avec ton compte. Il garde ici la qualité et le format du lecteur. |
| `Pub bloquée … qualité réduite pour l'instant` | Le premier flux sans pub trouvé est en basse qualité. Par défaut, le script continue de chercher la HD. |
| `Flux de secours de meilleure qualité : mobile_feed en 1080p` | Le script a trouvé un flux de secours de meilleure qualité que le premier. |
| `Vidéo en mouvement sur …` | Le lecteur a présenté des images qui avancent. Le délai part du clic sur la chaîne si le script l’a vu, sinon de la détection du pré-roll. |
| `Fin de la pub (mid-roll, coupure de 37 s) · pub bloquée, flux de secours envoyé au lecteur` | La coupure a été suivie pendant 37 secondes. Le lecteur a reçu des segments du direct à la place de la pub. |
| `Fin de la pub … secours absent à un moment : l'image a pu attendre` | La pub a été retirée, mais il a manqué une vidéo pour la remplacer à un moment de la coupure. |
| `Retour au direct sans rechargement (retard 1,4 s)` | Le lecteur a repris sans se recharger, à 1,4 seconde du direct. |
| `Image figée : saut de 2,5 s dans la vidéo déjà chargée` | Le lecteur attendait devant un trou. Le script l’a placé juste après. |
| `Rechargement du lecteur (passage en AVC pendant la pub, léger)` | Le lecteur change de format. D’autres motifs peuvent apparaître, par exemple un retard sur le direct ou une erreur du lecteur. |
| `Numérotation du direct absente : numéros pris dans la playlist, flux de secours recalés sur l'heure` | Twitch n’a pas numéroté la vidéo : le script la numérote lui-même, sans rechargement. |
| `Pub en incrustation empêchée sur …` | La pub qui rétrécit le stream est retirée. |
| `Pubs fixes refusées à la source (dont la pub à la pause)` | Les pubs fixes sont refusées. |
| `Pub VOD bloquée (pré-roll)` ou `(mid-roll)` | Une demande de pub d’une rediffusion est bloquée. |
| `Pub de VOD retirée (pré-roll)`, `(mid-roll)` ou `(post-roll)` | Une pub incrustée dans une rediffusion est retirée de la vidéo. |
| `Pubs de VOD retirées : 8 coupures dans cette rediffusion` | Twitch a donné toute la vidéo d’un coup, avec plusieurs pubs dedans. Elles sont toutes retirées. |
| `Nouveau lecteur de Twitch laissé éteint (…)` | Twitch a voulu allumer un autre lecteur, où les pubs passeraient. Le script garde le lecteur habituel. |
| `Simulation de pub demandée…` | Tu as lancé `simulateAds(1)` pour imiter une pub. `simulateAds(0)` l’arrête. |

Les messages suivants peuvent aussi apparaître dans la console. À eux seuls, ils ne permettent pas de conclure que le script a un problème.

- `[Violation] Permissions policy violation: unload is not allowed` peut venir de Twitch ou d’une extension.
- `api.betterttv.net … 404` peut signaler une recherche d’emotes BetterTTV sans résultat.
- `ERR_BLOCKED_BY_CLIENT` indique qu’une demande a été bloquée côté navigateur.

**Journal détaillé** — `matteo12saDebug()` affiche tout ce que fait le script (en anglais). `matteo12saDebug(false)` revient aux lignes courtes. Le choix est gardé.

</details>

> [!WARNING]
> Si le message orange **`Une pub semble passer sans être bloquée`** apparaît dans la console, vérifie ce que tu as vu à l’écran. Indique-le dans le [formulaire de signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues/new/choose) et joins les lignes utiles après avoir retiré toute information privée.

## Signaler un problème

[Ouvre un signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues/new/choose) en précisant la version, le navigateur, la chaîne ou la VOD et le délai observé. Si possible, joins uniquement les lignes de console filtrées avec **`TAB40`**. Il faut un compte GitHub, gratuit.

> [!CAUTION]
> Les signalements sont publics. Retire les adresses de lecture, les cookies, les jetons et les identifiants de session. Pour une faille de sécurité, utilise le [canal privé](.github/SECURITY.md).

## Contribuer

[Proposer une modification](.github/CONTRIBUTING.md) · [Lancer les tests](.github/checks/README.md) · [Voir les pull requests](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/pulls)

## Crédits

Projet indépendant fondé sur le script vaft de [pixeltris/TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions).

- Depuis la 38.0.0, le moteur des directs provient de [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions) (vaft 68.5.7, licence MIT).
- Certaines corrections viennent de [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions), [xBandaku/TwitchAdSolutions](https://github.com/xBandaku/TwitchAdSolutions) et [rrro0orrr/TwitchAdSolutions](https://github.com/rrro0orrr/TwitchAdSolutions) (licence MIT), ou de [TTV-AB, par GosuDRM](https://github.com/GosuDRM/TTV-AB) (licence MIT avec mention de l’auteur).
- Le refus des pubs fixes reprend l’approche de [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) et [0rpi/twitch-adblock-userscript](https://github.com/0rpi/twitch-adblock-userscript) (licence MIT).
- Les flux de secours demandés comme un autre spectateur et la table des numéros du direct s’inspirent du travail de scamorza.
- Le lancement sans pub, le secours demandé avec le compte et le différé pendant un mid-roll reprennent trois idées de [Purple AdBlock](https://github.com/arthurbolsoni/Purple-adblock) (licence Apache-2.0), sans son code.

Chaque reprise est signalée dans le [journal des versions](.github/CHANGELOG.md). [Crédits d’origine de VideoAdBlockForTwitch](https://github.com/muleyo/VideoAdBlockForTwitch/blob/145921a822e830da62d39e36e8aafb8ef22c7be6/README.md#credits) · [Licence MIT](LICENSE)

Tu peux utiliser, modifier et redistribuer le script en conservant [la licence MIT et les mentions de copyright](LICENSE). L’en-tête du script indique les crédits et le lien vers la licence. Si tu redistribues le fichier, joins aussi le fichier `LICENSE`.

Projet indépendant de Twitch, fourni sans garantie.
