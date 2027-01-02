# Validation et contribution

## Choisir un contrôle

Depuis ce dossier, avec Node 22 ou plus récent. Les tests travaillent sur des données locales et un lecteur simulé.

| Commande | Utilisation |
|---|---|
| `npm run test:quick` | Après une modification. Syntaxe, tests Node et détection des défauts ciblés. La durée varie avec la charge de la machine. |
| `npm run test:browser` | Avant publication, en complément. Lecteur, réseau et moteur dans un navigateur. Les groupes de reprise et de fin de coupure sont répartis entre les fichiers navigateur. |
| `npm run test:mutants` | Échantillon seul. Vérifie que chaque défaut provoque deux fois l’échec d’au moins un même test nommé. |
| `npm run test:mutants:full` | Audit ponctuel de tous les défauts, navigateur inclus. Peut prendre plusieurs heures. |

Les défauts ciblés passent dans des processus Node séparés, avec quatre tâches simultanées au maximum. Le nombre de tâches dépend des processeurs disponibles. Pour le réduire sous PowerShell, utiliser `$env:VAFT_MUTATION_JOBS = '2'`. Les essais navigateur de l’audit des défauts restent séquentiels. Un contrôle annulé ou interrompu invalide la mesure.

Le lancement manuel sur GitHub utilise aussi l’échantillon. Les contrôles automatiques sur `main` et les demandes de fusion gardent la syntaxe, les tests Node et le navigateur.

### Installer le navigateur une fois

```sh
npm install --no-save --package-lock=false playwright@1.65.0
npx playwright install chromium
```

Sous Windows, les tests cherchent aussi Edge et Chrome. Les variables `VAFT_TEST_NODE_MODULES`, `VAFT_TEST_EXECUTABLE` et `VAFT_TEST_SCRIPT` permettent de choisir une installation de Playwright, un navigateur et une autre copie du script.

### Lire les résultats

- Les tests Node couvrent la version, l’intégrité du moteur, les secours, les balises publicitaires, la VOD, les pubs côté page et les alertes.
- `opening.test.cjs` vérifie la demande envoyée à l’ouverture d’un direct. Il couvre les refus de Twitch, l’absence de réponse, l’annulation, les rediffusions et les lecteurs intégrés. Il vérifie aussi le morceau complet donné au départ, avec et sans qualité enregistrée. Un cas de `page-player.cjs` refait ce contrôle dans un navigateur. Pour vérifier les défauts volontaires, lancer `node mutants.cjs --node-only` avec les identifiants qui commencent par `ouverture-` ou `depart-entier-`.
- Le secours demandé avec le compte est vérifié dans `stability.test.cjs` et `zero-360p.cjs`. Il ne doit jamais être demandé au lancement ou sans compte, ni passer devant un secours déjà prêt. Un refus, une absence de réponse ou une pub doit laisser la recherche habituelle continuer. Pour vérifier que ces tests détectent les défauts, lancer `node mutants.cjs --node-only compte-au-lancement compte-sans-connexion compte-devine compte-devant compte-attente-longue compte-attente-avc compte-redemande compte-anonyme compte-web compte-derriere-lent compte-course-avc compte-course-basse compte-course-oubli`.
- Le différé pendant un mid-roll est vérifié dans `stability.test.cjs`, avec un direct et un enregistrement qui avancent sur la même horloge. Il ne doit servir que si aucun secours n’est sans pub. La vidéo doit reprendre là où le direct s’est arrêté, sans numéro déjà donné. Un enregistrement refusé, ancien ou arrêté doit laisser l’attente habituelle. Les défauts volontaires commencent par `differe-`.
- `outside.test.cjs` vérifie le message qui autorise la vidéo hors de la page sur Edge. Seule la clé d’Edge doit changer, dans une copie. Un cas de `page-player-recovery.cjs` contrôle le message reçu par le Worker et le retour au mode habituel après une panne. Un autre vérifie que la page se recharge une seule fois. Les défauts volontaires commencent par `hors-page-`.
- `whole-script.test.cjs` fait tourner le script entier, page et moteur ensemble, contre le faux Twitch. Les autres fichiers Node appellent chaque fonction seule. Une horloge simulée fait passer une minute de vidéo en un dixième de seconde. On vérifie qu’aucune pub n’est donnée, que la vidéo avance à la fin avec le son, et que chaque réglage arrive bien au moteur.
- Les lignes de la console sur les pubs sont vérifiées dans `stability.test.cjs`. Le lancement sans pub s’écrit une seule fois, et jamais quand la première liste contient un segment inconnu. La fin d’une coupure doit dire quand l’image a pu attendre. Les défauts volontaires commencent par `console-`.
- Le diagnostic du démarrage est vérifié avec un pré-roll, un secours mobile en pub, une erreur du lecteur et une reprise tardive. Les tests écartent les alertes après un changement de chaîne, en pause volontaire et dans un onglet masqué.
- Pour vérifier la deuxième lecture mobile, l’absence d’ancienne vidéo, la mesure des images et le changement de lecteur, lancer `node mutants.cjs --node-only depart-mobile depart-mobile-perime depart-image volume-detruit intervalle-mobile intervalle-mobile-retard intervalle-decale`.
- Dans `live-table.cjs`, les quatre cas `clocked pre-roll` partagent une horloge entre toutes les qualités. Le scénario fMP4 reprend la structure de fenêtres publicitaires observées sur Twitch, avec quatre à six segments sans numéro de direct ni préchargement. Le retour progressif est simulé. Le faux serveur vérifie les listes et les requêtes. Il ne décode pas de vidéo réelle.
- Pour vérifier le démarrage pendant un pré-roll, lancer `node mutants.cjs preroll-attente preroll-vide preroll-troisieme preroll-remontee preroll-rotation preroll-rejet preroll-dates preroll-perime`. Avec une liste de défauts, chaque fichier de tests est contrôlé sur le script intact juste avant sa première utilisation. Le contrôle initial de la batterie complète reste inchangé.
- Pour reproduire la panne de reprise, lancer `node --test tests/page-player-recovery.cjs tests/held-break.cjs`. Le secours mobile fonctionne d’abord, puis passe en pub. Dans un cas le lecteur arrête ses demandes, dans l’autre il continue. On vérifie respectivement une seule relance après confirmation du direct et une reprise sans rechargement.
- Depuis la 40, le faux Twitch sert aussi une VOD comme Twitch la sert à un compte connecté : une liste `/v1/vod/` qui avance comme un direct, avec la pub incrustée (forme relevée le 15 décembre). La pub doit être retirée, les vrais numéros gardés et le lecteur jamais rechargé. Quatre défauts volontaires vérifient ce test.
- Les tests navigateur couvrent notamment les requêtes natives, la continuité des segments et la qualité pendant les coupures. Leur nombre varie selon les navigateurs disponibles.
- La passe rapide affiche le nombre total de transformations dont elle vérifie la syntaxe et les cibles, puis le nombre de défauts dont elle vérifie la détection. Seul l’audit complet mesure la détection de tous les défauts.
- La première passe exécute le fichier cible en entier. Pour confirmer un défaut de stabilité, un nouveau processus relance les tests qui ont échoué. Au moins un même test nommé doit échouer deux fois. Une sélection vide ou interrompue invalide le résultat.
- Dans `stability.test.cjs`, la 40 vérifie les annonces de segments après une coupure, la reprise entre deux qualités, les deux sens de changement de numérotation et le démarrage sur une pub avec des secours dont les dates concordent ou divergent. Une horloge simulée vérifie aussi le nombre de lectures quand une heure de fin de pub périmée reste annoncée.
- Le groupe A35 exerce la reprise devant un trou, la pause volontaire, le retour de la vidéo après la fin de la coupure et le rechargement si le tampon reste vide. Pour le rejouer seul avec le navigateur configuré, utiliser `node --test --test-name-pattern=A35 tests/page-player-recovery.cjs`. Vérifier que les onze cas sont exécutés, dont la reprise spontanée pendant l’attente : retard de 9 ou 20 s, illisible (absent, nul, erreur, illisible au moment de décider) et pause.
- Depuis la 39.7.0, le faux Twitch écrit le début et la fin des pubs comme les captures du 3 décembre : une coupure et le numéro du direct avant les segments annoncés d’avance. L’ancienne forme reste un cas difficile (`lookAhead: 'unnumbered'`). Chaque correction de la 39.7.0 a un test qui échoue sans elle : reprise après une pub d’ouverture, coupure après un trou sauté (même flux compris), liste brute plus courte, session de secours gardée après une panne passagère, rechargement au changement de moteur, segment annoncé d’avance (MAP et coupure comprises), son après un clic ou une molette, qualité fixée par le script, réglages après un rechargement, contrôle du retard après une reprise spontanée. Les cas trouvés pendant la relecture sont repris dans `stability.test.cjs`.
- Les mêmes lignes de durée et de titre peuvent se répéter. Un test vérifie que les changements de durée, de titre et de balises publicitaires sont respectés, y compris avec des fins de ligne Windows.
- Le faux lecteur reçoit un état réseau contrôlé, même si le PC perd sa connexion. Le test A4 vérifie les deux transitions et l’absence de rechargement hors ligne. Les essais sur Twitch gardent l’état réseau réel.
- Les scénarios de reprise distinguent le premier morceau de direct disponible de la confirmation de fin de pub. Les tests simulent aussi deux morceaux reçus ensemble, des numéros trop grands et la suppression des entrées périmées après un saut.
- Depuis la 39.3, des cas supplémentaires vérifient le remplacement du gestionnaire de pubs fixes, les confirmations tardives et les erreurs des anciens Workers. Le faux réseau retire les numéros du direct sur la page et les secours pour comparer repli automatique, manuel et perte en cours de coupure avec un premier secours en panne.
- Les tests de la 39.2.2 vérifient la remontée vers une résolution intermédiaire, les trous internes et les répétitions de numéros, un changement de flux continu, la lecture unique du contenu et une expiration pendant cette lecture.
- Les vérifications d’installation contrôlent les adresses de mise à jour, les mentions MIT et l’identité du script. Des tests couvrent les dépendances Webpack, les cadres inaccessibles, les extensions qui perturbent le Worker et les événements de pause tardifs.
- Ces contrôles ne prouvent pas le blocage d’une publicité réelle. Les mesures sur Twitch restent distinctes. Une réponse locale en `data:` peut être refusée par la politique de sécurité de la page.

Pour isoler un défaut, lancer par exemple `node mutants.cjs --node-only cue-ignore`. Les fichiers concernés doivent d’abord réussir sur la copie intacte. Une mesure interrompue ou un identifiant inconnu donne le code 2. Un défaut non détecté donne le code 1. L’option `--all-files` poursuit après la première détection.

[Résultats et protocole des versions précédentes](HISTORIQUE.md)

## Pour signaler un problème

Ouvrir une [issue](https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD/issues) en précisant la version du script, le navigateur, le gestionnaire, les autres scripts actifs et si le problème concerne un direct ou une VOD. Décrire les étapes et le résultat attendu ; un lien public vers la vidéo peut aider.

Pour une publicité VOD, les informations utiles sont la méthode et le chemin de la requête, son format de réponse, les marqueurs `rt`, `bp` et `pj.v`, et l'effet de l'activation/désactivation du script après rechargement. Ne pas publier de cookies, jetons, URL signées, HAR brut ou en-têtes de connexion. Les tests du dépôt utilisent exclusivement des valeurs fictives.

Un changement doit rester limité au problème reproduit, passer les contrôles et être décrit dans le journal des versions. Les nouveaux formats publicitaires doivent être validés avant d'élargir le ciblage.
