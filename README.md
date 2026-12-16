# Twitch Ad Block Directs & VOD

Ce script pour Violentmonkey filtre les pubs sur Twitch. **En direct**, il cherche une autre diffusion de la même chaîne pour remplacer la pub, puis revient au direct habituel. **En rediffusion (VOD)**, il bloque les demandes de pub qu’il reconnaît au début et en cours de vidéo. Si Twitch incruste la pub dans la vidéo, il retire aussi ces morceaux de pub.

**Version 40.0.6** · pour [Violentmonkey](https://violentmonkey.github.io/get-it/) · [licence MIT](LICENSE)

Les liens d’installation ci-dessous donnent la version stable publiée sur `main`.

**[➜ Installer le script](https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js)** · [Nouveautés](#nouveautés) · [Signaler un problème](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues)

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

## Nouveautés

- **Pub à l’ouverture.** Si un flux tarde et qu’un autre diffuse une pub, le script essaie le suivant sans attendre. Quand la lecture commence en basse qualité, il vérifie plus tôt si la HD est revenue. Si tous les flux sont en pub, il faut encore attendre le retour du direct.
- **Qualité au démarrage.** En mode Auto, le script indique le débit au lecteur avant le chargement du direct pour limiter les départs en 360p. Il respecte tes choix manuels.
- **Rediffusions.** Le script retire aussi les segments de pub qu’il reconnaît dans la vidéo, sans recharger le lecteur.

[Voir l’historique complet des versions](.github/CHANGELOG.md)

## Pendant une pub

Le bandeau **« Pub bloquée »** indique que le script a détecté une coupure. S’il trouve le même passage sans pub, tu continues à regarder le direct. Il essaie de conserver ton choix de qualité, y compris le mode « Auto », et de garder le son coupé si tu l’avais désactivé.

Le script essaie aussi d’empêcher les pubs qui réduisent la vidéo dans un coin et demande à Twitch de désactiver les pubs fixes, notamment à la pause.

## Limites

- Si aucun flux ne fournit le passage sans pub, l’image peut se figer jusqu’au retour du direct. Un secours de qualité inférieure, parfois en 360p, reste possible.
- En HEVC ou AV1, souvent en 1440p, le lecteur peut devoir passer en AVC pendant la pub et revenir à son format à la fin. Chaque passage peut interrompre brièvement la lecture. Sans format compatible, le lecteur doit attendre.
- Twitch peut changer son lecteur ou ses formats de pub. Les chaînes en 1440p, les longues sessions et une vraie pub au milieu d’une rediffusion restent à confirmer sur Twitch pour cette version.

## Réglages et dépannage

Aucun réglage n’est nécessaire pour commencer.

<details>
<summary>Modifier les réglages avancés</summary>

Sur twitch.tv, ouvre la console (**F12**, onglet **Console**), saisis la commande choisie, appuie sur Entrée, puis recharge la page.

| Ce que tu veux | Ligne à coller |
|---|---|
| Désactiver la recherche d’un meilleur secours pendant le 360p | `localStorage.setItem('matteo12sa_fullQualityFirst', 'false')` |
| Demander un rechargement en fin de pub | `localStorage.setItem('matteo12sa_nativeAdEnd', 'false')` |
| Laisser Twitch baisser la qualité d'un onglet caché | `localStorage.setItem('matteo12sa_backgroundQuality', 'false')` |
| Laisser passer la pub qui rétrécit le stream | `localStorage.setItem('matteo12sa_blockShrinkAds', 'false')` |
| Désactiver le refus des pubs fixes et à la pause | `localStorage.setItem('matteo12sa_blockDisplayAds', 'false')` |

Pour revenir au réglage normal, même chose avec `localStorage.removeItem('…')` et le nom du réglage, par exemple `localStorage.removeItem('matteo12sa_fullQualityFirst')`. Les autres réglages, un par correction, sont dans le [journal des versions](.github/CHANGELOG.md).

</details>

<details>
<summary>Comprendre les messages de la console</summary>

Sur Twitch, appuie sur **F12** et ouvre **Console**. Les lignes du script commencent par **MATTEO12SA**, en violet.

| Ligne | Ce que ça veut dire |
|---|---|
| `Twitch Ad Block 40.0.6 chargé` | Le script est actif. |
| `Aucun flux de secours sans pub pour l'instant…` | Tous les secours essayés sont indisponibles ou en pub. L’image peut attendre le retour du direct. |
| `Pub détectée sur … (mid-roll)` | Twitch envoie une pub. |
| `Pub bloquée, flux de secours : mobile_feed` | La pub est remplacée par un flux sans pub. |
| `Fin de la pub (37 s de blocage)` | Le direct normal reprend. |
| `Retour au direct sans rechargement (retard 1.4 s)` | La pub est finie sans coupure, à 1,4 seconde du direct. |
| `Rechargement du lecteur (passage en AVC pendant la pub, léger)` | Le lecteur change de format. D’autres motifs peuvent apparaître, par exemple un retard sur le direct ou une erreur du lecteur. |
| `Numérotation du direct absente : numéros pris dans la playlist, flux de secours recalés sur l'heure` | Twitch n’a pas numéroté la vidéo : le script la numérote lui-même, sans rechargement. |
| `Pub en incrustation empêchée sur …` | La pub qui rétrécit le stream est retirée. |
| `Pubs fixes refusées à la source (dont la pub à la pause)` | Les pubs fixes sont refusées. |
| `Pub VOD bloquée (…)` | Une pub de rediffusion est filtrée. |
| `Pub de VOD retirée (…)` | Une pub incrustée dans une rediffusion est retirée de la vidéo. |

> [!WARNING]
> **`Une pub semble passer sans être bloquée : copie ces lignes pour la signaler`** (en orange) : une pub est peut-être passée, souvent après un changement de Twitch. Copie cette ligne et les suivantes dans un [signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues).

Ces messages peuvent aussi apparaître dans la console. À eux seuls, ils ne permettent pas de conclure que le script a un problème.

- `[Violation] Permissions policy violation: unload is not allowed` peut venir de Twitch ou d’une extension.
- `api.betterttv.net … 404` peut signaler une recherche d’emotes BetterTTV sans résultat.
- `ERR_BLOCKED_BY_CLIENT` indique qu’une demande a été bloquée côté navigateur.

**Journal détaillé :** `matteo12saDebug()` affiche tout ce que fait le script (en anglais), `matteo12saDebug(false)` revient aux lignes courtes. Le choix est gardé.

</details>

## Signaler un problème

Dans ton [signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues), indique la chaîne, le moment du problème et si tu regardais un direct ou une rediffusion. Précise la version du script, ton navigateur et les autres extensions actives. Si possible, joins les lignes **MATTEO12SA** de la console.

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
