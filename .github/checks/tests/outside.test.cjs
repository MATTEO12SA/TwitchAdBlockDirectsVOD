'use strict';
// 40.0.24: Twitch's player may feed the video from its worker instead of the busy page. Its own setting refuses Edge:
// the script changes that single key, in a copy of the message. The browser side is in page-player-recovery.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { legacySource } = require('./helpers.cjs');

const grab = name => legacySource.match(new RegExp('^    function ' + name + '\\([^\\n]*\\) \\{\\n[\\s\\S]*?^    \\}$', 'm'))?.[0];
const code = [legacySource.match(/^    const VideoInPageKey = .*$/m)?.[0], ...['allowWorkerVideo', 'keepVideoInPage'].map(grab)].join('\n');
function engine({ handle = true, worker = true, nested = false, on = true, storage = {} } = {}) {
    const lines = [];
    const scope = vm.createContext({ VideoOutsidePage: on, _isNested: nested, outsidePageWorkers: new WeakSet(),
        localStorage: { getItem: k => storage?.[k] ?? null, setItem: (k, v) => { if (!storage) throw Error('fixture'); storage[k] = v; } },
        MediaSource: { canConstructInDedicatedWorker: worker }, vaftLog: (text, level) => lines.push(level + ': ' + text) });
    if (handle) scope.MediaSourceHandle = function () {};
    vm.runInContext(code, scope);
    return { scope, lines, allow: message => scope.allowWorkerVideo(message) };
}
const config = (edge = false) => ({ logLevel: 'error', media: { supportsMixedCodec: true }, features: { other: 1, mseInWorkers: { enable: true,
    supportedBrowsers: { chrome: true, msEdgeChromium: edge, firefox: false, safari: false, opera: false } } } });
// The two messages that carry the player's configuration, as Twitch's player writes them.
const messages = {
    create: c => ({ id: 3, funcName: 'create', args: [{ mseSupported: true }, c] }),
    updatePlayerConfiguration: c => ({ id: 3, funcName: 'updatePlayerConfiguration', args: [c] })
};
const plain = value => JSON.parse(JSON.stringify(value));

for (const [name, message] of Object.entries(messages)) {
    test(name + ': only the Edge key changes, and only in a copy', () => {
        const original = message(config()), before = plain(original), wanted = plain(original);
        wanted.args.at(-1).features.mseInWorkers.supportedBrowsers.msEdgeChromium = true;
        assert.deepEqual(plain(engine().allow(original)), wanted);
        assert.deepEqual(original, before, 'the page keeps its own configuration');
    });
    test(name + ': the message is left alone when the mode is off, impossible or already decided by Twitch', () => {
        for (const options of [{ on: false }, { nested: true }, { handle: false }, { worker: false }])
            assert.equal(engine(options).allow(message(config())), undefined, JSON.stringify(options));
        const disabled = config(), gone = config(), renamed = config();
        disabled.features.mseInWorkers.enable = false;
        delete gone.features.mseInWorkers;
        delete renamed.features.mseInWorkers.supportedBrowsers.msEdgeChromium;
        for (const c of [config(true), disabled, gone, renamed, {}, null, undefined]) assert.equal(engine().allow(message(c)), undefined);
    });
}

test('other messages and unreadable ones never change and never throw', () => {
    const { allow } = engine();
    const throwing = { funcName: 'create', get args() { throw Error('fixture'); } };
    for (const message of [undefined, null, 'x', {}, { funcName: 'load', args: ['x'] }, { funcName: 'create' }, { funcName: 'create', args: [config()] },
        { funcName: 'constructor', args: [1, config()] }, { key: 'FetchResponse', value: {} }, throwing]) assert.equal(allow(message), undefined);
});

test('after an error of a player using the mode, the video goes through the page for a day', () => {
    for (const storage of [{}, null]) {
        const { scope, lines, allow } = engine({ storage }), ours = {}, from = Date.now();
        scope.outsidePageWorkers.add(ours);
        assert.equal(scope.keepVideoInPage({}), false);
        assert.ok(allow(messages.create(config())), 'an unrelated worker changes nothing');
        assert.equal(scope.keepVideoInPage(ours), !!storage, 'no page reload when the choice cannot be saved');
        assert.equal(scope.keepVideoInPage(ours), false, 'once only');
        assert.equal(allow(messages.create(config())), undefined);
        if (storage) assert.ok(Math.abs(storage.matteo12sa_videoInPageUntil - from - 86400000) < 5000);
        // The 24 hours are announced only when the choice was really saved.
        assert.deepEqual(lines, ['warn: Erreur du lecteur : retour au mode vidéo habituel demandé' + (storage ? ' pour 24 h' : ', choix non enregistré')]);
    }
});
