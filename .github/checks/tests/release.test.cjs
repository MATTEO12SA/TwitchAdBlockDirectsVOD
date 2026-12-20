'use strict';

// Release: metadata that keeps installations and updates working, and a script that parses.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./helpers.cjs');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const metadata = name => source.match(new RegExp('^// @' + name + '\\s+(.+)$', 'm'))?.[1].trim();

test('release metadata keeps the existing installation and main update URLs', () => {
    assert.equal(metadata('name'), 'TwitchAD VAFT MATTEO12SA');
    assert.equal(metadata('namespace'), 'https://github.com/MATTEO12SA/twitch-vaft-violentmonkey');
    assert.equal(metadata('version'), '40.0.21');
    // The version printed in the console must follow the published one.
    assert.equal(source.match(/const MATTEO12SA_VERSION = '([^']+)';/)?.[1], metadata('version'));
    // 38.0.9: the same version, for the missed-ad alarm, comes from the engine.
    assert.ok(source.includes("window[Symbol.for('MATTEO12SA.vaft.version')] = MATTEO12SA_VERSION;"));
    assert.equal(metadata('updateURL'), 'https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js');
    assert.equal(metadata('downloadURL'), metadata('updateURL'));
    assert.equal(metadata('homepageURL'), 'https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD');
    assert.equal(metadata('supportURL'), metadata('homepageURL') + '/issues');
    assert.equal(metadata('license'), 'MIT; ' + metadata('homepageURL') + '/blob/main/LICENSE');
    assert.equal(metadata('copyright'), '2020-present TwitchAdSolutions Contributors, 2026 MATTEO12SA (modifications)');
    const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
    assert.match(license, /Copyright \(c\) 2020-present TwitchAdSolutions Contributors/);
    assert.match(license, /Copyright \(c\) 2026 MATTEO12SA/);
    assert.match(license, /Permission is hereby granted/);
    assert.doesNotMatch(source, /Permission is hereby granted/);
    assert.equal(metadata('run-at'), 'document-start');
    assert.equal(metadata('inject-into'), 'page');
    const all = key => [...source.matchAll(new RegExp('^// @' + key + '\\s+(\\S+)', 'gm'))].map(m => m[1]);
    assert.deepEqual(all('grant'), ['GM_xmlhttpRequest', 'unsafeWindow']);
    assert.deepEqual(all('connect'), ['gql.twitch.tv', 'ttvnw.net']);
    assert.doesNotMatch(source, /^\/\/ @require\s/m);
    new vm.Script(source);
});

test('public instructions point to the current script, version and support channels', () => {
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const readme = read('README.md');
    const version = metadata('version');
    assert.equal(readme.match(/\*\*Version ([\d.]+)\*\*/)?.[1], version);
    assert.ok(readme.includes('Twitch Ad Block ' + version + ' chargé'));
    assert.equal(read('.github/CHANGELOG.md').match(/^## ([\d.]+)/m)?.[1], version);
    const links = [...readme.matchAll(/\]\((https:\/\/[^)]+)\)/g)].map(m => m[1]);
    const installs = links.filter(url => url.endsWith('.user.js'));
    assert.ok(installs.length && installs.every(url => url === metadata('downloadURL')));
    assert.ok(links.includes(metadata('homepageURL') + '/releases/latest'));
    assert.ok(links.includes(metadata('supportURL') + '/new/choose'));
    // Narrow displays split the common key prefix from the setting name.
    for (const [, example] of readme.matchAll(/```js\s+([\s\S]*?)```/g)) {
        new vm.Script(example);
        const command = example.replace(/'matteo12sa_'\s*\+\s*'/g, "'matteo12sa_");
        for (const [, key] of command.matchAll(/localStorage\.(?:setItem|removeItem)\(\s*'([^']+)'/g)) {
            assert.ok(source.includes("localStorage.getItem('" + key + "')"), key);
        }
    }
    for (const file of ['README.md', '.github/CONTRIBUTING.md', '.github/CODE_OF_CONDUCT.md', '.github/SECURITY.md']) {
        for (const [, target] of read(file).matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
            if (!target.startsWith('https://')) {
                const resolved = path.resolve(root, path.dirname(file), target);
                assert.ok(fs.existsSync(resolved), file + ' → ' + target);
            }
        }
    }
});
