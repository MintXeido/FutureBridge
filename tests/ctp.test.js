'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('/ctp parser handles coords, targets, ~ offsets, @h, @d, and server tokens', async () => {
  const src = path.resolve(__dirname, '../addon/releases/functional/FutureBridge-Addon-1.121926.51/scripts/ctp.js');
  const tmpMjs = path.join(os.tmpdir(), `fb-ctp-test-${process.pid}.mjs`);
  fs.copyFileSync(src, tmpMjs);
  const { parseCtpArgs, resolveCoordToken, resolveLocalPlayers } = await import(pathToFileURL(tmpMjs).href);
  fs.unlinkSync(tmpMjs);

  // Coords first with server
  assert.deepEqual(parseCtpArgs(['10', '64', '-5', 'Alice', 'SurvivalServer']), {
    victimToken: 'Alice', destType: 'coords', coordTokens: ['10', '64', '-5'], destTargetToken: null, serverToken: 'SurvivalServer', connectionFlag: null
  });
  // Victim first with ~ coords and @h
  assert.deepEqual(parseCtpArgs(['@s', '~', '~5', '~-2', '@h']), {
    victimToken: '@s', destType: 'coords', coordTokens: ['~', '~5', '~-2'], destTargetToken: null, serverToken: null, connectionFlag: '@h'
  });
  // Victim + target + @d
  assert.deepEqual(parseCtpArgs(['Alice', 'Bob', '@d']), {
    victimToken: 'Alice', destType: 'portal', coordTokens: null, destTargetToken: 'Bob', serverToken: null, connectionFlag: '@d'
  });
  // Victim + target local (no server)
  assert.deepEqual(parseCtpArgs(['Alice', 'Bob']), {
    victimToken: 'Alice', destType: 'target', coordTokens: null, destTargetToken: 'Bob', serverToken: null, connectionFlag: null
  });
  // Shorthand /ctp Alice @h
  assert.deepEqual(parseCtpArgs(['Alice', '@h']), {
    victimToken: 'Alice', destType: 'home', coordTokens: null, destTargetToken: null, serverToken: null, connectionFlag: '@h'
  });
  assert.equal(parseCtpArgs(['onlyone']), null);

  assert.equal(resolveCoordToken('~5', 100), 105);
  assert.equal(resolveCoordToken('~-2', 100), 98);
  assert.equal(resolveCoordToken('~', 100), 100);
  assert.equal(resolveCoordToken('42', 100), 42);

  const players = [
    { name: 'Mint', nameTag: 'SlimeDonut', location: { x: 0, y: 64, z: 0 } },
    { name: 'Alex', nameTag: 'RedBunny', location: { x: 20, y: 64, z: 0 } }
  ];
  assert.equal(resolveLocalPlayers('@s', players[0], players)[0].name, 'Mint');
  assert.equal(resolveLocalPlayers('@a', players[0], players).length, 2);
  assert.equal(resolveLocalPlayers('RedBunny', players[0], players)[0].name, 'Alex');
  assert.equal(resolveLocalPlayers('@p', players[0], players)[0].name, 'Mint');
});
