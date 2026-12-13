# Twitch Ad Block Directs & VOD

Ce script pour Violentmonkey filtre les publicités sur les directs et les rediffusions Twitch. Pendant une coupure, il cherche un flux sans publicité aussi proche que possible de la qualité choisie.

**Version 39.5.1** · pour [Violentmonkey](https://violentmonkey.github.io/get-it/) · [licence MIT](LICENSE)

**[➜ Installer le script](https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js)** · [Nouveautés](.github/CHANGELOG.md) · [Signaler un problème](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues)

## Installation

1. Installe [Violentmonkey](https://violentmonkey.github.io/get-it/) dans ton navigateur.
2. Ouvre **[vaft.user.js](https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js)** et confirme l’installation dans Violentmonkey.
3. Recharge [Twitch](https://www.twitch.tv/). Ouvre le menu de Violentmonkey et vérifie que **TwitchAD VAFT MATTEO12SA** est activé.

Aucun compte GitHub ni téléchargement du dépôt complet n’est nécessaire. Si le script est déjà installé, utilise la recherche de mises à jour de Violentmonkey. Le nom du dépôt a changé, mais le nom du script installé reste le même.

> [!IMPORTANT]
> **Un seul bloqueur fait pour Twitch à la fois.** Désactive les autres scripts vaft ou TwitchAdSolutions, l'ancien complément « VOD VAST - test », et les extensions comme TTV-AB ou Purple AdBlock : ils se gênent entre eux. uBlock Origin, BetterTTV et TwitchNoSub peuvent rester actifs.

<details>
<summary>Le lien affiche seulement du code ?</summary>

Vérifie que Violentmonkey est activé et que le navigateur l’autorise à exécuter des scripts utilisateur. Puis ouvre à nouveau le lien d’installation. Si le navigateur affiche encore le code, copie tout le fichier. Dans le tableau de bord de Violentmonkey, ouvre le script existant ou crée un nouveau script si tu ne l’as jamais installé. Remplace le contenu de l’éditeur, enregistre et recharge Twitch.

</details>

## Ce que le script bloque

| Pub | Où | Ce que tu vois à la place |
|---|---|---|
| Pubs vidéo (au début et au milieu) | Directs | Le direct continue si un flux sans pub est disponible. Un bandeau « Pub bloquée » apparaît. |
| Pub qui rétrécit le stream dans un coin | Directs | Le stream garde sa taille si le script reconnaît l’annonce. |
| Pubs fixes, dont la pub à la pause | Directs et rediffusions | Le script demande à Twitch de les désactiver. |
| Pubs vidéo au format VAST pris en charge | Rediffusions et highlights | Le script filtre les demandes de pub au début et en cours de vidéo. |

Le script essaie aussi de garder la qualité choisie dans un onglet masqué et de préserver le mode « Auto » et le son coupé après une pub.

## Nouveau dans la 39.5.1

Quand tu changes de chaîne, le script abandonne la préparation des secours de l’ancien direct. Si une page d’erreur arrive à la place des qualités vidéo, il l’écarte et peut réessayer au prochain contrôle.

### Depuis la 39.5.0

Sur un direct normal, le script cherche les marqueurs de pub une seule fois par liste vidéo. Si Twitch ne fournit pas de numéros pour le direct, le script peut choisir le moteur de secours dès l’ouverture.

### Depuis la 39.4.0

Si tu changes de chaîne, une erreur du lecteur précédent ne doit plus recharger la nouvelle vidéo. Le script vérifie aussi quel lecteur est actif avant de réagir à une pause ou à une reprise.

### Depuis la 39.3.0

Le script vérifie les refus de pubs fixes que Twitch confirme avec du retard. Si Twitch remplace son gestionnaire pendant la navigation, le script repère le nouveau et lui applique le même réglage.

### Depuis la 39.2.3

Quand la première source ne propose rien de mieux que le 360p ou utilise un format incompatible, le lecteur alterne entre les autres sources utilisables. Il garde au moins quatre secondes entre deux vérifications.

### Depuis la 39.2.2

Pendant une pub, si tu regardais en 720p et que le lecteur est passé en 360p, le script peut maintenant choisir un secours en 480p même si Twitch propose aussi une qualité au-dessus de 720p. Il garde le flux en cours si la nouvelle liste saute un morceau de vidéo.

La détection des modules publicitaires compare maintenant les noms directement. Le script gère aussi certains conflits d’extensions et ignore les événements tardifs d’un lecteur retiré de la page.

### Depuis la 39.2.1

Le script évite une demande inutile au démarrage et prépare moins de messages quand le diagnostic est désactivé. Un morceau de pub déjà bloqué ne masque plus l’alerte pour une pub qui passerait juste après.

### Depuis la 39.2.0

Si le lecteur passe en 360p faute de mieux pendant une pub, le script vérifie si un secours de meilleure qualité est revenu. Il peut ainsi retrouver une image plus nette avant la fin de la pub. Il garde le flux en cours pendant chaque vérification.

### Depuis la 39.1.1

- **Chaînes sans AVC.** Quand le lecteur ne propose que du HEVC ou de l’AV1, le script continue de vérifier si un secours compatible a retrouvé le direct.
- **Fin de pub sur le secours.** Le script regarde aussi les derniers morceaux de vidéo pour savoir si la pub continue. Il peut ainsi réutiliser un flux propre même si Twitch y laisse encore l’annonce de la pub.

### Depuis la 39.1.0

- **Secours en panne.** Si un flux de remplacement est vide ou inaccessible, le script essaie le suivant. Il change aussi de flux si le secours reste bloqué pendant six secondes alors que le direct avance ou que la chaîne vient de s’ouvrir.
- **Qualité de l’image.** Pour un direct en 1080p à 60 images par seconde, le script préfère par exemple un secours en 720p à 30 images par seconde à un 360p à 60.
- **Retour au direct.** Le script arrête de lire le secours quand le direct reprend sans trou. Il évite de relancer le changement de format vidéo une fois la pub terminée.
- **Lecteur bloqué.** Si la vidéo a déjà chargé la suite, le lecteur peut sauter le passage manquant. Quand un rechargement est nécessaire, la console en indique la raison.

[Voir tous les changements](.github/CHANGELOG.md)

## Comment ça marche

Twitch intègre les pubs vidéo au direct. Le script prépare d’autres accès à la chaîne, en commençant par celui de l’application Android (`mobile_feed`). Pendant une pub, il cherche le même passage sans publicité sur ces autres flux.

Quand Twitch numérote les morceaux du direct, le script utilise ces numéros pour raccorder les flux. Si la numérotation manque sur un morceau du direct, le moteur précédent prend le relais pour cette session.

Pour les pubs fixes, le script utilise le réglage de refus des abonnés Turbo. Pour les rediffusions, il filtre les demandes VAST reconnues qui passent par `XMLHttpRequest`.

## Limites

- Si aucun flux ne fournit le passage sans pub, l’image peut se figer jusqu’au retour du direct. Un secours de qualité inférieure, parfois en 360p, reste possible.
- En HEVC ou AV1, souvent en 1440p, le lecteur peut devoir passer en AVC pendant la pub et revenir à son format à la fin. Chaque passage peut interrompre brièvement la lecture. Sans format compatible, le lecteur doit attendre.
- Twitch peut changer son lecteur ou ses formats de pub. Les chaînes en 1440p, les longues sessions et une vraie pub au milieu d’une rediffusion restent à confirmer sur Twitch pour cette version.

## Réglages

Tout marche sans rien régler. Pour changer un réglage : sur twitch.tv, ouvrir la console (**F12**, onglet **Console**), coller la ligne, appuyer sur Entrée, puis recharger la page.

| Ce que tu veux | Ligne à coller |
|---|---|
| Désactiver la recherche d’un meilleur secours pendant le 360p avec le moteur à table | `localStorage.setItem('matteo12sa_fullQualityFirst', 'false')` |
| Revenir au moteur d'avant la 39.0.0 | `localStorage.setItem('matteo12sa_liveTable', 'false')` |
| Demander un rechargement en fin de pub, y compris avec le moteur à table | `localStorage.setItem('matteo12sa_nativeAdEnd', 'false')` |
| Laisser Twitch baisser la qualité d'un onglet caché | `localStorage.setItem('matteo12sa_backgroundQuality', 'false')` |
| Laisser passer la pub qui rétrécit le stream | `localStorage.setItem('matteo12sa_blockShrinkAds', 'false')` |
| Désactiver le refus des pubs fixes et à la pause | `localStorage.setItem('matteo12sa_blockDisplayAds', 'false')` |

Pour revenir au réglage normal, même chose avec `localStorage.removeItem('…')` et le nom du réglage, par exemple `localStorage.removeItem('matteo12sa_liveTable')`. Les autres réglages, un par correction, sont dans le [journal des versions](.github/CHANGELOG.md).

Si la console refuse de coller, elle indique la phrase à écrire d'abord pour l'autoriser.

## La console (F12)

Les lignes du script commencent par **MATTEO12SA**, en violet. Par défaut, seules les lignes utiles s'affichent :

| Ligne | Ce que ça veut dire |
|---|---|
| `Twitch Ad Block 39.5.1 chargé` | Le script est actif. |
| `Pub détectée sur … (mid-roll)` | Twitch envoie une pub. |
| `Pub bloquée, flux de secours : mobile_feed` | La pub est remplacée par un flux sans pub. |
| `Fin de la pub (37 s de blocage)` | Le direct normal reprend. |
| `Retour au direct sans rechargement (retard 1.4 s)` | La pub est finie sans coupure, à 1,4 seconde du direct. |
| `Rechargement du lecteur (passage en AVC pendant la pub, léger)` | Le lecteur change de format. D’autres motifs peuvent apparaître, par exemple un retard sur le direct ou une erreur du lecteur. |
| `Numérotation du direct absente, passage au moteur 38.5.0` | Le script a activé le moteur précédent pour cette session. |
| `Pub en incrustation empêchée sur …` | La pub qui rétrécit le stream est retirée. |
| `Pubs fixes refusées à la source (dont la pub à la pause)` | Les pubs fixes sont refusées. |
| `Pub VOD bloquée (…)` | Une pub de rediffusion est filtrée. |

> [!WARNING]
> **`Une pub semble passer sans être bloquée : copie ces lignes pour la signaler`** (en orange) : une pub est peut-être passée, souvent après un changement de Twitch. Copie cette ligne et les suivantes dans un [signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues).

Ces messages peuvent aussi apparaître dans la console. À eux seuls, ils ne permettent pas de conclure que le script a un problème.

- `[Violation] Permissions policy violation: unload is not allowed` peut venir de Twitch ou d’une extension.
- `api.betterttv.net … 404` peut signaler une recherche d’emotes BetterTTV sans résultat.
- `ERR_BLOCKED_BY_CLIENT` indique qu’une demande a été bloquée côté navigateur.

**Journal détaillé :** `matteo12saDebug()` affiche tout ce que fait le script (en anglais), `matteo12saDebug(false)` revient aux lignes courtes. Le choix est gardé.

## Signaler un problème

Ouvrir un [signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues) avec :

- la version du script et le navigateur ;
- les autres extensions et scripts actifs ;
- direct ou rediffusion, la chaîne, et le moment où ça arrive ;
- les lignes **MATTEO12SA** de la console, de préférence avec le journal détaillé.

> [!CAUTION]
> Ne jamais publier de cookies ni de jetons de connexion (« token »).

## Pour aller plus loin

- [Journal des versions](.github/CHANGELOG.md) : chaque changement, ce qu'il a donné sur Twitch, et comment le désactiver.
- [Tests et validation](.github/checks/README.md) : comment le script est vérifié avant chaque version.

## Crédits

Projet indépendant, fondé sur le script vaft de [pixeltris/TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions), avec :

- depuis la 38.0.0, le moteur des directs de son fork [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions) (vaft 68.5.7, licence MIT) ;
- des corrections qui reprennent l'approche de [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) et [xBandaku/TwitchAdSolutions](https://github.com/xBandaku/TwitchAdSolutions) (licence MIT) ;
- le refus des pubs fixes, d'après [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) et [0rpi/twitch-adblock-userscript](https://github.com/0rpi/twitch-adblock-userscript) (licence MIT) ;
- les flux de secours demandés comme un autre spectateur, et l'idée de la table des numéros du direct (39.0.0), d'après scamorza/TwitchAdBlock.

Chaque reprise est signalée dans le [journal des versions](.github/CHANGELOG.md). [Crédits d'origine](https://github.com/cleanlock/VideoAdBlockForTwitch#credits) · [Licence MIT](LICENSE)

Tu peux utiliser, modifier et redistribuer le script en conservant [la licence MIT et les mentions de copyright](LICENSE). L’en-tête du script indique les crédits et le lien vers la licence. Si tu redistribues le fichier, joins aussi le fichier `LICENSE`.

Projet indépendant de Twitch, fourni sans garantie.
