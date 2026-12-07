import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAll } from './manual-status.mjs';

test('checks channels, keeps a failed channel unknown, and adds optional live details', async () => {
  const called = [];
  const request = async url => {
    called.push(url);
    const body = url.endsWith('/uptime/alice') ? '1 hour, 2 minutes'
      : url.endsWith('/uptime/bob') ? 'bob is offline'
      : url.endsWith('/viewercount/alice') ? '12'
      : url.endsWith('/game/alice') ? 'A Game' : 'Error from Twitch API';
    return new Response(body);
  };
  const { rows, known } = await checkAll(['alice', 'bob', 'charlie', 'alice'], request);
  assert.equal(known, 2);
  assert.deepEqual(rows.map(([login, row]) => [login, row.status]), [['alice', 'live'], ['bob', 'offline'], ['charlie', 'unknown']]);
  assert.equal(rows[0][1].viewers, 12);
  assert.equal(rows[0][1].game, 'A Game');
  assert.equal(called.filter(url => url.endsWith('/uptime/alice')).length, 1);
  assert.equal(called.length, 5);
});

test('an upstream outage never produces a confirmed offline status', async () => {
  const { rows, known } = await checkAll(['alice', 'bob'], async () => new Response('Unavailable', { status: 503 }));
  assert.equal(known, 0);
  assert.deepEqual(rows.map(([, row]) => row.status), ['unknown', 'unknown']);
});
