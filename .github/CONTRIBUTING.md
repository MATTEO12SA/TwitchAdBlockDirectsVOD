# Contribuer à Twitch Ad Block

Consulte les [règles d’échange](CODE_OF_CONDUCT.md) avant de publier une capture ou un extrait de console.

## Reproduire un problème

Vérifie d’abord les [signalements ouverts](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues). Pour décrire un problème, donne la version, le navigateur, le type de vidéo et les étapes depuis le clic. Si possible, distingue le délai avant la première image du gel qui peut suivre.

Garde uniquement les lignes utiles du filtre `TAB40` et retire les informations de session. Les failles de sécurité disposent d’un [canal privé](SECURITY.md).

## Proposer une correction

1. Crée une branche depuis `main`. Le script distribué est [vaft.user.js](../vaft.user.js).
2. Pour un bug, ajoute si possible un test qui échoue avant la correction. Utilise des données fictives dans les listes de lecture.
3. Depuis la racine du dépôt, lance les contrôles avec Node.js 22 ou plus récent.

```sh
cd .github/checks
npm run check
npm test
```

Le [guide des tests](checks/README.md) explique comment lancer les scénarios dans un navigateur et vérifier qu’un défaut volontaire est bien détecté.

## Ouvrir une pull request

Décris le changement visible, les tests effectués et les limites connues. Pour le lecteur, précise si l’essai concerne un direct ou une VOD, une publicité réelle ou simulée et la qualité automatique ou manuelle. Si le changement touche les autorisations du script, explique pourquoi.

Les contrôles automatiques utilisent des réponses simulées. Un essai en conditions réelles doit préciser si Twitch a effectivement proposé une publicité.

## Préparer une version

Vérifie que la version du script, celle du [README](../README.md) et la première entrée du [journal](CHANGELOG.md) correspondent. Le lien d’installation doit continuer à viser `main`.

Après la fusion, crée le tag sur le commit validé. Pour la Release, joins le script de ce commit, une archive contenant `vaft.user.js` et `LICENSE`, puis les empreintes SHA-256 des deux téléchargements. Avant de publier, vérifie que le script extrait de l’archive est identique au fichier proposé seul, y compris les fins de ligne.
