import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './live-status.mjs';

const catalog = 'window.ALT_F4 = ' + JSON.stringify({ members: [
  { name: 'Alice', links: [{ url: 'https://twitch.tv/alice' }] },
  { name: 'Bob', links: [{ url: 'https://www.twitch.tv/bob/' }] },
  { name: 'Draft', draft: true, links: [{ url: 'https://twitch.tv/draft' }] }
] }) + ';';
const request = new Request('https://altf4-live.example.workers.dev/live.json');

test('returns confirmed statuses and details for published channels', async () => {
  const original = globalThis.fetch;
  const called = [];
  globalThis.fetch = async input => {
    const url = String(input); called.push(url);
    const body = url.includes('/main/members.js') ? catalog
      : url.endsWith('/uptime/alice') ? '1 hour, 2 minutes'
      : url.endsWith('/uptime/bob') ? 'bob is offline'
      : url.endsWith('/viewercount/alice') ? '12'
      : url.endsWith('/game/alice') ? 'A Game' : null;
    return new Response(body, { status: body === null ? 404 : 200 });
  };
  try {
    const response = await worker.fetch(request);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), 'https://psevdokaktus.github.io');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=120');
    assert.deepEqual(Object.keys(data.channels), ['alice', 'bob']);
    assert.equal(data.channels.alice.status, 'live');
    assert.equal(data.channels.alice.viewers, 12);
    assert.equal(data.channels.alice.game, 'A Game');
    assert.equal(data.channels.bob.status, 'offline');
    assert.ok(!called.some(url => url.includes('/draft')));
  } finally { globalThis.fetch = original; }
});

test('does not present an upstream error as an offline channel', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => String(input).includes('/main/members.js')
    ? new Response(catalog) : new Response('Error from Twitch API', { status: 503 });
  try {
    const response = await worker.fetch(request);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  } finally { globalThis.fetch = original; }
});

test('rejects cache-busting query strings before contacting upstream', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Should not fetch'); };
  try {
    const response = await worker.fetch(new Request(request.url + '?x=1'));
    assert.equal(response.status, 404);
  } finally { globalThis.fetch = original; }
});
