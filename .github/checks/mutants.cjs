'use strict';
// No IDs selects the quick Node sample. --full includes all mutations and browser checks.
// --node-only restricts the available files. --all-files keeps looking after the first detection.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', '..', 'vaft.user.js');
const NODE_FILES = ['tests/release.test.cjs', 'tests/engine.test.cjs', 'tests/stability.test.cjs', 'tests/opening.test.cjs', 'tests/outside.test.cjs', 'tests/vod.test.cjs', 'tests/client-ads.test.cjs', 'tests/alarm.test.cjs', 'tests/whole-script.test.cjs'];
// Each mutant stops at the first file that detects the fault unless --all-files was requested.
const BROWSER_FILES = ['tests/live-engine.cjs', 'tests/live-faults.cjs', 'tests/native-xhr.cjs', 'tests/held-break.cjs', 'tests/zero-360p.cjs',
    'tests/page-player-recovery.cjs', 'tests/page-player-mark.cjs', 'tests/page-player-end.cjs', 'tests/page-player-end-2.cjs', 'tests/page-player.cjs', 'tests/live-table.cjs'];

// [id, what the bug does, [[text in the script, replacement, which occurrence], ...], files tried first]. Without an
// occurrence number, the text must appear exactly once. Files tried first (optional): the file that shows the bug quickest
// (40.0.0: the table is the only engine, every file runs it): the others come after, in their usual order.
const MUTANTS = [
    ['differe-retour','le retour au direct après le différé n’annonce pas le changement de source', [['lane.archiveCut = lo;', 'lane.archiveCut = null;', 2]], ['tests/stability.test.cjs']],
    ['differe-lecteur-plein','un lecteur plein reçoit le direct après 6 s et reste en retard', [['midroll ? 25000 : 6000', '6000']], ['tests/stability.test.cjs']],
    ['differe-retard-garde','le lecteur garde plusieurs secondes de retard après le différé', [['(midroll ? keep + 2 : 7)', '7']], ['tests/stability.test.cjs']],
    ['differe-place','la pub finit pendant la recherche du différé et le lecteur perd sa place', [['!!streamInfo.TableBlankNumbers || streamInfo.TableHeld', '!!streamInfo.TableBlankNumbers']], ['tests/stability.test.cjs']],
    ['differe-numeros','le différé reprend des numéros que le lecteur a déjà', [['n:3 + Object.values(stream.TableLanes)','n:-6 + Object.values(stream.TableLanes)']], ['tests/stability.test.cjs']],
    ['differe-qualites','chaque qualité numérote le différé à sa façon', [['stream.ArchiveNumbers ??= {id', 'stream.ArchiveNumbers = {id']], ['tests/stability.test.cjs']],
    ['differe-retour-double','un ancien retour au direct annule le nouveau recul', [['followArchiveReturn.run = null;// a return','// a return']], ['tests/stability.test.cjs']],
    ['differe-attente','le lecteur ne redemande la liste que toutes les dix secondes', [['Math.min(2, p.seconds)','p.seconds']], ['tests/stability.test.cjs']],
    ['differe-trou','le différé commence après la dernière image et laisse un trou', [['p.at + p.seconds * 1000 > from - 2000','p.at + p.seconds * 1000 > from + 2000']], ['tests/stability.test.cjs']],
    ['differe-sans-recul','le lecteur n’est pas ramené en arrière avant le différé', [['seconds:(d.from - at) / 1000 + 17','seconds:0']], ['tests/stability.test.cjs']],
    ['differe-blanc','une vidéo vide est donnée alors que le différé arrive', [['            allowBlank = false;\n            streamInfo.TableHeld = true;','            streamInfo.TableHeld = true;']], ['tests/stability.test.cjs']],
    ['differe-simule','le différé est demandé pendant une pub simulée', [['!stream.IsMidroll || SimulatedAdsDepth ||','!stream.IsMidroll ||']], ['tests/stability.test.cjs']],
    ['differe-devant','le différé passe devant un secours propre', [['lane.backup?.lastLive != null || edge === null','edge === null']], ['tests/stability.test.cjs']],
    ['differe-perime','un différé arrêté remplace la vidéo vide sans fin', [['d.expiry = at + 25000 - list.age;\n            d.retries = 0;\n            if (from !== null','d.expiry = at + 2500000;\n            d.retries = 0;\n            if (from !== null']], ['tests/stability.test.cjs']],
    ['differe-coupure','le lecteur n’est pas prévenu du changement de source', [["if (cut) out.push('#EXT-X-DISCONTINUITY');",'']], ['tests/stability.test.cjs']],
    ['differe-tardif','le différé attend la prochaine demande du lecteur', [['if (!lane.coldStart) prepareBreakArchive(streamInfo, lane, realFetch);','']], ['tests/stability.test.cjs']],
    ['differe-lecteur-vide','un lecteur sans image reçoit une liste sans vidéo', [['if (held && !lane.lastText && !lane.breakArchive.queue.length) {','if (false) {']], ['tests/stability.test.cjs']],
    ['differe-lecteur-a-sec','un lecteur à court de vidéo est pris pour une pause du spectateur', [['owner.isPaused?.() || video.ended || video.seeking','video.paused || video.ended || video.seeking']], ['tests/stability.test.cjs']],
    ['differe-reponse-perdue','une seule réponse perdue laisse l’image figée toute la pub', [['if (!d.variant) stream.OpeningArchiveMaster = null;', '']], ['tests/stability.test.cjs']],
    ['differe-question-perdue','une question sans réponse n’est pas reposée', [['if (unanswered) stream.OpeningArchiveInfo = null;', '']], ['tests/stability.test.cjs']],
    ['differe-refus-insiste','un enregistrement refusé est redemandé', [["!['access','http','gap','format','cancelled'].includes(reason)", "!['gap','format','cancelled'].includes(reason)"]], ['tests/stability.test.cjs']],
    ['differe-regard','une autre qualité regardée une fois arrête le différé', [['(lane.breakActive || !streamInfo.IsShowingAd || lane.breakArchive?.last != null)', 'true']], ['tests/stability.test.cjs']],
    ['differe-volume','régler le volume laisse le spectateur en retard', [['(!midroll && (isPageHidden() || playerBufferState.lastUserInputAt > start))', '(!midroll && isPageHidden()) || playerBufferState.lastUserInputAt > start']], ['tests/stability.test.cjs']],
    ['differe-retour-a-sec','le retour au direct abandonne un lecteur à court de vidéo', [['(midroll ? !!owner.isPaused?.() : video.paused)', 'video.paused']], ['tests/stability.test.cjs']],
    ['differe-mini-lecteur','le mini-lecteur ne recule pas et reste en retard', [["!!owner.core?.state?.path?.split('?')[0].toLowerCase().endsWith('/' + channel + '.m3u8')", 'false']], ['tests/stability.test.cjs']],
    ['differe-mini-demande','le différé est refusé au mini-lecteur', [['fetchRequest.midroll ? playsChannel(getPlayerAndState()?.player || {}, channel) : location','location']], ['tests/stability.test.cjs']],
    ['differe-ouverture-ailleurs','le différé d’un lancement est demandé hors de la page de la chaîne', [['fetchRequest.midroll ? playsChannel','true ? playsChannel']], ['tests/stability.test.cjs']],
    ['differe-controle-oublie','le contrôle de fin de pub est perdu quand le retour échoue', [["} else if (run.check) doTwitchPlayerTask('post-ad', run.check);", '}']], ['tests/stability.test.cjs']],
    ['differe-rechargement','le contrôle de fin de pub recharge un lecteur qui revient déjà au direct', [['followArchiveReturn.run?.worker === this','false']], ['tests/page-player-end-2.cjs']],
    ['differe-onglet-cache','l’onglet caché reste en retard après le différé', [['(!midroll && (isPageHidden() ||','(isPageHidden() || (!midroll &&']], ['tests/stability.test.cjs']],
    ['compte-au-lancement','le secours avec le compte est demandé au lancement et peut ramener son pré-roll', [["streamInfo.SignedIn && AuthorizationHeader && lane && !lane.coldStart) {","streamInfo.SignedIn && AuthorizationHeader && lane) {"]], ['tests/stability.test.cjs']],
    ['compte-sans-connexion','le secours avec le compte est demandé sans compte', [["BackupAsOwnViewer && streamInfo.SignedIn && AuthorizationHeader","BackupAsOwnViewer && AuthorizationHeader"]], ['tests/stability.test.cjs']],
    ['compte-devine','tout le monde est pris pour une personne connectée', [["streamInfo.SignedIn = !!tokenInfo.user_id;","streamInfo.SignedIn = true;"]], ['tests/stability.test.cjs']],
    ['compte-devant','le secours avec le compte passe devant un secours déjà prêt', [["(index === account || !sameFormat(playerType))) {","true) {"]], ['tests/stability.test.cjs']],
    ['compte-attente-longue','le lecteur attend le compte plus d’une seconde', [["streamInfo.AccountAskedAt + 1000 - Date.now()","streamInfo.AccountAskedAt + 10000 - Date.now()"]], ['tests/stability.test.cjs']],
    ['compte-attente-avc','un lecteur AVC attend le compte pour rien', [["opening && left > 0 && ['hevc', 'av1'].includes(videoCodecFamily(want.Codecs))","opening && left > 0"]], ['tests/stability.test.cjs']],
    ['compte-redemande','un refus du compte est redemandé à chaque tour', [["Date.now() - streamInfo.AccountAskedAt >= 10000","Date.now() - streamInfo.AccountAskedAt >= 0"]], ['tests/stability.test.cjs']],
    ['compte-anonyme','le secours avec le compte part sans le compte', [["if (withLogin || !BackupAsOwnViewer ||","if (!BackupAsOwnViewer ||"]], ['tests/stability.test.cjs']],
    ['compte-derriere-lent','le secours avec le compte, déjà prêt, attend un secours lent', [["if (pending && ['hevc', 'av1'].includes(videoCodecFamily(want.Codecs))) {","if (false) {"]], ['tests/stability.test.cjs']],
    ['compte-course-avc','un lecteur AVC prend le compte devant un secours en cours', [["if (pending && ['hevc', 'av1'].includes(videoCodecFamily(want.Codecs))) {","if (pending) {"]], ['tests/stability.test.cjs']],
    ['compte-course-basse','le compte passe devant avec une qualité plus basse', [["if (sameFormat('site-account') && takeAccount()) {","if (takeAccount()) {"]], ['tests/stability.test.cjs']],
    ['compte-course-oubli','le secours en cours est abandonné quand celui du compte a une pub', [["                                lane.backupTried.delete(playerType);\n                                return true;","                                return true;"]], ['tests/stability.test.cjs']],
    ['compte-web','le secours avec le compte est demandé comme la page', [["withLogin || playerType == 'autoplay'","playerType == 'autoplay'"]], ['tests/stability.test.cjs']],
    ['ouverture-type','le direct est encore demandé avec le type qui reçoit la pub', [["for (const op of operations) op.variables.playerType = 'embed';",""]], ['tests/opening.test.cjs']],
    ['ouverture-appareil','l’identifiant de l’appareil part avec la demande', [["headers.delete('X-Device-Id');",""]], ['tests/opening.test.cjs']],
    ['ouverture-par-adresse','une chaîne ouverte par son adresse garde sa pub', [["/^PlaybackAccessToken(?:_Template)?$/","/^PlaybackAccessToken$/"]], ['tests/opening.test.cjs']],
    ['ouverture-refus-transmis','le refus de Twitch arrive au lecteur', [["const answer = response.ok && await response.clone().json();","return response; const answer = null;"]], ['tests/opening.test.cjs']],
    ['ouverture-jeton-interdit','un jeton interdit est donné au lecteur', [["&& !JSON.parse(token.value).authorization?.forbidden",""]], ['tests/opening.test.cjs']],
    ['ouverture-refus-oublie','chaque ouverture attend un nouveau refus', [["refusedOpenings.add(opening.channel);",""]], ['tests/opening.test.cjs']],
    ['ouverture-panne-retenue','une panne de Twitch est prise pour un refus', [["if (!works) return;",""]], ['tests/opening.test.cjs']],
    ['ouverture-statut-seul','une erreur dans une réponse HTTP 200 est prise pour un refus', [["opens(usualAnswer).then(","Promise.resolve(usualAnswer.ok).then("]], ['tests/opening.test.cjs']],
    ['ouverture-lecteur-attend','le lecteur attend l’analyse de la réponse habituelle', [["opens(usualAnswer).then(","await opens(usualAnswer).then("]], ['tests/opening.test.cjs']],
    ['ouverture-attente','une demande sans réponse bloque le direct', [["timer = setTimeout(resolve, 2500)","timer = setTimeout(resolve, 25000)"]], ['tests/opening.test.cjs']],
    ['ouverture-annulee','une demande annulée repart', [["if (signal?.aborted) throw err;",""]], ['tests/opening.test.cjs']],
    ['ouverture-vod','une rediffusion perd sa session', [["op.variables.isLive === true && op.variables.isVod !== true && !op.variables.vodID)","true)"]], ['tests/opening.test.cjs']],
    ['ouverture-lecteur-integre','le lecteur intégré change aussi de demande', [["if (_isNested || !/^https:\\/\\/(?:www\\.)?twitch\\.tv$/.test(location.origin)) return null;",""]], ['tests/opening.test.cjs']],
    ['ouverture-lot-incomplet','une réponse manque dans un lot de chaînes', [["tokens.length === opening.count &&",""]], ['tests/opening.test.cjs']],
    ['ouverture-corps-lu','la réponse déjà lue ne sert plus au lecteur', [["await response.clone().json()","await response.json()"]], ['tests/opening.test.cjs']],
    ['hors-page-jamais','Edge garde la vidéo dans la page occupée', [["supportedBrowsers:{...mode.supportedBrowsers, msEdgeChromium:true}","supportedBrowsers:{...mode.supportedBrowsers}"]], ['tests/outside.test.cjs']],
    ['hors-page-config','la configuration de la page est modifiée', [["const args = [...message.args];","mode.supportedBrowsers.msEdgeChromium = true; const args = [...message.args];"]], ['tests/outside.test.cjs']],
    ['hors-page-integre','le lecteur intégré change aussi de mode', [["!VideoOutsidePage || _isNested || mode","!VideoOutsidePage || mode"]], ['tests/outside.test.cjs']],
    ['hors-page-impossible','le mode est demandé à un navigateur qui ne sait pas le faire', [["typeof MediaSourceHandle !== 'function' || MediaSource.canConstructInDedicatedWorker !== true) return;","false) return;"]], ['tests/outside.test.cjs']],
    ['hors-page-refus-twitch','le mode est forcé alors que Twitch l’a coupé partout', [["mode?.enable !== true || ",""]], ['tests/outside.test.cjs']],
    ['hors-page-en-boucle','le lecteur en panne repart dans le même mode', [["        VideoOutsidePage = false;\n        let saved = false;","        let saved = false;"]], ['tests/outside.test.cjs']],
    ['hors-page-erreur','une vidéo refusée hors de la page laisse l’écran d’erreur', [["playerBufferState.inAdBreak || outside))","playerBufferState.inAdBreak))"]], ['tests/engine.test.cjs']],
    ['hors-page-reseau','une panne de réseau recharge le lecteur', [[" && (error === '3000' || error === '4000')",""]], ['tests/engine.test.cjs']],
    ['hors-page-meme-lecteur','le lecteur en panne est relancé sans recharger la page', [["                location.reload();\n                return;\n            }\n            const recoveries","            }\n            const recoveries"]], ['tests/engine.test.cjs']],
    ['hors-page-f5','un F5 après l’abandon refait la même panne', [["                    keepVideoInPage(player?.core?.worker);",""]], ['tests/engine.test.cjs']],
    ['hors-page-boucle-page','la page se recharge sans fin', [["        return saved;","        return true;"]], ['tests/outside.test.cjs']],
    ['page-avc-hd-absente','la piste HD de la page reste ignorée après un tour vide', [['tablePickVariant(master, {...source, Codecs:\'avc1\'}, 360)?.url','false']], ['tests/stability.test.cjs']],
    ['page-avc-hd-perimee','la réponse HD tardive relance une autre visite', [['waiting() && matches() && switchOnPageVideo(r.body)','waiting() && switchOnPageVideo(r.body)']], ['tests/stability.test.cjs']],
    ['archive-refusee','une liste interdite est redemandée', [["!['access','http','gap'].includes(error?.message)","error?.message !== 'gap'",1]], ['tests/stability.test.cjs']],
    ['mobile-avc-tardif','le mobile compatible attend les autres sessions', [['!variant && index === 0 && mobileAvc', 'false && mobileAvc']], ['tests/stability.test.cjs']],
    ['page-apres-mobile','la dernière réponse du direct arrive après les huit vérifications', [['lane.pageChecks > 0 && lane.pageChecks < 9','false']], ['tests/stability.test.cjs']],
    ['page-sans-pub-mobile','la recherche est prolongée sans preuve de pub sur le mobile', [['!regular && lane.roundFoundNothing && streamInfo.BackupSessionAdSince.mobile_feed', '!regular && lane.roundFoundNothing']], ['tests/stability.test.cjs']],
    ['page-fin-prematuree','le retour du direct échappe au dernier tour normal', [['lane.latePageChecks < 5','false']], ['tests/stability.test.cjs']],
    ['page-derniere-seconde','le dernier essai ne part jamais', [['lane.latePageChecks < 5','lane.latePageChecks < 4']], ['tests/stability.test.cjs']],
    ['archive-avc-absente','la recherche AVC oublie la pub mobile', [["if (type === 'mobile_feed' && parsed.hasAdSegment) lane.mobileAd = true;",'']], ['tests/stability.test.cjs']],
    ['archive-avc-ancienne','un changement de visite conserve le secours précédent', [['playerBufferState.openingClick?.at > opening.started','false']], ['tests/stability.test.cjs']],
    ['archive-avc-autre','le lecteur reçoit le différé dans la mauvaise qualité', [['pending.resolution === want.Resolution &&','']], ['tests/stability.test.cjs']],
    ['page-autre-coupure','une vérification tardive agit sur la coupure suivante', [['lane.pageReturn !== page || streamInfo.AdBreakStartedAt !== started','lane.pageReturn !== page']], ['tests/stability.test.cjs']],
    ['depart-segment-incomplet','la première annonce attend encore le segment en cours', [['hi - lo >= 4 &&','false && hi - lo >= 4 &&']], ['tests/stability.test.cjs']],
    ['depart-segment-coupe','une coupure remplace silencieusement le premier segment', [['ready.dur <= 2.1 && !ready.cut','ready.dur <= 2.1']], ['tests/stability.test.cjs']],
    ['avc-deja-verifie','une seconde recherche retarde le retour à un AVC encore disponible', [['const prior = previous && firstMobile', 'const prior = false && previous && firstMobile']], ['tests/stability.test.cjs']],
    ['avc-entame','le changement de format reste accéléré après la demande de vidéo', [['previous === serveLiveTable.unreadAvc && current()', 'current()']], ['tests/stability.test.cjs']],
    ['page-retour-tardif','le dernier retour du direct échappe à la recherche', [['page && lane.pageChecks < 8', 'page && lane.pageChecks < 6']], ['tests/stability.test.cjs']],
    ['mobile-360-apres-pub','le 360p mobile reste oublié derrière une pub HD', [['low?.resolution.endsWith(\'x360\') && low.url !== variant.url', 'false']], ['tests/stability.test.cjs']],
    ['retour-natif-interrompu','un retour natif est interrompu par une bascule tardive', [['Date.now() - lane.progressAt < 4000', 'false']], ['tests/stability.test.cjs']],
    ['page-retour-ancien','une réponse tardive remet une qualité abandonnée', [['|| lane.pageReturn !== page', '']], ['tests/stability.test.cjs']],
    ['secours-lecteur-termine','le secours ne réveille pas un lecteur terminé sans image', [['wasPaused && reloadKind === \'codec-avc\' && claimEndedOpening', 'false && claimEndedOpening']], ['tests/stability.test.cjs']],
    ['secours-ancien-worker','le secours tardif rejoint un autre lecteur', [['opening.worker !== player.core?.worker || click.liveSources', 'click.liveSources']], ['tests/stability.test.cjs']],
    ['secours-pause-manuelle','une pause ordinaire est traitée comme une fin prématurée', [[" || player.getState?.() !== 'Ended') return false;", ") return false;"]], ['tests/stability.test.cjs']],
    ['clic-reserve-rapide','le premier remplissage est ignoré', [['let left = 12;', 'return; let left = 12;']], ['tests/stability.test.cjs']],
    ['clic-reserve-borne','les contrôles rapides continuent sans limite', [['--left > 0', 'true']], ['tests/stability.test.cjs']],
    ['clic-image-recente','une image toute récente déclenche une fausse alerte', [['!sample && Date.now() - anchor.at < 120', 'false']], ['tests/stability.test.cjs']],
    ['retour-proche','un petit saut interrompt le direct déjà proche', [['latencyKnown && latencySec >= 3', 'latencyKnown']], ['tests/stability.test.cjs']],
    ['horloge-fixe','tous les segments sont supposés durer deux secondes', [['Math.sign(delta) * ms / 1000', 'delta * 2']], ['tests/stability.test.cjs']],
    ['horloge-coupure','une coupure est incluse dans le calcul des durées', [['part.cut || lane.cuts.has(n) || part.tag', 'part.tag']], ['tests/stability.test.cjs']],
    ['clic-reserve-courte','le direct ordinaire joue avec un seul fragment', [['available < 0.9','available < 0.1']]],
    ['clic-secours-retarde','le pré-roll attend même après sélection du secours', [['!click.liveSources && available','available']]],
    ['clic-reprise-source','le contrôle différé vise un autre flux', [['pending.src !== source','false']]],
    ['clic-alerte-images','la console signale un gel malgré une horloge en progression', [['allowGrace && previous','false && previous']]],
    ['alarme-retard','une réponse de la chaîne précédente entre dans le diagnostic', [['entry.startTime < visitStart','false']]],
    ['alarme-visite','un changement de chaîne hérite du délai de la précédente', [['w.since = 0; w.lastAt = -Infinity;','w.since = 0;']]],
    ['clic-retour', 'une ancienne pub redémarre le lecteur au retour sur la chaîne', [['lastLiveChannel && lastLiveChannel !== channelName', 'false']], ['tests/stability.test.cjs']],
    ['clic-meme-chaine', 'un rafraîchissement oublie la coupure de la chaîne active', [['lastLiveChannel !== channelName && streamInfo', 'true && streamInfo']], ['tests/stability.test.cjs']],
    ['clic-lecture-native', 'lecture directe aussitôt suspendue par Twitch', [['click.playAt = Date.now();\n            monitor.play()?.catch?.', 'click.playAt = Date.now();\n            video.play()?.catch?.']], ['tests/stability.test.cjs']],
    ['clic-ancien-lecteur', 'une ancienne sortie vidéo reçoit la commande', [['monitor?.video !== video || monitor.paused !== true', 'monitor.paused !== true']], ['tests/stability.test.cjs']],
    ['clic-preroll-source', 'le pré-roll déclenche la lecture avant le choix du direct', [['!click.liveSources?.has(core.worker)', 'false']], ['tests/stability.test.cjs']],
    ['clic-double-lecture', 'chaque nouvel événement relance la lecture', [['click.playAt || Date.now()', 'false || Date.now()']], ['tests/stability.test.cjs']],
    ['clic-pub-en-cache', 'une ancienne publicité masque le direct qui vient de revenir', [['if (!r.early || liveEdge(first.parsed)', 'if (true || liveEdge(first.parsed)']], ['tests/stability.test.cjs']],
    ['clic-budget-mobile', 'la lecture après une pub anticipée dispose à nouveau de tout le délai', [['const left = ms - (Date.now() - requested);','const left = ms;']], ['tests/stability.test.cjs']],
    ['clic-mobile-attribution', 'une requête mobile part pour une chaîne qui a changé', [['ManagedMedia.get(variant.url) !== streamInfo.ChannelName) return first;', 'false) return first;']], ['tests/stability.test.cjs']],
    ['clic-qualites-tardives', 'les qualités mobiles qui arrivent après 120 ms sont oubliées', [['master = await opening;', 'return;']], ['tests/stability.test.cjs']],
    ['clic-reponse-native', 'une requête anticipée démarre après la réponse de Twitch', [['!pending || !master ||', '!master ||']], ['tests/stability.test.cjs']],
    ['clic-ancienne-session', 'une ancienne liste de qualités sert à anticiper le secours', [['stream.BackupEncodingsM3U8Cache.mobile_feed !== master ||', '']], ['tests/stability.test.cjs']],
    ['clic-lecture-tardive', 'la première liste mobile est toujours redemandée', [['reuse ? probe.pending : fetchPlaylistWithin(realFetch, url, ms)', 'fetchPlaylistWithin(realFetch, url, ms)']], ['tests/stability.test.cjs']],
    ['clic-liste-perimee', 'la première liste est réutilisée trop tard', [['now - probe.at < 800', 'true']], ['tests/stability.test.cjs']],
    ['clic-session-utilisee', 'le secours déjà consulté reste prêt pour la prochaine coupure', [['stream.BackupEncodingsM3U8Cache.mobile_feed = null;', '']], ['tests/stability.test.cjs']],
    ['clic-sans-pub', 'la première liste est préparée pour un abonné sans pubs', [['!stream.MayShowAds || stream.ViewerAdFree ||', '!stream.MayShowAds ||']], ['tests/stability.test.cjs']],
    ['clic-affiche', 'l’affiche hors ligne reste devant le direct qui avance', [['checkPoster && at >= retryPoster', 'false && at >= retryPoster']], ['tests/stability.test.cjs']],
    ['clic-affiche-retour', 'l’affiche reste masquée après un changement de flux', [['openingMediaSource(video) === src && owner.core?.worker === worker', 'owner.core?.worker === worker']], ['tests/stability.test.cjs']],
    ['clic-affiche-protection', 'une affiche derrière le lecteur est aussi modifiée', [['pos < 0 || pos >= stack.indexOf(video)', 'pos < 0']], ['tests/stability.test.cjs']],
    ['clic-affiche-source', 'le lecteur du worker est ignoré lorsque currentSrc est vide', [['if (!source) return video.currentSrc;', 'return video.currentSrc;']], ['tests/stability.test.cjs']],
    ['clic-reprise-manuel', 'une action du spectateur pendant la coupure est ignorée', [['click.path === location.pathname.toLowerCase() && state.lastUserInputAt < click.at', 'click.path === location.pathname.toLowerCase()']], ['tests/stability.test.cjs']],
    ['clic-reprise-lecteur', 'le lecteur reste en pause quand les données reviennent', [['if (eligible() && video.paused && monitor.paused', 'if (false && video.paused && monitor.paused']], ['tests/stability.test.cjs']],
    ['clic-rappels', 'des rappels espacés sont assimilés à un gel malgré les images présentées', [['const continuous = gap > 350', 'const continuous = false && gap > 350']], ['tests/stability.test.cjs']],
    ['clic-sans-images', 'la minuterie suffit sans preuve de présentation des images', [['f.presentedFrames - previous.frames >= gap / 50', 'true']], ['tests/stability.test.cjs']],
    ['clic-pertes', 'des images écartées comptent comme affichées', [['quality?.totalVideoFrames - quality?.droppedVideoFrames', 'quality?.totalVideoFrames']], ['tests/stability.test.cjs']],
    ['clic-gel', 'des rappels réguliers masquent un arrêt de la vidéo', [['at - previous.progress > 350', 'false']], ['tests/stability.test.cjs']],
    ['avc-compteur', 'la lecture normale est interrompue au changement de format', [['count !== total || pos - time < 0.25', 'pos - time < 0.25']], ['tests/stability.test.cjs']],
    ['avc-reprise', 'le décodeur ne reprend pas au premier gel', [['video.currentTime = pos;', 'void pos;']], ['tests/stability.test.cjs']],
    ['avc-meme-video', 'une ancienne reprise touche la nouvelle source', [['openingMediaSource(video) === src && !video.paused', '!video.paused']], ['tests/stability.test.cjs']],
    ['avc-gel-tardif', 'le gel après les premières images échappe à la reprise', [['sample(null, 0, 3)', 'sample(null, 0, 1)']], ['tests/stability.test.cjs']],
    ['avc-age', 'un temporisateur en retard interrompt un direct plus tard', [['age < 0 || age > 1500', 'age < 0 || age > 1900']], ['tests/stability.test.cjs']],
    ['avc-720', 'le 1080p disponible après la première liste 720p est ignoré', [['from === 360 || from === 720', 'from === 360']], ['tests/stability.test.cjs']],
    ['avc-doublon', 'une liste déjà servie sur une autre piste est redemandée', [['(!served && hd)', 'hd']], ['tests/stability.test.cjs']],
    ['avc-inutile', 'la même qualité est redemandée sans gain possible', [["tablePickVariant(master, {...want, Codecs:'avc1'}, from)","tablePickVariant(master, {...want, Codecs:'avc1'})"]], ['tests/stability.test.cjs']],
    ['direct-deja-la', 'le premier morceau de direct attend le secours', [['const openingTail = opening &&', 'const openingTail = false &&']], ['tests/stability.test.cjs']],
    ['direct-relance', 'la fin du pré-roll recharge le lecteur avant la première image', [['if (streamInfo.NativeOpening &&', 'if (false &&']], ['tests/stability.test.cjs']],
    ['direct-passe', 'un morceau antérieur à la pub arrête la recherche', [['(!tableBackupHasAd(p) || (p.hasAdSegment && p.liveAfterAds))', 'true']], ['tests/stability.test.cjs']],
    ['direct-double', 'les qualités redemandent en parallèle le même fichier', [['if (old && old.ms === ms &&', 'if (false &&']], ['tests/stability.test.cjs']],
    ['direct-expire', 'une ancienne lecture en vol remplace une lecture fraîche', [['now - old.at < 250', 'true']], ['tests/stability.test.cjs']],
    ['titre-perime', 'la durée et le titre du premier segment sont repris même si la balise change', [['if (line !== lastInfo) {','if (lastInfo === null) {']], ['tests/stability.test.cjs']],
    ['table-fin-prematuree', 'un seul segment de direct suffit à terminer une coupure', [['return parsed.hasAds && (!parsed.hasAdSegment || parsed.liveAfterAds < 2);', 'return parsed.hasAds && (!parsed.hasAdSegment || parsed.liveAfterAds < 1);']], ['tests/stability.test.cjs']],
    ['table-purge-incomplete', 'la table oublie de libérer les anciens numéros sur une petite avance', [['k = lane.low; k < floor; k++', 'k = lane.low; k < floor - 1; k++']], ['tests/stability.test.cjs']],
    // Live engine, in the player's worker.
    ['detection-off', 'aucune pub n\'est jamais détectée', [['return AdSignifiers.some((s) => s && textStr.includes(s));', 'return false;']]],
    ["secours-jamais-pris", "un flux de secours propre n'est jamais choisi", [["const usable = valid && last != null;", "const usable = false;"]]],
    ["segments-pub-passent", "les segments de pub ne reçoivent plus la vidéo vide", [["            if (item.live) continue;// MATTEO12SA 40.0.0: an unnumbered live segment is no ad\n            AdSegmentCache.set(item.url, now);\n", "            if (item.live) continue;// MATTEO12SA 40.0.0: an unnumbered live segment is no ad\n"]]],
    ['video-vide-cassee', 'la vidéo vide qui remplace une pub est vide pour de bon (0 octet)', [['                    return new Response(BLANK_MP4);', '                    return new Response(new Blob([]));']]],
    ["pub-annoncee-gardee", "une pub annoncée d'avance ne reçoit plus la vidéo vide", [["                if (item.n === null && !item.afterLiveMark) AdSegmentCache.set(item.url, now);\n", ""]], ["tests/live-table.cjs"]],
    ['api-v2-ignoree', 'la playlist principale de la nouvelle API de Twitch (/api/v2/) est lue comme l\'ancienne', [['V2API = url.includes(\'/api/v2/\');', 'V2API = false;']]],
    ['secours-ancienne-api', 'les flux de secours sont demandés sur l\'ancienne API même quand Twitch sert la nouvelle', [['(V2API ? \'v2/\' : \'\') + \'channel/hls/\'', '\'channel/hls/\'']]],
    ["fin-de-pub-jamais", "la fin de la pub n'est jamais vue", [["else if (!inBreak && streamInfo.IsShowingAd && !otherInBreak) tableBreakEnded(streamInfo, now);", "else if (false) tableBreakEnded(streamInfo, now);"]]],
    ["sessions-jetees", "une session de secours avec pub n'est plus gardée (nouveau jeton à chaque tour)", [["if (!KeepBackupSessions || (since && now - since >= BackupSessionMaxAdAgeMs && !nearReturn)) {", "if (true) {"]]],
    ['page-pas-prevenue', 'la page n\'est pas prévenue que tous les secours ont des pubs', [['allBackupsAdLaden: streamInfo.AllBackupsAdLaden// MATTEO12SA', 'allBackupsAdLaden: false// MATTEO12SA']]],
    ['flux-non-suivi-ignore', 'une pub dans un flux non suivi ne fait plus recharger', [['        UntrackedAdReloadAskedAt = now;\n        return true;', '        UntrackedAdReloadAskedAt = now;\n        return false;']]],
    ['flux-non-suivi-en-boucle', 'les rechargements pour flux non suivi ne sont plus limités côté Worker', [['now - UntrackedAdReloadAskedAt < 30000) return false;', 'now - UntrackedAdReloadAskedAt < 0) return false;']]],
    ['incrustation-passe', 'la pub en incrustation (twitch-maf-ad) n\'est plus retirée', [['if (!RemoveClientAdSlotMarkers || !streamInfo || !textStr.includes(\'twitch-maf-ad\')) {', 'if (true) {']]],
    ['incrustation-prise-pour-coupure', 'le marqueur de pub en incrustation déclenche une coupure de pub', [['scope.AdSignifiers = [\'stitched-ad\', \'EXT-X-CUE-OUT\', \'twitch-stitched\'];', 'scope.AdSignifiers = [\'stitched-ad\', \'EXT-X-CUE-OUT\', \'twitch-stitched\', \'twitch-maf-ad\'];']]],
    ['alarme-mini-lecteur', 'une pub bloquée dans le mini-lecteur ou le lecteur détaché est annoncée comme passée', [["(!channel || activePath === '/' + channel ||", "(!channel || activePath === '/' + channel || false &&"]], ['tests/alarm.test.cjs']],
    ['indice-alarme-muet','le moteur ne signale plus les segments de pub inconnus', [['        postMessage({ key: \'MissedAdAlarm\', clue, channel: streamInfo.ChannelName });', '        void clue;']]],
    ['flux-en-pause-oublie', 'un direct en pause est oublié au bout de 30 min (ses pubs passent à la reprise)', [['((now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs && anotherStreamActive)', '((now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs)']]],
    ['erreur-pendante', 'une erreur de traitement laisse la demande de playlist sans réponse', [['read().then(processAfter).catch(reject);', 'read().then(r => { processAfter(r).catch(() => {}); }).catch(reject);', 1]]],
    ['type-de-jeton-libre', 'le jeton du lecteur n\'est plus demandé en type popout', [['if (ForceAccessTokenPlayerType && op.variables.playerType !== ForceAccessTokenPlayerType)', 'if (false)']]],
    ['reponse-204-plante', 'une réponse 204/304 relayée au lecteur plante', [['new Response(nullBodyStatus ? null : responseData.body, {', 'new Response(responseData.body, {']]],
    ['deux-moteurs', 'deux vaft tournent ensemble (garde de version d\'avant la 38.1.1)', [['if (typeof window.twitchAdSolutionsVersion !== \'undefined\') {// MATTEO12SA 38.1.1', 'if (typeof window.twitchAdSolutionsVersion !== \'undefined\' && window.twitchAdSolutionsVersion >= 10000) {// MATTEO12SA 38.1.1']]],
    // Not a mutant: tooSoonSinceLastReload only picks a journal line (the end-of-break reload bypasses the cooldown on
    // purpose), so breaking it changes nothing anyone could see. Kept out so that the score stays honest.
    // Live engine, on the page.
    ['auto-fige', 'la qualité « Auto » est figée après une pub (défaut A23)', [['if (!autoQuality && player?.core?.state?.quality?.group &&', 'if (player?.core?.state?.quality?.group &&']], ['tests/stability.test.cjs']],
    ['qualite-provisoire', 'la qualité du secours est enregistrée pendant le retour au direct', [["reloadKind !== 'codec-avc' && reloadKind !== 'codec-restore') {", "reloadKind !== 'codec-avc') {"]], ['tests/stability.test.cjs']],
    ['variante-double', 'la variante 1440p temporaire subsiste au passage en AVC', [['if (enhanced.has(i)) return false;', 'if (enhanced.has(i)) return true;']], ['tests/stability.test.cjs']],
    ['groupe-partage', 'un groupe vidéo partagé disparaît au passage en AVC', [['|| videoGroups.has(group);', ';']], ['tests/stability.test.cjs']],
    ['copie-reglages-perimee', 'un réglage effacé se lit encore avec son ancienne valeur', [['                    cachedValues.set(key, null);', '                    void key;']]],
    ['son-coupe-oublie', 'le son coupé par la personne revient après un rechargement', [['if (playerVideo && playerVideo.muted && hadSound && !userIntendedMute && !playerBufferState.userMuteIntent) {', 'if (playerVideo && playerVideo.muted) {']]],
    ['pause-ignoree', 'une pause faite par la personne est relancée par le script', [['            if (playerBufferState.userPauseIntent) {\n                if (!playerBufferState.loggedPauseIntent) {', '            if (false) {\n                if (!playerBufferState.loggedPauseIntent) {']]],
    ['surveillance-doublee', 'la surveillance du lecteur se dédouble (défaut corrigé en 38.0.1)', [['        clearTimeout(monitorPlayerBuffering.timer);\n        monitorPlayerBuffering.timer = setTimeout(monitorPlayerBuffering, nextDelay);', '        setTimeout(monitorPlayerBuffering, nextDelay);']]],
    ['onglet-cache-avoue', 'Twitch voit l\'onglet caché (et baisse en 360p)', [['    function keepPageVisibleForTwitch() {\n        try {', '    function keepPageVisibleForTwitch() {\n        return;\n        try {']]],
    ['demarrage-tardif-ignore', 'un script arrivé après le lecteur ne le répare plus', [['    function checkUnhookedPlayerWorker(player, isLive) {', '    function checkUnhookedPlayerWorker(player, isLive) {\n        return;']]],
    ['lecteur-mort-ignore', 'un lecteur mort après un rechargement n\'est plus remplacé', [['            doTwitchPlayerTask(\'error-recovery\');', '            void 0;']]],
    ['lecteur-mort-en-boucle', 'les remplacements du lecteur mort ne sont plus limités', [['            if (recoveries.length >= 2) {', '            if (recoveries.length >= 200) {']]],
    ['mort-en-pause-laisse', 'un lecteur mort qui paraît en pause n\'est plus remplacé', [['if (wasPaused && !(isReload && reloadKind === \'error-recovery\')) {', 'if (wasPaused) {']]],
    ['image-figee-ignoree', 'une image figée après une pub (le son continue) n\'est plus relancée', [['if (playerBufferState.wedgeEvidence >= 6 && !isOfflineNow()) {', 'if (playerBufferState.wedgeEvidence >= 6000 && !isOfflineNow()) {']]],
    ['image-figee-onglet-cache', 'l\'image figée est « réparée » aussi dans un onglet caché', [['const wedgeTabHidden = isPageHidden() && !document.pictureInPictureElement;', 'const wedgeTabHidden = false;']]],
    ['donnees-jamais-vues', 'le lecteur bloqué n\'est plus secouru (hasHadData jamais vrai)', [['                        playerBufferState.hasHadData = true;', '                        playerBufferState.hasHadData = false;']]],
    ['derive-sur-vod', 'la correction de retard s\'applique aussi aux VOD', [['if (stillCurrent() && playerVideo && !playerVideo.paused && !isKnownNotLive && playerVideo.buffered.length > 0', 'if (stillCurrent() && playerVideo && playerVideo.buffered.length > 0']]],
    ['console-lancement-repete', 'la ligne du lancement sans pub revient à chaque liste', [['if (!streamInfo.CheckedOpening && parsed.segments) {', 'if (parsed.segments) {']]],
    ['console-type-invente', 'une pub sans type arrivée en plein direct est appelée pré-roll', [["opening || /\"preroll\"/i.test(textStr) ? 'pré-roll' : ''", "'pré-roll'"]], ['tests/stability.test.cjs']],
    ['console-type-ouverture', 'une pub sans type au lancement n\'est plus appelée pré-roll', [['now, openingTail, lane.coldStart);', 'now, openingTail);']], ['tests/stability.test.cjs']],
    ['console-type-simule', 'une pub simulée passe pour une vraie pub', [["SimulatedAdsDepth ? 'simulée' : streamInfo.IsMidroll", 'streamInfo.IsMidroll']], ['tests/stability.test.cjs']],
    ['console-lancement-suspect', 'un segment inconnu au lancement donne quand même « aucune pub »', [['if (!parsed.hasAdSegment && !parsed.ended && parsed.firstLive) vaftLog(', 'if (parsed.firstLive || parsed.hasAdSegment) vaftLog(']]],
    ['console-24h-promis', 'les 24 heures sont annoncées sans être enregistrées', [["(saved ? ' pour 24 h' : ', choix non enregistré')", "' pour 24 h'"]], ['tests/outside.test.cjs']],
    ['hors-page-reserve', 'la courte réserve n’est plus revérifiée quand la vidéo passe hors de la page', [['const source = thin || recheck ? openingMediaSource(video) : null;', 'const source = video.currentSrc;']]],
    ['hors-page-decodeur', 'un décodeur figé n’est plus repris quand la vidéo passe hors de la page', [['        const src = openingMediaSource(video);\n        if (!src) return;', '        const src = video.currentSrc;\n        if (!src) return;']]],
    ['hors-page-rapport', 'le rapport dit « sans source » pour la vidéo du lecteur', [['v.srcObject instanceof MediaSourceHandle', 'false']], ['tests/alarm.test.cjs']],
    ['console-attente-tue', 'la fin de pub cache que l\'image a attendu', [[' s)\' + (waited ?', ' s)\' + (false ?']]],
    ['bandeau-vide', 'le bandeau « Pub bloquée » n\'a plus de texte', [["adBlockDiv.P.textContent = show ? 'Pub bloquée' : '';", "adBlockDiv.P.textContent = '';"]]],
    // 38.2.0, phase 2: one per behaviour, each anchored on the line that brings it.
    ['secours-sans-delai', 'une requête de secours qui ne répond pas bloque le lecteur (plus de délai de 8 s)', [['const timer = setTimeout(() => controller.abort(), ms);', 'const timer = 0;']]],
    ['controle-sans-reponse-redemarre', 'une playlist gardée qui ne répond pas en 8 s fait oublier le stream, même en pleine pub', [['if (keptMasterCheck && keptMasterCheck.status !== 200 && !keptMasterCheck.timedOut) {', 'if (keptMasterCheck && keptMasterCheck.status !== 200) {']]],
    ['heure-selon-adresse', 'l\'heure du serveur n\'est lue que dans le format qu\'annonce l\'adresse', [['const matches = encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/) || encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);', 'const matches = V2API ? encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/) : encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);']]],
    ['timestamp-cite', 'l\'alarme cite la ligne normale « timestamp » comme annonce inconnue', [['.filter((c) => c !== \'timestamp\' && ', '.filter((c) => ']]],
    ['gql-toute-origine', 'les identifiants d\'une requête GraphQL d\'un autre service servent aux jetons de secours', [['if (href && isTwitchGqlUrl(href))', 'if (href)']]],
    ['erreur-moteur-recharge', 'une erreur du moteur vidéo de Twitch recharge tout de suite une vidéo qui continue de lire', [['const video = watch ? getOwnPlayerVideo() : null;', 'const video = null;']]],
    ['pause-touches-oubliee', 'une pause faite avec les touches multimédias, onglet caché, est annulée au retour', [['if (playerBufferState.userPausedByInput) {// MATTEO12SA 38.2.0', 'if (false) {// MATTEO12SA 38.2.0']]],
    ['touches-pas-saisie', 'les commandes multimédias ne comptent pas comme une action de la personne sur le lecteur', [['                        playerBufferState.lastUserInputAt = Date.now();\n                        playerBufferState.lastUserInputKind = \'media\';// MATTEO12SA 39.7.0\n                        return handler.apply(this, arguments);', '                        return handler.apply(this, arguments);']]],
    ['hors-connexion-abandon', 'hors connexion, le rechargement de la page qui active le blocage est abandonné pour de bon', [['            if (skipRepairOffline()) return;// MATTEO12SA 38.2.0: no attempt spent offline, the page reload included\n', '']]],
    ['hors-connexion-ignore', 'le lecteur est rechargé même hors connexion', [['        if (navigator.onLine !== false) return false;', '        return false;']]],
    // 38.3.0, fin de pub sans rechargement.
    ["retour-direct-jamais", "la fin d'une pub recharge toujours le lecteur (comme la 38.2.0)", [["postMessage({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace", "postMessage({ key: 'ReloadPlayer', kind: 'early', keepPlace"]]],
    // retour-direct-apres-avc (retirer « && !wasOnCodecSwap ») retiré en 38.4.0 : il ne change rien. Un passage en AVC
    // vient d'un relevé HEVC de la pub, qui retire tous ses segments : totalAllStrippedPolls === 0 garde déjà le
    // rechargement. La garde reste dans le script, par prudence. En 38.3.0, il avait été compté « vu » par trois tests
    // d'avance sans rapport avec le HEVC (des échecs de minutage).
    ['retard-ignore', 'un lecteur à plus de 7 s du direct n\'est plus rechargé à la fin de la pub', [['} else if (latencySec > 7) {', '} else if (latencySec > 7000) {']]],
    ['retard-absurde-cru', 'un retard négatif ou énorme donné par le lecteur est cru', [['if (Number.isFinite(live) && live >= 0 && live < 3600) {', 'if (!Number.isNaN(live)) {']]],
    ['retour-refuse-leger', 'un retour au direct refusé fait un rechargement léger au lieu du rechargement complet de la 38.2.0', [['        if (reloadKind === \'post-ad\') reloadKind = \'early\';\n', '']]],
    ['avance-sans-reserve', 'l\'avance dans la vidéo téléchargée va jusqu\'au bout (rien de gardé : le lecteur se vide)', [['const keep = player.isLiveLowLatency?.() === false ? 3.6 : 1.1;', 'const keep = 0;']]],
    ['avance-latence-normale', 'hors faible latence, l\'avance garde aussi peu qu\'en faible latence', [['=== false ? 3.6 : 1.1;', '=== false ? 1.1 : 1.1;']]],
    ['avance-minuscule', 'l\'avance est faite pour un gain de quelques centièmes de seconde (un à-coup pour rien)', [['if (step >= 0.3 && step < latencySec', 'if (step > 0 && step < latencySec']]],
    ['avance-inutile', 'l\'avance est faite même quand le lecteur sera rechargé quand même', [['step < latencySec && latencySec - step <= 7', 'step < latencySec']]],
    ['pip-a-coup-inutile', 'en image dans l\'image, une pause et lecture à chaque fin de pub, même quand le lecteur n\'a besoin de rien', [['        const isRecoveryReload = reloadKind === ', '        if (isReload && document.pictureInPictureElement) { player.pause(); player.play()?.catch?.(() => {}); return; }\n        const isRecoveryReload = reloadKind === ']]],
    // 38.4.0, fin de pub sur la marque du direct.
    ['saut-trou-jamais', 'un lecteur figé dans le trou laissé par la pub n\'avance jamais dans la vidéo déjà chargée', [['                    video.currentTime = start + 0.05;\n', '']]],
    ['saut-trou-en-pause', 'le saut du trou relance un lecteur mis en pause par la personne', [['if (!video || player.isPaused?.() || video.paused || video.ended || !(video.readyState < 3)) return false;', 'if (!video || video.ended || !(video.readyState < 3)) return false;']]],
    ["saut-trou-sans-suite", "un lecteur encore figé après le saut du trou n'est plus rechargé", [["playerBufferState.inAdBreak) return;\n                doTwitchPlayerTask('post-ad', {afterHoleJump:true, keepPlace});\n", "playerBufferState.inAdBreak) return;\n"]]],
    ['saut-trou-en-boucle', 'le contrôle refait 3 s après le saut saute encore au lieu de recharger', [['if (reloadKind === \'post-ad\' && !afterHoleJump && jumpPastHole(player)) {', 'if (reloadKind === \'post-ad\' && jumpPastHole(player)) {']]],
    ['avance-apres-image-vide', 'après une pub à image vide, la page avance quand même dans la vidéo (le lecteur de Twitch repart du début de l\'après-pub, 9 s de retard)', [['if (reloadKind === \'post-ad\' && latencyKnown && keepPlace) {', 'if (false) {']]],
    ["avance-message-perdu", "la page ne lit pas la consigne de ne pas avancer", [["keepPlace:e.data.keepPlace === true, opening", "keepPlace:false, opening"]]],
    ["qualite-annoncee-fausse", "la console annonce 360p quand le flux de secours donne une autre qualité", [["(height ? ' en ' + height + 'p' : '')", "' en 360p'"]]],
    // 38.5.0, "zero 360p" (zero-360p.cjs).
    ['embed-avec-appareil', 'le secours embed est demandé avec un identifiant d\'appareil, donc souvent avec une pub', [["if (ownViewer && body.variables?.playerType === 'embed') delete headers['X-Device-Id'];", '']], ['tests/stability.test.cjs']],
    ['differe-faux-retour', 'un dernier morceau du direct pendant la pub est pris pour le retour au direct', [['(!inBreak || out.used.newBackup || lane.returnNumber !== null)', 'true']], ['tests/stability.test.cjs']],
    ['differe-retour-arriere', 'la fin de la pub déplace quelqu\'un qui est revenu en arrière dans le direct', [["if (getPlayerAndState()?.state?.props?.content?.type === 'vod') return false;", '']], ['tests/stability.test.cjs']],
    ['differe-fenetre-a-part', 'le différé d’un mid-roll est refusé à la fenêtre à part', [['(?:(?:www|player)\\.)?twitch', '(?:www\\.)?twitch']], ['tests/stability.test.cjs']],
    ['secours-propre-trop-tot', 'la vidéo vide passe devant un secours sans pub qui rattrape le direct', [['(fed ? 12000 : 6000)', '6000']], ['tests/stability.test.cjs']],
    ['son-non-demande', 'un rechargement met le son dans un lecteur muet depuis son ouverture', [['playerVideo.muted && hadSound &&', 'playerVideo.muted &&']], ['tests/stability.test.cjs']],
    ['compte-coupe', 'le réglage sans compte redemande quand même un secours avec la connexion', [['if (!AccountBackup) return new Response', 'if (false) return new Response']], ['tests/stability.test.cjs']],
    ['secours-avec-identite', 'les jetons de secours sont demandés avec l\'identité de la page (comme la 38.4.0)', [['if (withLogin || !BackupAsOwnViewer || Date.now() - (AnonymousRefusedAt[playerType] || 0)', 'if (true || Date.now() - (AnonymousRefusedAt[playerType] || 0)']]],
    ['secours-compte-envoye', 'le compte de la page part avec les jetons demandés comme un spectateur à part', [["'X-Device-Id': BackupDeviceID,", "'X-Device-Id': BackupDeviceID,\n            'Authorization': AuthorizationHeader,"]]],
    ['secours-meme-seance', 'les flux de secours gardent la séance de lecture de la page', [["        if (BackupAsOwnViewer) {\n            urlInfo.searchParams.set('play_session_id',", "        if (false) {\n            urlInfo.searchParams.set('play_session_id',"]]],
    ['refus-sans-repli', 'un jeton refusé au spectateur à part n\'est pas redemandé avec l\'identité de la page', [['            return gqlRequest(body, false);\n        });', '            return new Response(text, { status: response.status || 500 });\n        });']]],
    ['refus-jeton-interdit-accepte', 'un jeton qui ne peut pas regarder (direct pour abonnés) est gardé', [['if (spat && !forbidden) {', 'if (spat) {']]],
    ['journal-adresse', 'le journal détaillé écrit une adresse signée entière', [["String(url).split('?')[0].slice(-18)", "String(url).split('?')[0]"]], ['tests/stability.test.cjs']],
    ['refus-tous-types', 'un refus pour un type fait passer tous les types à l\'identité de la page', [['            AnonymousRefusedAt[playerType] = Date.now();', "            for (const type of [...BackupPlayerTypes, 'autoplay']) AnonymousRefusedAt[type] = Date.now();"]]],
    ['mobile-feed-en-web', 'mobile_feed est demandé comme le site web, pas comme l\'application Android', [["playerType == 'autoplay' || playerType == 'mobile_feed' ? 'android' : 'web'", "playerType == 'autoplay' ? 'android' : 'web'"]]],
    ['mobile-feed-retire', 'mobile_feed n\'est plus un flux de secours de la pub', [["            'mobile_feed',//Source, Android app\n", '']]],
    ['interrupteur-mobile-feed-perdu', 'la liste des flux de secours de la page n\'arrive pas au Worker (interrupteur sans effet)', [['                    BackupPlayerTypes = ${JSON.stringify(BackupPlayerTypes)};', '']]],
    ['interrupteur-anonyme-perdu', 'l\'interrupteur du spectateur à part n\'arrive pas au Worker', [['                    BackupAsOwnViewer = ${BackupAsOwnViewer};', '']]],
    ["secours-froids", "les flux de secours ne sont plus ouverts avant la pub", [["        if (Date.now() - streamInfo.firstMediaAt >= 1800) keepBackupsReady(streamInfo, realFetch);\n", ""]]],
    ["secours-chaud-lu", "un flux ouvert d'avance est lu avant la pub (comme le premier essai de la 38.5.0)", [["const master = await openBackupSession(streamInfo, playerType, realFetch);", "const master = await openBackupSession(streamInfo, playerType, realFetch); if (master) await fetchPlaylistWithin(realFetch, tablePickVariant(master, Object.values(streamInfo.Urls)[0])?.url || master);"]]],
    ["secours-garde-apres-pause", "la fin de la pub garde les flux de secours qu'elle a lus", [["        for (const playerType of streamInfo.TableSpent || []) streamInfo.BackupEncodingsM3U8Cache[playerType] = null;\n", ""]]],
    ['secours-chaud-jamais-rouvert', 'un flux ouvert d\'avance n\'est jamais rouvert (8 min)', [['if (streamInfo.BackupEncodingsM3U8Cache[playerType] && age < WarmBackupMaxAgeMs) continue;', 'if (streamInfo.BackupEncodingsM3U8Cache[playerType]) continue;']]],
    ['secours-chaud-turbo', 'les flux sont ouverts d\'avance même quand Twitch dit que ce spectateur n\'a pas de pub', [['streamInfo.ViewerAdFree = tokenInfo.hide_ads === true || tokenInfo.show_ads === false;', 'streamInfo.ViewerAdFree = false;']]],
    ["360p-devant", "le 360p passe devant les flux en qualité source", [["if (includeLow) types.push('autoplay');", "if (includeLow) types.unshift('autoplay');"]]],
    // 39.0.0, the live-number table (live-table.cjs tried first).
    ['table-sans-rythme', 'la table donne au lecteur des numéros que la page n\'a pas encore listés (le flux de secours mène le rythme)', [['const cap = lane.mainEdge;', 'const cap = null;']], ['tests/live-table.cjs']],
    ['table-sans-coupure', 'pas de coupure (EXT-X-DISCONTINUITY) entre les segments de deux flux', [['if (cut || (newMap && lastMap !== undefined)', 'if ((newMap && lastMap !== undefined)']], ['tests/live-table.cjs']],
    ['table-sans-saut', 'après une pub à vidéo vide, les numéros vides restent dans la playlist : le lecteur garde l\'image figée au lieu d\'aller droit au direct', [["if (lane.pick.get(first - 1) === 'blank') lane.skipTo = first;", 'void first;']], ['tests/live-table.cjs']],
    ["table-sans-controle-fin", "une pub finit sans le contrôle de la page (post-ad)", [["postMessage({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace", "void ({ key: 'ReloadPlayer', kind: 'post-ad', keepPlace"]], ["tests/live-table.cjs"]],
    ['table-autre-qualite-ignoree', 'un coup d\'œil à une autre qualité sans pub termine la pub', [['const otherInBreak = Object.values(streamInfo.TableLanes)', 'const otherInBreak = false && Object.values(streamInfo.TableLanes)']], ['tests/live-table.cjs']],
    ["table-annonces-pub-prises", "pendant une pub, les annonces d'avance de la page entrent dans la table (elles peuvent nommer la pub sous des numéros du direct)", [["(item.hint && tableInBreak(parsed) && !item.confirmed)", "(item.hint && false)"]], ["tests/live-table.cjs"]],
    ["table-annonces-refusees-apres-pub", "après la pub, tant que Twitch la liste encore, les annonces d'avance du direct sont refusées (le lecteur n'en a plus pendant 25 s)", [["(item.hint && tableInBreak(parsed) && !item.confirmed)", "(item.hint && parsed.hasAds)"]], ["tests/live-table.cjs"]],
    ['table-annonce-secours-hors-pub', 'hors pub, l\'annonce d\'avance d\'un flux de secours est donnée au lecteur', [['if (!hint.main && !lane.breakActive) break;', 'void 0;']], ['tests/live-table.cjs']],
    ['table-hevc-vide-avc', 'chaîne HEVC ou AV1 dont tous les flux de secours ont la pub : la vidéo vide (AVC) est donnée au décodeur HEVC au lieu de passer le lecteur en AVC', [["if (allowBlank && tableMoveToAvc(streamInfo, lane, 'blank video')) allowBlank = false;", '']], ['tests/live-table.cjs']],
    // 39.1.0: quick regressions of the live table.
    ['secours-fige-garde', 'une playlist qui ne progresse plus reste active', [['const stale = behind &&', 'const stale = false &&']], ['tests/stability.test.cjs']],
    ['ouverture-pub-seule', 'une liste de pub libère le lecteur avant le deuxième secours', [['if (usable && !simulatedAd && (lane.servedTo === null || last > lane.servedTo)) lane.finishOpening?.();', 'lane.finishOpening?.();']]],
    ['ouverture-attente-double', 'deux lectures simultanées arment deux délais', [['if (!lane.openingWait) {', 'if (true) {']]],
    ['secours-en-double', 'deux ouvertures pour un seul secours', [['if (opening.has(playerType)) return opening.get(playerType);', '']], ['tests/stability.test.cjs']],
    ['priorite-fps', 'une variante trop petite est choisie pour sa fréquence', [['delta < best.delta || (delta === best.delta && score < best.score)', 'score < best.score || (score === best.score && delta < best.delta)']], ['tests/stability.test.cjs']],
    ["retour-sans-numeros-perdu", "un segment du direct sans numéro reçoit la vidéo vide", [["            if (item.live) continue;// MATTEO12SA 40.0.0: an unnumbered live segment is no ad\n", ""]]],
    ['fin-sans-marqueur', 'les dernières pubs sans annonce terminent la coupure', [['(!sameReturn && (tableInBreak(parsed) || heldTail))', '(!sameReturn && tableInBreak(parsed))']], ['tests/live-table.cjs']],
    ['retour-retarde', 'la qualité abandonnée retarde la même reprise de six secondes', [['!(confirmedReturn && other.returnNumber === lane.returnNumber)', 'true']]],
    ['sonde-trop-tot', 'un seul segment de direct suffit à la sonde de reprise', [["parsed.liveAfterAds >= 2 ? 'live' : null", "parsed.liveAfterAds >= 1 ? 'live' : null"]]],
    ['sonde-sans-limite', 'la relance sur silence ignore le délai entre deux tentatives', [['now - (state.lastSilentRecovery || 0) < 120000', 'false']]],
    ['reprise-double', 'la fin de pub recharge le lecteur une deuxième fois après une relance sur silence', [['if (state.reloadId !== previousId) state.silentRestart', 'if (false) state.silentRestart']]],
    ['reprise-autre-lecteur', 'une relance empêche la reprise sur un autre lecteur', [['restart.worker === worker && restart.id === state.reloadId', 'restart.id === state.reloadId']]],
    ['demarrage-tardif', 'le chargement précède la demande de débit en Auto', [['primeLiveQuality(0, this);', 'void 0;']], ['tests/page-player-recovery.cjs']],
    ['secours-abandonne', 'une qualité abandonnée continue de chercher des secours', [['nowIdle - lane.mainSeenAt >= 4000', 'false']]],
    ['secours-expire', 'un secours proche du retour est renouvelé trop tôt', [['>= BackupSessionMaxAdAgeMs && !nearReturn', '>= BackupSessionMaxAdAgeMs']]],
    ['preroll-attente', 'un secours lent bloque les autres au démarrage', [['return firstUsable(primary, search());', 'return primary;']]],
    ['preroll-vide', 'le lecteur reçoit des adresses de pub pendant une ouverture sans image', [['if (cold() || ((waitForCodec || held) && !lane.lastText))', 'if ((waitForCodec || held) && !lane.lastText)']]],
    ['preroll-troisieme', 'le deuxième secours en pub empêche de vérifier le troisième', [['cursor < regularCount', 'cursor < 2']], ['tests/stability.test.cjs']],
    ['preroll-remontee', 'le premier contrôle HD tarde après un démarrage en basse qualité', [['backup.openedLow && !streamInfo.EarlyQualityChecked ? 2000 : 0', '0']], ['tests/stability.test.cjs']],
    ['preroll-rotation', 'la vérification anticipée décale le retour HD du site', [['if (!early) lane.qualityTurn = turn + 1;', 'lane.qualityTurn = turn + 1;']], ['tests/stability.test.cjs']],
    ['preroll-rejet', 'une erreur réseau pendant l’ouverture fait réessayer la même session', [['catch { master = null; }', 'catch { return null; }']], ['tests/stability.test.cjs']],
    ['preroll-dates', 'la vidéo déjà datée attend une troisième réponse lente', [['if (!aligned(parsed)) return null;', 'if (parsed.sessionNumbers || !aligned(parsed)) return null;']], ['tests/stability.test.cjs']],
    ['preroll-prefixe', 'des segments précédant la pub empêchent la recherche de vidéo', [['if (!liveEdge(parsed)) {', 'if (!parsed.lastLive) {']], ['tests/stability.test.cjs']],
    ['preroll-perime', 'un secours relit une publicité déjà terminée', [['lane.openingReads = null;\n                delete streamInfo.BackupSessionAdSince', 'delete streamInfo.BackupSessionAdSince']], ['tests/stability.test.cjs']],
    ['preroll-avc-vide', 'le lecteur change de décodeur sans vidéo au départ', [['if (lane.coldStart && lane.servedTo === null && !liveAvc) return true;', '']], ['tests/stability.test.cjs']],
    ['preroll-avc-mixte', 'une session proposant deux codecs ne livre jamais son AVC', [['if (!streamInfo.BackupSessionAdSince[type] && tablePickVariant(master, want))', 'if (tablePickVariant(master, want))']], ['tests/stability.test.cjs']],
    ['preroll-avc-tardif', 'une ancienne qualité relance une vidéo déjà démarrée', [['return lane.coldStart && lane.servedTo === null && Object.values(streamInfo.TableLanes)', 'return false && Object.values(streamInfo.TableLanes)']], ['tests/stability.test.cjs']],
    ['preroll-avc-fin', 'un secours AVC est renouvelé juste avant le retour du direct', [['if (Number.isFinite(parsed.adEndsAt)) (lane.backupAdEndsAt', 'if (false) (lane.backupAdEndsAt']], ['tests/stability.test.cjs']],
    ['preroll-silence', 'le lecteur sans première image ne vérifie plus le retour du direct', [['(!state.hasHadData && !watch.opening)', '!state.hasHadData']], ['tests/stability.test.cjs']],
    ['preroll-petit', 'un démarrage en basse qualité attend une source lente', [["types[1] === 'site' && Number(want.Resolution?.split('x')[1]) > 0", "types[1] === 'site' && Number(want.Resolution?.split('x')[1]) > 360"]], ['tests/stability.test.cjs']],
    ['depart-page', 'la qualité 360p de la chaîne est ignorée', [["if (!page || !page.Url.startsWith('https://')) return null;", 'return null;']], ['tests/stability.test.cjs']],
    ['depart-auto', 'le secours autoplay attend la fin de la recherche HD', [["return firstUsable(smallRead, readLow('autoplay'));", "return smallRead;"]], ['tests/stability.test.cjs']],
    ['depart-profil', 'les deux profils mobiles demandent le lecteur web', [['mobileSite ? playerType.slice(5)', "mobileSite ? 'web'"]], ['tests/stability.test.cjs']],
    ['depart-relire', 'la chaîne en 360p ne revient jamais après une première pub', [['(!lane.backupRounds || retry)', '!lane.backupRounds']], ['tests/stability.test.cjs']],
    ['depart-page-lente', 'la page en 360p retarde le secours indépendant', [['within(smallRead, 200, null)', 'within(smallRead, 2000, null)']], ['tests/stability.test.cjs']],
    ['depart-blanc', 'des segments vides précèdent la première image du direct', [['if (firstPicture) return null;', '']], ['tests/stability.test.cjs']],
    ['depart-maitre', 'deux sessions lentes empêchent toute ouverture supplémentaire', [['playerType, realFetch), budget, null)', 'playerType, realFetch), 12000, null)']], ['tests/stability.test.cjs']],
    ['depart-720', 'le 720p déjà disponible attend des sessions lentes', [['if (!lowMobile && variant.resolution !== want.Resolution && cursor === 2 && pending > 1)', 'if (variant.resolution !== want.Resolution)']], ['tests/stability.test.cjs']],
    ['depart-mobile-bas', 'la première piste mobile lisible est écartée', [['const lowMobile = firstMobile &&', 'const lowMobile = false &&']]],
    ['depart-budget', 'la seconde lecture réseau reçoit encore le délai entier', [['ms = Math.min(ms, until - Date.now());', '']]],
    ['depart-pause', 'une pause manuelle est ignorée au démarrage', [['playerBufferState.lastUserInputAt >= click.at || playerBufferState.userPausedByInput', 'false', 1]]],
    ['vod-jeton-live', 'la demande de lecture VOD est modifiée comme un direct', [['if (op.variables.isVod === true || op.variables.isLive === false || op.variables.vodID) continue;', '']]],
    ['vod-ordre-live', 'un ordre du direct précédent déplace le lecteur VOD', [["if (content && content !== 'live' && reloadKind !== 'error-recovery') return;", '']]],
    ['vod-relire', 'aucune lecture de la suite après une fenêtre de pub', [['const start = nextVodWindow(raw);', 'const start = null;']]],
    ['vod-instant', 'la suite est demandée à zéro au lieu de la fin mesurée', [['let position = start.end;', 'let position = 0;']]],
    ['vod-position', 'la suite fait sauter une partie de la vidéo', [['if (offset !== start.offset) break;', '']]],
    ['vod-limite', 'la recherche continue au-delà du budget de trois fenêtres', [['step < 3 && current()', 'step < 4 && current()']]],
    ['vod-vide', 'une liste sans segments parvient au lecteur en dernier recours', [['return native ? textStr : served.text;', 'return served.text;']]],
    ['vod-annulation', 'la requête de suite continue après annulation', [["signal?.addEventListener('abort', stop, {once:true});", '']]],
    ['vod-titre', 'un titre de chapitre est pris pour une publicité', [["ad: /^(?:Amazon|DCM)", "ad: title === 'VOD Chapter 1' || /^(?:Amazon|DCM)"]]],
    ['vod-contexte', 'le filtre est installé dans le gestionnaire au lieu de la page', [['window.XMLHttpRequest || globalThis.XMLHttpRequest', 'globalThis.XMLHttpRequest']]],
    ['depart-mobile', 'le retour du mobile attend la fin de toutes les recherches', [['if (mobile) revisit(master, variant)', 'if (false) revisit(master, variant)']], ['tests/stability.test.cjs']],
    ['gestionnaire-adresse', 'une page hostile fait demander n’importe quelle adresse au gestionnaire', [['            if (!isManagerAddress(url)) return reject();\n', '']], ['tests/stability.test.cjs']],
    ['mobile-origine', 'le gestionnaire accepte une liste vidéo non annoncée', [['!session.urls.has(variant)', 'false']], ['tests/stability.test.cjs']],
    ['archive-emission', 'un enregistrement différent remplace le direct', [['vod?.broadcast?.id !== live.id', 'false']], ['tests/stability.test.cjs']],
    ['archive-bloquee', 'le différé prêt attend la fin de la recherche', [['            lane.finishOpening?.();\n        };\n        load().catch(error', '            if (lane.mobileAd) lane.finishOpening?.();\n        };\n        load().catch(error']]],
    ['archive-double', 'les qualités redemandent le maître en parallèle', [['stream.OpeningArchiveMaster ??= (async', 'stream.OpeningArchiveMaster = (async']]],
    ['mobile-tardif', 'le premier mobile prêt après 1500 ms est ignoré', [['firstMobile && MobileManager ? 2900', 'firstMobile && MobileManager ? 1500']]],
    ['archive-fraicheur', 'une ancienne archive est proposée au démarrage', [['age >= -3000 && age < 25000', 'age >= -3000']], ['tests/stability.test.cjs']],
    ['archive-retour', 'la séquence de retour réutilise le dernier numéro du différé', [['lane.archiveLast + 1 - lo', 'lane.archiveLast - lo']], ['tests/stability.test.cjs']],
    ['archive-pause', 'un retour au direct avance malgré un geste manuel', [['playerBufferState.lastUserInputAt > start))) return;', 'false))) return;']], ['tests/stability.test.cjs']],
    ['archive-trou', 'le lecteur vide attend sans franchir la coupure de temps', [['edge > previous + 0.5 && jumpPastHole(owner, true)', 'false']], ['tests/stability.test.cjs']],
    ['archive-duree', 'une séquence de plus de onze secondes fait perdre le différé', [['seconds <= 30) || (match[3]', 'seconds <= 11) || (match[3]']], ['tests/stability.test.cjs']],
    ['archive-horloge', 'la première vidéo du direct garde la chronologie du différé', [['lane.archiveCut = lo;', 'lane.archiveCut = null;', 1]], ['tests/stability.test.cjs']],
    ['depart-mobile-perime', 'la réponse mobile provient de la session précédente', [['streamInfo.BackupEncodingsM3U8Cache.mobile_feed === master;', 'true;']], ['tests/stability.test.cjs']],
    ['depart-image', 'une vidéo figée est annoncée en mouvement', [['at - first.at >= 650 && f.mediaTime - first.time >= 0.3', 'true']], ['tests/stability.test.cjs']],
    ['volume-detruit', 'un changement de volume appelle un lecteur détruit', [['if (!player.core) return null;', '']], ['tests/stability.test.cjs']],
    ['intervalle-mobile', 'aucune lecture mobile entre les premières recherches', [['if (remaining >= 350 && untilMobile <= 0)', 'if (false)']], ['tests/stability.test.cjs']],
    ['intervalle-mobile-retard', 'une ancienne session mobile revient pendant le changement de chaîne', [['master === streamInfo.BackupEncodingsM3U8Cache.mobile_feed;', 'true;']], ['tests/stability.test.cjs']],
    ['intervalle-decale', 'la lecture intermédiaire décale la prochaine recherche complète', [['Math.ceil(waitMs / 500) * 500', 'waitMs']], ['tests/stability.test.cjs']],
    ['depart-option', 'la préférence de désactivation du 360p est ignorée', [['PreferLowQualityBackup && lane.coldStart && streamInfo.ResolutionList.length', 'lane.coldStart && streamInfo.ResolutionList.length']], ['tests/stability.test.cjs']],
    ['depart-hd', 'un secours HD encore jamais lu est ignoré après un départ en 360p', [['(!low.fastOpening && !streamInfo.BackupSessionAdSince[playerType])', '!streamInfo.BackupSessionAdSince[playerType]']], ['tests/stability.test.cjs']],
    ['depart-bandeau', 'le bandeau recouvre le lecteur au démarrage', [['playerBufferState.isLive && !data.waitingForLive', 'playerBufferState.isLive']], ['tests/stability.test.cjs']],
    // 39.1.1: stale work and ad state on the backup itself.
    ['secours-jeton-tardif', 'un jeton arrivé après la coupure lance encore une demande de qualités', [['if (!current()) return null;// session discarded before master', '']], ['tests/stability.test.cjs']],
    ['secours-sans-avc', 'la recherche se termine même sans passage en AVC possible', [['const canSwitch = (coldCodec || lane.codecMissing > 0) && streamInfo.ModifiedM3U8 &&', 'const canSwitch = (coldCodec || lane.codecMissing > 0) &&']], ['tests/stability.test.cjs']],
    ['secours-marqueur-seul', 'la présence du marqueur décide à elle seule si le secours a une pub', [['const ad = simulatedAd || (parsed && tableBackupHasAd(parsed));', 'const ad = simulatedAd || parsed?.hasAds;']], ['tests/stability.test.cjs']],
    // 39.2.0: return to full quality while the working low backup keeps advancing.
    ['qualite-sans-delai', 'les lectures de contrôle se succèdent sans délai', [['streamInfo.NextQualityCheck = early ? low.checkAfter : now + 4000;', 'streamInfo.NextQualityCheck = now;']], ['tests/stability.test.cjs']],
    ['qualite-trop-loin', 'une qualité avec un trou remplace le secours', [['if (item.n !== through + 1) return;', '']], ['tests/stability.test.cjs']],
    ['qualite-plafond', 'une qualité supérieure au choix du lecteur masque le secours intermédiaire', [['h > upgradeFrom && h <= height', 'h > upgradeFrom']], ['tests/stability.test.cjs']],
    ['liste-recopiee', 'la liste est encodée et décodée une seconde fois', [['return { status: response.status, body };', 'return { status: response.status, body: await new Response(body).text() };']], ['tests/stability.test.cjs']],
    ['journal-inutile', 'le journal détaillé reste actif', [['if (vaftLog.debug && (lane.breakActive || t - lane.breakEndedAt < 40000)) {', 'if (true) {']], ['tests/stability.test.cjs']],
    ['alarme-cache', 'un segment déjà neutralisé déclenche une alerte', [["!item.url.startsWith('https://') || !AdSegmentCache.has(item.url)", 'true']], ['tests/stability.test.cjs']],
    ['cue-ignore', 'un segment sous CUE-OUT passe pour le direct', [['const isLive = !cue && title !== null', 'const isLive = title !== null']], ['tests/stability.test.cjs']],
    ['qualite-reponse-tardive', 'un ancien contrôle remplace une nouvelle session', [['streamInfo.BackupEncodingsM3U8Cache[playerType] !== master ||', '']], ['tests/stability.test.cjs']],
    // 39.7.0: Claude's review of 39.6.0.
    ['reprise-sans-plancher', 'après une pub d\'ouverture, la table relist les segments vides déjà donnés', [['const rawOffset = lane.offset ?? lane.mainK;', 'const rawOffset = lane.offset;']], ['tests/stability.test.cjs']],
    ['coupure-bord-oubliee', 'le premier segment après un trou sauté reste dans le domaine du secours', [['if ((before !== undefined && before !== lane.tags.get(lo)) || first?.cut || newMap) lane.cuts.add(lo);', 'void before;']], ['tests/stability.test.cjs']],
    ['coupure-meme-flux', 'le même flux après un trou garde son domaine malgré une coupure ou une nouvelle MAP', [['|| first?.cut || newMap) lane.cuts.add(lo);', ') lane.cuts.add(lo);']], ['tests/stability.test.cjs']],
    ['domaine-liste-courte', 'une liste brute plus courte fait reculer le domaine retenu', [['if (lane.rawServedTo === null || end >= lane.rawServedTo) {', 'if (true) {']], ['tests/stability.test.cjs']],
    ['secours-jete-une-erreur', 'une seule lecture ratée jette une session de secours propre', [['const keep = transient && !stale && !!session && failures.get(backup.playerType) !== session;', 'const keep = false;']], ['tests/stability.test.cjs']],
    ['annonce-remplacee', 'un numéro annoncé d\'avance est donné avec l\'adresse d\'un autre secours', [['if (announced && announced.tag !== segment.tag && !segment.cut && announced.map === segment.map && announced.url !== segment.url) segment =', 'if (false) segment =']], ['tests/stability.test.cjs']],
    ['pannes-jamais-remises', 'une réponse valide entre deux pannes ne remet pas le compte à zéro', [['if (usable || (valid && ad)) lane.readFailures?.delete(backup.playerType);', 'void valid;']], ['tests/stability.test.cjs']],
    ['molette-coupe', 'après un coup de molette, la recoupure de Twitch passe pour la sourdine de la personne', [['&& target.volume === previousVolume && target.volume > 0) return;', '&& false) return;']], ['tests/engine.test.cjs']],
    ['qualite-forcee-gardee', 'la qualité fixée par le script pour le rechargement reste enregistrée', [['if (value === null) localStorage.removeItem(key);', 'if (value === null) void key;']], ['tests/page-player.cjs']],
    ['rechargement-aveugle', 'un lecteur qui joue est rechargé quand son retard devient illisible', [['if (noBlindReload) {', 'if (false) {']], ['tests/page-player.cjs']],
    ['son-geste-ignore', 'la sourdine de la personne juste après la remise du son par le script est ignorée', [['target?.muted === playerBufferState.lastOwnMuted', 'true']], ['tests/engine.test.cjs']],
    ['son-clic-bloque', 'un clic ou la molette pendant le rechargement laisse le son coupé', [['const sameReload = () => reloadId === playerBufferState.reloadId && path === location.pathname &&', 'const sameReload = () => reloadId === playerBufferState.reloadId && samePage() &&']], ['tests/page-player.cjs']],
    ['reglages-oublies', 'un réglage remis à zéro par Twitch pendant le rechargement n\'est pas rétabli', [['} else if (!viewerActed && value !== null) {', '} else if (false) {']], ['tests/page-player.cjs']],
    ['fin-de-pub-abandonnee', 'un lecteur reparti seul pendant l\'attente n\'a plus de contrôle du retard', [["if (Number.isFinite(latency) && latency >= 0 && latency < 3600) doTwitchPlayerTask('post-ad', {afterHoleJump:gap.moved, keepPlace, noBlindReload:true});", 'void latency;']], ['tests/page-player-recovery.cjs']],
    // 40.0.0: one engine. Each protection of the 40, anchored on the line that brings it.
    ["numeros-de-session-absents", "une playlist sans numéros de Twitch n'est plus numérotée par sa position", [["!numbered ? parsed.mediaSequence + parsed.segments : null", "null"]]],
    ["numeros-sans-suite", "la perte des numéros de Twitch change les numéros du lecteur", [["lane.numberShift = parsed.mediaSequence + parsed.lastLive.index - parsed.lastLive.n - lane.mainK;", "lane.numberShift = 0;"]]],
    ["secours-jamais-recale", "un flux de secours numéroté autrement n'est pas recalé sur l'heure", [["if (!parsed.sessionNumbers && !lane.sessionNumbers && !lane.numberShift) return true;", "return true;"]]],
    ["secours-recale-au-hasard", "un flux de secours sans heure commune est pris avec ses propres numéros", [["        if (shift === null) return false;", "        if (shift === null) return true;"]]],
    ["numero-twitch-invente", "le lecteur reçoit un numéro de Twitch que la page n'a pas", [["if (!lane.sessionNumbers && Number.isSafeInteger(twitchLo)", "if (Number.isSafeInteger(twitchLo)"]]],
    ["retour-page-sans-numero", "la page sans numéro reste bloquée après une ouverture sur un secours numéroté", [["lane.numberShift = -lane.offset;", "lane.numberShift = 0;"]]],
    ["numero-interne-publie", "le lecteur reçoit le numéro interne au retour des numéros Twitch", [["const twitchLo = lo - lane.numberShift;", "const twitchLo = lo;"]]],
    ["ouverture-date-ignoree", "le secours sans numéro ne peut plus se caler sur la pub initiale", [["lane.openingAds = parsed;", "lane.openingAds = null;"]]],
    ["fin-perimee", "une fin de pub périmée impose une requête par seconde", [["if (wait > -1000 && wait < next)", "if (wait < next)"]]],
    ["fin-de-pub-du-secours-ignoree", "un flux de secours sorti de sa pub (forme de fin de pub de Twitch) attend encore deux segments", [["        if (parsed.returningLive) return false;\n", ""]]],
    ["qualite-ancienne-fenetre", "une qualité reprise après un moment repart de son ancienne fenêtre", [["if (lane.servedFrom !== null && lane.servedAt && now - lane.servedAt > 6000) {", "if (false) {"]]],
    ["vide-sous-le-secours", "les numéros sous le premier segment du secours attendent au lieu de la vidéo vide", [["const belowBackup = lane.breakActive && lane.backup && lane.backupFirst !== null && n < lane.backupFirst;", "const belowBackup = false;"]], ["tests/held-break.cjs"]],
    ["secours-relu-tard", "les flux de secours avec pub sont relus toutes les 4 s, même quand leur pub finit avant", [["if (wait > -1000 && wait < next) next = wait;", "next = 4000;"]], ["tests/held-break.cjs"]],
    ["vide-attendu-apres-tour", "après un tour sans flux de secours, la vidéo vide attend encore", [["!!lane.roundFoundNothing || ", ""]], ["tests/live-faults.cjs"]],
    ["roue-sans-secours", "sans aucun flux de secours, le lecteur bloqué n'est plus rechargé", [["streamInfo.AllBackupsAdLaden = adSeen;", "streamInfo.AllBackupsAdLaden = true;"]], ["tests/page-player-end.cjs"]],
    ["annonce-direct-refusee", "pendant la pub, l'annonce du premier segment du direct est refusée", [["confirmed: returning === 3 && live !== null", "confirmed: false"]], ["tests/live-table.cjs"]],
    ["annonce-direct-videe", "l'annonce d'un segment du direct après la pub reçoit la vidéo vide", [["                if (item.n === null && !item.afterLiveMark) AdSegmentCache.set(item.url, now);\n", "                if (item.n === null) AdSegmentCache.set(item.url, now);\n"]], ["tests/held-break.cjs"]],
    ["saut-recharge-trop-tot", "après un saut pendant la pub, le contrôle de fin recharge sans attendre 3 s", [["const wait = movedInBreak ? 3000 - (Date.now() - (gap.movedAt || 0)) : 0;", "const wait = 0;"]], ["tests/page-player-recovery.cjs"]],
    ["donnees-vues-a-chaque-tour", "le lecteur qui a joué hors d'une pub n'est plus noté comme ayant eu des données", [["                if (video && video.readyState >= 3) playerBufferState.hasHadData = true;\n", ""]], ["tests/page-player-recovery.cjs"]],
    ["annonce-apres-nouvelle-pub", "une annonce d'avance après la balise d'une nouvelle pub garde le numéro du direct", [["                returning = 0;// MATTEO12SA 40.0.0: a new ad\n                newAd = true;\n", ""]]],
    ["annonce-sous-cue", "une annonce d'avance sous CUE-OUT reste celle du direct", [["                cue = true;\n                returning = 0;\n", "                cue = true;\n"], ["if (cue || newAd || (parsed.hasAds", "if (newAd || (parsed.hasAds"]]],
    ["annonce-apres-coupure", "une deuxième coupure après la fin de pub garde l'annonce du direct", [["returning = returning === 1 ? 2 : 0;", "if (returning === 1) returning = 2;"]]],
    ["annonce-adresse-pub", "une annonce d'avance à une adresse de pub reste celle du direct", [["if (cue || newAd || (parsed.hasAds && AdSegmentURLPatterns.some(pattern => url.includes(pattern)))) live = null, returning = 0;", "if (cue || newAd) live = null, returning = 0;"]]],
    // VOD module.
    ['vod-rien-bloque', 'plus aucune pub VOD n\'est bloquée', [['if (params.get(\'rt\') !== \'vast3\' || !', 'if (true || params.get(\'rt\') !== \'vast3\' || !']]],
    ['vod-midroll-oublie', 'les mid-rolls VOD passent', [['![\'preroll\', \'midroll\'].includes(params.get(\'bp\'))', '![\'preroll\'].includes(params.get(\'bp\'))']]],
    ['vod-trop-large', 'le filtre VOD touche aussi le direct', [['[\'ARCHIVE\', \'HIGHLIGHT\', \'UPLOAD\', \'PREMIERE_UPLOAD\', \'PAST_PREMIERE\'].includes(details?.v)', 'true']]],
    ['vod-videos-importees', 'la pub des vidéos importées passe', [['\'UPLOAD\', \'PREMIERE_UPLOAD\', \'PAST_PREMIERE\'].includes(details?.v)', '\'PREMIERE_UPLOAD\', \'PAST_PREMIERE\'].includes(details?.v)']]],
    // 40.0.0: a VOD served like a live stream to a logged-in viewer (stripVodAds, untrackedPlaylist).
    ['vod-incrustee-passe', 'la pub incrustée d\'une VOD servie comme un direct n\'est plus retirée (et le lecteur est rechargé)', [['if (VodPlaylists.has(path) || path.includes(\'/v1/vod/\')) {', 'if (false) {']], ['tests/engine.test.cjs']],
    ['vod-en-cours-attente', 'l\'enregistrement d\'un direct en cours attend encore 10 s après un déplacement', [['if (event.data?.funcName !== \'seekTo\') return;', 'return;']], ['tests/stability.test.cjs']],
    ['vod-en-cours-pendant', 'la liste est redemandée pendant un téléchargement, le lecteur s\'y perd', [['!watch.seeking || watch.downloads.size || !held', '!watch.seeking || !held']], ['tests/stability.test.cjs']],
    ['vod-en-cours-plus-long', 'la mise à jour est cherchée avec le plus long morceau, plus avec la moyenne', [['lengths.reduce((sum, ms) => sum + ms, 0) / lengths.length', 'Math.max(...lengths)']], ['tests/stability.test.cjs']],
    ['vod-en-cours-abandon', 'une mise à jour abandonnée par le lecteur part quand même', [['if (watch.held?.id === id) watch.held = null;', '']], ['tests/stability.test.cjs']],
    ['vod-en-cours-boucle', 'la liste est redemandée sans arrêt après un seul déplacement', [['                    watch.seeking = false;\n', '']], ['tests/stability.test.cjs']],
    ['vod-en-cours-double', 'la mise à jour avancée part une deuxième fois à son heure', [['                    clear.call(self, held.id);\n', '']], ['tests/stability.test.cjs']],
    ['vod-terminee-touchee', 'les minuteurs d\'une rediffusion terminée sont touchés', [[' && !textStr.includes(\'#EXT-X-ENDLIST\');\n            if (running)', ';\n            if (running)']], ['tests/stability.test.cjs']],
    ['vod-en-cours-fin', 'l\'enregistrement d\'un direct en cours s\'ouvre à la fin et peut y revenir tout seul', [['if (!textStr.includes(\'#EXT-X-START\')) textStr = ', 'if (false) textStr = ']], ['tests/stability.test.cjs']],
    ['vod-en-cours-depart-ecrase', 'un point de départ déjà donné par Twitch est écrasé', [['if (!textStr.includes(\'#EXT-X-START\')) textStr = ', 'textStr = ']], ['tests/stability.test.cjs']],
    ['vod-complete-coupee', 'une rediffusion complète perd tout ce qui précède la dernière pub', [['if (header.some(line => line.startsWith(\'#EXT-X-PLAYLIST-TYPE:\'))) {', 'if (false) {']], ['tests/engine.test.cjs']],
    ['vod-complete-attente', 'les pubs retirées comptent dans la mise à jour attendue d\'une rediffusion en cours', [['watchRecordingRefresh(served?.text.includes(\'#EXTINF:\') ? served.text : textStr, now)', 'watchRecordingRefresh(textStr, now)']], ['tests/engine.test.cjs']],
    ['vod-complete-entete', 'l\'en-tête d\'une rediffusion complète part avec la pub du début', [['EXTM3U|ID3-EQUIV-TDTG|', 'EXTM3U|']], ['tests/engine.test.cjs']],
    ['depart-calme-jamais', 'la page n\'est plus laissée au repos pendant le départ', [['token.then(videoFirst, () => {});', '']], ['tests/opening.test.cjs']],
    ['depart-calme-sans-fin', 'les réponses de Twitch ne reviennent jamais si l\'image ne part pas', [['answers.timer = setTimeout(() => giveAnswers(true), 900);', '']], ['tests/opening.test.cjs']],
    ['depart-calme-image', 'les réponses attendent toujours 900 ms, même quand l\'image bouge', [["document.addEventListener('playing', moving, true);", '']], ['tests/opening.test.cjs']],
    ['depart-calme-partie', 'la page ouverte juste après attend aussi', [['answers.hold && onHeldPage() ?', 'answers.hold ?']], ['tests/opening.test.cjs']],
    ['depart-calme-hors-ligne', 'sans image, les réponses arrivent quand même une par une', [['setTimeout(() => giveAnswers(true), 900)', 'setTimeout(() => giveAnswers(), 900)']], ['tests/opening.test.cjs']],
    ['depart-calme-titre', 'le titre du direct attend l\'image comme tout le reste', [[" && !init.body.includes('\"StreamMetadata\"')", '']], ['tests/opening.test.cjs']],
    ['depart-calme-apercu', 'un petit aperçu qui bouge passe pour le direct', [['e.target?.clientWidth < 240 && playerBufferState', 'false && playerBufferState']], ['tests/opening.test.cjs']],
    ['depart-calme-survol', 'une page est retenue sans clic sur cette chaîne', [["Date.now() - click.at > 4000 ||\n                location.pathname.toLowerCase() !== click.path ||", 'Date.now() - click.at > 4000 ||']], ['tests/opening.test.cjs']],
    ['depart-calme-deux-fois', 'un rechargement du lecteur retient encore la page', [['|| click.videoFirst || Date.now()', '|| Date.now()']], ['tests/opening.test.cjs']],
    ['depart-entier-jamais', 'un direct ouvert au début d\'un morceau garde sa première image fixe', [['if (dry && bytes < enough) {', 'if (false) {']], ['tests/opening.test.cjs']],
    ['depart-entier-toujours', 'le départ recule même quand Twitch a déjà assez de vidéo', [['if (dry && bytes < enough) {', 'if (true) {']], ['tests/opening.test.cjs']],
    ['depart-entier-repete', 'les listes suivantes sont changées aussi', [['if (stream) stream.FirstListServed = true;', '']], ['tests/opening.test.cjs']],
    ['depart-entier-pub', 'une première liste avec une pub est changée', [['served === raw && !hasAdTags(raw)', 'served === raw']], ['tests/opening.test.cjs']],
    ['depart-entier-moteur', 'une liste refaite par le moteur est changée', [['WholeStart && served === raw && ', 'WholeStart && ']], ['tests/opening.test.cjs']],
    ['depart-entier-long', 'le départ recule de 6 s sur une chaîne aux longs morceaux', [['end[2] <= 2.1', 'end[2] <= 9']], ['tests/opening.test.cjs']],
    ['depart-entier-coupure', 'une première liste coupée juste avant le dernier morceau est changée', [['/\\n#EXTINF:[^\\n]*\\nhttps:\\S+(\\n#EXT-X-PROGRAM', '/#EXTINF:[\\s\\S]*(\\n#EXT-X-PROGRAM']], ['tests/opening.test.cjs']],
    ['depart-entier-deux-fois', 'le morceau déjà commencé est demandé une seconde fois', [['if (begun?.url === url) {', 'if (false) {']], ['tests/opening.test.cjs']],
    ['depart-entier-arret', 'le morceau continue d\'arriver après l\'arrêt demandé par le lecteur', [['held.controller.abort(signal.reason)', 'undefined']], ['tests/opening.test.cjs']],
    ['depart-entier-oublie', 'un morceau que personne ne demande continue d\'arriver', [['if (begun !== held) return;', 'return;']], ['tests/opening.test.cjs']],
    ['depart-entier-attente', 'une réponse qui n\'arrive jamais bloque le départ', [['realFetch(end[4], { signal: controller.signal }), 300)', 'realFetch(end[4], { signal: controller.signal }), 1e6)']], ['tests/opening.test.cjs']],
    ['depart-entier-reglage', 'le réglage qui coupe le morceau entier ne sert plus', [['if (first && WholeStart && ', 'if (first && ']], ['tests/opening.test.cjs']],
    ['depart-entier-lent', 'sur une connexion lente, le morceau qui arrive est jeté', [['if (dry && bytes < enough) {', 'if (!done && bytes < enough) {']], ['tests/opening.test.cjs']],
    ['depart-entier-qualite', 'qualité enregistrée : la liste choisie garde sa première image fixe', [['again = stream && opening?.stream === stream && opening.url !== url;', 'again = false;']], ['tests/opening.test.cjs']],
    ['depart-entier-petite', 'qualité enregistrée : le départ attend une liste que Twitch va jeter', [['(!again && quality && quality / 8 !== rate)', 'false']], ['tests/opening.test.cjs']],
    ['depart-entier-choisie', 'qualité enregistrée : la bonne liste, demandée en premier, n\'est pas étudiée', [['quality && quality / 8 !== rate', 'quality']], ['tests/opening.test.cjs']],
    ['depart-entier-autre-chaine', 'la liste d\'une autre chaîne fait étudier celle que Twitch va jeter', [['again = stream && opening?.stream === stream && ', 'again = stream && !!opening && ']], ['tests/opening.test.cjs']],
    ['depart-entier-inconnue', 'une liste que le moteur ne suit pas fait échouer la demande du lecteur', [['again = stream && opening?.stream', 'again = opening?.stream']], ['tests/opening.test.cjs']],
    ['depart-entier-pendant', 'changer de qualité pendant la lecture fait reculer la vidéo', [['if (opening?.list.includes(url)) opening = null;', '']], ['tests/opening.test.cjs']],
    ['depart-entier-entetes', 'le lecteur de Twitch ne reçoit jamais le morceau préparé', [['![...new Headers(options?.headers).keys()].length', '!options?.headers']], ['tests/opening.test.cjs']],
    ['depart-entier-partie', 'une demande d\'une partie du morceau reçoit le morceau entier', [['![...new Headers(options?.headers).keys()].length', 'true']], ['tests/opening.test.cjs']],
    ['depart-entier-seuil', 'un dixième de seconde manque et le départ recommence avec un autre morceau', [['enough = 0.85 * rate;', 'enough = 1.05 * rate;']], ['tests/opening.test.cjs']],
    ['depart-entier-annonce', 'le moteur ne sait pas qu\'une qualité est enregistrée', [['value: hasSavedQuality() });', 'value: false });']], ['tests/whole-script.test.cjs']],
    ['depart-entier-ordre', 'le moteur ne suit pas la qualité que Twitch demande', [['hookWorkerFetch.quality = e.data.args?.[0]?.bitrate;', '']], ['tests/whole-script.test.cjs']],
    ['depart-saut-double', 'deux sauts pour un seul départ', [['skipToLiveStart.stop?.();', '']], ['tests/opening.test.cjs']],
    ['depart-entier-latence', 'faible latence coupée : le départ est changé, puis la vidéo s\'arrête', [[" && localStorage.getItem('lowLatencyModeEnabled') !== 'false'};", '};']], ['tests/whole-script.test.cjs']],
    ['depart-saut-latence', 'faible latence coupée : le saut vide la réserve', [['if (player.isLiveLowLatency?.() === false) return;', '']], ['tests/opening.test.cjs']],
    ['depart-saut-jamais', 'le départ reste une seconde plus loin du direct', [['if (!video.seeking && ranges.end(0) - next >= 1) video.currentTime = next;', 'if (false) {}']], ['tests/opening.test.cjs']],
    ['depart-saut-vide', 'le saut du départ vide la réserve du lecteur', [['ranges.end(0) - next >= 1', 'ranges.end(0) >= next']], ['tests/opening.test.cjs']],
    ['depart-saut-milieu', 'le saut du départ tombe au milieu d\'un morceau et arrête l\'image', [['video.currentTime = next;', 'video.currentTime = ranges.end(0) - 1.1;']], ['tests/opening.test.cjs']],
    ['depart-saut-premier', 'le saut du départ tombe sur la fin du morceau d\'avant', [['+ length + 0.08;', '+ length - 0.08;']], ['tests/opening.test.cjs']],
    ['depart-saut-tot', 'le saut du départ gêne le lecteur qui démarre', [['            setTimeout(skip, 150);', '            skip();']], ['tests/opening.test.cjs']],
    ['depart-saut-duree', 'la page ne sait pas où commence le morceau suivant', [['length: +end[2] }', 'length: 0 }']], ['tests/opening.test.cjs']],
    ['depart-saut-transmis', 'la page ne reçoit pas la durée du premier morceau', [['skipToLiveStart(this, e.data.length);', 'skipToLiveStart(this);']], ['tests/whole-script.test.cjs']],
    ['depart-saut-pause', 'le saut du départ se fait pendant une pause', [['!video.isConnected || video.paused || video.ended || ranges', '!video.isConnected || video.ended || ranges']], ['tests/opening.test.cjs']],
    ['depart-saut-autre', 'le saut du départ touche un autre lecteur', [['if (player?.core?.worker !== worker || player.getHTMLVideoElement?.() !== video) return;\n            stop();', 'stop();']], ['tests/opening.test.cjs']],
    ['depart-calme-avertissement', 'l\'avertissement de Twitch sur le contenu attend l\'image', [['/"contentClassificationLabels":\\[[^\\]]/.test(text) ? answer : held(answer)', 'held(answer)']], ['tests/opening.test.cjs']],
    ['depart-calme-sans-avertissement', 'une page sans avertissement n\'attend plus l\'image', [['/"contentClassificationLabels":\\[[^\\]]/.test(text) ? answer : held(answer)', 'answer']], ['tests/opening.test.cjs']],
    ['depart-calme-reglage', 'le réglage qui coupe le départ au calme ne sert plus', [['if (!VideoFirst || !click', 'if (!click']], ['tests/opening.test.cjs']],
    ['lecteur-nouveau', 'Twitch peut allumer un lecteur qui montre les pubs', [['if (UsualPlayer) keepUsualPlayer();', '']], ['tests/whole-script.test.cjs']],
    ['lecteur-adresse', 'Twitch peut allumer une adresse vidéo que le moteur ne connaît pas', [["['hlsjs_playback_adapter', 'web-ivs-playback']", "['hlsjs_playback_adapter']"]], ['tests/whole-script.test.cjs']],
    ['lecteur-deja-la', 'les interrupteurs déjà donnés à la page sont oubliés', [['let config = turnOff(window.__eppoConfig);', 'let config = window.__eppoConfig;']], ['tests/whole-script.test.cjs']],
    ['lecteur-bavard', 'la console annonce un nouveau lecteur alors que Twitch le laisse éteint', [['(?!control"|false")', '']], ['tests/whole-script.test.cjs']],
    ['lecteur-reglage', 'le réglage qui laisse Twitch choisir ne sert plus', [['UsualPlayer = false;', '']], ['tests/whole-script.test.cjs']],
    ['vod-incrustee-maitre-oublie', 'les variantes d\'un maître de VOD ne sont plus retenues', [['if (line.startsWith(\'https://\')) VodPlaylists.add(', 'if (false) VodPlaylists.add(']], ['tests/engine.test.cjs']],
    ['vod-incrustee-coupure', 'la coupure du premier segment gardé n\'est plus comptée dans DISCONTINUITY-SEQUENCE', [['                    cuts++;\n                    kept = kept.filter(tag => tag !== \'#EXT-X-DISCONTINUITY\');', '                    kept = kept.filter(tag => tag !== \'#EXT-X-DISCONTINUITY\');']], ['tests/engine.test.cjs']],
    ['vod-incrustee-numero', 'les segments gardés d\'une VOD perdent leur vrai numéro', [['\'#EXT-X-MEDIA-SEQUENCE:\' + (mediaSequence + from)', '\'#EXT-X-MEDIA-SEQUENCE:\' + mediaSequence']], ['tests/engine.test.cjs']],
    // Client-side ads.
    ['pub-pause-passe', 'la pub à la pause n\'est plus refusée', [['if (!href.includes(\'PAUSE_ADS\')) return false;', 'return false;']]],
    ['gestionnaire-accepte', 'le gestionnaire de pubs de Twitch n\'est plus refusé', [['try { manager.decline(DeclineReason, { sendEvent: false }); } catch {}', 'try { void DeclineReason; } catch {}']]],
    // Missed-ad alarm.
    ['alarme-etiquette-muette', 'l\'étiquette de pub de Twitch ne donne plus l\'alarme', [['now - watch.since >= 2000 && now - watch.lastAt >= 60000', 'now - watch.since >= 2e9 && now - watch.lastAt >= 60000']]],
    ['alarme-apres-pub', 'fausse alarme juste après une pub bloquée', [['const afterBreak = now - lastBlockingAt < 15000;', 'const afterBreak = false;']]],
    ['alarme-retrecie-muette', 'l\'image rétrécie ne donne plus l\'alarme', [['return ratio < 0.9 && sameShape ?', 'return ratio < 0 && sameShape ?']]]
];

const args = process.argv.slice(2);
const only = args.filter(a => !a.startsWith('--'));
const nodeOnly = args.includes('--node-only');
const allFiles = args.includes('--all-files');
const quick = !only.length && !allFiles && !args.includes('--full');
const groups = {
    stability: [
        'differe-retour','differe-lecteur-plein','differe-retard-garde','differe-place','differe-numeros','differe-qualites','differe-retour-double','differe-attente','differe-trou','differe-sans-recul','differe-blanc','differe-simule','differe-devant','differe-perime','differe-coupure','differe-tardif','differe-lecteur-vide','differe-lecteur-a-sec','differe-onglet-cache','differe-reponse-perdue','differe-question-perdue','differe-refus-insiste','differe-regard','differe-volume','differe-retour-a-sec','differe-mini-lecteur','differe-controle-oublie','embed-avec-appareil','differe-faux-retour','differe-retour-arriere','compte-coupe','journal-adresse','gestionnaire-adresse',
        'compte-au-lancement','compte-sans-connexion','compte-devine','compte-devant','compte-attente-longue','compte-attente-avc','compte-redemande','compte-anonyme','compte-web','compte-derriere-lent','compte-course-avc','compte-course-basse','compte-course-oubli',
        '360p-devant','annonce-direct-refusee','avance-minuscule','avance-sans-reserve',
        'console-lancement-repete','console-lancement-suspect','console-attente-tue',
        'console-type-invente','console-type-ouverture','console-type-simule','hors-page-reserve','hors-page-decodeur',
        'bandeau-vide','fin-de-pub-jamais','mobile-feed-retire','pip-a-coup-inutile',
        'pub-annoncee-gardee','retour-direct-jamais','saut-trou-jamais','secours-froids',
        'secours-sans-delai','segments-pub-passent','sessions-jetees','table-annonces-pub-prises',
        'table-annonces-refusees-apres-pub','table-autre-qualite-ignoree','table-sans-controle-fin','table-sans-coupure',
        'table-sans-rythme','video-vide-cassee',
        'clic-retour','clic-meme-chaine','clic-lecture-native','clic-ancien-lecteur','clic-preroll-source','clic-double-lecture',
        'clic-reserve-courte','clic-secours-retarde','clic-reprise-source','clic-alerte-images',
        'clic-reserve-rapide','clic-reserve-borne','clic-image-recente','retour-proche','horloge-fixe','horloge-coupure',
        'secours-lecteur-termine','secours-ancien-worker','secours-pause-manuelle',
        'page-apres-mobile','page-sans-pub-mobile','page-fin-prematuree','page-autre-coupure',
        'page-derniere-seconde','archive-avc-absente','archive-avc-ancienne','archive-avc-autre',
        'page-avc-hd-absente','page-avc-hd-perimee','archive-refusee',
        'auto-fige','qualite-provisoire','variante-double','groupe-partage',
        'depart-segment-incomplet','depart-segment-coupe',
        'mobile-avc-tardif','avc-deja-verifie','avc-entame','page-retour-tardif','page-retour-ancien',
        'mobile-360-apres-pub','retour-natif-interrompu',
        'clic-pub-en-cache','clic-budget-mobile','clic-mobile-attribution',
        'clic-qualites-tardives', 'clic-reponse-native', 'clic-ancienne-session',
        'clic-lecture-tardive', 'clic-liste-perimee', 'clic-session-utilisee', 'clic-sans-pub', 'clic-rappels', 'clic-sans-images',
        'clic-pertes', 'clic-gel', 'clic-affiche', 'clic-affiche-retour', 'clic-affiche-protection',
        'clic-affiche-source', 'clic-reprise-manuel', 'clic-reprise-lecteur',
        'avc-compteur', 'avc-reprise', 'avc-meme-video', 'avc-gel-tardif', 'avc-age', 'avc-720', 'avc-inutile', 'avc-doublon',
        'ouverture-pub-seule', 'ouverture-attente-double', 'titre-perime', 'table-fin-prematuree', 'table-sans-saut', 'table-purge-incomplete', 'secours-fige-garde', 'secours-en-double', 'priorite-fps', 'type-de-jeton-libre', 'gql-toute-origine',
        'secours-jeton-tardif', 'secours-sans-avc', 'secours-marqueur-seul', 'qualite-sans-delai', 'qualite-trop-loin',
        'qualite-reponse-tardive', 'journal-inutile', 'alarme-cache', 'cue-ignore', 'qualite-plafond', 'liste-recopiee',
        'secours-chaud-lu', 'secours-chaud-jamais-rouvert', 'reprise-sans-plancher', 'coupure-bord-oubliee', 'coupure-meme-flux', 'domaine-liste-courte', 'secours-jete-une-erreur', 'pannes-jamais-remises',
        'annonce-remplacee', 'numeros-de-session-absents', 'numeros-sans-suite', 'secours-jamais-recale', 'secours-recale-au-hasard',
        'numero-twitch-invente', 'fin-de-pub-du-secours-ignoree', 'qualite-ancienne-fenetre', 'retour-sans-numeros-perdu',
        'annonce-apres-nouvelle-pub', 'annonce-sous-cue', 'annonce-apres-coupure', 'annonce-adresse-pub',
        'numero-interne-publie', 'ouverture-date-ignoree', 'fin-perimee', 'secours-relu-tard', 'retour-page-sans-numero',
        'retour-retarde', 'sonde-trop-tot', 'sonde-sans-limite', 'reprise-double', 'reprise-autre-lecteur',
        'secours-abandonne', 'secours-expire', 'preroll-attente', 'preroll-vide', 'preroll-troisieme', 'preroll-remontee',
        'preroll-rotation', 'preroll-rejet', 'preroll-dates', 'preroll-prefixe', 'preroll-perime',
        'direct-deja-la', 'direct-relance', 'direct-passe', 'direct-double', 'direct-expire',
        'preroll-avc-vide', 'preroll-avc-mixte', 'preroll-avc-tardif', 'preroll-avc-fin', 'preroll-silence', 'preroll-petit',
        'depart-page', 'depart-auto', 'depart-option', 'depart-hd', 'depart-bandeau',
        'depart-profil', 'depart-relire', 'depart-page-lente', 'depart-blanc', 'depart-maitre', 'depart-720',
        'depart-mobile', 'depart-mobile-perime', 'depart-image', 'volume-detruit',
        'depart-mobile-bas','depart-budget','depart-pause','vod-jeton-live','vod-ordre-live','vod-relire',
        'vod-instant','vod-position','vod-limite','vod-vide','vod-annulation',
        'mobile-origine', 'archive-emission', 'archive-fraicheur', 'archive-retour', 'archive-pause', 'archive-trou', 'archive-duree', 'archive-horloge',
        'archive-bloquee','archive-double','mobile-tardif',
        'intervalle-mobile', 'intervalle-mobile-retard', 'intervalle-decale'],
    engine: [
        'demarrage-tardif-ignore','detection-off','flux-en-pause-oublie','flux-non-suivi-en-boucle',
        'flux-non-suivi-ignore','hors-connexion-abandon','incrustation-passe','indice-alarme-muet',
        'lecteur-mort-en-boucle','lecteur-mort-ignore','molette-coupe','onglet-cache-avoue',
        'son-geste-ignore','timestamp-cite','secours-jamais-pris','incrustation-prise-pour-coupure',
        'vod-incrustee-passe', 'vod-incrustee-maitre-oublie', 'vod-incrustee-coupure', 'vod-incrustee-numero','vod-titre',
        'hors-page-erreur','hors-page-reseau','hors-page-meme-lecteur','hors-page-f5'],
    opening: ['ouverture-type','ouverture-appareil','ouverture-par-adresse','ouverture-refus-transmis',
        'ouverture-jeton-interdit','ouverture-refus-oublie','ouverture-attente','ouverture-annulee',
        'ouverture-panne-retenue','ouverture-statut-seul','ouverture-lecteur-attend',
        'ouverture-vod','ouverture-lecteur-integre','ouverture-lot-incomplet','ouverture-corps-lu'],
    outside: ['hors-page-jamais','hors-page-config','hors-page-integre','hors-page-impossible','hors-page-refus-twitch','hors-page-en-boucle','hors-page-boucle-page','console-24h-promis'],
    vod: ['vod-rien-bloque', 'vod-midroll-oublie', 'vod-videos-importees','vod-trop-large','vod-contexte'],
    'client-ads': ['pub-pause-passe', 'gestionnaire-accepte'],
    alarm: ['alarme-etiquette-muette', 'alarme-apres-pub', 'alarme-retrecie-muette','alarme-retard','alarme-visite','hors-page-rapport']
};
const targets = Object.entries(groups).flatMap(([name, ids]) => ids.map(id => [id, 'tests/' + name + '.test.cjs']));
const target = new Map(targets);
const ids = new Set(MUTANTS.map(([id]) => id));
const invalid = args.filter(a => !['--node-only', '--all-files', '--full'].includes(a) && !ids.has(a));
if (invalid.length || ids.size !== MUTANTS.length || target.size !== targets.length || [...target.keys()].some(id => !ids.has(id))) {
    console.error('Sélection invalide ou identifiants en double', invalid);
    process.exit(2);
}
const selected = MUTANTS.filter(([id]) => quick ? target.has(id) : !only.length || only.includes(id));
const files = quick ? [...new Set(target.values())] : nodeOnly ? NODE_FILES : [...NODE_FILES, ...BROWSER_FILES];
// Only the Node sample is safe to run in parallel. Each job owns a separate script
// and process. Browser timings remain sequential in the full audit.
const jobs = Number(process.env.VAFT_MUTATION_JOBS ?? Math.min(4, Math.max(1, Math.floor(os.availableParallelism() / 2))));
if (!Number.isInteger(jobs) || jobs < 1 || jobs > 4) {
    console.error('VAFT_MUTATION_JOBS doit valoir 1, 2, 3 ou 4');
    process.exit(2);
}
const original = fs.readFileSync(process.env.VAFT_TEST_SCRIPT || scriptPath, 'utf8').replace(/\r\n/g, '\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaft-mutants-'));
async function runFile(testFile, script, repeat) {
    const args = ['--test', '--test-reporter=tap'];
    // execFile already isolates this single file. Avoid an extra Node process on
    // versions which support this flag. Keep the usual runner for browser suites.
    const node = NODE_FILES.includes(testFile);
    if (node && process.allowedNodeEnvironmentFlags.has('--test-isolation')) args.push('--test-isolation=none');
    // The first pass always runs the entire file. Reproduce the observed failures
    // in a fresh process, without running unrelated stability tests a second time.
    if (repeat && testFile === 'tests/stability.test.cjs' && repeat.length <= 20 &&
        repeat.every(name => name.length < 300 && !name.includes('\\'))) {
        const names = repeat.map(name => name.replace(/[.*+?^${}()[\]\\|]/g, '\\$&'));
        args.push('--test-name-pattern=^(?:' + names.join('|') + ')$');
    }
    const run = await new Promise(resolve => execFile(process.execPath, [...args, testFile], {
        cwd: __dirname, encoding: 'utf8', windowsHide: true, timeout: node ? 60000 : 600000,
        env: { ...process.env, VAFT_TEST_SCRIPT: script, VAFT_TEST_MUTANT: '1' }
    }, (error, stdout) => resolve({ stdout, status: error ? error.code : 0, signal: error?.signal,
        error: error && (error.code !== 1 || error.killed) ? error : null })));
    const output = run.stdout || '';
    const names = [...output.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map(m => m[1].trim())
        .filter(n => !n.endsWith('.cjs') && !/\s# (TODO|SKIP)\b/.test(n));
    const passed = Number(output.match(/^# pass (\d+)/m)?.[1]);
    const failed = Number(output.match(/^# fail (\d+)/m)?.[1]);
    if (run.error || run.signal || !(passed + failed > 0) || failed !== names.length || !/^# cancelled 0\s*$/m.test(output) ||
        run.status !== (failed ? 1 : 0) || /failureType: '(?:testTimeoutFailure|cancelledByParent|testAborted)'/.test(output) ||
        /^(?:# )?Error: .*asynchronous activity|^# (?:Warning|Error): .*after the test/m.test(output)) {
        throw Error(path.basename(script) + ' — ' + testFile + ' interrompu ou bilan incomplet ' + (run.error?.message || run.signal || run.status));
    }
    return names;
}
async function main() {
    const results = [];
    try {
        await measure(results);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    const survivors = results.filter(r => !r.killers.length);
    console.log('\n' + (results.length - survivors.length) + ' bug(s) vu(s) sur ' + selected.length + (survivors.length ? ' ; jamais vus : ' + survivors.map(r => r.id).join(', ') : ''));
    if (survivors.length) process.exitCode = 1;
}

async function measure(results) {
    const intact = path.join(dir, 'intact.user.js');
    fs.writeFileSync(intact, original);
    // A named mutation may need just one browser file. Validate the intact
    // script before each file's first use, including any fallback suite.
    // Keep the full preflight for the quick sample and complete audit.
    const checked = new Set();
    async function checkIntact(testFile) {
        if (checked.has(testFile)) return;
        const failed = await runFile(testFile, intact);
        if (failed.length) throw Error('Échec sur le script intact dans ' + testFile + ' — ' + failed.join(', '));
        checked.add(testFile);
    }
    // Check that every transform still targets the current script. Parsing each variant in memory
    // also catches stale browser-only mutations on the short run without starting a browser.
    const { Script } = require('node:vm');
    const chosen = new Set(selected.map(([id]) => id));
    const ready = [];
    for (const [id, what, pairs, first = []] of quick ? MUTANTS : selected) {
        let mutated = original;
        for (const [from, to, occurrence] of pairs) {
            const parts = mutated.split(from);
            const at = occurrence || 1;
            if (occurrence ? parts.length <= at : parts.length !== 2) throw Error(id + ' — texte absent ou ambigu');
            mutated = parts.slice(0, at).join(from) + to + parts.slice(at).join(from);
        }
        if (mutated === original) throw Error(id + ' — copie identique');
        new Script(mutated, { filename:id + '.user.js' });
        if (!chosen.has(id)) continue;
        const file = path.join(dir, id + '.user.js');
        fs.writeFileSync(file, mutated);
        ready.push({ id, what, first, file });
    }
    // Fail on a stale target before spending minutes on any test process.
    if (!only.length || allFiles) for (const testFile of files) await checkIntact(testFile);
    async function measureOne({ id, what, first, file }) {
        const order = quick ? [target.get(id)] : [...new Set([target.get(id), ...first, ...files])].filter(f => files.includes(f));
        const killers = [];
        for (const testFile of order) {
            await checkIntact(testFile);
            const failed = await runFile(testFile, file);
            if (!failed.length) continue;
            const confirmed = quick ? await runFile(testFile, file, failed) : failed;
            const common = failed.filter(n => confirmed.includes(n));
            if (!common.length) throw Error(id + ' — échec non reproduit');
            killers.push(path.basename(testFile) + ' (' + common.slice(0, 3).join(' | ') + ')');
            if (!allFiles) break;
        }
        return { id, what, killers };
    }
    let cursor = 0, reported = 0, failure;
    async function worker() {
        while (!failure && cursor < ready.length) {
            const index = cursor++;
            try {
                results[index] = await measureOne(ready[index]);
            } catch (error) {
                failure ??= error;
                return;
            }
            // Emit complete entries in catalogue order even if job 3 finishes before job 1.
            while (results[reported]) {
                const { id, what, killers } = results[reported++];
                console.log((killers.length ? 'vu   ' : 'RATÉ ') + id + ' — ' + what + (killers.length ? '\n       par ' + killers.join('\n       et  ') : ''));
            }
        }
    }
    // Wait for in-flight processes to finish before deleting their input files.
    await Promise.all(Array.from({ length: quick ? jobs : 1 }, worker));
    if (failure) throw failure;
    if (quick) console.log(MUTANTS.length + ' transformations vérifiées (cibles et syntaxe), ' + target.size + ' détections attendues');
}

main().catch(error => {
    console.error('Mesure interrompue — ' + error.message);
    process.exitCode = 2;
});
