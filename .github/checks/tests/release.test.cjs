'use strict';

// Release: metadata that keeps installations and updates working, and a script that parses.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./helpers.cjs');
test('release metadata keeps the existing installation and main update URLs', () => {
    const metadata = name => source.match(new RegExp('^// @' + name + '\\s+(.+)$', 'm'))?.[1].trim();
    assert.equal(metadata('name'), 'TwitchAD VAFT MATTEO12SA');
    assert.equal(metadata('namespace'), 'https://github.com/MATTEO12SA/twitch-vaft-violentmonkey');
    assert.equal(metadata('version'), '39.2.2');
    // The version printed in the console must follow the published one.
    assert.equal(source.match(/const MATTEO12SA_VERSION = '([^']+)';/)?.[1], metadata('version'));
    // 38.0.9: the same version, for the missed-ad alarm, comes from the engine.
    assert.ok(source.includes("window[Symbol.for('MATTEO12SA.vaft.version')] = MATTEO12SA_VERSION;"));
    assert.equal(metadata('updateURL'), 'https://raw.githubusercontent.com/MATTEO12SA/TwitchAdBlockDirectsVOD/main/vaft.user.js');
    assert.equal(metadata('downloadURL'), metadata('updateURL'));
    assert.equal(metadata('homepageURL'), 'https://github.com/MATTEO12SA/TwitchAdBlockDirectsVOD');
    assert.equal(metadata('supportURL'), metadata('homepageURL') + '/issues');
    assert.equal(metadata('license'), 'MIT');
    const license = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../../LICENSE'), 'utf8');
    assert.ok(source.includes(license.trim().replace(/\r\n/g, '\n')), 'license travels with the standalone script');
    assert.equal(metadata('run-at'), 'document-start');
    assert.equal(metadata('inject-into'), 'page');
    assert.equal(metadata('grant'), 'none');
    assert.doesNotMatch(source, /^\/\/ @require\s/m);
    new vm.Script(source);
});
