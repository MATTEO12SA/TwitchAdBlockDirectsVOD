# Twitch Ad Block Directs & VOD

Ce script pour Violentmonkey filtre les pubs sur Twitch. **En direct**, il cherche une autre diffusion de la même chaîne pour remplacer la pub, puis revient au direct habituel. **En rediffusion (VOD)**, il bloque les demandes de pub qu’il reconnaît au début et en cours de vidéo. Si Twitch incruste la pub dans la vidéo, il retire aussi ces morceaux de pub.

**Version 40.0.21** · pour [Violentmonkey](https://violentmonkey.github.io/get-it/) · [licence MIT](LICENSE)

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

- **Démarrage du direct**. Le script cherche plus tôt une vidéo disponible. Après une pub, il peut dégager l’affiche « hors ligne » restée devant le direct et reprendre une lecture interrompue après les premières secondes. Ta préférence de qualité est conservée.
- **Quand toutes les sources sont en pub**, le script surveille aussi le retour du direct en 360p. Si Twitch propose un enregistrement public récent de la même émission, il peut le lire en léger différé, puis revenir au direct. Sans vidéo disponible, le démarrage peut encore prendre du temps.

Violentmonkey peut demander de nouvelles autorisations. Le script utilise `unsafeWindow` pour accéder au lecteur et `GM_xmlhttpRequest` pour demander le flux mobile à `gql.twitch.tv` et `ttvnw.net`, sans les cookies du compte. Le diagnostic reste local. Tape `TAB40` dans le filtre de la console pour le voir.

[Voir l’historique complet des versions](.github/CHANGELOG.md)

## Pendant une pub

Le bandeau **« Pub bloquée »** peut apparaître pendant la lecture. Il reste masqué pendant la recherche de la première image. En mode Auto, le lecteur peut commencer en 360p pendant que le script cherche la HD. Le script essaie de conserver tes choix manuels de qualité et de son.

En VOD, si Twitch envoie uniquement des pubs au départ, le script demande la suite de la même vidéo. Si la suite reste introuvable, il laisse Twitch reprendre la lecture. Une pub peut alors passer.

Le script essaie aussi d’empêcher les pubs qui réduisent la vidéo dans un coin et demande à Twitch de désactiver les pubs fixes, notamment à la pause.

## Limites

- La préparation du secours peut demander une liste de lecture supplémentaire, même sans pub. Elle ne télécharge aucun morceau vidéo à l’avance.
- Au démarrage, le script peut utiliser un enregistrement public récent de la même émission en léger différé. Le retour au direct peut sauter quelques secondes. Sans enregistrement compatible ni source de direct disponible, le lecteur peut encore attendre la fin d’une pub.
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
| Attendre le direct au lieu d’utiliser le différé | `localStorage.setItem('matteo12sa_archiveStart', 'false')` |
| Demander un rechargement en fin de pub | `localStorage.setItem('matteo12sa_nativeAdEnd', 'false')` |
| Laisser Twitch baisser la qualité d'un onglet caché | `localStorage.setItem('matteo12sa_backgroundQuality', 'false')` |
| Laisser passer la pub qui rétrécit le stream | `localStorage.setItem('matteo12sa_blockShrinkAds', 'false')` |
| Désactiver le refus des pubs fixes et à la pause | `localStorage.setItem('matteo12sa_blockDisplayAds', 'false')` |

Pour revenir au réglage normal, même chose avec `localStorage.removeItem('…')` et le nom du réglage, par exemple `localStorage.removeItem('matteo12sa_fullQualityFirst')`. Les autres réglages, un par correction, sont dans le [journal des versions](.github/CHANGELOG.md).

</details>

<details>
<summary>Comprendre les messages de la console</summary>

Sur Twitch, appuie sur **F12**, ouvre **Console** et saisis **`TAB40`** dans le champ de filtre. Le nom du fichier contient aussi MATTEO12SA et peut apparaître dans les erreurs d’autres services.

Si un pré-roll retarde le direct, laisse l’onglet visible. Copie les lignes **Démarrage lent** et **Vidéo en mouvement** avec la version du script. En cas d’écran noir persistant, la première alerte suffit. Le diagnostic reste dans ta console.

| Ligne | Ce que ça veut dire |
|---|---|
| `Twitch Ad Block 40.0.21 chargé` | La version 40.0.21 est active. |
| `Secours mobile via GM_xmlhttpRequest` | Violentmonkey a reçu la liste vidéo mobile. Celle-ci peut encore contenir une pub. |
| `Différé temporaire` | Le lecteur a reçu une vidéo récente de la même émission. |
| `Retour au direct … flux disponible` | Le direct est disponible. La lecture peut mettre un instant à le rejoindre. |
| `Démarrage lent … recherche des secours en cours` | Après trois secondes, la recherche d’un flux du direct continue. |
| `Démarrage lent … aucun secours utilisable au premier essai` | La première recherche a échoué. Si le script a observé une pub sur le flux mobile, il l’indique. |
| `Démarrage lent … flux trouvé … mouvement non confirmé` | Le lecteur a reçu une liste de vidéos. Le script précise si des données manquent, si les images se figent ou si le navigateur signale une erreur. |
| `Aucun flux de secours sans pub pour l'instant…` | Tous les secours essayés sont indisponibles ou en pub. L’image peut attendre le retour du direct. |
| `Pub détectée sur … (mid-roll)` | Twitch envoie une pub. |
| `Pub bloquée, flux de secours : mobile_feed` | Le script a transmis des segments du direct au lecteur. L’affichage de la vidéo reste à confirmer. |
| `Vidéo en mouvement sur …` | Le lecteur a présenté des images qui avancent. Le délai part du clic sur la chaîne si le script l’a vu, sinon de la détection de la pub. |
| `Fin de la pub (durée de la coupure 37 s)` | La coupure a été suivie pendant 37 secondes. Une source de secours a pu démarrer bien avant sa fin. |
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

Dans ton [signalement](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues), indique la chaîne, le moment du problème et si tu regardais un direct ou une rediffusion. Précise la version du script, ton navigateur et les autres extensions actives. Si possible, joins les lignes filtrées avec **`TAB40`**, sans lien privé ni identifiant de session.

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
