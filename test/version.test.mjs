// Version comparison used by the updater (newer version, or same version with a later build).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { isNewer, parseVersion } = createRequire(import.meta.url)('../version.js');

test('update version comparison', () => {
  assert.deepEqual(parseVersion('v0.16.1'), [0, 16, 1]);
  assert.ok(isNewer({ version: '0.17.0' }, { version: '0.16.1', build: '20261204' }));
  assert.ok(isNewer({ version: '0.16.1', build: '20261205' }, { version: '0.16.1', build: '20261204' }));
  assert.ok(!isNewer({ version: '0.16.1', build: '20261204' }, { version: '0.16.1', build: '20261204' }));
  assert.ok(!isNewer({ version: '0.9.9' }, { version: '0.16.0' }));
  assert.ok(isNewer({ version: '1.0.0' }, { version: '0.16.1' }));
});

test('package.json is set up for updates and the installer', () => {
  const pkg = createRequire(import.meta.url)('../package.json');
  assert.match(pkg.buildStamp, /^\d{8}$/);
  assert.equal(pkg.updates.owner, 'resrge');
  assert.equal(pkg.updates.repo, 'strata');
  for (const f of ['updater.js', 'version.js']) assert.ok(pkg.build.files.includes(f), `${f} is packaged`);
});
