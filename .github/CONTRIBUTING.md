# Contribuer à Twitch Ad Block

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
