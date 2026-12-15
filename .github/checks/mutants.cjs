'use strict';
// No IDs selects the quick Node sample. --full includes all mutations and browser checks.
// --node-only restricts the available files. --all-files keeps looking after the first detection.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', '..', 'vaft.user.js');
const NODE_FILES = ['tests/release.test.cjs', 'tests/engine.test.cjs', 'tests/stability.test.cjs', 'tests/vod.test.cjs', 'tests/client-ads.test.cjs', 'tests/alarm.test.cjs'];
// Quickest first: each mutant stops at the first file that sees it. The page side is in four files since 9 Dec 2026
// (one file of about 11 min before): a mutant the first of them sees no longer waits for the other three.
const BROWSER_FILES = ['tests/live-engine.cjs', 'tests/live-faults.cjs', 'tests/native-xhr.cjs', 'tests/held-break.cjs', 'tests/zero-360p.cjs',
    'tests/page-player-mark.cjs', 'tests/page-player-end.cjs', 'tests/page-player-end-2.cjs', 'tests/page-player.cjs', 'tests/live-table.cjs'];

// [id, what the bug does, [[text in the script, replacement, which occurrence], ...], files tried first]. Without an
// occurrence number, the text must appear exactly once. Files tried first (optional): where the bug's code runs, when no
// other file runs it (live-table.cjs, the one file with the table on): the others come after, in their usual order.
const MUTANTS = [
    ['titre-perime', 'la durée et le titre du premier segment sont repris même si la balise change', [['if (line !== lastInfo) {','if (lastInfo === null) {']], ['tests/stability.test.cjs']],
    ['table-fin-prematuree', 'un seul segment de direct suffit à terminer une coupure', [['return parsed.hasAds && (!parsed.hasAdSegment || parsed.liveAfterAds < 2);', 'return parsed.hasAds && (!parsed.hasAdSegment || parsed.liveAfterAds < 1);']], ['tests/stability.test.cjs']],
    ['table-purge-incomplete', 'la table oublie de libérer les anciens numéros sur une petite avance', [['k = lane.low; k < floor; k++', 'k = lane.low; k < floor - 1; k++']], ['tests/stability.test.cjs']],
    // Live engine, in the player's worker.
    ['detection-off', 'aucune pub n\'est jamais détectée', [['return AdSignifiers.some((s) => s && textStr.includes(s));', 'return false;']]],
    ['secours-jamais-pris', 'un flux de secours propre n\'est jamais choisi', [['if (!backupHasAds && (SimulatedAdsDepth == 0 || playerTypeIndex >= SimulatedAdsDepth - 1)) {', 'if (false) {']]],
    ['segments-pub-passent', 'les segments de pub ne sont plus remplacés par la vidéo vide', [['                AdSegmentCache.set(segmentUrl, Date.now());\n                hasStrippedAdSegments = true;', '                hasStrippedAdSegments = true;']]],
    ['video-vide-cassee', 'la vidéo vide qui remplace une pub est vide pour de bon (0 octet)', [['                    return new Response(BLANK_MP4);', '                    return new Response(new Blob([]));']]],
    ['pub-annoncee-gardee', 'les segments de pub annoncés d\'avance (faible latence) restent dans la playlist', [['if (lines[i].startsWith(\'#EXT-X-TWITCH-PREFETCH:\') || lines[i].startsWith(\'#EXT-X-PRELOAD-HINT:\')) {', 'if (false) {']]],
    ['api-v2-ignoree', 'la playlist principale de la nouvelle API de Twitch (/api/v2/) est lue comme l\'ancienne', [['V2API = url.includes(\'/api/v2/\');', 'V2API = false;']]],
    ['secours-ancienne-api', 'les flux de secours sont demandés sur l\'ancienne API même quand Twitch sert la nouvelle', [['(V2API ? \'v2/\' : \'\') + \'channel/hls/\'', '\'channel/hls/\'']]],
    ['fin-de-pub-jamais', 'la fin de la pub n\'est jamais vue', [['                streamInfo.IsShowingAd = false;\n                streamInfo.IsStrippingAdSegments = false;', '                streamInfo.IsStrippingAdSegments = false;']]],
    ['rechargement-fin-oublie', 'pas de rechargement en fin de pub après un flux de secours', [['                    if (streamInfo.LastCommittedBackupPlayerType) {\n                        const isAutoplay', '                    if (false) {\n                        const isAutoplay']]],
    ['rechargement-fin-coupe', 'pas de rechargement en fin de pub après des segments vidés', [['const shouldReload = streamInfo.IsUsingModifiedM3U8 || (ReloadPlayerAfterAd && !cycleRescuedCleanly);', 'const shouldReload = false;']]],
    ['renumerotation-off', 'le flux de secours n\'est plus renuméroté', [['    function shiftMediaSequence(m3u8, offset) {\n        if (!offset) {', '    function shiftMediaSequence(m3u8, offset) {\n        if (true) {']]],
    ['renumerotation-par-dates', 'renumérotation par les dates seulement (méthode de la 38.1.0)', [['if (!isNaN(live.base) && !isNaN(backup.base)) {', 'if (false) {']]],
    ['live-sequence-decale', 'TWITCH-LIVE-SEQUENCE décalé lui aussi (défaut de la 38.1.0)', [['        if (drop > 0) {\n            m3u8 = m3u8.replace(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\\d+)/, (match, seq) => \'#EXT-X-TWITCH-LIVE-SEQUENCE:\' + (parseInt(seq) + drop));', '        if (true) {\n            m3u8 = m3u8.replace(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\\d+)/, (match, seq) => \'#EXT-X-TWITCH-LIVE-SEQUENCE:\' + (parseInt(seq) + offset + drop));']]],
    ['recherche-perimee', 'une recherche de secours finie après la pub relance la pub (défaut corrigé en 38.1.2)', [['            if (!streamInfo.IsShowingAd) {\n                return stripAdSegments(textStr, false, Object.assign({}, streamInfo));', '            if (false) {\n                return stripAdSegments(textStr, false, Object.assign({}, streamInfo));']]],
    ['sessions-jetees', 'une session de secours avec pub n\'est plus gardée (nouveau jeton à chaque relevé)', [['if (KeepBackupSessions && Date.now() - streamInfo.BackupSessionAdSince[playerType] < BackupSessionMaxAdAgeMs) {', 'if (false) {']]],
    ['page-pas-prevenue', 'la page n\'est pas prévenue que tous les secours ont des pubs', [['allBackupsAdLaden: streamInfo.AllBackupsAdLaden// MATTEO12SA', 'allBackupsAdLaden: false// MATTEO12SA']]],
    ['flux-non-suivi-ignore', 'une pub dans un flux non suivi ne fait plus recharger', [['        UntrackedAdReloadAskedAt = now;\n        return true;', '        UntrackedAdReloadAskedAt = now;\n        return false;']]],
    ['flux-non-suivi-en-boucle', 'les rechargements pour flux non suivi ne sont plus limités côté Worker', [['now - UntrackedAdReloadAskedAt < 30000) return false;', 'now - UntrackedAdReloadAskedAt < 0) return false;']]],
    ['incrustation-passe', 'la pub en incrustation (twitch-maf-ad) n\'est plus retirée', [['if (!RemoveClientAdSlotMarkers || !streamInfo || !textStr.includes(\'twitch-maf-ad\')) {', 'if (true) {']]],
    ['incrustation-prise-pour-coupure', 'le marqueur de pub en incrustation déclenche une coupure de pub', [['scope.AdSignifiers = [\'stitched-ad\', \'EXT-X-CUE-OUT\', \'twitch-stitched\'];', 'scope.AdSignifiers = [\'stitched-ad\', \'EXT-X-CUE-OUT\', \'twitch-stitched\', \'twitch-maf-ad\'];']]],
    ['indice-alarme-muet','le moteur ne signale plus les segments de pub inconnus', [['        postMessage({ key: \'MissedAdAlarm\', clue });', '        void clue;']]],
    ['vieux-segments-rejoues', 'des segments de secours trop vieux sont rejoués', [['recoveryAgeMs > RecoverySegmentsMaxAgeMs', 'recoveryAgeMs > Infinity']]],
    ['flux-en-pause-oublie', 'un direct en pause est oublié au bout de 30 min (ses pubs passent à la reprise)', [['((now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs && anotherStreamActive)', '((now - streamInfo.LastSeenAt) > StreamInfoMaxAgeMs)']]],
    ['erreur-pendante', 'une erreur de traitement laisse la demande de playlist sans réponse', [['read().then(processAfter).catch(reject);', 'read().then(r => { processAfter(r).catch(() => {}); }).catch(reject);', 1]]],
    ['type-de-jeton-libre', 'le jeton du lecteur n\'est plus demandé en type popout', [['if (ForceAccessTokenPlayerType && op.variables.playerType !== ForceAccessTokenPlayerType)', 'if (false)']]],
    ['reponse-204-plante', 'une réponse 204/304 relayée au lecteur plante', [['new Response(nullBodyStatus ? null : responseData.body, {', 'new Response(responseData.body, {']]],
    ['deux-moteurs', 'deux vaft tournent ensemble (garde de version d\'avant la 38.1.1)', [['if (typeof window.twitchAdSolutionsVersion !== \'undefined\') {// MATTEO12SA 38.1.1', 'if (typeof window.twitchAdSolutionsVersion !== \'undefined\' && window.twitchAdSolutionsVersion >= 10000) {// MATTEO12SA 38.1.1']]],
    // Not a mutant: tooSoonSinceLastReload only picks a journal line (the end-of-break reload bypasses the cooldown on
    // purpose), so breaking it changes nothing anyone could see. Kept out so that the score stays honest.
    // Live engine, on the page.
    ['auto-fige', 'la qualité « Auto » est figée après une pub (défaut A23)', [['if (!autoQuality && player?.core?.state?.quality?.group) {', 'if (player?.core?.state?.quality?.group) {']]],
    ['copie-reglages-perimee', 'un réglage effacé se lit encore avec son ancienne valeur', [['                    cachedValues.set(key, null);', '                    void key;']]],
    ['son-coupe-oublie', 'le son coupé par la personne revient après un rechargement', [['if (playerVideo && playerVideo.muted && !userIntendedMute && !playerBufferState.userMuteIntent) {', 'if (playerVideo && playerVideo.muted) {']]],
    ['pause-ignoree', 'une pause faite par la personne est relancée par le script', [['            if (playerBufferState.userPauseIntent) {\n                if (!playerBufferState.loggedPauseIntent) {', '            if (false) {\n                if (!playerBufferState.loggedPauseIntent) {']]],
    ['surveillance-doublee', 'la surveillance du lecteur se dédouble (défaut corrigé en 38.0.1)', [['        clearTimeout(monitorPlayerBuffering.timer);\n        monitorPlayerBuffering.timer = setTimeout(monitorPlayerBuffering, nextDelay);', '        setTimeout(monitorPlayerBuffering, nextDelay);']]],
    ['onglet-cache-avoue', 'Twitch voit l\'onglet caché (et baisse en 360p)', [['    function keepPageVisibleForTwitch() {\n        try {', '    function keepPageVisibleForTwitch() {\n        return;\n        try {']]],
    ['demarrage-tardif-ignore', 'un script arrivé après le lecteur ne le répare plus', [['    function checkUnhookedPlayerWorker(player, isLive) {', '    function checkUnhookedPlayerWorker(player, isLive) {\n        return;']]],
    ['lecteur-mort-ignore', 'un lecteur mort après un rechargement n\'est plus remplacé', [['            doTwitchPlayerTask(false, true, \'error-recovery\');', '            void 0;']]],
    ['lecteur-mort-en-boucle', 'les remplacements du lecteur mort ne sont plus limités', [['            if (recoveries.length >= 2) {', '            if (recoveries.length >= 200) {']]],
    ['mort-en-pause-laisse', 'un lecteur mort qui paraît en pause n\'est plus remplacé', [['if (wasPaused && !(isReload && reloadKind === \'error-recovery\')) {', 'if (wasPaused) {']]],
    ['image-figee-ignoree', 'une image figée après une pub (le son continue) n\'est plus relancée', [['if (playerBufferState.wedgeEvidence >= 6 && !isOfflineNow()) {', 'if (playerBufferState.wedgeEvidence >= 6000 && !isOfflineNow()) {']]],
    ['image-figee-onglet-cache', 'l\'image figée est « réparée » aussi dans un onglet caché', [['const wedgeTabHidden = isPageHidden() && !document.pictureInPictureElement;', 'const wedgeTabHidden = false;']]],
    ['donnees-jamais-vues', 'le lecteur bloqué n\'est plus secouru (hasHadData jamais vrai)', [['                        playerBufferState.hasHadData = true;', '                        playerBufferState.hasHadData = false;']]],
    ['derive-sur-vod', 'la correction de retard s\'applique aussi aux VOD', [['if (stillCurrent() && playerVideo && !playerVideo.paused && !isKnownNotLive && playerVideo.buffered.length > 0', 'if (stillCurrent() && playerVideo && playerVideo.buffered.length > 0']]],
    ['bandeau-vide', 'le bandeau « Pub bloquée » n\'a plus de texte', [['adBlockDiv.P.textContent = \'Pub bloquée\';', 'adBlockDiv.P.textContent = \'\';']]],
    // 38.2.0, phase 2: one per behaviour, each anchored on the line that brings it.
    ['fin-de-pub-passe', 'les derniers segments d\'une pub, restés sans marqueur, arrivent au lecteur', [['            for (const segmentUrl of heldAdUrls) AdSegmentCache.set(segmentUrl, heldAt);\n', '']]],
    ['fin-de-pub-comptee', 'un relevé qui liste encore des segments de pub compte comme propre (fin de pub trop tôt)', [['const heldAdSegments = heldAdUrls.length;', 'const heldAdSegments = 0;']]],
    ['fin-de-pub-annonces', 'les segments annoncés d\'avance d\'une fin de pub sans marqueur restent dans la playlist', [['                textStr = textStr.split(/\\r?\\n/).filter((line) => !line.startsWith(\'#EXT-X-TWITCH-PREFETCH:\') && !line.startsWith(\'#EXT-X-PRELOAD-HINT:\')).join(\'\\n\');\n', '']]],
    ['fin-de-pub-forcee', 'un relevé fait seulement de restes de pub termine la pub (flux de secours cru mort)', [['const hasLiveSegments = textStr.includes(\',live\') || heldAdSegments > 0;', 'const hasLiveSegments = textStr.includes(\',live\');']]],
    ['compteur-lu-apres', 'le compteur de gels est lu après sa remise à zéro (recalage de fin de pub sauté)', [['totalAllStrippedPolls <= 2 &&', '(streamInfo.TotalAllStrippedPolls || 0) <= 2 &&']]],
    ['secours-sans-delai', 'une requête de secours qui ne répond pas bloque le lecteur (plus de délai de 8 s)', [['const timer = setTimeout(() => controller.abort(), ms);', 'const timer = 0;']]],
    ['controle-sans-reponse-redemarre', 'une playlist gardée qui ne répond pas en 8 s fait oublier le stream, même en pleine pub', [['if (keptMasterCheck && keptMasterCheck.status !== 200 && !keptMasterCheck.timedOut) {', 'if (keptMasterCheck && keptMasterCheck.status !== 200) {']]],
    ['heure-selon-adresse', 'l\'heure du serveur n\'est lue que dans le format qu\'annonce l\'adresse', [['const matches = encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/) || encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);', 'const matches = V2API ? encodingsM3u8.match(/#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="([^"]+)"/) : encodingsM3u8.match(/SERVER-TIME="([0-9.]+)"/);']]],
    ['lignes-pub-gardees', 'les lignes de pub restent sur une playlist dont les segments sont vidés', [['if (RemoveBlankedAdMarkers && lines[i].startsWith(\'#EXT-X-DATERANGE:\')', 'if (false && lines[i].startsWith(\'#EXT-X-DATERANGE:\')']]],
    ['timestamp-cite', 'l\'alarme cite la ligne normale « timestamp » comme annonce inconnue', [['.filter((c) => c !== \'timestamp\' && ', '.filter((c) => ']]],
    ['gql-toute-origine', 'les identifiants d\'une requête GraphQL d\'un autre service servent aux jetons de secours', [['if (href && isTwitchGqlUrl(href))', 'if (href)']]],
    ['erreur-moteur-recharge', 'une erreur du moteur vidéo de Twitch recharge tout de suite une vidéo qui continue de lire', [['const video = watch ? getOwnPlayerVideo() : null;', 'const video = null;']]],
    ['pause-touches-oubliee', 'une pause faite avec les touches multimédias, onglet caché, est annulée au retour', [['if (playerBufferState.userPausedByInput) {// MATTEO12SA 38.2.0', 'if (false) {// MATTEO12SA 38.2.0']]],
    ['touches-pas-saisie', 'les commandes multimédias ne comptent pas comme une action de la personne sur le lecteur', [['                        playerBufferState.lastUserInputAt = Date.now();\n                        playerBufferState.lastUserInputKind = \'media\';// MATTEO12SA 39.7.0\n                        return handler.apply(this, arguments);', '                        return handler.apply(this, arguments);']]],
    ['hors-connexion-abandon', 'hors connexion, le rechargement de la page qui active le blocage est abandonné pour de bon', [['            if (skipRepairOffline()) return;// MATTEO12SA 38.2.0: no attempt spent offline, the page reload included\n', '']]],
    ['hors-connexion-ignore', 'le lecteur est rechargé même hors connexion', [['        if (navigator.onLine !== false) return false;', '        return false;']]],
    // 38.3.0, fin de pub sans rechargement.
    ['retour-direct-jamais', 'la fin d\'une pub portée par un secours propre recharge toujours (comme la 38.2.0)', [['postMessage({ key: \'ReloadPlayer\', kind: \'post-ad\' });', 'postMessage({ key: \'ReloadPlayer\', kind: \'early\' });']]],
    ['retour-direct-interrupteur', 'l\'interrupteur matteo12sa_nativeAdEnd ne coupe plus le retour au direct', [['const nativeReturn = NativeAdEnd && !isAutoplay', 'const nativeReturn = !isAutoplay']]],
    ['retour-direct-en-360p', 'une pub portée par le secours 360p (autoplay) finit sans rechargement : le lecteur reste en 360p', [['const nativeReturn = NativeAdEnd && !isAutoplay && ', 'const nativeReturn = NativeAdEnd && ']]],
    ['morceaux-vides-oublies', 'des morceaux vides donnés au lecteur n\'empêchent plus le retour au direct', [['                    BlankSegmentsServed++;// MATTEO12SA 38.3.0\n', '']]],
    ['morceaux-vides-cumules', 'les morceaux vides d\'une pub d\'avant empêchent le retour au direct pour toujours', [['                streamInfo.BlankSegmentsAtBreakStart = BlankSegmentsServed;// MATTEO12SA 38.3.0\n', '']]],
    // retour-direct-apres-avc (retirer « && !wasOnCodecSwap ») retiré en 38.4.0 : il ne change rien. Un passage en AVC
    // vient d'un relevé HEVC de la pub, qui retire tous ses segments : totalAllStrippedPolls === 0 garde déjà le
    // rechargement. La garde reste dans le script, par prudence. En 38.3.0, il avait été compté « vu » par trois tests
    // d'avance sans rapport avec le HEVC (des échecs de minutage).
    ['retard-ignore', 'un lecteur à plus de 7 s du direct n\'est plus rechargé à la fin de la pub', [['} else if (latencySec > 7) {', '} else if (latencySec > 7000) {']]],
    ['retard-absurde-cru', 'un retard négatif ou énorme donné par le lecteur est cru', [['if (Number.isFinite(live) && live >= 0 && live < 3600) {', 'if (!Number.isNaN(live)) {']]],
    ['retour-refuse-leger', 'un retour au direct refusé fait un rechargement léger au lieu du rechargement complet de la 38.2.0', [['        if (reloadKind === \'post-ad\') reloadKind = \'early\';\n', '']]],
    ['avance-sans-reserve', 'l\'avance dans la vidéo téléchargée va jusqu\'au bout (rien de gardé : le lecteur se vide)', [['const keep = player.isLiveLowLatency?.() === false ? 3.6 : 1.1;', 'const keep = 0;']]],
    ['avance-latence-normale', 'hors faible latence, l\'avance garde aussi peu qu\'en faible latence', [['=== false ? 3.6 : 1.1;', '=== false ? 1.1 : 1.1;']]],
    ['secours-entier-ignore', 'une pub que plusieurs flux ont portée finit sans rechargement (le lecteur garde des morceaux de deux flux)', [['blanksThisBreak === 0 && streamInfo.OneBackupCarriedBreak && ', 'blanksThisBreak === 0 && ']]],
    ['secours-manquant-oublie', 'des relevés sans flux de secours propre au début de la pub ne comptent pas', [['                streamInfo.OneBackupCarriedBreak = false;// MATTEO12SA 38.3.0: this poll gave the player the live playlist\n', '']]],
    ['secours-change-oublie', 'un changement de type de flux de secours pendant la pub ne compte pas', [['if (streamInfo.LastCommittedBackupPlayerType && streamInfo.LastCommittedBackupPlayerType !== backupPlayerType) streamInfo.OneBackupCarriedBreak = false;', '']]],
    ['secours-entier-cumule', 'une pub portée par plusieurs flux empêche le retour au direct pour toutes les pubs suivantes', [['                streamInfo.OneBackupCarriedBreak = true;// MATTEO12SA 38.3.0\n', '']]],
    ['avance-minuscule', 'l\'avance est faite pour un gain de quelques centièmes de seconde (un à-coup pour rien)', [['if (step >= 0.3 && step < latencySec', 'if (step > 0 && step < latencySec']]],
    ['avance-inutile', 'l\'avance est faite même quand le lecteur sera rechargé quand même', [['step < latencySec && latencySec - step <= 7', 'step < latencySec']]],
    ['pip-a-coup-inutile', 'en image dans l\'image, une pause et lecture à chaque fin de pub, même quand le lecteur n\'a besoin de rien', [['        const isRecoveryReload = reloadKind === ', '        if (isReload && document.pictureInPictureElement) { player.pause(); player.play()?.catch?.(() => {}); return; }\n        const isRecoveryReload = reloadKind === ']]],
    ['rechargement-anticipe-double', 'chaîne HEVC : un second rechargement, complet, suit aussitôt celui vers l\'AVC (défaut de la 38.2.0)', [['if (earlyReloadDue && !streamInfo.AllBackupsAdLaden && !justReloaded) {', 'if (earlyReloadDue && !streamInfo.AllBackupsAdLaden) {']]],
    // 38.4.0, fin de pub sur la marque du direct.
    ['marque-direct-ignoree', 'la marque « direct » de Twitch n\'est pas lue : la pub finit 30 s plus tard (comme la 38.3.0)', [['if (rawAdTags && LiveMarkerBreakEnd && SimulatedAdsDepth === 0) {', 'if (false) {']]],
    ['marque-direct-pub-suivante', 'la marque de la première pub termine la coupure alors qu\'une deuxième pub suit', [['if (Number.isFinite(at)) lastAdStart = Math.max(lastAdStart, at);', 'if (Number.isFinite(at)) lastAdStart = lastAdStart || at;']]],
    ['liberation-off', 'le bloc de pub gardé par Twitch reste dans la playlist du direct', [['            if (EarlyAdRelease) textStr = applyEarlyAdRelease(textStr, streamInfo, \'main\');\n', '']]],
    ['liberation-secours-off', 'un flux de secours dont la pub est finie garde son bloc de pub vidé dans la playlist', [['                textStr = applyEarlyAdRelease(textStr, streamInfo, backupPlayerType);\n', '']]],
    ['liberation-numeros','les segments gardés changent de numéro quand le bloc de pub est retiré', [['out.push(\'#EXT-X-MEDIA-SEQUENCE:\' + (Number(seqMatch[1]) + dropped)); continue;', 'out.push(line); continue;']]],
    ['liberation-secondes', 'le compteur de secondes de Twitch n\'est pas avancé quand le bloc est retiré', [['out.push(Number.isFinite(elapsed) ? \'#EXT-X-TWITCH-ELAPSED-SECS:\' + Number((elapsed + droppedSecs).toFixed(3)) : line);', 'out.push(line);']]],
    ['liberation-pas-suivie', 'après la pub, la playlist redonnée telle quelle fait reculer la numérotation sous le lecteur, et hors coupure le lecteur reçoit la pub finie', [['const leftoverAds = EarlyAdRelease && liveMarkClean;', 'const leftoverAds = false;']]],
    ['reprise-en-boucle', 'pendant une pub sur tous les flux, les dernières secondes du direct sont rejouées en boucle (défaut de la 38.3.0)', [['if (NoReplayWhileAllAds && streamInfo.AllBackupsAdLaden) {', 'if (false) {']]],
    ['rechargement-apres-liberation', 'la fin d\'une pub dont la playlist du direct a été libérée recharge quand même (nouvelle session, nouvelle pub possible)', [['const releaseSkip = SkipReloadAfterRelease && EarlyAdRelease && releasedMain', 'const releaseSkip = false && releasedMain']]],
    ['liberation-apres-avc', 'un flux HEVC passé en AVC pour la pub y reste (pas de rechargement à la fin)', [['releasedMain && !streamInfo.IsUsingModifiedM3U8 && !enhancedStream;', 'releasedMain && !enhancedStream;']]],
    ['restes-comptes-pub', 'un relevé compté propre sur la marque est pris pour une fin de pub encore listée (la pub ne finit pas plus tôt)', [['const heldAdUrls = liveMarkClean ? [] : listedAdSegmentUrls(textStr);', 'const heldAdUrls = listedAdSegmentUrls(textStr);']]],
    ['saut-trou-jamais', 'un lecteur figé dans le trou laissé par la pub n\'avance jamais dans la vidéo déjà chargée', [['                    video.currentTime = start + 0.05;\n', '']]],
    ['saut-trou-message-ignore', 'le saut du trou attend la fin de la pub au lieu de 3 s après le retrait du bloc', [['if (player && player.getHTMLVideoElement?.() === video0) jumpPastHole(player);', 'void player;']]],
    ['saut-trou-en-pause', 'le saut du trou relance un lecteur mis en pause par la personne', [['if (!video || player.isPaused?.() || video.paused || video.ended || !(video.readyState < 3)) return false;', 'if (!video || video.ended || !(video.readyState < 3)) return false;']]],
    ['saut-trou-sans-suite', 'un lecteur encore figé après le saut du trou n\'est plus rechargé', [['                doTwitchPlayerTask(false, true, \'post-ad\', true, keepPlace);\n', '']]],
    ['saut-trou-en-boucle', 'le contrôle refait 3 s après le saut saute encore au lieu de recharger', [['if (reloadKind === \'post-ad\' && !afterHoleJump && jumpPastHole(player)) {', 'if (reloadKind === \'post-ad\' && jumpPastHole(player)) {']]],
    ['avance-apres-image-vide', 'après une pub à image vide, la page avance quand même dans la vidéo (le lecteur de Twitch repart du début de l\'après-pub, 9 s de retard)', [['if (reloadKind === \'post-ad\' && latencyKnown && keepPlace) {', 'if (false) {']]],
    ['avance-apres-retrait', 'après une pub dont les segments ont été retirés, la page n\'est pas prévenue de ne pas avancer', [['const keepPlace = hadStrippedSegments || blanksThisBreak > 0 || totalAllStrippedPolls > 0;', 'const keepPlace = !hadStrippedSegments && (blanksThisBreak > 0 || totalAllStrippedPolls > 0);']]],
    ['avance-message-perdu', 'la page ne lit pas la consigne de ne pas avancer', [['e.data.kind, false, e.data.keepPlace === true);', 'e.data.kind, false, false);']]],
    ['qualite-annoncee-fausse', 'la console annonce 360p quand le flux de secours donne du 160p', [["passage en ' + autoplayQuality", "passage en 360p'"]]],
    // 38.5.0, "zero 360p" (zero-360p.cjs).
    ['secours-avec-identite', 'les jetons de secours sont demandés avec l\'identité de la page (comme la 38.4.0)', [['if (!BackupAsOwnViewer || Date.now() - (AnonymousRefusedAt[playerType] || 0)', 'if (true || Date.now() - (AnonymousRefusedAt[playerType] || 0)']]],
    ['secours-compte-envoye', 'le compte de la page part avec les jetons demandés comme un spectateur à part', [["'X-Device-Id': BackupDeviceID,", "'X-Device-Id': BackupDeviceID,\n            'Authorization': AuthorizationHeader,"]]],
    ['secours-meme-seance', 'les flux de secours gardent la séance de lecture de la page', [["        if (BackupAsOwnViewer) {\n            urlInfo.searchParams.set('play_session_id',", "        if (false) {\n            urlInfo.searchParams.set('play_session_id',"]]],
    ['refus-sans-repli', 'un jeton refusé au spectateur à part n\'est pas redemandé avec l\'identité de la page', [['            return gqlRequest(body, false);\n        });', '            return new Response(text, { status: response.status || 500 });\n        });']]],
    ['refus-jeton-interdit-accepte', 'un jeton qui ne peut pas regarder (direct pour abonnés) est gardé', [['if (spat && !forbidden) {', 'if (spat) {']]],
    ['refus-tous-types', 'un refus pour un type fait passer tous les types à l\'identité de la page', [['            AnonymousRefusedAt[playerType] = Date.now();', "            for (const type of [...BackupPlayerTypes, 'autoplay']) AnonymousRefusedAt[type] = Date.now();"]]],
    ['mobile-feed-en-web', 'mobile_feed est demandé comme le site web, pas comme l\'application Android', [["platform: playerType == 'autoplay' || playerType == 'mobile_feed' ? 'android' : 'web'", "platform: playerType == 'autoplay' ? 'android' : 'web'"]]],
    ['mobile-feed-retire', 'mobile_feed n\'est plus un flux de secours de la pub', [["            'mobile_feed',//Source, Android app\n", '']]],
    ['interrupteur-mobile-feed-perdu', 'la liste des flux de secours de la page n\'arrive pas au Worker (interrupteur sans effet)', [['                    BackupPlayerTypes = ${JSON.stringify(BackupPlayerTypes)};', '']]],
    ['interrupteur-anonyme-perdu', 'l\'interrupteur du spectateur à part n\'arrive pas au Worker', [['                    BackupAsOwnViewer = ${BackupAsOwnViewer};', '']]],
    ['secours-froids', 'les flux de secours ne sont plus ouverts avant la pub', [['        if (!haveAdTags && !streamInfo.IsShowingAd) keepBackupsReady(streamInfo, realFetch);\n', '']]],
    ['secours-chaud-lu', 'un flux ouvert d\'avance est lu avant la pub (comme le premier essai de la 38.5.0)', [["const master = await openBackupSession(streamInfo, playerType, realFetch, table);", "const master = await openBackupSession(streamInfo, playerType, realFetch, table); if (master) await fetchPlaylistWithin(realFetch, getStreamUrlForResolution(master, Object.values(streamInfo.Urls)[0]));"]]],
    ['secours-garde-apres-pause', 'la fin de la pub garde les flux de secours qu\'elle a pu lire', [['if (WarmBackupTypes.length) streamInfo.BackupEncodingsM3U8Cache = [];', '']]],
    ['secours-chaud-jamais-rouvert', 'un flux ouvert d\'avance n\'est jamais rouvert (8 min)', [['if (streamInfo.BackupEncodingsM3U8Cache[playerType] && age < WarmBackupMaxAgeMs) continue;', 'if (streamInfo.BackupEncodingsM3U8Cache[playerType]) continue;']]],
    ['secours-chaud-turbo', 'les flux sont ouverts d\'avance même quand Twitch dit que ce spectateur n\'a pas de pub', [['streamInfo.ViewerAdFree = tokenInfo.hide_ads === true || tokenInfo.show_ads === false;', 'streamInfo.ViewerAdFree = false;']]],
    ['360p-devant', 'le 360p passe devant la qualité normale dès qu\'elle a montré une pub (comme la 38.4.0)', [["if (streamInfo.LoggedBackupAdsByType.has(t) || (FullQualityFirst && t === 'autoplay')) contam.push(t);", 'if (streamInfo.LoggedBackupAdsByType.has(t)) contam.push(t);']]],
    ['360p-rapide', 'la pub suivante commence par le 360p (FastAutoplayFirstTry, comme la 38.4.0)', [['if (FastAutoplayFirstTry && !FullQualityFirst && streamInfo.LastBreakAllSourceAdLaden', 'if (FastAutoplayFirstTry && streamInfo.LastBreakAllSourceAdLaden']]],
    // 39.0.0, the live-number table (live-table.cjs, the one file that switches it on: tried first).
    ['table-sans-rythme', 'la table donne au lecteur des numéros que la page n\'a pas encore listés (le flux de secours mène le rythme)', [['const cap = lane.mainEdge;', 'const cap = null;']], ['tests/live-table.cjs']],
    ['table-sans-coupure', 'pas de coupure (EXT-X-DISCONTINUITY) entre les segments de deux flux', [['if (cut || (newMap && lastMap !== undefined)', 'if ((newMap && lastMap !== undefined)']], ['tests/live-table.cjs']],
    ['table-sans-saut', 'après une pub à vidéo vide, les numéros vides restent dans la playlist : le lecteur garde l\'image figée au lieu d\'aller droit au direct', [["if (lane.pick.get(first - 1) === 'blank') lane.skipTo = first;", 'void first;']], ['tests/live-table.cjs']],
    ['table-sans-controle-fin', 'une pub portée entière par les flux de secours finit sans le contrôle de la page (post-ad)', [["After blank video the player keeps its place (see skipTo).\n            postMessage({ key: 'ReloadPlayer', kind: 'post-ad'", "After blank video the player keeps its place (see skipTo).\n            void ({ key: 'ReloadPlayer', kind: 'post-ad'"]], ['tests/live-table.cjs']],
    ['table-autre-qualite-ignoree', 'un coup d\'œil à une autre qualité sans pub termine la pub', [['const otherInBreak = Object.values(streamInfo.TableLanes)', 'const otherInBreak = false && Object.values(streamInfo.TableLanes)']], ['tests/live-table.cjs']],
    ['table-annonces-pub-prises', 'pendant une pub, les annonces d\'avance de la page entrent dans la table (elles peuvent nommer la pub sous des numéros du direct)', [['(item.hint && tableInBreak(parsed))', '(item.hint && false)']], ['tests/live-table.cjs']],
    ['table-annonces-refusees-apres-pub', 'après la pub, tant que Twitch la liste encore, les annonces d\'avance du direct sont refusées (le lecteur n\'en a plus pendant 25 s)', [['(item.hint && tableInBreak(parsed))', '(item.hint && parsed.hasAds)']], ['tests/live-table.cjs']],
    ['table-annonce-secours-hors-pub', 'hors pub, l\'annonce d\'avance d\'un flux de secours est donnée au lecteur', [['if (!hint.main && !lane.breakActive) break;', 'void 0;']], ['tests/live-table.cjs']],
    ['table-hevc-vide-avc', 'chaîne HEVC ou AV1 dont tous les flux de secours ont la pub : la vidéo vide (AVC) est donnée au décodeur HEVC au lieu de passer le lecteur en AVC', [["if (allowBlank && tableMoveToAvc(streamInfo, lane, 'blank video')) allowBlank = false;", '']], ['tests/live-table.cjs']],
    // 39.1.0: quick regressions of the live table.
    ['secours-fige-garde', 'une playlist qui ne progresse plus reste active', [['const stale = behind &&', 'const stale = false &&']], ['tests/stability.test.cjs']],
    ['ouverture-pub-seule', 'une liste de pub libère le lecteur avant le deuxième secours', [['if (usable && !simulatedAd && (lane.servedTo === null || last > lane.servedTo)) lane.finishOpening?.();', 'lane.finishOpening?.();']]],
    ['ouverture-attente-double', 'deux lectures simultanées arment deux délais', [['if (!lane.openingWait) {', 'if (true) {']]],
    ['secours-en-double', 'deux ouvertures pour un seul secours', [['if (opening.has(playerType)) return opening.get(playerType);', '']], ['tests/stability.test.cjs']],
    ['priorite-fps', 'une variante trop petite est choisie pour sa fréquence', [['delta < best.delta || (delta === best.delta && score < best.score)', 'score < best.score || (score === best.score && delta < best.delta)']], ['tests/stability.test.cjs']],
    ['retour-sans-numeros-perdu', 'un direct sans numéros est remplacé par du vide', [['if (parsed.unnumberedLive) {', 'if (false) {']], ['tests/live-table.cjs']],
    ['fin-sans-marqueur', 'les dernières pubs sans annonce terminent la coupure', [['const inBreak = simulated || tableInBreak(parsed) || heldTail;', 'const inBreak = simulated || tableInBreak(parsed);']], ['tests/live-table.cjs']],
    // 39.1.1: stale work and ad state on the backup itself.
    ['secours-jeton-tardif', 'un jeton arrivé après la coupure lance encore une demande de qualités', [['if (!current()) return null;// session discarded before master', '']], ['tests/stability.test.cjs']],
    ['secours-sans-avc', 'la recherche se termine même sans passage en AVC possible', [['if (lane.codecMissing > 0 && streamInfo.ModifiedM3U8 &&', 'if (lane.codecMissing > 0 &&']], ['tests/stability.test.cjs']],
    ['secours-marqueur-seul', 'la présence du marqueur décide à elle seule si le secours a une pub', [['const ad = simulatedAd || (parsed && tableBackupHasAd(parsed));', 'const ad = simulatedAd || parsed?.hasAds;']], ['tests/stability.test.cjs']],
    // 39.2.0: return to full quality while the working low backup keeps advancing.
    ['qualite-sans-delai', 'les lectures de contrôle se succèdent sans délai', [['streamInfo.NextQualityCheck = now + 4000;', 'streamInfo.NextQualityCheck = now;']], ['tests/stability.test.cjs']],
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
    ['bascule-sans-rechargement', 'le changement de moteur en plein direct garde la numérotation de la table', [['if (tableServed) {', 'if (false) {']], ['tests/stability.test.cjs']],
    ['annonce-remplacee', 'un numéro annoncé d\'avance est donné avec l\'adresse d\'un autre secours', [['if (announced && announced.tag !== segment.tag && !segment.cut && announced.map === segment.map && announced.url !== segment.url) segment =', 'if (false) segment =']], ['tests/stability.test.cjs']],
    ['pannes-jamais-remises', 'une réponse valide entre deux pannes ne remet pas le compte à zéro', [['if (usable || (valid && ad)) lane.readFailures?.delete(backup.playerType);', 'void valid;']], ['tests/stability.test.cjs']],
    ['molette-coupe', 'après un coup de molette, la recoupure de Twitch passe pour la sourdine de la personne', [['&& target.volume === previousVolume && target.volume > 0) return;', '&& false) return;']], ['tests/engine.test.cjs']],
    ['qualite-forcee-gardee', 'la qualité fixée par le script pour le rechargement reste enregistrée', [['if (value === null) localStorage.removeItem(key);', 'if (value === null) void key;']], ['tests/page-player.cjs']],
    ['rechargement-aveugle', 'un lecteur qui joue est rechargé quand son retard devient illisible', [['if (noBlindReload) {', 'if (false) {']], ['tests/page-player.cjs']],
    ['son-geste-ignore', 'la sourdine de la personne juste après la remise du son par le script est ignorée', [['target?.muted === playerBufferState.lastOwnMuted', 'true']], ['tests/engine.test.cjs']],
    ['son-clic-bloque', 'un clic ou la molette pendant le rechargement laisse le son coupé', [['const sameReload = () => reloadId === playerBufferState.reloadId && path === location.pathname &&', 'const sameReload = () => reloadId === playerBufferState.reloadId && samePage() &&']], ['tests/page-player.cjs']],
    ['reglages-oublies', 'un réglage remis à zéro par Twitch pendant le rechargement n\'est pas rétabli', [['} else if (!viewerActed && value !== null) {', '} else if (false) {']], ['tests/page-player.cjs']],
    ['fin-de-pub-abandonnee', 'un lecteur reparti seul pendant l\'attente n\'a plus de contrôle du retard', [["if (Number.isFinite(latency) && latency >= 0 && latency < 3600) doTwitchPlayerTask(false, true, 'post-ad', gap.moved, keepPlace, undefined, true);", 'void latency;']], ['tests/page-player.cjs']],
    // VOD module.
    ['vod-rien-bloque', 'plus aucune pub VOD n\'est bloquée', [['if (params.get(\'rt\') !== \'vast3\' || !', 'if (true || params.get(\'rt\') !== \'vast3\' || !']]],
    ['vod-midroll-oublie', 'les mid-rolls VOD passent', [['![\'preroll\', \'midroll\'].includes(params.get(\'bp\'))', '![\'preroll\'].includes(params.get(\'bp\'))']]],
    ['vod-trop-large', 'le filtre VOD touche aussi le direct', [['[\'ARCHIVE\', \'HIGHLIGHT\'].includes(details?.v)', 'true']]],
    // 40.0.1: a VOD served like a live stream to a logged-in viewer (stripVodAds, untrackedPlaylist).
    ['vod-incrustee-passe', 'la pub incrustée d\'une VOD servie comme un direct n\'est plus retirée (et le lecteur est rechargé)', [['if (StripVodAds && (VodPlaylists.has(path) || path.includes(\'/v1/vod/\'))) {', 'if (false) {']], ['tests/engine.test.cjs']],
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
    stability: ['ouverture-pub-seule', 'ouverture-attente-double', 'titre-perime', 'table-fin-prematuree', 'table-sans-saut', 'table-purge-incomplete', 'secours-fige-garde', 'secours-en-double', 'priorite-fps', 'type-de-jeton-libre', 'gql-toute-origine',
        'secours-jeton-tardif', 'secours-sans-avc', 'secours-marqueur-seul', 'qualite-sans-delai', 'qualite-trop-loin',
        'qualite-reponse-tardive', 'journal-inutile', 'alarme-cache', 'cue-ignore', 'qualite-plafond', 'liste-recopiee',
        'secours-chaud-lu', 'secours-chaud-jamais-rouvert', 'reprise-sans-plancher', 'coupure-bord-oubliee', 'coupure-meme-flux', 'domaine-liste-courte', 'secours-jete-une-erreur', 'pannes-jamais-remises',
        'bascule-sans-rechargement', 'annonce-remplacee'],
    engine: ['vod-incrustee-passe', 'vod-incrustee-maitre-oublie', 'vod-incrustee-coupure', 'vod-incrustee-numero'],
    vod: ['vod-rien-bloque', 'vod-midroll-oublie', 'vod-trop-large'],
    'client-ads': ['pub-pause-passe', 'gestionnaire-accepte'],
    alarm: ['alarme-etiquette-muette', 'alarme-apres-pub', 'alarme-retrecie-muette']
};
const target = new Map(Object.entries(groups).flatMap(([name, ids]) => ids.map(id => [id, 'tests/' + name + '.test.cjs'])));
const ids = new Set(MUTANTS.map(([id]) => id));
const invalid = args.filter(a => !['--node-only', '--all-files', '--full'].includes(a) && !ids.has(a));
if (invalid.length || ids.size !== MUTANTS.length || [...target.keys()].some(id => !ids.has(id))) {
    console.error('Sélection invalide ou identifiants en double', invalid);
    process.exit(2);
}
const selected = MUTANTS.filter(([id]) => quick ? target.has(id) : !only.length || only.includes(id));
const files = quick ? [...new Set(target.values())] : nodeOnly ? NODE_FILES : [...NODE_FILES, ...BROWSER_FILES];
const original = fs.readFileSync(process.env.VAFT_TEST_SCRIPT || scriptPath, 'utf8').replace(/\r\n/g, '\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaft-mutants-'));
function runFile(testFile, script) {
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', testFile], {
        cwd: __dirname, encoding: 'utf8', timeout: NODE_FILES.includes(testFile) ? 60000 : 600000,
        env: { ...process.env, VAFT_TEST_SCRIPT: script, VAFT_TEST_MUTANT: '1' }
    });
    const output = run.stdout || '';
    const names = [...output.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map(m => m[1].trim())
        .filter(n => !n.endsWith('.cjs') && !/\s# (TODO|SKIP)\b/.test(n));
    const passed = Number(output.match(/^# pass (\d+)/m)?.[1]);
    const failed = Number(output.match(/^# fail (\d+)/m)?.[1]);
    if (run.error || run.signal || !(passed + failed > 0) || failed !== names.length ||
        run.status !== (failed ? 1 : 0) || /failureType: '(?:testTimeoutFailure|cancelledByParent|testAborted)'/.test(output) ||
        /^(?:# )?Error: .*asynchronous activity|^# (?:Warning|Error): .*after the test/m.test(output)) {
        throw Error(testFile + ' interrompu ou bilan incomplet ' + (run.error?.message || run.signal || run.status));
    }
    return names;
}
const results = [];
try {
    const intact = path.join(dir, 'intact.user.js');
    fs.writeFileSync(intact, original);
    for (const testFile of files) {
        const failed = runFile(testFile, intact);
        if (failed.length) throw Error('Échec sur le script intact dans ' + testFile + ' — ' + failed.join(', '));
    }
    // Check that every transform still targets the current script. Parsing each variant in memory
    // also catches stale browser-only mutations on the short run without starting a browser.
    const { Script } = require('node:vm');
    const chosen = new Set(selected.map(([id]) => id));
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
        const order = quick ? [target.get(id)] : [...new Set([target.get(id), ...first, ...files])].filter(f => files.includes(f));
        const killers = [];
        for (const testFile of order) {
            const failed = runFile(testFile, file);
            if (!failed.length) continue;
            const confirmed = quick ? runFile(testFile, file) : failed;
            const common = failed.filter(n => confirmed.includes(n));
            if (!common.length) throw Error(id + ' — échec non reproduit');
            killers.push(path.basename(testFile) + ' (' + common.slice(0, 3).join(' | ') + ')');
            if (!allFiles) break;
        }
        results.push({ id, killers });
        console.log((killers.length ? 'vu   ' : 'RATÉ ') + id + ' — ' + what + (killers.length ? '\n       par ' + killers.join('\n       et  ') : ''));
    }
    if (quick) console.log(MUTANTS.length + ' transformations vérifiées (cibles et syntaxe), ' + target.size + ' détections attendues');
} catch (error) {
    console.error('Mesure interrompue — ' + error.message);
    process.exitCode = 2;
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
const survivors = results.filter(r => !r.killers.length);
console.log('\n' + (results.length - survivors.length) + ' bug(s) vu(s) sur ' + selected.length + (survivors.length ? ' ; jamais vus : ' + survivors.map(r => r.id).join(', ') : ''));
if (!process.exitCode && survivors.length) process.exitCode = 1;
