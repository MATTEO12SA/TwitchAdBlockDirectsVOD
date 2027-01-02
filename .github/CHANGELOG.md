# Journal des versions

## 40.1.0 — 2 janvier 2027

### Démarrage plus rapide

Quand on clique sur une chaîne, Twitch remplit sa page (panneaux, boutons, chat) pendant que la vidéo démarre. La page est alors occupée et lance la vidéo en retard. Le script fait maintenant patienter ces informations jusqu’à la première image, puis les rend une par une. Le titre et les avertissements de Twitch sur le contenu n’attendent jamais. Sans image après 0,9 seconde, tout est rendu d’un coup. Si on quitte la page, la suivante n’attend pas. Aucune demande n’est retardée, changée ou supprimée.

L’image pouvait aussi s’afficher, puis rester fixe de 0,5 à 1 seconde. Le lecteur de Twitch commence par le morceau de vidéo encore en cours de fabrication, et il n’y a parfois presque rien dedans. Le script regarde ce que Twitch a déjà reçu. S’il y a nettement moins d’une seconde de vidéo, il donne d’abord le dernier morceau complet. L’image bouge tout de suite. Dès qu’une seconde du morceau suivant est arrivée, la vidéo passe au début de ce morceau, sans s’arrêter : elle se retrouve là où Twitch aurait démarré. Cela peut ajouter deux secondes de vidéo à télécharger. Si la faible latence est coupée dans le lecteur, le script ne change pas ce morceau.

Quand une qualité est enregistrée dans Twitch, son lecteur demande d’abord une petite image, puis la qualité choisie. Le script ne s’occupe que de la qualité choisie.

Mesuré le 2 janvier 2027 dans un Edge à part, sans compte, avec et sans ces deux réglages. Dix-neuf chaînes avec une qualité 1080p enregistrée, huit en qualité automatique :

| | 1080p, sans | 1080p, avec | Automatique, sans | Automatique, avec |
| --- | --- | --- | --- | --- |
| La vidéo bouge, au milieu des mesures | 1,38 seconde | 0,98 seconde | 1,51 seconde | 0,95 seconde |
| La vidéo bouge, au pire | 2,34 secondes | 1,20 seconde | 1,77 seconde | 1,40 seconde |
| Le titre s’affiche, au milieu des mesures | 1,09 seconde | 0,73 seconde | 1,22 seconde | 0,72 seconde |
| Image arrêtée plus de 0,15 seconde au départ | 7 fois | 1 fois | 3 fois | 0 fois |
| Retard sur le direct, en moyenne | 1,65 seconde | 1,73 seconde | 1,88 seconde | 2,14 secondes |

Sans compte, la vidéo est partie plus tôt 24 fois sur 27, et jamais plus tard d’un dixième de seconde ou plus. Dans un autre essai sur 14 chaînes, face à la 40.0.27 publiée, la vidéo a commencé à bouger après 1,01 s en médiane avec la 40.1.0, contre 1,22 s avec la 40.0.27.

Avec un compte dans Edge, nous avons comparé 22 ouvertures sur 9 chaînes avec la même 40.1.0, 11 avec les deux réglages activés et 11 avec les deux désactivés. Avec les réglages activés, la vidéo a commencé à bouger après 1,40 s en médiane contre 1,60 s. Aucun arrêt de plus de 0,15 s au démarrage, contre 3 auparavant. Le démarrage a été plus lent sur 3 chaînes sur 9 et le retard moyen sur le direct est passé de 1,7 à 1,9 s. Twitch n’a envoyé aucune pub pendant cette comparaison.

Pour revenir à l’ancien comportement, mettre `matteo12sa_videoFirst` et `matteo12sa_wholeStart` à `false`, puis recharger Twitch. Le premier concerne les informations de la page, le second le morceau complet.

### Pubs incrustées dans une rediffusion complète

Twitch prépare des pubs incrustées dans la vidéo des rediffusions, une toutes les huit minutes d’après le nom de son réglage. Le 29 décembre 2026, son fichier public ne les donnait encore à personne.

Le script savait les retirer quand Twitch envoie la rediffusion petit à petit, comme un direct. Si la liste contient toute la vidéo d’un coup, il ne gardait que la partie après la dernière pub. Dans un essai d’une heure avec huit pubs, il restait 24 morceaux de vidéo sur 360. Maintenant, toutes les pubs sont retirées et toute la vidéo est gardée.

### Garder le lecteur de Twitch où les pubs sont bloquées

Twitch a un deuxième lecteur vidéo, qu’il garde éteint. Le 29 décembre 2026, nous l’avons allumé dans un navigateur à part, sans compte, avec une pub imitée :

| | 40.0.27 | 40.1.0 |
| --- | --- | --- |
| Lecteur utilisé | le nouveau | l’habituel |
| Pub | elle passe | bloquée |
| Plus long arrêt de l’image | 17,8 secondes | aucun |

Twitch a aussi un interrupteur pour une autre adresse vidéo, éteint lui aussi. Allumé à la main, il ne donnait aucune image, même sans le script. La 40.1.0 garde l’adresse habituelle et l’image arrive.

Le script laisse ces deux interrupteurs éteints dans la page, sans rien enregistrer. Rien ne change tant que Twitch ne les allume pas. Pour laisser Twitch choisir, mettre `matteo12sa_usualPlayer` à `false`, puis recharger Twitch.

### Fausse alerte dans le mini-lecteur

Dans le mini-lecteur, le lecteur détaché et la vue modérateur, la console pouvait écrire « Une pub semble passer sans être bloquée » alors que la pub était bloquée. L’alerte compare maintenant la chaîne à celle que le lecteur joue, plus à l’adresse de la page.

Six lignes qui ne servaient plus à rien sont retirées du moteur.

## 40.0.27 — 29 décembre 2026

### Rediffusion d’un direct encore en cours

Quand on ouvrait la rediffusion d’un direct pas encore terminé, l’image pouvait rester arrêtée une dizaine de secondes. Un clic dans la barre de temps faisait souvent la même chose. Parfois, la vidéo repartait toute seule à la fin et y restait figée.

Le lecteur de Twitch lit cette vidéo comme un direct, ce qui pose deux problèmes :

- **Il s’ouvre à la fin**, puis la page lui demande le début ou l’endroit où l’on s’était arrêté. Il pouvait revenir à la fin juste après. Le script lui donne maintenant le début comme point de départ. L’heure demandée par la page ou par un lien reste prioritaire.
- **Après chaque déplacement, il attend la prochaine mise à jour de sa liste**, toutes les 10 à 12 secondes, avant de continuer. Le script avance cette mise à jour dès que le lecteur a fini de télécharger.

Le reste de la liste n’est pas modifié, donc la durée continue de s’allonger pendant le direct.

Comparé à la 40.0.26 le 29 décembre 2026, avec le vrai lecteur, sans compte, sur les mêmes vidéos au même moment. Une seule visite par vidéo et par version :

| | 40.0.26 | 40.0.27 |
| --- | --- | --- |
| Ouvertures sans image après 8 secondes | 4 sur 6 | 0 sur 6, image en 3,1 à 4,8 secondes |
| Clics au milieu de la vidéo pas repartis à la fin de l’essai | 2 sur 6 | 0 sur 6, reprise en 0,5 seconde au plus |
| Liens vers une heure précise, sans image après 11 secondes | 2 sur 3 | 0 sur 3, image en 4 à 7,2 secondes |

Avec un compte, dans Edge, dix ouvertures sur dix arrivent au bon endroit, et vingt clics d’affilée repartent en 0,7 seconde au plus. Sans cette correction, une ouverture sur quatre repartait à la fin et restait figée. Un autre clic, fait pendant que l’ordinateur était très occupé, n’avait pas repris après 7 secondes. Cela ne s’est pas reproduit.

En passant d’une rediffusion à une autre, la page de Twitch demande parfois l’heure de la vidéo précédente. Cela arrive aussi sans le script, et cette version ne le change pas.

Les rediffusions terminées et les directs ne changent pas. Chaque déplacement peut ajouter une demande de liste à Twitch.

### Vraies pubs en direct, avec un compte

Le blocage des pubs en direct est celui de la 40.0.26, qui n’avait été essayé en plein direct qu’avec des pubs imitées. Le 29 décembre 2026, dans Edge avec un compte, huit vraies pubs ont été bloquées sur huit : cinq pré-rolls et trois mid-rolls. Deux coupures de 43 et 42 secondes, suivies en entier sur la même chaîne, ont gardé le 1440p sans arrêt de l’image.

## 40.0.26 — 26 décembre 2026

Cette version contient aussi toute la 40.0.25, qui n’a pas été publiée seule. Elle est installée depuis le 25 décembre dans Edge avec un compte, sans problème signalé. Le comportement pendant une vraie pub en plein direct n’a pas été mesuré.

Trois corrections trouvées pendant le contrôle général du 24 décembre. Elles sont vérifiées avec un faux Twitch. La deuxième est aussi essayée avec le vrai lecteur et une pub imitée de 26 secondes : 22 secondes d’arrêt avec la 40.0.25 dans la fenêtre à part, aucun arrêt avec cette version. Dans le mini-lecteur, un arrêt de 13 secondes est resté inexpliqué sur huit essais.

- **Un secours redevenu propre sert plus vite.** Pendant un mid-roll, la liste de Twitch a quelques secondes d’avance sur le direct. Le script donnait alors une vidéo vide au bout de 6 secondes, et le secours sans pub ne rattrapait plus son retard. Il attend maintenant jusqu’à 12 secondes si ce secours avance. Sur quatre coupures enregistrées puis rejouées, 388 morceaux du direct sur 490 arrivent au lecteur, au lieu de 151.
- **L’enregistrement public marche aussi hors de la page de la chaîne.** Dans le mini-lecteur, la fenêtre à part (`player.twitch.tv`) et la vue de modération, la page refusait cette demande. L’image attendait donc la fin du mid-roll.
- **Le son ne revient plus tout seul.** Un lecteur muet depuis son ouverture reste muet après un rechargement fait par le script. S’il avait du son, le son revient comme avant.

## 40.0.25 — en test le 24 décembre 2026, incluse dans la 40.0.26

### Garder le 1440p pendant une pub

Sur certaines chaînes, Twitch réserve le 1440p en HEVC aux personnes connectées. Le script demandait ses flux de secours sans le compte. Il ne recevait donc que du 1080p en AVC. Le lecteur devait changer de format au début puis à la fin de la pub, avec une courte pause à chaque fois.

Pendant une pub en plein direct, le script demande maintenant aussi un secours avec la connexion de la page. Si ce flux est sans pub et dans le bon format, le lecteur garde sa qualité et ne se recharge pas.

Ce secours ne passe jamais devant un flux déjà prêt dans le format du lecteur. Il est demandé en parallèle des autres. Un lecteur en HEVC ou AV1 l’attend une seconde au plus avant de passer en AVC. S’il est refusé, absent ou contient une pub, la recherche continue comme dans la 40.0.24.

Rien ne change sans compte, au lancement d’un direct et dans les rediffusions. Pour ne plus utiliser le compte, mettre `matteo12sa_accountBackup` à `false`, puis recharger Twitch. Ce réglage coupe aussi l’ancienne demande avec le compte, faite quand Twitch refuse un secours sans compte.

Ce changement est vérifié avec un faux Twitch. L’essai sur de vraies pubs avec un compte reste à faire.

### Continuer la vidéo quand tous les secours ont une pub

En plein direct, Twitch met parfois une pub sur toutes les sources à la fois. L’image restait alors arrêtée jusqu’à la fin de la pub.

Twitch enregistre beaucoup de chaînes pendant le direct, et cet enregistrement public n’a pas de pub. Il a quelques secondes de retard. Le lecteur recule donc d’une dizaine de secondes dans la vidéo qu’il a déjà, puis le script lui donne la suite avec l’enregistrement. Dès qu’un flux du direct est libre, le lecteur revient au direct et saute les secondes de retard.

Le script ne le fait que si aucun secours n’est sans pub. L’enregistrement est demandé sans le compte. S’il est absent, réservé aux abonnés ou arrêté, l’image attend comme avant.

Essayé avec le vrai lecteur de Twitch, sans compte et avec une pub imitée de 26 secondes sur toutes les sources. Aucun arrêt sur trois chaînes, puis un retour à 2 secondes du direct au plus. Lors d’un seul essai côte à côte sur la même chaîne, la 40.0.24 s’est arrêtée 11,5 secondes et une copie presque finale de cette version ne s’est pas arrêtée. Une pause d’une à deux secondes reste possible si le lecteur a peu d’avance au début de la pub. Une vraie pub reste à observer.

Pour ne pas utiliser l’enregistrement pendant une pub en plein direct, mettre `matteo12sa_archiveMidroll` à `false`, puis recharger Twitch.

Les deux idées viennent de [Purple AdBlock](https://github.com/arthurbolsoni/Purple-adblock) (licence Apache-2.0). Son code n’a pas été copié.

### Trouver plus vite un secours sans pub

Twitch peut mettre une pub au début de chaque nouveau flux de secours. L’image attend alors qu’un flux se libère. L’un des types de secours évite cette pub quand il est demandé sans identifiant d’appareil. Le script le demande maintenant ainsi.

Mesure faite sans compte le 24 décembre 2026 sur 30 chaînes : ce secours commençait par une pub 14 fois sur 30 avec l’identifiant, et jamais sans. L’effet pendant une vraie pub en plein direct reste à observer.

### Autres corrections

- La pub fixe est aussi refusée dans les vidéos mises en ligne et les premières. Avant, seules les rediffusions et les moments forts étaient couverts. La demande a été lue dans le code de Twitch, pas encore vue en vrai.
- Le journal détaillé n’écrit plus l’adresse complète d’une liste vidéo.
- Le script vérifie une dernière fois l’adresse de chaque demande confiée à Violentmonkey.

## 40.0.24 — 22 décembre 2026

### Départ plus rapide sur Edge

Juste après un clic, la page de Twitch est occupée pendant environ deux secondes. La vidéo déjà téléchargée attend alors son tour. Le lecteur de Twitch sait recevoir la vidéo sans passer par la page. Twitch active ce mode sur Chrome et le refuse sur Edge, sans donner de raison. Le script l’autorise aussi sur Edge.

Lors d’un essai connecté sur six chaînes, avec les deux changements de cette version, la lecture continue a commencé 1,3 seconde plus tôt en médiane qu’avec la demande de la 40.0.21. Aucun arrêt n’a été observé. Chaque visite a duré 11 secondes.

Le gain varie selon la chaîne et le PC. Mesuré seul, avec un compte, sur huit chaînes sans pub, ce mode a fait partir la vidéo plus tôt à chaque fois, de 0,6 seconde en médiane. L’écart allait de presque rien à 1,6 seconde. Dans un navigateur ralenti et sans compte, la 40.0.24 est partie plus tôt que la 40.0.21 dans 15 comparaisons sur 20.

La vidéo est aussi plus proche du direct et garde moins d’avance, une à deux secondes dans cet essai. Une connexion instable peut donc se remarquer plus vite. Pour laisser Twitch décider, mettre `matteo12sa_videoOutsidePage` à `false`, puis recharger la page.

Si le lecteur refuse la vidéo (erreur 3000 ou 4000), le script recharge la page une fois et revient au mode habituel pendant 24 heures. Il y revient aussi quand le lecteur plante. Pour réessayer plus tôt, supprimer `matteo12sa_videoInPageUntil` du stockage local. Rien ne change sur les autres navigateurs ni dans les lecteurs intégrés à d’autres sites.

Dans ce mode, la vidéo n’a pas d’adresse dans la page. Les aides au départ et le rapport de pub manquée la reconnaissent autrement.

### Lancement sans pub

Quand on ouvre un direct, le script le demande à Twitch comme un lecteur intégré et sans l’identifiant de l’appareil. La connexion au compte est conservée. Lors de trois essais connectés, Twitch n’a ajouté aucune pub au lancement sur 18 visites. Avec la demande précédente, il y en avait 8 sur 18. Ces essais sont courts et Twitch peut changer de comportement à tout moment.

La demande change aussi quand une chaîne s’ouvre par son adresse, dans un nouvel onglet ou après un rechargement de la page. Le script ne modifiait pas ce cas auparavant.

Si Twitch refuse, répond mal ou ne répond pas en 2,5 secondes, le script envoie la demande habituelle. Il la garde pour cette chaîne jusqu’au rechargement de la page, sauf si la connexion ou Twitch est en panne. Le filtrage et les flux de secours restent en place si une pub apparaît.

Les pubs en cours de direct, les rediffusions, le mini-lecteur et les lecteurs intégrés à d’autres sites ne changent pas. Pour revenir à la demande habituelle, mettre `matteo12sa_openingWithoutAd` à `false`, puis recharger Twitch.

L’idée vient de [Purple AdBlock](https://github.com/arthurbolsoni/Purple-adblock) (licence Apache-2.0). Son code n’a pas été copié.

### Console plus claire

- Un direct ouvert sans pub l’indique : `Aucun pré-roll détecté sur …`. Avant, rien ne s’affichait.
- La fin d’une pub donne le résultat. Soit un flux de secours a été envoyé au lecteur, soit l’image a pu attendre parce qu’il en manquait un.
- Le type de pub, pré-roll ou mid-roll, est écrit sur les trois lignes d’une coupure : détectée, bloquée, fin. Une pub sans type arrivée en plein direct n’est plus appelée pré-roll. Une pub imitée par `simulateAds` est signalée comme telle.
- La ligne `Pub bloquée` précise la qualité du flux de secours.
- « Image figée » n’accuse plus une pub quand le lecteur se bloque pour une autre raison.
- `simulateAds` répond dans la console. Avant, la commande ne disait rien.
- Le nombre de segments n’apparaît plus que lors d’un démarrage lent.

Le blocage lui-même ne change pas.

Cette version part de la 40.0.21. Les versions 40.0.22 et 40.0.23 n’ont pas été publiées.

## 40.0.21 — 19 décembre 2026

Après une publicité au lancement, l’affiche « hors ligne » de la chaîne pouvait rester devant le direct déjà en lecture. Le script rend cette affiche transparente sans recharger le lecteur. Si Twitch arrête la vidéo après les premières secondes faute de données, le script peut aussi demander une reprise à leur retour. Une pause volontaire reste prioritaire.

Lors du passage en AVC au démarrage, l’image peut se figer après quelques instants alors que le direct est déjà en mémoire. Pendant la première seconde et demie, si le temps avance sans aucune nouvelle image, le script peut demander une seule reprise à la position courante.

Si Twitch abandonne un premier flux mobile 720p avant de le lire pour changer de format, le script peut préparer le 1080p pendant ce changement. Une qualité plus basse reste disponible si elle arrive en premier.

Si les seules images du direct en HD datent d’avant la pub, le script continue de chercher une vidéo plus récente, y compris en 360p si nécessaire. Dès que la HD revient, elle garde la priorité.

Le diagnostic du démarrage tient compte des images perdues signalées par le navigateur. Il pouvait annoncer que la vidéo avançait alors que l’image restait figée.

Lors du passage temporaire en AVC, le lecteur reçoit les qualités disponibles. Une même vidéo en 1080p pouvait aussi être annoncée en 1440p et se charger deux fois. Le script préserve le choix enregistré même si l’onglet se ferme pendant le changement de format.

Quand on clique sur une chaîne en direct dans les suggestions de la barre de recherche, le script prépare aussi le secours mobile dès le clic. Le simple survol ne déclenche rien.

Lors d’une pub au démarrage, le lecteur peut demander une vidéo encore en cours d’encodage. Si le secours mobile le permet, le script lui propose un segment déjà complet. La liste suivante revient au rythme normal du direct.

Quand toutes les sources essayées restent en pub, le script vérifie le retour du direct entre deux tentatives. La fin annoncée par Twitch peut être en avance ou en retard. Le script peut anticiper une vérification et garder jusqu’à cinq essais supplémentaires sur la même chaîne pendant les 18 premières secondes de la coupure.

Après un premier échec en HEVC ou AV1 avec une pub sur le secours mobile, le script vérifie aussi la piste HD en AVC de la chaîne si elle existe. Le lecteur ne change de format qu’après réception de vidéo.

Si le direct reste indisponible, le script peut utiliser un enregistrement public récent de la même émission et revenir au direct dès que possible. Il signale les refus d’accès au différé et cesse de redemander la liste refusée. Une réponse tardive de la chaîne précédente ne doit plus relancer le lecteur.

Sur un direct en HEVC ou AV1 qui démarre par une pub, le script vérifie plus tôt la vidéo mobile en AVC si le flux mobile ne propose pas le format du lecteur. Une réponse dans le format initial garde la priorité pendant la courte vérification de compatibilité.

Lors d’un changement de format, le lecteur peut reprendre immédiatement la liste HD déjà vérifiée pour la même qualité. Si Twitch commence en 360p, la recherche de la HD peut aussi démarrer pendant ce changement.

Si le mode Auto change de format juste avant de lire la première vidéo, le script tient compte du secours AVC qu’il vient de vérifier. Il évite une seconde attente si ce secours est encore valable et que le lecteur n’a demandé aucun segment.

Si le secours mobile HD est en pub, le script vérifie aussi son 360p quand il est proposé. La recherche de la HD continue. À la fin annoncée de la pub, il peut revérifier le 360p de la chaîne jusqu’à huit fois en six secondes. Il protège la première image du direct contre un changement de format tardif. Si Twitch fournit encore uniquement de la publicité, le direct reste indisponible.

## 40.0.20 — 17 décembre 2026

Quand le premier morceau est court, le script vérifie le remplissage du lecteur toutes les 100 ms, douze fois au maximum. Il laisse Twitch démarrer à tout moment. Un direct de secours confirmé conserve la priorité au clic.

Au retour de la pub, un lecteur en marche à moins de trois secondes du direct garde sa position. Quand les morceaux du direct ont des durées variables, le script recalcule le temps de départ à partir des durées vérifiées sur une suite continue.

Le diagnostic TAB40 vérifie si une image qui vient d’arriver se met à avancer avant de signaler un blocage. Sur un démarrage lent avec secours, il précise aussi la résolution et le format du premier secours connu.

Si Twitch déclare la lecture terminée pendant une pub avant la première image, le script peut relancer une fois ce lecteur vide dès qu’un secours AVC est confirmé. Ce rattrapage est réservé au même clic sans intervention sur le lecteur.

## 40.0.19 — 17 décembre 2026

Sur un direct ordinaire, le script ne demande une lecture anticipée que si le lecteur dispose d’au moins 0,9 seconde de vidéo continue. Twitch peut toujours démarrer plus tôt. En cas de pub au clic, le script conserve son aide immédiate dès que le secours de la bonne chaîne est prêt.

Le diagnostic TAB40 sépare les visites et écarte les demandes de pub qui ont commencé sur la page précédente. Si les images arrivent par groupes mais que la vidéo avance, il laisse au navigateur une chance de confirmer la lecture avant de signaler un gel.

## 40.0.18 — 16 décembre 2026

Quand tu ouvres un direct, Twitch pouvait remettre la vidéo en pause juste après la demande de lecture du script. Le script s’adresse maintenant au lecteur Twitch dès que la vidéo est prête. Il tente cette aide une seule fois, si le lecteur veut déjà démarrer et que tu n’as pas touché à ses commandes.

Si tu reviens sur une chaîne quittée pendant une pub, le script utilise les nouvelles qualités reçues de Twitch. Il évite ainsi de recharger le lecteur à cause d’une ancienne coupure.

Pendant une pub au démarrage, cette aide attend la confirmation du direct de la chaîne choisie. Le diagnostic TAB40 indique aussi quand la lecture a été demandée et combien de segments ont été trouvés. Le délai dépend encore des images disponibles et de la connexion. Les VOD et les autorisations restent inchangées.

## 40.0.17 — 16 décembre 2026

Cette mise à jour réunit aussi les améliorations des versions de test 40.0.15 et 40.0.16 décrites ci-dessous. Elle conserve les autorisations de la 40.0.14.

Quand les qualités mobiles arrivent un peu tard, le script peut encore préparer le direct de secours pendant que Twitch répond. Il annule cette préparation si la réponse principale est déjà arrivée ou si tu as changé de chaîne. Une liste de lecture supplémentaire peut être demandée même si le direct démarre sans pub.

Si la liste préparée ne contient encore que des pubs, le direct peut être revenu entre-temps. Le script peut alors relire cette liste une fois dans le temps restant. Si le premier morceau du direct est déjà là, il le garde.

## 40.0.16 — en test le 16 décembre 2026

Au démarrage, si Twitch tarde à répondre et que la chaîne peut afficher une pub, le script peut demander plus tôt une liste de secours mobile déjà disponible. Il s’agit d’une liste de lecture supplémentaire, même si aucune pub ne se présente finalement. Il ne télécharge aucun morceau de vidéo à l’avance. Le direct habituel reste prioritaire.

Dans Edge, la console pouvait annoncer une longue attente alors que la vidéo avançait déjà. Quand les rappels du navigateur sont espacés, le script vérifie aussi le nombre d’images présentées et le temps de lecture.

## 40.0.15 — en test le 16 décembre 2026

Twitch peut envoyer la fin d’une pub et le début du direct ensemble. Dans ce cas, le lecteur peut prendre le premier morceau du direct sans attendre un autre flux. Une image située avant la pub ne doit pas arrêter la recherche. Si le lecteur commence déjà sur le direct de la chaîne, la fin de la pub ne force plus de rechargement pendant le décodage de cette première image.

Quand deux qualités demandent simultanément le même fichier de secours, elles partagent le téléchargement. Chacune garde ses propres repères de lecture. Le script réutilise aussi les fonctions communes du lecteur lors d’un changement de chaîne.

## 40.0.14 — 16 décembre 2026

Cette version réunit les améliorations testées dans les versions 40.0.11 à 40.0.13 ci-dessous. Lors de la mise à jour depuis la 40.0.10, Violentmonkey peut demander une confirmation pour les nouvelles autorisations du flux mobile.

Quand le lecteur n’a encore aucune image et que le direct tarde, une vidéo récente de la même émission peut démarrer sans attendre la fin de toutes les recherches. Le direct reste prioritaire s’il est disponible. Les différentes qualités partagent la recherche de la rediffusion. Le secours mobile dispose du temps nécessaire pour terminer les deux requêtes préparées au clic pendant que les autres sources avancent. En cas de démarrage lent, le diagnostic TAB40 peut préciser ce qui empêche le différé.

## 40.0.13 — en test le 16 décembre 2026

Sur certaines VOD, retirer une liste entièrement publicitaire laissait le lecteur à 00:00 avec l’erreur 1000. Le script demande maintenant la suite de la même vidéo en additionnant les durées des morceaux publicitaires. Il vérifie que la position dans l’émission reste identique. Il arrête la recherche après trois demandes ou 2,2 secondes. Si Twitch ne fournit toujours aucun contenu utilisable, le lecteur garde la liste d’origine. Une pub peut alors passer et la console le signale sous le filtre `TAB40`. Ce dernier recours concerne uniquement les rediffusions.

## 40.0.12 — en test le 16 décembre 2026

**VOD.** Le lecteur garde les paramètres de lecture de la rediffusion, y compris si Twitch demande un direct et une VOD ensemble. Le script préserve les titres des chapitres et reconnaît les segments publicitaires même si leur marqueur initial a disparu. Si le premier ensemble de segments d’une liste mobile ne contient que des pubs, il vérifie une fois si la vidéo est arrivée. La récupération d’un ancien direct ne doit plus déplacer la lecture de la VOD.

**Directs.** Le clic dans la recherche Twitch prépare aussi le secours mobile. Le script peut utiliser la première piste mobile disponible en 360p et préparer une remontée en HD. Les deux modes de téléchargement partagent le même délai maximal. Si Twitch attend la lecture et que la vidéo reste en pause à zéro malgré des images disponibles, le script peut tenter une seule reprise après le clic.

## 40.0.11 — en test le 16 décembre 2026

Le script prépare le flux mobile au clic sur un lien de direct reconnu. Comme dans [scamorza 2.3.3](https://github.com/scamorza/TwitchAdBlock/blob/dcf835a914d86bea4fc7683676dfdcc21edbde54/vaft.user.js), le gestionnaire de scripts peut demander les listes vidéo mobiles sans les cookies du compte. Cette fonction utilise `GM_xmlhttpRequest`, `unsafeWindow` et les autorisations de connexion à `gql.twitch.tv` et `ttvnw.net`. Le téléchargement habituel reste disponible si la requête échoue.

Si une pub empêche toute première image, le lecteur peut démarrer sur la fin d’un enregistrement public de l’émission en cours. Le script vérifie l’identité de la diffusion et la fraîcheur de la vidéo. Il continue à chercher le direct. Quand le direct revient, le passage peut sauter quelques secondes. Cela concerne les démarrages en AVC et dépend des vidéos que Twitch rend disponibles.

Pour désactiver le différé, utilise `localStorage.setItem('matteo12sa_archiveStart', 'false')` puis recharge la page. Pour le réactiver, utilise `localStorage.removeItem('matteo12sa_archiveStart')` puis recharge la page.

## 40.0.10 — 16 décembre 2026

Quand le premier flux mobile est en pub, le script peut le vérifier à nouveau une seconde après le début de la recherche, pendant que les autres sources répondent. Si la vidéo n’a toujours pas démarré, il profite aussi des premiers intervalles entre deux recherches pour vérifier ce flux sans décaler les autres. Il réutilise la même session. Dès qu’une autre source est retenue ou que tu changes de chaîne, une ancienne réponse mobile ne peut plus prendre sa place.

Le changement de chaîne pouvait provoquer une erreur de volume sur un lecteur que Twitch avait déjà supprimé. Le script écarte désormais ce lecteur et retrouve son remplaçant.

Le filtre `TAB40` isole les messages du script. Après trois secondes de recherche au démarrage, une alerte précise si les secours répondent encore ou si le premier essai a échoué. Une fois le flux trouvé, le script vérifie que les images avancent pendant au moins 650 ms. Il peut signaler un manque de données ou une erreur du lecteur, puis chronométrer la reprise. Le diagnostic reste local et dépend de la visibilité de l’onglet et de la prise en charge du navigateur.

## 40.0.9 — 16 décembre 2026

Quand toutes les sources diffusaient une pub à l’ouverture, le lecteur pouvait recevoir plusieurs segments vides avant la première image du direct. Le script les écarte désormais au démarrage. Si Twitch ne fournit encore aucune image du direct, il faut toujours attendre qu’une source la propose.

Le script essaie deux profils mobiles supplémentaires si les premiers secours tardent ou diffusent une pub. Il vérifie à nouveau le 360p de la chaîne pendant les premiers essais. Un flux 720p compatible peut démarrer pendant qu’une autre demande reste en attente. La désactivation du secours mobile reste prise en compte.

Les tests reproduisent une ouverture avec quatre segments publicitaires, puis cinq et six. Les lectures simultanées des différentes qualités utilisent une horloge commune. Le contrôle vérifie que le premier segment du direct arrive avec les bonnes données de décodage et sans vidéo vide devant lui.

## 40.0.8 — 16 décembre 2026

Quand une pub précède la première image, le script vérifie la version 360p de la chaîne en parallèle du secours mobile. Si ce 360p manque ou diffuse lui aussi une pub, il peut essayer le 360p du lecteur automatique avant la fin des recherches HD. Si une source basse qualité démarre la vidéo, le script vérifie ensuite si la HD est disponible. La qualité choisie dans Twitch reste inchangée.

Sur les chaînes où Twitch indique que des publicités sont possibles, la préparation du secours mobile peut commencer dès la réception des qualités de la chaîne. Les options de désactivation restent prises en compte. Le bandeau d’attente au démarrage est retiré. Si aucune source ne fournit encore le direct, une attente reste possible.

## 40.0.7 — 16 décembre 2026

Quand un direct commence sur une pub en HEVC ou AV1, le lecteur pouvait se recharger en AVC alors que ce flux ne proposait lui aussi que de la publicité. Le script vérifie maintenant que le secours AVC propose du direct avant de changer de décodeur. Une réponse tardive de l’ancienne qualité ne doit plus interrompre la vidéo qui vient de démarrer.

La recherche en parallèle fonctionne aussi pour les demandes en 360p et en 160p. Si le lecteur cesse de demander la vidéo avant la première image, le script vérifie le retour du direct avant de tenter une reprise. Lorsque Twitch ne fournit encore aucune image du direct, une attente reste possible.

## 40.0.6 — 16 décembre 2026

Au démarrage pendant une pub, quand un secours tarde et qu’un autre ne donne que de la publicité, le script vérifie le suivant sans attendre le plus lent. Il vérifie au maximum deux sources à la fois pour la qualité demandée. Une réponse tardive ne remplace pas le flux déjà retenu.

Si un secours en basse qualité fournit la première image à la place de la HD, le premier contrôle de qualité peut commencer après deux secondes au lieu de quatre. La lecture continue pendant la vérification. Les contrôles suivants gardent leur calendrier. Si un secours s’arrête, le script redemande une liste récente aux autres au lieu de rejouer leur réponse de démarrage.

## 40.0.5 — 16 décembre 2026

Quand une pub précède la première image du direct, un premier secours lent pouvait retarder tous les autres. Après 300 ms d’attente, le script peut vérifier en parallèle un deuxième flux de même résolution et de codec compatible. L’ouverture ordinaire sans pub ne lance pas cette recherche.

Si aucune source ne donne encore d’image, le lecteur reçoit une liste d’attente sans adresse de pub. Le script limite les demandes répétées et signale l’attente dans le lecteur. Il revérifie les secours plus tôt pendant les premiers essais. Si tous diffusent une pub jusqu’au bout, le démarrage doit encore attendre le retour du direct.

## 40.0.4 — 16 décembre 2026

En mode Auto, le réglage de débit pouvait arriver après le début du chargement. Le script le vérifie désormais juste avant que le lecteur demande le direct. Les réglages manuels, les connexions lentes et l’économie de données gardent leurs protections.

Lors d’une longue coupure, remplacer un flux de secours après une minute pouvait lui faire recevoir une nouvelle pub juste avant le retour de la vidéo. Si la fin annoncée est proche, le script conserve la session jusqu’à 15 secondes de plus. Seule la présence de vidéo sans pub autorise la reprise. Quand Twitch change de qualité, le script évite de relancer des recherches inutiles sur une qualité délaissée.

## 40.0.3 — 16 décembre 2026

Après un blocage pendant une pub, le lecteur pouvait se recharger une seconde fois alors que le direct venait de reprendre. Le script reconnaît désormais la relance déjà effectuée pour cette coupure sur ce lecteur. Cette protection expire au bout de 15 secondes et laisse la coupure suivante suivre son cours normal.

Le test navigateur couvre maintenant les deux moments où le signal de fin de pub peut arriver, pendant le redémarrage du lecteur ou une fois la vidéo repartie. Il vérifie aussi la coupure suivante et la pause volontaire.

## 40.0.2 — 16 décembre 2026

Le moteur de la 40.0.0 revient avec une protection contre le blocage après une pub. La correction des VOD de la 40.0.1 est conservée.

- Si un secours passe à son tour en pub et que le lecteur cesse de demander la suite, il pouvait rester bloqué sans jamais détecter la fin de la coupure. Après six secondes sans nouvelle liste et sans lecture, le script vérifie la dernière qualité suivie. Cette vérification ne déplace pas la lecture.
- Si la pub continue, le script attend. Quand deux segments de direct sont de nouveau disponibles, il peut relancer le lecteur encore bloqué. Si les vérifications restent sans réponse pendant 30 secondes, il tente aussi une relance. Cette protection intervient au maximum une fois toutes les deux minutes et respecte les pauses volontaires.
- La surveillance tient compte d’une pause automatique du lecteur pendant la coupure. Une pause au clavier, à la souris ou via les commandes multimédias reste prioritaire.
- Quand une autre qualité a vu le même retour du direct, sa dernière liste incomplète pouvait retarder la fin du blocage de six secondes. Deux segments de direct sur la qualité en cours suffisent si les deux listes reprennent au même numéro après les pubs.
- La qualité Auto vise le 720p au démarrage et le script privilégie les secours de meilleure qualité. Une qualité plus basse reste possible selon les flux et la connexion.
- Deux essais reproduisent le passage du secours mobile à la pub, avec et sans poursuite des demandes du lecteur. Une vraie coupure sur un compte connecté reste à confirmer.

## 40.0.1 — 15 décembre 2026

Retour au moteur de la 39.7.0, avec une seule correction en plus.

- **Retour en arrière :** avec la 40.0.0, le direct pouvait rester figé après une pub au milieu du direct, alors que tous les flux de secours avaient des pubs (signalé le jour même). La 40.0.1 reprend tel quel le code de la 39.7.0 pour le direct, les secours, la qualité et le démarrage. Les changements de la 40.0.0 décrits plus bas ne sont plus dans le script, sauf le suivant.
- **Gardé : pub incrustée des VOD quand on est connecté.**
  - Le problème : depuis décembre 2026, Twitch sert une VOD à un compte connecté comme un direct, avec la pub incrustée dans la vidéo. La 39.7.0 prenait ce flux pour un direct perdu : elle rechargeait le lecteur pour rien, et la pub passait quand même (relevé d’un spectateur, 15 décembre).
  - La correction : le script retire les morceaux de pub et garde ceux de la vidéo, avec leurs vrais numéros, sans recharger le lecteur. Si la liste ne contient encore que de la pub, l’image attend la vidéo au lieu de montrer la pub. Elle ne touche que les VOD, pas le direct.
  - Retour en arrière : `localStorage.setItem('matteo12sa_stripVodAds', 'false')` dans la console, puis recharger.
- Le numéro 40.0.1 permet à Violentmonkey de remplacer automatiquement la 40.0.0.

## 40.0.0 — 15 décembre 2026

Un seul moteur gère tous les directs, la première image du direct arrive en 720p, et la pub incrustée des VOD est retirée.

- L’ancien moteur, celui de la 38.5.0, est retiré avec ses réglages : `matteo12sa_liveTable`, `matteo12sa_alignBackupSequence`, `matteo12sa_removeBlankedAdMarkers`, `matteo12sa_liveMarkerBreakEnd`, `matteo12sa_earlyAdRelease`, `matteo12sa_skipReloadAfterRelease`, `matteo12sa_noReplayWhileAllAds`, ainsi que les réglages hérités `twitchAdSolutions_reloadPlayerAfterAd`, `reloadCooldownSeconds`, `earlyReloadPollThreshold`, `fastAutoplayFirstTry` et `pinBackupPlayerType`.
- Quand Twitch ne numérote pas la vidéo du direct, le moteur à table la numérote lui-même, d’après un segment numéroté plus haut ou d’après sa place dans la liste. Il ne change plus de moteur et ne recharge plus le lecteur, comme le faisait la 39.7.0. Si Twitch perd ses numéros puis les retrouve, les mêmes moments gardent les mêmes numéros.
- Le script peut utiliser les heures des segments dès une ouverture entièrement en pub pour retrouver le direct d’un secours sans numéros. Il écarte les secours sans numéros dont les heures ne correspondent pas.
- Si un secours numéroté démarre le lecteur, la page peut reprendre sans numéro au même endroit. Quand les numéros Twitch apparaissent, chaque qualité retrouve les valeurs de Twitch et conserve les positions déjà annoncées au lecteur.
- Un flux de secours qui sort de sa propre pub avec la forme de fin de pub de Twitch (retour au direct, coupure, numéro) est repris dès son premier segment du direct. Avant, il fallait deux segments. Les segments annoncés d’avance et numérotés après cette fin de pub passent au lecteur pendant la coupure. Une annonce placée après le début d’une nouvelle pub (sa balise, `CUE-OUT`, une nouvelle coupure ou une adresse de pub) est traitée comme une pub et reçoit la vidéo vide.
- Le délai entre deux recherches de secours varie de 1 à 4 secondes selon la fin de pub prévue. Si le direct tarde à revenir, une relance rapide reste possible. Une ancienne date de fin ne suffit plus à provoquer une requête par seconde indéfiniment.
- Quand un tour ne trouve aucun secours utilisable, la vidéo vide arrive tout de suite. C’est aussi le cas pour les numéros placés avant le premier segment du secours actif. Sans aucun secours disponible, par exemple si Twitch refuse les jetons, un lecteur bloqué peut encore être rechargé.
- Chaque fin de pub passe par le contrôle de la page, même après de la vidéo vide. Dans ce cas, le lecteur garde sa place. Si le lecteur a déjà sauté un trou pendant la pub, le contrôle attend 3 secondes après ce saut avant de recharger un lecteur encore bloqué.
- Une qualité reprise après plus de 6 secondes repart de la fenêtre la plus récente. Elle ne rejoue plus des moments déjà vus avant d’attendre devant un trou.
- **Première image du direct en 720p :** en qualité Auto, le lecteur démarre en 720p au lieu de 360p. Mesuré sur 16 démarrages : 14 en 720p, contre aucun avec la 39.7.0, et l’image arrive au même moment, à quelques centièmes de seconde près. Un choix de qualité fait à la main, l’économiseur de données ou une connexion lente gardent le démarrage habituel de Twitch.
- **Secours en 360p seulement :** pendant une pub, une session de secours qui n’offre que du 360p passe après une session qui offre mieux. Elle reste en réserve si les autres ont des pubs, et le script continue alors de chercher mieux.
- **Pub au début d’une VOD quand on est connecté :**
  - Le problème : depuis décembre 2026, Twitch sert une VOD à un compte connecté comme un direct, avec la pub incrustée dans la vidéo. La 39.7.0 prenait ce flux pour un direct perdu. Elle rechargeait le lecteur pour rien, et la pub passait quand même (relevé d’un spectateur, 15 décembre).
  - La correction : le script retire les morceaux de pub et garde ceux de la vidéo, avec leurs vrais numéros, sans recharger le lecteur. Si la liste ne contient encore que de la pub, l’image attend la vidéo au lieu de montrer la pub.
  - Sans compte, une VOD reste une liste complète, et sa pub est toujours bloquée comme avant.
  - Retour en arrière : `localStorage.setItem('matteo12sa_stripVodAds', 'false')` dans la console, puis recharger.

## 39.7.0 — 14 décembre 2026

Corrections issues de la relecture complète de la 39.6.0.

- Après une pub d’ouverture donnée telle quelle, le moteur à table reprend au premier segment du direct. Il ne rejoue plus les segments vides déjà donnés, et le compteur de coupures (`EXT-X-DISCONTINUITY-SEQUENCE`) ne recule plus.
- Quand un trou est sauté entre un flux de secours et le direct, ou après la vidéo vide, le changement de flux est signalé au lecteur. C’est aussi le cas dans un même flux qui reprend après le trou avec une coupure ou une nouvelle initialisation. Une liste brute plus courte ne fait plus reculer ce compte.
- Après un rechargement complet, le son revient même après un clic ou un coup de molette sur le lecteur pendant l’écran noir. Un coup de molette seul ne compte plus comme une sourdine voulue, même si Twitch recoupe le son tardivement. Une sourdine voulue reste respectée, y compris juste après la remise du son par le script.
- Après un rechargement, le son coupé, le volume, la faible latence et le mini-lecteur reprennent leur valeur d’avant si Twitch les a changés. Un réglage modifié par la personne pendant le rechargement est conservé. Une qualité fixée par le script pour le rechargement n’est plus laissée enregistrée quand la personne n’en avait aucune.
- Si le lecteur repart seul pendant l’attente de fin de pub, le contrôle du retard sur le direct a quand même lieu, avec la règle des 7 s de la 38.3.0. Le script ne recharge jamais un lecteur qui joue quand ce retard est illisible.
- Une lecture ratée d’un flux de secours propre (délai dépassé, erreur réseau ou serveur) passe au flux suivant mais garde la session pour le tour suivant. Une deuxième panne d’affilée sur la même session la remplace. Toute réponse valide entre les deux, même une pub, remet le compte à zéro.
- Si la numérotation du direct disparaît après que le moteur à table a servi le lecteur, le passage au moteur de compatibilité recharge le lecteur une fois.
- Quand le script passe à un autre flux de secours, un segment déjà annoncé à l’avance garde l’adresse annoncée si les deux flux ont la même initialisation et sans coupure. Sinon, et toujours dans un même flux, le segment définitif l’emporte. Cette règle prudente reste à vérifier sur le lecteur de Twitch.
- Le faux Twitch des tests écrit le début et la fin des pubs comme le vrai Twitch (captures du 3 décembre). L’ancienne forme reste testée comme cas difficile. Les cas trouvés pendant la relecture sont repris. Quinze nouveaux défauts volontaires vérifient ces corrections.

## 39.6.0 — 13 décembre 2026

- Sur un direct numéroté sans pub, le script réserve les 1,8 premières secondes à la lecture. Il prépare ensuite les secours à la réception de la liste suivante. Une pub déclenche la recherche immédiatement.
- Au démarrage, plusieurs demandes partagent la même attente. Le lecteur est averti dès que le secours est prêt. Une première source entièrement publicitaire laisse sa chance à la suivante dans le délai initial.
- Si l’image reste bloquée devant un trou et que la suite du direct est chargée, le lecteur peut avancer après 1,2 s de blocage confirmé. Si toutes les sources sont en pub, l’image peut encore rester figée.
- À la fin de la coupure, un lecteur bloqué dont la mémoire tampon est vide dispose de 1,2 s pour recevoir la suite avant le rechargement. Une pause volontaire annule cette intervention.
- Les tests vérifient que le premier morceau de direct reste disponible et que le script attend la confirmation du suivant pour déclarer la fin de la coupure.
- Quand la vidéo avance normalement, le script supprime seulement les anciennes entrées concernées et cherche en priorité le dernier segment signalé par le lecteur. Les sauts importants conservent une recherche bornée par la taille des données en mémoire.
- Le lecteur écarte les numéros de séquence inexacts ou impossibles à incrémenter de manière fiable.
- Le script analyse en priorité les balises les plus fréquentes. Lorsque deux balises de durée et de titre sont identiques, il réutilise ces deux valeurs. Chaque segment reste vérifié séparément.
- Les contrôles rapides vérifient les 151 transformations de test et mesurent la détection de 32 défauts. Les essais sur Twitch avec toutes les sources en pub montrent qu’une reprise peut encore dépasser huit secondes.

## 39.5.1 — 13 décembre 2026

- En mode de compatibilité, le script passe au secours suivant si le premier n’a pas d’adresse vidéo ou renvoie du HTML, une liste vide ou une lecture terminée. Une fin de pub sans marqueur ne fait plus mémoriser ce secours comme propre.
- Les deux moteurs utilisent la même fonction pour préparer les flux de secours. Elle vérifie la session avant de demander les qualités puis avant de les enregistrer.
- Le repli sans numéros rejette les listes de qualités invalides et les réponses tardives. Les deux moteurs continuent de préparer uniquement les accès et les qualités avant la coupure.

## 39.5.0 — 13 décembre 2026

- Le traitement courant des directs numérotés ne traverse plus le moteur historique. Le suivi du lecteur, les alertes et la dernière liste sans pub restent disponibles.
- Si un segment du direct arrive sans numéro, le script passe au moteur de compatibilité avant de préparer d’autres secours. Le réglage manuel `matteo12sa_liveTable` reste disponible.

## 39.4.0 — 13 décembre 2026

- Lors d’une erreur ou d’une reprise différée, le script vérifie que le même lecteur est encore actif. Un Worker arrêté est retiré immédiatement de la liste des destinataires.
- Les événements de pause et de lecture d’une ancienne vidéo restée dans la page sont ignorés quand une autre vidéo est active.

## 39.3.0 — 13 décembre 2026

- Une confirmation tardive du refus des pubs fixes ne déclenche plus d’alerte immédiate. La vérification suivante lit le résultat sans répéter la demande.
- Un registre Webpack remplacé pendant ou après le chargement est examiné à nouveau. Le script respecte toujours un refus déjà présent, notamment pour Turbo.

## 39.2.3 — 13 décembre 2026

- Lors du retour depuis le 360p, seules les sources avec une meilleure qualité compatible participent à la rotation. Un ancien secours ne peut plus retarder la vérification suivante.
- L’en-tête garde les crédits et un lien vers la licence MIT complète dans [LICENSE](../LICENSE). Le corps du script ne contient plus le texte de la licence.

## 39.2.2 — 13 décembre 2026

- Le dépôt s’appelle désormais `TwitchAdBlockDirectsVOD`. Les liens d’installation, d’assistance et de mise à jour ont été actualisés. Le script conserve son identité dans Violentmonkey et inclut la licence MIT complète.
- Le lecteur compare directement les noms de dépendances Webpack, sans les insérer dans une expression régulière.
- Le script protège l’initialisation face à une chaîne de prototypes Worker inaccessible ou cyclique et ignore les événements tardifs d’une vidéo retirée de la page.

- Pendant la remontée depuis le 360p, le script écarte les variantes trop grandes avant de classer les autres. Une qualité intermédiaire reste ainsi disponible.
- Le lecteur garde le secours en cours si les nouveaux numéros de vidéo sautent ou se répètent. Une annonce de segment à venir ne suffit pas à combler un trou.
- Les deux moteurs de direct réutilisent le texte des listes internes dès la première lecture. Les délais réseau et le traitement des erreurs restent actifs.

## 39.2.1 — 12 décembre 2026

- Suppression d’une lecture de liste inutile au démarrage dans les deux moteurs de direct.
- Réduction du travail de journalisation lorsque le diagnostic est désactivé.
- L’alerte de pub manquée reste disponible si l’adresse précédente a déjà été neutralisée.
- Ajout de contrôles sur les balises de début et de fin de pub quand le titre du segment indique encore le direct.

## 39.2.0 — 12 décembre 2026

Pendant une pub, quand seul le secours basse définition (`autoplay`) est disponible, le script peut retrouver une meilleure qualité sans recharger le lecteur. Il vérifie une liste de secours déjà ouverte au maximum toutes les quatre secondes. La lecture en cours continue pendant la vérification, sans nouvelle demande de jeton pour cette recherche.

Le script écarte les listes en retard, incompatibles ou encore publicitaires. Il conserve les morceaux déjà annoncés au lecteur. Le réglage `matteo12sa_fullQualityFirst` à `false` désactive la recherche pendant la lecture du secours basse définition.

Sur le même scénario de pub simulée dans le lecteur Twitch, le temps en 360p était de 45 s avec la 39.1.1 et de 24 s avec la 39.2.0. Les deux essais restent en échec au critère strict « aucun 360p ». Chaque version a été mesurée une fois.

## 39.1.1 — 12 décembre 2026

- Le script continue de chercher un secours compatible quand le lecteur ne propose aucune variante AVC. Jusqu’ici, une tentative de changement de format impossible pouvait mettre fin à cette recherche.
- Un secours dont les derniers morceaux sont encore publicitaires cède sa place même si le marqueur de pub a disparu. À l’inverse, deux morceaux de direct après la pub permettent de réutiliser ce secours si le marqueur reste affiché.
- Si une demande de jeton se termine après l’abandon d’une session, le script évite la demande de liste des qualités qui aurait suivi.
- Les nouveaux tests couvrent les listes HEVC et AV1, y compris le passage temporaire en AVC et le retour. Le décodage de ces formats sur Twitch reste à valider.

## 39.1.0 — 12 décembre 2026

### Directs

- Un secours vide, illisible, expiré, terminé ou en erreur réseau cède sa place au suivant. Une playlist en retard qui reste figée six secondes est écartée, y compris au démarrage sans numéro de référence. Le cas du secours vide a aussi été signalé chez [xBandaku](https://github.com/xBandaku/TwitchAdSolutions/issues/90).
- Le script partage une ouverture de secours déjà en cours pour la même chaîne et le même type de lecteur. À format compatible, il privilégie la résolution la plus proche, puis la fréquence d’images.
- Si Twitch cesse de numéroter les morceaux du direct, la session revient au moteur 38.5.0 avant d’enregistrer ces morceaux comme des pubs. Les décalages de numérotation restent propres à chaque qualité. Les changements de données d’initialisation vidéo (`EXT-X-MAP`) comptent dans les discontinuités.
- La disparition du marqueur de pub ne suffit plus à terminer une coupure si des morceaux publicitaires restent en fin de liste. Le retour est confirmé après deux morceaux de direct dans ce cas.
- Quand le direct reprend sans trou, le script cesse de lire le secours. S’il manque des morceaux, seul le secours déjà ouvert peut encore aider. Le lecteur attend au plus quatre secondes pour un même trou. Une ancienne réponse ne doit plus relancer le changement de format après la coupure.
- En HEVC ou AV1, le script évite de donner une vidéo vide en AVC au décodeur d’origine. S’il doit passer en AVC, il recharge la source sur le même lecteur pour conserver la liste modifiée. Au retour, il demande le rétablissement du format initial. Le comportement sur un vrai lecteur 1440p reste à vérifier.
- Les réglages `matteo12sa_nativeAdEnd` et `matteo12sa_blockShrinkAds` s’appliquent aussi après l’activation de la table. Le moteur précédent reste disponible avec `matteo12sa_liveTable` réglé sur `false`.

### Lecteur et requêtes

- Le lecteur peut franchir un trou dans la vidéo déjà chargée pendant une pub. Le contrôle des blocages attend quatre secondes avant la tentative de pause et reprise. Si cette reprise automatique échoue, un contrôle six secondes plus tard peut relancer le même lecteur, au plus une fois en cinq minutes. Idées adaptées de [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions) 68.5.125 et 68.5.129 (MIT).
- Les actions retardées vérifient que le spectateur est encore sur la même chaîne. La console indique le motif et le type de rechargement. Le script ne tente plus d’accélérer la vidéo à 1,1× pour rattraper le direct.
- Le lecteur accepte une adresse de Worker classique de type `URL` pour les blobs Twitch de la page. Les listes vidéo peuvent être demandées avec des paramètres, un objet `URL` ou une `Request`. En cas d’erreur réseau sur une ancienne adresse, le script peut utiliser la nouvelle liste déjà reçue.
- Le filtre GraphQL gère aussi les `Request` et les en-têtes écrits en minuscules. Dans un lot, il modifie uniquement les opérations de lecture concernées. Les anciennes sessions et leurs adresses audio sont retirées ensemble.

Les essais sont décrits dans [Validation et contribution](checks/README.md). Les mesures des versions précédentes sur Twitch restent historiques.

## 39.0.0 — 9 décembre 2026

Deux changements : un nouveau moteur pour les pubs des directs, la table des numéros, et le « zéro 360p », préparé comme 38.5.0 et publié ici pour la première fois. L'idée de la table vient de [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) 2.3.0 (licence MIT : l'idée est reprise, pas le code).

### Le moteur à table

- **Le principe :**
  - Twitch donne un numéro à chaque morceau de 2 secondes du direct, le même sur tous les flux de la chaîne (`#EXT-X-TWITCH-LIVE-SEQUENCE`). Les morceaux de pub n'en ont pas.
  - Le script tient une table de ces numéros pour chaque qualité. Pour chaque numéro, il prend le morceau de la page, ou pendant une pub celui d'un flux de secours sans pub, ou à défaut une vidéo vide.
  - Le lecteur reçoit une seule playlist, écrite par le script, qui avance de numéro en numéro : pas de trou, rien de rejoué, et un morceau donné ne change plus.
- **Ce que ça change :**
  - plus de rechargement du lecteur à la fin d'une pub, même après le 360p ou une vidéo vide. Un rechargement ouvre une nouvelle séance, à laquelle Twitch peut donner sa propre pub. Seul un lecteur HEVC ou AV1 passé en AVC pendant la pub est encore rechargé, pour retrouver sa qualité ;
  - la pub finit dès que le direct reprend dans la playlist que le lecteur lit : 3 à 5 secondes plus tôt qu'avec la 38.5.0 ;
  - quand toutes les sources ont la pub, l'image revient sans passer par le 360p, et le lecteur reste plus près du direct.
- **Garde-fous :**
  - le lecteur ne reçoit jamais un numéro que la page n'a pas encore listé. Sinon, un flux de secours en avance faisait attendre le lecteur après la pub, et le 360p restait 25 s après la pub ;
  - entre les morceaux de deux sources (la page, un flux de secours, la vidéo vide), une coupure `#EXT-X-DISCONTINUITY`, comme le demande la norme HLS : chaque source a ses propres horloges et sa taille d'image ;
  - les morceaux qu'un flux de secours annonce d'avance ne sont donnés que pendant la pub. Après la pub, ce sont ceux de la page, même tant que Twitch garde le bloc de pub fini : sans eux, le lecteur n'en recevait plus pendant 25 s, et il s'est arrêté 2 s dans un essai ;
  - une pub ne finit que si aucune autre qualité lue dans les 6 dernières secondes ne l'a encore ;
  - après une pub à vidéo vide, le lecteur passe tout de suite au premier morceau du direct : l'image revient environ 2 s après la fin de la pub, au lieu de 4 s (trois essais de chaque) ;
  - après une pub portée par un flux de secours, la page vérifie le lecteur comme depuis la 38.3.0 : s'il est plus loin du direct qu'un nouveau lecteur, il avance dans la vidéo déjà téléchargée ;
  - un lecteur en HEVC ou AV1 passe en AVC avant de recevoir la moindre vidéo vide, comme avec la 38.5.0 : la vidéo vide est en AVC, et son décodeur ne la lit pas (erreur #3000 ou #4000 de Twitch, relevée par scamorza et ryanbr). Il revient à sa qualité à la fin de la pub ;
  - quand tous les flux de secours ont une pub, leurs séances sont gardées et relues toutes les 4 s, jusqu'à 60 s de pub chacune, comme depuis la 38.1.0 : leur pub d'ouverture finit, et la table prend alors leurs morceaux. Une séance neuve commence par sa propre pub ;
  - un flux sans ces numéros garde le moteur de la 38.5.0.
- **Mesuré sur le vrai Twitch** (9 décembre, pub imitée dans le vrai lecteur, la 38.5.0 et la 39.0.0 en même temps sur la même chaîne, sans compte, un essai par cas) :
  - pub ordinaire, flux de secours propre : pub finie à 51 s au lieu de 56 s ; ensuite 1,7 s du direct, contre 1,5 s ;
  - pub sur toute la qualité normale, 360p propre : pub finie à 75 s au lieu de 79 s, qualité normale revenue vers 77 s ; 1,8 s du direct, contre 1,7 s ;
  - même cas, `mobile_feed` propre : pub finie à 76 s au lieu de 79 s, jamais de 360p ; 1,7 s du direct pour les deux ;
  - pub sur tous les flux, au format de décembre (pub finie à 70 s) : image revenue à 75 s en qualité normale ; avec la 38.5.0, à 74 s, mais en 360p jusqu'à 80 s. Ensuite 2,8 s du direct, contre 5,0 s ;
  - aucun arrêt d'image ni rechargement après la pub, dans aucun de ces cas ;
  - mesuré de nouveau après les deux derniers garde-fous (3 cas) : pub ordinaire finie à 52 s au lieu de 56 s ; pub sur tous les flux finie à 75 s au lieu de 77 s, sans 360p (4,5 s avec la 38.5.0), puis 2,7 s du direct contre 4,8 s ; pub sur toutes les sources finie à 75 s au lieu de 79 s, sans arrêt ni 360p, puis 6,1 s du direct (le prix, ci-dessous).
- **Le prix**, quand une pub imitée touche toutes les sources (la pub simulée de la batterie) : ni arrêt ni 360p à la fin, mais le lecteur reste environ 6 s derrière le direct, puis s'en rapproche doucement (5 s une minute plus tard). La 38.5.0 rechargeait le lecteur : arrêt d'environ 1 s et 2,5 s de 360p, puis 1,6 s du direct. Deux essais pour réduire ce retard n'ont rien gagné : sans coupure autour de la vidéo vide, et avec la vérification de la page aussi après une vidéo vide (qui ajoutait un rechargement quand toutes les sources ont la pub).
- **Relecture** : une autre session a comparé la 39.0.0 aux autres bloqueurs (scamorza, ryanbr, Helli24, TTV-AB et une trentaine d'autres, lus comme données). Les deux derniers garde-fous viennent de là. Trois idées attendent une version suivante : le pause/lecture de secours seulement après 4 s d'image figée (ryanbr 68.5.125), deux autres types de flux de secours en qualité source à sonder d'abord (TTV-AB 31.0.1), et un rechargement pour un lecteur resté en pause après le pause/lecture du script (ryanbr 68.5.129).
- **Pour revenir au moteur de la 38.5.0** (dans la console, puis recharger) : `localStorage.setItem('matteo12sa_liveTable', 'false')`.
- **Tests de la 39.0.0** : 86 tests Node ; 226 tests navigateur (et 1 « à faire »), dont 16 pour la table ; 130 bugs exprès dans la liste, dont 9 nouveaux pour la table, tous vus. Les tests navigateur prennent environ 3 minutes au lieu de 11 : le plus long fichier est coupé en 4, lancés en même temps, et une pub jouée 4 fois à l'identique ne l'est plus qu'une fois. Aucun test n'est retiré.

### Zéro 360p (préparé comme 38.5.0)

Garder la qualité normale pendant les pubs, au lieu du 360p. Le cas visé : les comptes où Twitch met la pub sur tous les flux de secours en qualité normale, si bien que la pub passait en 360p. L'idée principale vient de [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) 2.3.0 (licence MIT : l'idée est reprise, pas le code). Elle a été vérifiée ici sur le vrai Twitch, sans compte, puis améliorée.

- **Les flux de secours sont demandés comme un spectateur à part :**
  - Le problème : depuis décembre, Twitch décide de la pub au moment où une séance de lecture s'ouvre, pour le spectateur qui la demande. Le script demandait les flux de secours avec l'identité de la page (le compte connecté, l'identifiant de l'appareil, le jeton d'intégrité) et dans la même séance de lecture que la page. Pour Twitch, c'était le même spectateur : il recevait la même pub sur tous les flux en qualité normale, et seul le flux en 360p restait propre. scamorza a vu la même chose du 4 au 7 décembre, puis l'a réglé de cette façon.
  - La correction : chaque flux de secours est demandé comme un spectateur à part, sans compte, avec son propre identifiant d'appareil et sa propre séance de lecture. Vérifié dans le vrai lecteur de Twitch : ces demandes ne portent ni le compte, ni l'identifiant de la page, ni sa séance, ni ses cookies.
  - Si Twitch refuse un flux demandé ainsi (par exemple un direct réservé aux abonnés), ce type de flux est redemandé avec l'identité de la page, comme avant, pendant 10 minutes. Les autres types restent demandés à part.
- **Un nouveau flux de secours, celui de l'application Android de Twitch (`mobile_feed`), essayé en premier :**
  - même qualité que le flux normal : les mêmes qualités sont proposées sur les 26 chaînes lues le 9 décembre ;
  - preuve sur le vrai Twitch (9 décembre, 28 chaînes, sans compte) : 34 fois, un flux web a reçu une vraie pub au même moment sur la même chaîne, et ce flux était propre les 34 fois. Aucune pub n'y a été vue pendant tout le relevé.
- **Les flux de secours sont prêts avant la pub :**
  - hors pub, le script ouvre à l'avance les flux `mobile_feed` et `site` (le jeton et la liste des qualités), mais ne les lit jamais avant la pub. Twitch ajoute une pub aux séances qu'il est en train de servir : un flux lu à l'avance pourrait la recevoir en même temps que la page. C'est la règle de scamorza 2.3.0 : un flux de secours ne se lit que pendant la pub ;
  - à la pub, le flux est déjà là : trouvé en un dixième de seconde au lieu de 2 à 3 secondes ;
  - à la fin d'une pub, les flux qu'elle a pu lire sont jetés, et de nouveaux sont ouverts à l'avance. Chaque flux est rouvert toutes les 8 minutes ; un flux mort est remplacé au moment de la pub ;
  - rien n'est ouvert à l'avance quand Twitch indique que ce spectateur n'a pas de pub sur cette chaîne (Turbo, abonnement).
- **Le 360p ne reste plus jusqu'à la fin de la pub :**
  - Avant : une fois que les flux en qualité normale avaient montré une pub, le script passait au 360p et ne les regardait plus jusqu'à la fin de la pub. La pub suivante commençait aussi par le 360p.
  - Maintenant : à chaque relevé, il regarde d'abord les flux en qualité normale, et quitte le 360p dès que l'un d'eux est propre.
- **Mesuré sur le vrai Twitch** (9 décembre, pub imitée dans le vrai lecteur, la 38.4.0 et la 38.5.0 en même temps sur la même chaîne) :
  - `mobile_feed` sans pub : 46 s en 360p avec la 38.4.0, 0 s avec la 38.5.0 (deux essais) ;
  - `mobile_feed` avec la pub jusqu'à 45 s : 44 à 46 s en 360p avec la 38.4.0, 16 s avec la 38.5.0, le temps que `mobile_feed` redevienne propre ;
  - pub ordinaire, pub sur toute la qualité normale, pub sur tous les flux : même résultat qu'avec la 38.4.0. Pas d'arrêt d'image ni de retard en plus : 1,5 à 1,9 s derrière le direct après la pub.
- **Tests** : 13 tests navigateur nouveaux pour ces changements (`zero-360p.cjs`) ; 17 bugs exprès, tous vus.
- **Pour couper un changement** (dans la console, puis recharger) : `localStorage.setItem('<nom>', 'false')` avec :
  - `matteo12sa_backupAsOwnViewer` : flux de secours demandés avec l'identité de la page, comme la 38.4.0 ;
  - `matteo12sa_mobileFeedBackup` : pas de flux `mobile_feed` ;
  - `matteo12sa_warmBackups` : les flux de secours sont ouverts seulement au début de la pub ;
  - `matteo12sa_fullQualityFirst` : le 360p passe devant la qualité normale dès qu'elle a montré une pub, comme la 38.4.0.

## 38.4.0 — 8 décembre 2026

Pour les comptes où Twitch met la pub sur tous les flux, flux de secours compris (depuis le 2 décembre, pour certains comptes connectés). Pendant la pub elle-même, l'image reste figée ou noire chez tous les bloqueurs : personne ne sait l'éviter. Cette version raccourcit nettement ce qui suit la pub. L'essentiel vient de [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions) (68.5.76 à 68.5.90) et de [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) (68.18.0), licence MIT, relu et testé ici sur le vrai format de Twitch.

- **La pub finit dès que Twitch remet le direct :**
  - Le problème : depuis décembre, après la pub, Twitch garde le bloc de pub en tête de la playlist environ 32 secondes, pendant que le direct reprend derrière. Le script attendait que Twitch retire ce bloc. La pub finissait donc 34 à 36 secondes après sa vraie fin (mesuré en rejouant deux vraies captures de Twitch). Pendant ce temps, l'image restait figée, ou en 360p si un flux de secours propre portait la pub, et le bandeau « Pub bloquée » restait affiché.
  - La correction : Twitch écrit dans la playlist le moment où le direct reprend, et le script le lit. Sur les mêmes captures, la pub finit maintenant 6 à 8 secondes après sa vraie fin.
  - Le bloc de pub fini est retiré de la playlist donnée au lecteur, sans changer le numéro des morceaux de vidéo : le lecteur passe tout de suite au direct. Même chose pour un flux de secours dont la pub est finie avant celle du direct, et pour une page ouverte pendant ces 32 secondes : le lecteur reçoit seulement le direct, sans recherche de flux de secours (la 38.3.0 y voyait une nouvelle pub).
- **Pas de rechargement à la fin de ces pubs :**
  - Le problème : un rechargement ouvre une nouvelle session, et Twitch peut lui donner sa propre pub. Sur ces comptes, c'était une pub de plus, image figée.
  - La correction : le lecteur continue sur le direct, avec le contrôle de fin de pub de la 38.3.0 (lecteur sain, au plus 7 secondes de retard). Les chaînes HEVC passées en AVC pour la pub gardent leur rechargement, pour revenir en HEVC.
  - Après une pub où l'image est restée vide, le script n'avance pas dans la vidéo déjà téléchargée, contrairement à la 38.3.0 après un flux propre. Mesuré sur le vrai Twitch : ce saut faisait repartir le lecteur de Twitch du premier morceau après la pub, et le retard sur le direct passait de 5,4 à 9,3 secondes. Le même saut fait plus tard, quand Twitch retire son bloc, coupait l'image 10 à 12 secondes et laissait le lecteur à 28-30 secondes du direct (3 chaînes sur 3). Sans saut, il reste à environ 5 secondes. Après une pub portée par un flux propre, l'avance de la 38.3.0 est gardée.
- **Image figée devant le trou laissé par la pub :** le lecteur peut rester bloqué devant le vide laissé par la pub, alors que la suite du direct est déjà téléchargée (chez ryanbr, 3 fins de pub sur 5 depuis le 360p, environ 7 secondes figées puis un rechargement). Le script avance alors juste au début de cette suite. S'il est encore bloqué 3 secondes plus tard, il est rechargé. Rien n'est fait sur un lecteur en pause.
- **Plus de secondes rejouées en boucle pendant la pub :** quand tous les flux ont la pub, la 38.3.0 redonnait au lecteur les dernières secondes du direct, et chaque relevé de Twitch les faisait rejouer, avec le son. Maintenant, l'image reste figée jusqu'au retour du direct. Même correction que Helli24 68.18.0.
- **Messages de la console exacts :**
  - « passage en 360p » donne maintenant la vraie qualité. Le flux de secours de dernier recours n'a que 360p et 160p (vérifié le 8 décembre sur 4 chaînes). Un lecteur encore en 160p, là où Twitch démarre, recevait du 160p annoncé comme du 360p.
  - « Fin de la pub (X s de blocage) » : c'est le temps pendant lequel le script a bloqué, pas la durée de la pub elle-même. Avant, « (38 s) » laissait croire que la pub durait 38 secondes.
- **Mesuré sur le vrai Twitch** (8 décembre, la 38.3.0 et cette version en même temps sur la même chaîne, le format de décembre imité sur 3 directs) :
  - l'image revient environ 3 secondes après la fin de la pub, en qualité normale 2 secondes plus tard. Avec la 38.3.0, elle revenait au bout d'environ 5 secondes, mais en 360p pendant environ 28 secondes, puis venait un rechargement ;
  - le bandeau « Pub bloquée » disparaît 7 secondes après la fin de la pub, contre environ 35 secondes ;
  - aucun rechargement, contre un par pub, et aucune rupture de l'image ou du son ;
  - le prix : le lecteur reste ensuite à environ 4,8 secondes du direct, contre 1,5 seconde après le rechargement de la 38.3.0. Seul un rechargement rattrape ce retard, et c'est justement ce qui peut relancer une pub ;
  - les pubs ordinaires (un flux de secours propre, ou la pub simulée sur tous les flux) se passent comme avec la 38.3.0.
- **Mesuré sur le vrai Twitch, le cas le plus fréquent** (9 décembre, 3 chaînes, les deux versions en même temps) : la pub est sur tous les flux sauf le flux de secours en 360p, donc la pub passe en 360p.
  - Avec cette version, la qualité normale revient 7 à 9 secondes après la fin de la pub, sans arrêt de l'image ni rechargement. Le bandeau « Pub bloquée » disparaît au même moment.
  - Avec la 38.3.0, le 360p restait environ 37 secondes après la pub, jusqu'à ce que Twitch retire son bloc. Venait ensuite un rechargement : l'image s'arrêtait 0,9 à 1,2 seconde, puis restait encore 2,7 secondes en 360p. La qualité normale revenait donc au bout de 40 à 41 secondes.
  - Le retard sur le direct après la pub est le même qu'avec la 38.3.0 (1,7 à 2,4 secondes, contre 1,6 à 2,2).
- **Pour couper un changement** (dans la console, puis recharger) : `localStorage.setItem('<nom>', 'false')` avec :
  - `matteo12sa_liveMarkerBreakEnd` : la pub finit quand Twitch retire le bloc, comme la 38.3.0 ;
  - `matteo12sa_earlyAdRelease` : le bloc fini reste dans la playlist (vidéo vide) ;
  - `matteo12sa_skipReloadAfterRelease` : rechargement à la fin de ces pubs, ce qui ramène le lecteur près du direct ;
  - `matteo12sa_releaseGapSeek` : pas d'avance devant le trou laissé par la pub ;
  - `matteo12sa_noReplayWhileAllAds` : les dernières secondes du direct sont rejouées pendant la pub, comme la 38.3.0.

## 38.3.0 — 7 décembre 2026

Fin de pub sans rechargement du lecteur, et un rechargement en trop retiré sur les chaînes HEVC. Étude du 4 au 7 décembre, puis mesure finale le 7 décembre : 22 fins de pub jouées en même temps avec la 38.2.0 et avec cette version, sur les mêmes chaînes.

- **Fin de pub sans rechargement :**
  - Avant : le lecteur était rechargé à la fin de chaque pub. L'image s'arrêtait environ 1 seconde, puis repartait 2 secondes en basse qualité (360p).
  - Maintenant : quand un seul flux de secours propre a porté toute la pub, le lecteur continue simplement sur le direct. Ce flux est la même vidéo que le direct (mêmes morceaux, même heure, mesuré le 4 décembre) : il n'y a rien à vider.
  - Mesuré sur les 22 fins de pub : arrêt de l'image 0,97 → 0,20 seconde en moyenne, basse qualité (360p) 2,08 → 0,23 seconde, rechargements 21 → 3. Aucun morceau de pub donné au lecteur, image et son toujours calés.
  - Le retard sur le direct : un lecteur ouvert avec la page joue un peu plus loin du direct qu'un lecteur neuf, et le rechargement l'en rapprochait au passage. Le script avance donc dans la vidéo déjà téléchargée, en gardant d'avance ce qu'un lecteur neuf garde (1,1 seconde en faible latence, 3,6 secondes sinon, médianes relevées sur Twitch). Cela rattrape une partie de l'écart, pas tout : en faible latence, retard médian après la pub de 1,8 seconde, contre 1,6 avec la 38.2.0 (2,1 avant la pub) ; en latence normale, 6,2 secondes contre 5,3 (4 fins de pub seulement). Accélérer la lecture ne marche pas : le lecteur de Twitch remet la vitesse normale.
  - Le coût de ce déplacement, mesuré sur Twitch : le lecteur le prend comme un saut dans la vidéo, et l'image attend 0,02 à 0,2 seconde. Environ une fois sur huit, il se replace ensuite de lui-même, retélécharge la dernière ou les deux dernières secondes, et l'image s'arrête 0,2 à 0,3 seconde (image et son restent calés). Le `seekTo` du lecteur de Twitch fait de même. Sur 80 fins de pub sans rechargement mesurées, 4 ont eu cet arrêt : c'est bien moins que l'arrêt et la 360p d'un rechargement.
  - Le rechargement de la 38.2.0 reste fait quand le lecteur ne peut pas continuer tel quel : plus de 7 secondes de retard sur le direct, lecteur en train de charger, retard inconnu, image figée ou morceaux vides pendant la pub, pas de flux de secours propre, flux de secours en 360p, chaîne HEVC passée en AVC pour la pub, ou pub qui n'a pas été portée d'un bout à l'autre par un seul flux de secours propre. Mesuré sur la pub simulée « aucun secours propre » de la batterie : le lecteur finit la pub 5 secondes derrière le direct, et le grand déplacement qu'il faudrait (3,3 et 3,5 secondes) a donné un arrêt les deux fois (0,2 et 1,0 seconde). Ce cas rare garde donc le rechargement de la 38.2.0. Le changement de type de secours en cours de pub n'a jamais été vérifié sans rechargement : il garde donc le rechargement.
  - Même idée chez ryanbr (68.5.84) et TTV-AB ; ici, le retard sur le direct est demandé au lecteur de Twitch lui-même.
  - Pour revenir au rechargement à chaque fin de pub : `localStorage.setItem('matteo12sa_nativeAdEnd', 'false')`.
- **Chaînes HEVC (qualité « améliorée ») : un rechargement de moins par pub :**
  - Le problème : au début de la pub, le script passe le lecteur en AVC (un rechargement léger), et le même relevé en déclenchait aussitôt un second, complet. Ce second rechargement ouvrait une nouvelle session, souvent avec une nouvelle pub. Trois rechargements pour une seule pub ont été mesurés.
  - La correction : aucun rechargement anticipé pendant les 3 secondes qui suivent un rechargement. Même correction que [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions) 68.5.95 (licence MIT).

## 38.2.0 — 3 décembre 2026

Première version de la phase 2 : dix corrections et protections, chacune prouvée par un test qui échouait sur la 38.1.2. Plusieurs viennent des corrections publiées par ryanbr, xBandaku, rrro0orrr et TTV-AB (licence MIT pour les reprises de code), comparées une à une à ce script.

- **Fin de pub plus propre :**
  - Le problème : à la fin d'une pub, Twitch retire l'annonce de la pub de la playlist avant ses derniers morceaux de vidéo (vu sur une vraie capture). Le script croyait alors la pub finie, et ces morceaux pouvaient arriver au lecteur : jusqu'à 2 à 4 secondes de pub à la fin, si le flux de secours avait un peu de retard.
  - La correction : tant que la playlist liste des morceaux qui ne sont pas du direct, ils sont remplacés par la vidéo vide, et la pub n'est pas déclarée finie (12 secondes au plus, comme avant).
- **Le message de pub de Twitch n'apparaît plus** quand le script remplace les morceaux de pub par une vidéo vide (quand tous les flux de secours ont des pubs) : les lignes qui annoncent la pub sont retirées elles aussi. Pour les garder : `localStorage.setItem('matteo12sa_removeBlankedAdMarkers', 'false')`.
- **Le recalage du son et de l'image après une pub** n'est plus sauté par erreur après plusieurs petits gels : un compteur était remis à zéro avant d'être lu.
- **Un serveur de Twitch qui ne répond pas ne bloque plus le lecteur :** les demandes de flux de secours sont abandonnées au bout de 8 secondes, et le type suivant prend le relais. Avant, le lecteur pouvait attendre plusieurs minutes. Un serveur lent n'est jamais pris pour un direct qui a redémarré : le script garde ce qu'il sait de la pub en cours.
- **Erreur du moteur vidéo de Twitch :** quand il signale une erreur mais continue de lire, la vidéo n'est plus rechargée (une coupure pour rien). Le script regarde l'image pendant 5 secondes : si elle avance, il ne fait rien ; si elle est figée, il recharge comme avant. Pour recharger tout de suite : `localStorage.setItem('matteo12sa_workerErrorWatch', 'false')`.
- **Pause faite onglet caché :** une pause faite avec les touches multimédias, le bouton multimédia du navigateur ou l'écran verrouillé, pendant que l'onglet est caché, n'est plus annulée au retour sur l'onglet. Le script prend en charge ces commandes, que Twitch n'utilise pas. Une pause venue de Twitch reste relancée au retour, comme avant. Pour revenir à l'ancien comportement : `localStorage.setItem('matteo12sa_holdMediaKeyPause', 'false')`.
- **Hors connexion :** le script ne recharge plus le lecteur pendant que l'ordinateur est hors connexion (ça ne peut pas marcher), et ses essais restent disponibles pour le retour du réseau. Pour l'ancien comportement : `localStorage.setItem('matteo12sa_offlineNoRepair', 'false')`.
- **Petites préventions :**
  - les identifiants vus sur une requête d'un autre service que Twitch ne servent plus à demander les flux de secours (seule l'adresse exacte de Twitch compte) ;
  - l'heure du serveur de Twitch est lue dans les deux formats de sa playlist principale, quelle que soit l'adresse ;
  - l'alarme « pub ratée » ne cite plus la ligne normale `timestamp` parmi les annonces inconnues.

## 38.1.2 — 1er décembre 2026

Une seule correction, trouvée par la nouvelle batterie de tests.

- **Pas de second rechargement après une pub :**
  - Le problème : quand la recherche d'un flux de secours prenait du temps (réseau ou serveur de Twitch lent) et ne finissait qu'après la fin de la pub, le script traitait encore sa vieille playlist comme une pub. Il rechargeait le lecteur une seconde fois pour rien (une coupure d'environ 1 seconde) et restait en mode « pub en cours » en coulisse. Aucune pub n'était montrée.
  - La correction : une recherche qui finit après la pub ne change plus l'état du direct. Les pubs de sa vieille playlist sont quand même vidées pour le lecteur.

## 38.1.1 — 1er décembre 2026

Version de stabilisation : des corrections, aucune nouvelle fonction, et le retrait de tout le code qui ne servait jamais (le script passe de 4008 à 3869 lignes).

- **Flux de secours renuméroté plus juste :**
  - Le problème : la 38.1.0 calait le flux de secours sur le direct d'après l'heure de chaque morceau de vidéo. Or, après une pub, Twitch date le même morceau jusqu'à 1,6 seconde autrement selon le flux (mesures de [Purple Adblock](https://github.com/arthurbolsoni/Purple-adblock)). Le flux de secours pouvait alors recevoir un numéro de trop, et le lecteur reprenait le même morceau de 2 secondes : un petit saut, le son en avance sur l'image.
  - La correction : le script se sert du numéro que Twitch donne à chaque morceau du direct, le même sur tous les flux. L'heure ne sert plus que si ce numéro manque ou n'est pas fiable (playlist qui commence par des pubs).
- **Qualité « Auto » gardée après une pub :**
  - Le problème : le rechargement du lecteur à la fin d'une pub enregistrait la qualité du moment comme si tu l'avais choisie. Essai réel : « Auto » devenait « 720p60 » fixe.
  - La correction : en « Auto », le script n'enregistre plus rien. Le nouveau lecteur repart alors comme à chaque chargement de page en « Auto » : 2 à 3 secondes en basse qualité, puis il remonte. Une qualité choisie à la main reste gardée, comme avant.
  - Essayé aussi : démarrer le nouveau lecteur à la qualité du moment, puis le remettre sur « Auto ». Ça coupait l'image et le son 0,3 seconde (1 seconde onglet caché), donc ce n'est pas gardé.
  - Corrigé au passage : le script garde une copie de tes réglages du lecteur (qualité, son, volume) pour les remettre après un rechargement. Cette copie oubliait qu'un réglage avait été effacé, et pouvait le remettre au rechargement suivant.
- **Petites préventions :**
  - deux copies de vaft (par exemple ce script et celui de ryanbr) ne tournent plus en même temps : celle qui arrive en second se met en veille ;
  - les cadres d'autres sites dans une page Twitch ne lancent plus le moteur pour rien ;
  - le relais des réponses vers le lecteur ne plante plus sur une réponse sans contenu (statuts 204, 304…) ;
  - le délai de 5 secondes des demandes de jeton couvre aussi la réception de la réponse ;
  - une demande dont le contenu n'est pas lisible part telle quelle au lieu de provoquer une erreur ;
  - le script ne garde en mémoire qu'une copie du moteur vidéo de Twitch, au lieu d'une par rechargement du lecteur ;
  - la vidéo du lecteur est cherchée d'abord dans le lecteur, pas ailleurs sur la page ;
  - après un changement de chaîne, la garde contre les rechargements au démarrage repart de zéro ;
  - deux messages d'erreur sont en français.
- **Code mort retiré :** les chemins du moteur d'origine qui ne s'exécutaient jamais avec les réglages du script (le chemin « CSAI » et sa sortie de secours, des réglages jamais activés, les compteurs de demandes de pub et leur crochet XHR, deux commandes de console inutilisées), avec les commentaires et les lignes de console qui en parlaient. Les réglages `twitchAdSolutions_backupSwapFirst` et `twitchAdSolutions_softReloadNoStrip` n'existent plus : ils ne changeaient rien d'utile.

## 38.1.0 — 1er décembre 2026

Trois corrections du flux de secours, présentes chez [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) et [xBandaku/TwitchAdSolutions](https://github.com/xBandaku/TwitchAdSolutions) (licence MIT), reprises après une comparaison complète des trois scripts.

- **Image figée au début des pubs :**
  - Le problème : un flux de secours peut numéroter ses morceaux de vidéo plus bas que le direct pour le même moment. Le lecteur croit alors les avoir déjà lus et n'ajoute rien tant que les numéros n'ont pas rattrapé les siens, si bien que l'image reste figée 10 à 30 secondes au début de la pub.
  - La correction : le script renumérote le flux de secours d'après l'heure de chaque morceau, pour qu'il continue le direct sans trou.
  - Même approche que Helli24 68.8.0 (constaté sur ses journaux réels) et xBandaku 68.5.45.
- **Quand Twitch met des pubs sur tous les flux de secours** (comme les 24 et 25 novembre) :
  - le script garde la session d'un flux de secours qui a des pubs (jusqu'à 60 secondes de pub) au lieu d'en redemander une nouvelle à chaque relevé. Chaque nouvelle session commençait par sa propre pub, donc n'était jamais propre : Helli24 a relevé 66 demandes en 30 secondes ;
  - il reste sur le même flux au lieu de sauter d'un flux avec pub à un autre ;
  - il ne recharge plus le lecteur pendant la pub, car chaque rechargement relançait une pub.

  Dans ce cas, l'image reste figée pendant la pub, comme avant, et revient à la fin. Même approche que Helli24 68.13.0 et 68.14.0.
- **Pub dans un flux non suivi :**
  - Le cas : le lecteur lit un direct que le script n'a pas pu suivre, et ce flux annonce une pub. Avant, elle passait sans filtre.
  - La correction : le script recharge le lecteur pour suivre ce flux à nouveau, au plus une fois toutes les 30 secondes et deux fois en 10 minutes. Si ça ne suffit pas, une ligne orange demande de recharger l'onglet.
  - Les VOD et le mini-lecteur de Twitch ne sont pas concernés.
  - Même approche que Helli24 68.11.0 et xBandaku 68.5.45.
- **Retour en arrière, changement par changement :** taper l'une de ces lignes dans la console, puis recharger : `localStorage.setItem('matteo12sa_alignBackupSequence', 'false')`, `localStorage.setItem('matteo12sa_keepBackupSessions', 'false')`, `localStorage.setItem('matteo12sa_untrackedReload', 'false')`.
- Rien d'autre ne change : le filtre VOD, les pubs fixes, la pub à la pause, le son, l'alarme et la qualité en arrière-plan sont identiques à la 38.0.9.
- **Validation :**
  - 87 tests Node et 101 tests en navigateur. Dans le faux Twitch :
    - un flux de secours numéroté 10 plus bas arrive au lecteur avec la numérotation du direct, à chaque relevé ;
    - quand tous les flux de secours ont des pubs, le script ne demande aucun nouveau jeton et ne recharge pas pendant la pub ;
    - une playlist non suivie avec pub entraîne un rechargement, une VOD et le mini-lecteur aucun.

    La 38.0.9 échoue à ces trois étapes.
  - Sur le vrai Twitch, la batterie complète a été lancée deux fois : avant les relectures, puis sur la version finale. Chaque fois, 33 tests sur 33 réussis : pubs, tous les flux avec pub, qualité en arrière-plan, pause, son, navigation, réseau, démarrage tardif, TwitchNoSub, VOD, alarmes et deux onglets.
    - Quand tous les flux de secours ont des pubs, les jetons ne sont demandés qu'une fois au début de la pub. Le lecteur n'est pas rechargé pendant la pub, seulement à la fin. Avec la 38.0.9, il était rechargé deux fois.
    - Aucun rechargement pour un flux non suivi en usage normal, et aucune erreur du script.
- **Relectures :**
  - `/code-review` : la limite des rechargements pour un flux non suivi était gardée dans le moteur de Twitch, que Twitch recrée à chaque rechargement, donc une boucle restait possible. Elle est maintenant gardée par la page. Deux autres points sont corrigés aussi : la renumérotation est refaite après un rechargement du lecteur, et les petites parties d'un morceau retiré partent avec lui.
  - `/simplify` (4 relecteurs) : l'heure « pub depuis » d'une session est remise à zéro à la fin de la pub. Sinon, à la pub suivante, toutes les sessions gardées étaient jetées d'un coup. Autres retouches :
    - juste après un rechargement, le flux actif est gardé avec un seul relevé ;
    - le type et la playlist du dernier recours restent ensemble ;
    - l'état « tous les flux ont des pubs » n'est écrit que derrière la garde des recherches périmées.
- **Non couvert :** sur les chaînes essayées, Twitch numérotait ses flux de secours comme le direct : la renumérotation n'a rien eu à corriger. Elle est vérifiée dans le faux Twitch, au format de Twitch. Le décalage a été constaté sur de vrais journaux par Helli24.

## 38.0.9 — 30 novembre 2026

- **Alarme « pub ratée » dans la console :** si une mise à jour de Twitch fait passer une pub que le script ne bloque pas, la console l'écrit en orange : « Une pub semble passer sans être bloquée : copie ces lignes pour la signaler ». Les lignes suivantes donnent l'indice, la page, la version du script, si une coupure était en cours, les vidéos de la page et les demandes de pub parties récemment. Seuls le serveur, le chemin, le placement et le format de ces demandes sont écrits, sans rien qui identifie la personne.
- **Ce qui la déclenche :**
  - **une annonce de pub inconnue dans la playlist d'un direct** : des segments qui ne sont pas du direct, sans aucune annonce connue du script. Mesuré le 30 novembre : sur 12 chaînes, les 999 segments d'un direct normal sont tous marqués comme du direct. L'alarme donne le nom des annonces inconnues du script, ce qui suffit pour ajouter la nouvelle. Même approche que [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) ;
  - **l'étiquette ou le compte à rebours de pub de Twitch** affiché dans le lecteur pendant au moins 2 secondes. La liste vient de Helli24/TwitchAdSolutions (licence MIT). Un élément vide ou caché ne compte pas ;
  - **l'image du direct rétrécie** dans le lecteur, avec les mêmes proportions, comme pour une pub en incrustation, pendant au moins 2 secondes. Un format différent (bandes noires, direct vertical) ou le mini-lecteur ne comptent pas. Même idée que [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) (licence MIT).
- L'alarme ne fait que regarder : elle ne cache rien, ne recharge rien et ne bloque rien. Elle sonne au plus une fois par apparition, et au plus une fois par minute pour chaque indice.
- **Pas pendant une coupure que le script bloque**, ni dans les 15 secondes qui suivent. Pendant ces coupures, Twitch affiche quand même son propre message (« Retrouvez <chaîne> après cette publicité »), même quand la pub est bloquée. La batterie de tests l'a vu sur Twitch le 30 novembre, et l'aurait pris pour une pub ratée.
- **Pubs fixes :** si le refus à la source ne prend plus, ou si le gestionnaire de pubs de Twitch reste introuvable 2 minutes sur une page qui a un lecteur, une ligne orange le dit au lieu de rester dans le journal détaillé. La pub à la pause reste bloquée dans les deux cas.
- Rien d'autre ne change : blocage des directs, filtre VOD, pubs fixes et son identiques à la 38.0.8.
- **Validation :**
  - 84 tests Node et 98 tests en navigateur. Dans le faux Twitch, des segments de pub sous une annonce renommée et une étiquette de pub sur la page font sonner l'alarme ; la 38.0.8 échoue à ces deux étapes.
  - Sur le vrai Twitch, la batterie complète (34 tests) a été lancée sur la 38.0.9. L'alarme sonne dans les 3 essais faits pour elle : fausse étiquette de pub dans le lecteur, image rétrécie à 60 %, segments de pub sous une annonce inconnue. Elle ne sonne dans aucun des autres essais : pubs, onglet caché, pause, son, navigation, réseau, VOD, TwitchNoSub, deux onglets.
  - Un premier passage avait trouvé une fausse alarme pendant une coupure bloquée (le message de Twitch « Retrouvez … après cette publicité »), corrigée avant cette version.
- **Non couvert :** aucune vraie pub ratée n'a pu être provoquée sur Twitch. L'alarme a été vérifiée avec des signes imités, au format de Twitch.

## 38.0.8 — 29 novembre 2026

- **Pub à la pause :** quand on met en pause un direct ou une VOD, la page de Twitch demande une pub fixe à afficher par-dessus le lecteur (`edge.ads.twitch.tv/ads`, format `PAUSE_ADS`, mesuré sur Twitch le 29 novembre). Cette demande passe par `fetch` et ne ressemble pas à la pub vidéo d'avant VOD : le filtre VOD ne la voyait pas, et le README la donnait comme limite.
- **Refus à la source des pubs fixes :** les pubs fixes (pub à la pause, bannières) sont demandées par le gestionnaire de pubs de la page Twitch. Le script lui dit de les refuser avec l'interrupteur que Twitch utilise lui-même pour les abonnés Turbo, sans l'envoyer à Twitch. Le gestionnaire est retrouvé par le nom de ses fonctions, sans numéro de module écrit en dur. Il n'est lancé qu'une fois que Twitch a chargé tout ce dont il a besoin. Même approche que [scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) et [0rpi/twitch-adblock-userscript](https://github.com/0rpi/twitch-adblock-userscript) (licence MIT). Mesuré sur Twitch : trouvé en une demi-seconde pour environ 10 ms de calcul, puis la demande de pub à la pause ne part plus, en direct comme en VOD. Un refus déjà fait par Twitch (Turbo) est laissé tel quel ; si Twitch remet son gestionnaire à zéro, le refus est refait.
- **En secours,** si Twitch change son gestionnaire et que le refus ne prend plus, la demande de pub à la pause reçoit sur place la réponse que Twitch donne lui-même quand il n'a pas de pub (204, vide), sans rien envoyer. Seules les demandes `GET` exactement de cette forme sont concernées ; toutes les autres passent sans changement.
- La pub vidéo d'avant ou pendant une VOD ne passe pas par ce gestionnaire : le filtre VOD de la 37.0.8 reste en place, inchangé.
- Console : une ligne verte « Pubs fixes refusées à la source (dont la pub à la pause) » au chargement de la page ; « Pub à la pause bloquée » si le secours sert.
- Pour revenir au comportement de Twitch : `localStorage.setItem('matteo12sa_blockDisplayAds', 'false')` dans la console, puis recharger.
- **Son coupé, trois finitions de la 38.0.7 :**
  - le son est lu sur la vidéo du lecteur lui-même, y compris au rechargement de fin de pub. Avant, sur une VOD, une vidéo de pub séparée et pas encore masquée pouvait être prise pour le lecteur ;
  - quand le script rend le son à une vidéo recyclée par Twitch, cela ne masque plus pendant une seconde une coupure faite par toi sur le lecteur ;
  - Espace et les flèches ne comptent comme une action sur le lecteur que si rien d'autre n'a le focus : sur un bouton ou une liste hors du lecteur, ces touches agissent sur ce bouton. « m » et « k » comptent partout hors des champs de texte.
- **Vidéo recyclée :** quand Twitch réutilise pour le lecteur une vidéo que le script avait masquée comme pub, le script ne lui rend plus le son si tu l'avais coupé (défaut hérité, trouvé à la relecture).
- Rien d'autre ne change : flux de secours, qualité en arrière-plan, pub qui rétrécit le stream et filtre VOD identiques à la 38.0.7.
- Validation : 104 tests Node, 132 scénarios natifs Chrome/Edge. Sur Twitch :
  - en mettant en pause un direct, la 38.0.7 laisse partir la demande de pub à la pause et la 38.0.8 n'envoie plus aucune demande de pub, en direct comme en VOD ;
  - le son coupé avec le bouton, le curseur du volume ou la touche « m » reste coupé après la pub suivante ;
  - pub simulée, pré-roll VOD bloqué, changement de chaîne, qualité 480p en arrière-plan et VOD en pause dans un onglet caché se comportent comme en 38.0.7, sans erreur de page.
  - Relecture `/code-review` et `/simplify` : les points trouvés sont corrigés.
- Non couvert : le navigateur de test, sans compte, ne reçoit ni bannière ni vraie pub à la pause (Twitch lui répond « pas de pub »). Le test montre que les demandes ne partent plus, pas l'effet à l'écran.

## 38.0.7 — 29 novembre 2026

- **Pub qui rétrécit le stream dans un coin :** pendant un direct, Twitch annonce certaines pubs par une ligne de la playlist (`#EXT-X-DATERANGE` de classe `twitch-maf-ad`). La vidéo continue, mais la page lance alors une pub à côté et réduit le stream dans un coin. Le moteur repris de ryanbr cherchait cette ligne avec le mauvais ordre d'attributs (Twitch écrit l'identifiant d'abord) : il ne la voyait jamais et la laissait passer.
- Correction : cette ligne est retirée de chaque playlist de direct avant d'arriver au lecteur, en lisant la classe comme un attribut, quel que soit l'ordre. Les segments vidéo ne sont pas touchés : pas de flux de secours, pas de changement de qualité. Même approche que [GosuDRM/TTV-AB](https://github.com/GosuDRM/TTV-AB) 28.0.0, [Purple Adblock](https://github.com/arthurbolsoni/Purple-adblock) et [rrro0orrr/TwitchAdSolutions](https://github.com/rrro0orrr/TwitchAdSolutions).
- L'ancien marqueur `EXT-X-DATERANGE:CLASS="twitch-maf-ad"`, qui ne correspondait jamais, est retiré de la liste des signes de pub : cette annonce n'est pas une coupure et ne doit pas déclencher de flux de secours. Une valeur d'attribut illisible sur une ligne voisine ne peut pas faire échouer la playlist.
- Console : une ligne verte « Pub en incrustation empêchée sur … (le stream garde sa taille) », une fois par pub annoncée.
- **Son coupé qui revenait après une pub :** quand on coupait le son avec le lecteur, le rechargement de fin de pub le remettait. Le moteur prenait toute coupure pour celle que Twitch fait parfois seul après un rechargement. Maintenant, une coupure (ou une remise) du son moins de 1,5 seconde après un clic, une molette ou une touche sur le lecteur est considérée comme la tienne et reste telle quelle ; la coupure que Twitch fait seul est toujours corrigée. Même approche que [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) v68.9.1.
- **Pause respectée par la relance du lecteur bloqué :** une vidéo mise en pause par toi peut ne plus rien avoir en mémoire ; elle n'est plus prise pour un lecteur vide. L'écran d'erreur de Twitch, lui, est toujours traité.
- L'autre ancien marqueur `EXT-X-DATERANGE:CLASS="twitch-trigger"`, qui ne correspondait jamais non plus, est retiré : cette ligne est présente dans toutes les playlists, avec ou sans pub, elle ne doit jamais servir de signe de pub.
- Pour revenir au comportement de Twitch : `localStorage.setItem('matteo12sa_blockShrinkAds', 'false')` dans la console, puis recharger.
- Rien d'autre ne change : filtre VOD, flux de secours, qualité en arrière-plan et console identiques à la 38.0.6.
- Validation : 99 tests Node (les nouveaux échouent sur la 38.0.6), 128 scénarios natifs Chrome/Edge. Son coupé par le bouton du lecteur entre deux pubs : la 38.0.6 le remet après la 2e pub, la 38.0.7 le garde coupé. Sur Twitch : avec la balise ajoutée exprès dans les playlists d'un direct (format réel, valeurs inventées), la 38.0.7 la retire dès la première playlist et le direct continue normalement ; pendant les essais ordinaires, le script a aussi retiré deux vraies annonces envoyées par Twitch (chaînes stylishnoob4 et solo), sans coupure. Pub simulée, navigation, VOD, qualité 480p en arrière-plan et pause après une pub : comportement identique à la 38.0.6. Relecture `/code-review` et `/simplify` : une valeur d'attribut illisible ne peut plus faire échouer la playlist.
- Non couvert : avec des valeurs inventées, Twitch ne lance pas la pub ; l'effet visible (stream qui reste plein écran) n'a donc pas pu être montré, seulement que l'annonce n'arrive plus au lecteur.

## 38.0.6 — 28 novembre 2026

- **Qualité qui tombe en 360p quand on change d'onglet :** Twitch baisse lui-même la qualité d'un direct dont l'onglet est caché. Mesuré sur Twitch : 720p, puis 360p environ 60 secondes après le changement d'onglet, puis retour à la qualité normale au retour sur l'onglet. Les versions 37 empêchaient cela ; le moteur repris en 38.0.0 ne le faisait plus.
- Correction : le script indique à Twitch que la page reste visible, comme le faisaient le vaft d'origine et les versions 37. Contrairement à elles, aucun événement de changement d'onglet n'est bloqué. Le moteur lit toujours le véritable état de l'onglet pour ses propres décisions. Pour revenir au comportement de Twitch : `localStorage.setItem('matteo12sa_backgroundQuality', 'false')` dans la console, utile par exemple avec l'option « Mute Invisible Player » de BetterTTV.
- **Segments de vidéo périmés rejoués pendant une pub :** pour boucher les trous pendant une coupure, le moteur garde les derniers segments du direct, mais ne vidait jamais cette réserve. Lors d'une coupure sans aucun flux de secours propre (comme les 24 et 25 novembre), il pouvait rejouer des segments gardés des heures plus tôt : Twitch les refuse et le lecteur s'arrête sur « Error #2000 ». La réserve est maintenant vidée à la fin de chaque coupure, et un segment de plus de 30 secondes n'est plus rejoué. Même approche que [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) v68.12.2.
- **Stream relancé à tort dans un onglet en arrière-plan :** Edge et Chrome arrêtent de décoder l'image d'un onglet caché alors que le son continue. Après une pub, le moteur prenait cela pour une image figée et faisait une pause/lecture puis un rechargement du lecteur, alors que le stream allait bien. Ce contrôle est maintenant suspendu tant que l'onglet est caché (sauf en image dans l'image), et reprend au retour sur l'onglet. Même approche que [xBandaku/TwitchAdSolutions](https://github.com/xBandaku/TwitchAdSolutions) 68.5.49, qui a observé le problème en vrai sur Chrome.
- **Accélération 1,1x inutile en arrière-plan :** dans un onglet caché, le navigateur ralentit les minuteries ; une minute de lecture normale entre deux vérifications ressemblait à un « saut » et déclenchait le rattrapage en 1,1x. Le temps écoulé est maintenant déduit. Même approche que xBandaku 68.5.47.
- **Lecteur mort après un rechargement :** quand un rechargement fait par le script laisse le lecteur en panne (écran d'erreur de Twitch, par exemple « (Erreur 2000) » ou « (Error #4000) » sur une chaîne 1440p, ou vidéo restée vide), plus rien ne le relançait, car le script ignorait toute demande de rechargement sur un lecteur « en pause », et un lecteur planté a l'air en pause. Il faut recharger la page à la main. Maintenant, si l'écran d'erreur reste affiché 2 secondes, ou si la vidéo reste vide 8 secondes, dans la minute qui suit un rechargement du script (ou pendant une pub pour l'écran d'erreur), le lecteur est remplacé. Au plus deux fois par 10 minutes, puis une ligne orange conseille de recharger la page. Le code d'erreur est lu entre parenthèses, donc la détection marche avec Twitch en français (l'approche de Helli24 v68.12.0 cherchait « Error # » et n'aurait rien vu en français). Une panne qui n'a rien à voir avec le script n'est pas touchée.
- **Mauvais flux de secours juste après un rechargement :** dans la seconde et demie qui suit un rechargement, le script n'essaie qu'un seul flux de secours et le garde même s'il a des pubs. Il prenait toujours le 3e de la liste, en sautant celui qui marchait, et le mémorisait ensuite pour les pubs suivantes. Il prend maintenant celui qui sert déjà la pub en cours, sinon le premier de la liste, et un flux de secours qui a des pubs n'est plus jamais mémorisé. La console l'indique en orange. Même correction que xBandaku 68.5.44 et rrro0orrr 68.5.48.
- **Protections :** les valeurs recopiées dans le code du lecteur (type de lecteur, en-têtes de Twitch) sont échappées, pour qu'une apostrophe ou un retour à la ligne ne puisse plus le casser (rrro0orrr 68.5.48) ; un lecteur qui plante à chaque démarrage est rechargé au plus deux fois par 5 minutes, puis une ligne orange conseille de recharger la page ; la surveillance du lecteur ne peut plus s'arrêter pour toute la session après une erreur inattendue ; une variante 1440p sans résolution indiquée, ou une liste de qualités sans adresse vérifiable, ne fait plus échouer le chargement du direct.
- Rien d'autre ne change : filtre VOD identique à la 38.0.5.
- Validation : 97 tests Node (six nouveaux, qui échouent tous sur la version précédente), 128 scénarios natifs Chrome/Edge. Sur Twitch, lecteur cassé exprès juste après le rechargement de fin de pub (téléchargements vidéo coupés 12 secondes) : l'ancienne version reste bloquée sur « (Erreur 2000) » jusqu'à la fin de l'essai, la 38.0.6 remplace le lecteur et le direct repart 6 secondes plus tard. Aucun déclenchement à tort pendant les pubs normales, onglet visible ou caché, ni sur les VOD. TwitchNoSub fonctionne toujours. Sur Twitch, avec un onglet caché simulé pendant 3 minutes : la 38.0.5 passe de 720p à 360p, et si une pub tombe pendant ce temps, le lecteur reste arrêté jusqu'au retour sur l'onglet puis reste en 360p (Twitch enregistre même 360p comme qualité choisie) ; la 38.0.6 reste en 720p du début à la fin, bloque la pub et relance le lecteur sans attendre le retour sur l'onglet. Directs et VOD avec l'onglet visible : comportement identique à la 38.0.5.
- Non couvert : le navigateur de test ne cache pas réellement un onglet, donc l'arrêt du décodage de l'image propre à Edge et Chrome n'a pas pu être reproduit ; cette partie repose sur l'observation de xBandaku et sur les tests du dépôt.

## 38.0.5 — 13 novembre 2026

- **Publicités non bloquées quand le script démarre après le lecteur :** le gestionnaire de userscripts ne garantit pas que le script démarre avant Twitch. Si le lecteur a déjà créé son Worker, le moteur ne peut plus s'y brancher : le script s'affiche comme chargé, mais aucune publicité n'est détectée sur cette page. Recharger la page réglait le problème.
- Correction : sur un direct en cours de lecture, la surveillance vérifie que le Worker du lecteur est bien passé par le script. Sinon, après 5 secondes, elle recharge le lecteur une fois ; si cela ne suffit pas, elle recharge la page une fois, au plus une fois toutes les 10 minutes par onglet. Même approche que [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) v68.6.0 et v68.9.0.
- Limité aux directs : sur une VOD, le filtre publicitaire ne passe pas par le Worker et un rechargement déplacerait la lecture. Jamais sur une vidéo en pause ni dans un onglet caché.
- Console : deux lignes orange annoncent ces rechargements. Si la page a déjà été rechargée récemment, une ligne indique que le blocage n'est pas actif et qu'il faut recharger la page.
- Pour interdire le rechargement automatique de la page : `localStorage.setItem('matteo12sa_unhookedPageReload', 'false')` dans la console.
- Validation : 91 tests Node (un nouveau sur toute la séquence), 128 scénarios natifs Chrome/Edge. Sur Twitch, avec un script injecté après le démarrage du lecteur : la 38.0.4 ne détecte pas la coupure simulée ; la 38.0.5 recharge la page, puis détecte et bloque la coupure. En usage normal (direct, direct avec TwitchNoSub, VOD), aucun rechargement de récupération ne se déclenche.
- Constat pendant les essais : le rechargement du lecteur seul n'a pas suffi à rebrancher le moteur ; c'est le rechargement de la page qui l'a fait.

## 38.0.4 — 13 novembre 2026

- **Publicités non bloquées après une longue pause :** quand un direct restait en pause plus de 30 minutes, le moteur oubliait ce flux. À la reprise, ses playlists passaient sans filtre et les publicités s'affichaient jusqu'au rechargement de la page.
- Cause : un nettoyage périodique supprimait tout flux non interrogé depuis 30 minutes, alors qu'un lecteur en pause n'interroge rien mais reprend avec les mêmes playlists.
- Correction : un flux ancien n'est oublié que si un autre flux est actif dans le même Worker, c'est-à-dire quand on a changé de chaîne. Même approche que [Helli24/TwitchAdSolutions](https://github.com/Helli24/TwitchAdSolutions) v68.11.0, qui a identifié ce défaut.
- Rien d'autre ne change : flux de secours, lecteur, console et filtre VOD sont identiques à la 38.0.3.
- Validation : 90 tests Node (un nouveau, qui échoue sur la 38.0.3 et réussit ici), 128 scénarios natifs Chrome/Edge, essais réels sur Twitch (direct avec coupure simulée, VOD) sans erreur. Une vraie pause de 30 minutes n'a pas été rejouée sur Twitch.

## 38.0.3 — 13 novembre 2026

Console du navigateur (F12) uniquement. Le blocage des publicités n'est pas modifié.

- **Balise :** chaque ligne écrite par le script commence par une balise violette `MATTEO12SA`, y compris les lignes venant du Worker du lecteur.
- **Console calme par défaut :** seules les lignes utiles s'affichent. Le journal technique (116 messages) reste disponible avec la commande `matteo12saDebug()` dans la console, et `matteo12saDebug(false)` revient au mode court. Le choix est conservé d'une page à l'autre.
- **Lignes en français, toujours affichées :** version chargée, pub détectée, pub bloquée avec le flux de secours utilisé (en vert), passage en 360p faute de flux propre (en orange), fin de la pub avec sa durée, rechargement du lecteur, plantage du lecteur, et présence d'un autre script VAFT.
- **Rediffusions :** une ligne « Pub VOD bloquée » à chaque demande publicitaire remplacée, avec le type (pré-roll ou mid-roll) et un compteur. Twitch envoie souvent deux demandes au lancement d'une VOD. La logique du filtre est inchangée.
- Le texte est transmis à la console comme valeur et non comme format : un `%` dans un message ne peut pas le déformer.
- Validation : 89 tests Node (dont 3 nouveaux sur la console), 128 scénarios natifs Chrome/Edge, puis essais réels sur Twitch : console par défaut et journal détaillé activé en cours de route pendant une coupure simulée, ligne « Pub VOD bloquée » sur une VOD.

## 38.0.2 — 12 novembre 2026

Corrections issues de la relecture complète du moteur, sans changement du blocage lui-même :

- **Requête bloquée pour toujours :** si le traitement d'une playlist échoue dans le Worker, la requête du lecteur est maintenant rejetée au lieu de rester en attente sans fin (deux endroits).
- **Appel GraphQL sans en-têtes :** l'interception de `fetch` ne suppose plus que chaque appel `gql` fournit des en-têtes.
- **Mauvaise vidéo visée :** après un rechargement et au retour sur l'onglet, le moteur agit sur la vidéo du lecteur et plus sur « la première vidéo de la page », qui peut être une publicité cachée.
- **Comportements réservés au direct :** le recalage sur le direct après un rechargement, la relance automatique au retour sur l'onglet et la mise en pause des vidéos publicitaires séparées ne s'appliquent plus aux VOD. Une VOD mise en pause reste en pause.
- **Code retiré :** l'envoi de faux signaux « publicité vue » à Twitch (166 lignes). Il était désactivé par défaut et ne s'exécutait jamais ; le réglage `twitchAdSolutions_disableAdSpoofing` n'existe plus.
- Chaque ligne modifiée du moteur porte la mention `MATTEO12SA`. Le module VOD est identique à celui de la 37.0.8.
- Validation : 86 tests Node, 128 scénarios natifs Chrome/Edge, puis essais réels sur Twitch sans erreur : direct avec coupure simulée (cas normal et pire cas, puis trois coupures à la suite), VOD, highlight, page de chaîne, et avec TwitchNoSub.
- Comportement vérifié sur Twitch : une VOD mise en pause pendant que l'onglet est caché reste en pause au retour, comme sans script (la 38.0.1 la relançait). Sur un direct, la relance au retour est conservée.
- Première version du nouveau moteur publiée sur `main`. Une vraie coupure publicitaire en direct avait été bloquée chez l'utilisateur avec la 38.0.1.

## 38.0.1 — 12 novembre 2026 (version de test, non publiée sur `main`)

- **Correction d'un défaut du moteur d'origine** : à chaque retour sur l'onglet Twitch, la surveillance du lecteur lançait une boucle supplémentaire sans arrêter la précédente. Mesuré sur Twitch : 10 passages en 6 secondes au départ, 110 après 10 retours sur l'onglet. La 37.0.8 n'avait pas ce défaut.
- Effet possible sur une longue session : charge du processeur croissante et fausses détections de blocage, puisque plusieurs boucles comparent l'état du lecteur à quelques millisecondes d'intervalle.
- Correction : la surveillance garde un seul minuteur et annule le précédent avant de se reprogrammer (deux lignes). Après correction : 10 passages en 6 secondes, même après 30 retours sur l'onglet.
- Le moteur diffère maintenant du fichier de ryanbr par deux changements documentés : le texte du bandeau et cette correction. Le module VOD est inchangé.
- Validation : 86 tests Node, 128 scénarios natifs Chrome/Edge, puis essais réels sur Twitch (direct avec coupure simulée, VOD) sans erreur.

## 38.0.0 — 12 novembre 2026 (version de test, non publiée sur `main`)

- **Nouveau moteur des directs** : celui de vaft 68.5.7 du fork [ryanbr/TwitchAdSolutions](https://github.com/ryanbr/TwitchAdSolutions), fichier `vaft/vaft.user.js` au commit `74f1248f22a61fcbb559882f93cb60ca25b414e8`, repris tel quel. Une seule ligne diffère : le bandeau affiche « Pub bloquée ».
- Motif : essai de l'utilisateur sur des directs avec ce script, sans publicité ni baisse de qualité. Le moteur 37.0.0 essayait `embed`, `popout` puis `autoplay` (360p), et n'essayait que `autoplay` pendant 1,5 s après chaque rechargement du lecteur.
- Ce que ce moteur change : flux de secours `site`, `popout`, `mobile_web`, `embed` en qualité source, 360p en dernier recours ; mémorisation du secours qui fonctionne ; cinq marqueurs de publicité ; fin de coupure confirmée après plusieurs playlists propres ; rechargement du lecteur seulement si nécessaire ; masquage des bandeaux publicitaires de Twitch ; plus de trucage de la visibilité de l'onglet ; les cadres imbriqués de même origine sont ignorés.
- Le module VOD de la 37.0.8 est conservé sans changement. Le moteur ajoute son propre compteur autour de `XMLHttpRequest.open` ; le module VOD reste le dernier installé.
- Nom, namespace et URL de mise à jour conservés. Réglages facultatifs du moteur : clés `localStorage` `twitchAdSolutions_*`, décrites dans le dépôt de ryanbr.
- Garder un seul script actif : désactiver « TwitchAdSolutions (vaft) » de ryanbr s'il est installé.
- Limites connues du moteur d'origine : dernière mise à jour le 27 août 2026 ; ses utilisateurs signalent depuis fin octobre des pauses autour des coupures.
- Validation : 86 tests Node et 128 scénarios natifs Chrome/Edge réussis, qui couvrent le module VOD et le démarrage du moteur. Essais réels sur Twitch sans erreur (direct, coupure simulée, VOD, highlight, page de chaîne, avec TwitchNoSub) : détail dans `.github/checks/README.md`. Aucune vraie coupure publicitaire en direct n'a été observée pendant ces essais.

## 37.0.8 — 12 novembre 2026

- Deux demandes de pré-roll VOD observées sur Twitch le 12 novembre 2026 échappaient à la 37.0.7, alors qu'elles ont le format déjà pris en charge :
  - **highlight** : `pj.v` vaut `HIGHLIGHT` au lieu de `ARCHIVE` ;
  - **rediffusion lancée sur la page d'une chaîne hors ligne** : la page est `/<chaîne>` et le paramètre `u` désigne cette page, pas une page `/videos/<id>`.
- Le module VOD accepte désormais les contenus `ARCHIVE` et `HIGHLIGHT`. La condition « même VOD que la page » devient « `u` désigne la page Twitch affichée » (même chemin ; barre finale, paramètres et préfixe `www` ignorés).
- Les autres conditions sont conservées : XHR GET, adresse exacte, VAST 3, placement `preroll` ou `midroll`, `pbid=twitch`, `csai` / `web_csai`, emplacement vidéo unique, paramètres non ambigus.
- Restent intacts : les contenus `LIVE`, les types non observés (`UPLOAD` par exemple), les demandes qui nomment une autre page, les requêtes `fetch /ads` et les bannières.
- Aucun changement au moteur des directs, aux Workers, aux qualités ni au lecteur. Nom, namespace et URL de mise à jour conservés.
- Validation : 86 tests Node et 124 scénarios natifs simulés Chrome/Edge réussis. Essai de l'utilisateur sur Twitch concluant le 12 novembre 2026.

## 37.0.7 — 9 novembre 2026

- Étend uniquement la condition de placement du module VOD de `preroll` à `preroll` ou `midroll`. Les autres conditions (XHR GET, adresse exacte, VAST 3, même VOD, contexte ARCHIVE/csai/web_csai, emplacement vidéo unique, paramètres non ambigus) sont conservées.
- Aucun changement au moteur des directs, aux Workers, aux qualités, au lecteur, aux requêtes `fetch /ads` ni aux bannières de pause. Aucun nouveau bandeau.
- Tests de régression sur les mid-rolls, les exclusions, l'annulation, la réutilisation de XHR et les navigations VOD/direct. Validation : 71 tests Node et 112 scénarios natifs simulés Chrome/Edge réussis.
- Le marqueur partagé avec l'ancien complément est conservé. Désactiver ce complément puis recharger Twitch : s'il démarre d'abord, le nouveau module ne remplace pas son filtre limité aux pré-rolls.
- Nom, namespace et URL de mise à jour conservés. La mise à jour depuis la 37.0.5 garde la même entrée Violentmonkey.
- Validation réelle de la réponse VAST vide lors d'un mid-roll et de la reprise du lecteur encore nécessaire. Cette version ne garantit pas le blocage de tous les formats.

## 37.0.4 — 26 octobre 2026

### Pré-rolls VOD VAST

- Intégration du traitement testé séparément dans **TwitchAD VOD VAST - test MATTEO12SA** 0.1.0. Le moteur VAFT des directs, les qualités, les playlists et les Workers ne sont pas modifiés par cet ajout.
- Sur une page VOD, une requête **XHR GET** vers `https://edge.ads.twitch.tv/2018-01-01/3p/ads` est remplacée par une réponse locale XML sans annonce uniquement si elle correspond au format observé : `rt=vast3`, `bp=preroll`, `pbid=twitch`, marqueurs `ARCHIVE` / `web_csai` / `csai` dans `pj`, emplacement vidéo `twitch-player-ui` et paramètre `u` désignant la même VOD que la page.
- Réponse utilisée : `<VAST version="3.0"></VAST>`, selon la [réponse « No Ad » du standard VAST 3.0, section 2.4.2.4](https://iabtechlab.com/wp-content/uploads/2016/04/VASTv3_0.pdf#page=56). Aucun bandeau supplémentaire n'est affiché sur les VOD.
- Les contextes inconnus, les autres requêtes et les mid-rolls sont laissés à leur traitement d'origine. Les bannières et les autres formats publicitaires ne sont pas couverts.
- Les méthodes XHR d'envoi, d'annulation et de gestion des en-têtes ainsi que les événements restent natifs. Une protection partagée avec le complément de test évite une double installation du traitement.

### Installation et validation

- Le nom, le `@namespace`, les adresses de mise à jour GitHub et la licence sont conservés.
- Après la mise à jour en 37.0.4, le complément de test peut être désactivé ou supprimé. TwitchNoSub reste distinct et n'est pas inclus.
- Validation utilisateur du complément sous Edge, Violentmonkey et TwitchNoSub : comparaisons répétées activé/désactivé et captures de réponses locales 200 XML vides pendant le démarrage d'une VOD.
- Ajout de contrôles automatisés avec des requêtes fictives. Ils vérifient le ciblage et le comportement du transport ; ils ne représentent pas une validation de tous les formats Twitch.
- Nouvelle présentation du projet : installation directe, périmètre des fonctionnalités, mises à jour indépendantes et consignes de contribution. Les crédits et la licence du projet d'origine restent conservés.

## 37.0.3

- Traduction du bandeau existant en **« Pub bloquée »**, avec les mêmes conditions d'affichage et le même fonctionnement que la 37.0.2.

## 37.0.2

- Base indépendante de TwitchAdSolutions (vaft), avec le nom **TwitchAD VAFT MATTEO12SA** et les métadonnées de publication et de mise à jour propres à ce dépôt.
