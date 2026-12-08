import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker, { collectLive, handle, isWebp, liveChannels, validateTheme } from './worker.mjs';

const codeAlice = 'A'.repeat(43), codeBob = 'B'.repeat(43);
const digest = value => createHash('sha256').update(value).digest('hex');
const theme = { accent: '#aabbcc', tagline: 'Знакомься со мной!', bannerPosition: 'center', stickerPosition: 'left' };
function fixtures() {
  const contents = new Map();
  const env = {
    PROFILE_CODES: JSON.stringify({ [digest(codeAlice)]: 'Alice', [digest(codeBob)]: 'Bob' }),
    ALLOWED_ORIGINS: 'https://psevdokaktus.github.io',
    PROFILES: {
      async get(key, format) {
        const value = contents.get(key);
        if (value === undefined) return null;
        if (format === 'json') return JSON.parse(value);
        if (format === 'arrayBuffer') return value instanceof ArrayBuffer ? value : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
        return value;
      },
      async put(key, value) { contents.set(key, value); },
      async delete(key) { contents.delete(key); }
    }
  };
  async function send(path, method = 'GET', code = '', body = undefined, type = 'application/json', origin = env.ALLOWED_ORIGINS) {
    const request = new Request('https://worker.example/v1/' + path, {
      method, headers: { Origin: origin, 'Content-Type': type, ...(code ? { Authorization: 'Bearer ' + code } : {}) }, body
    });
    return worker.fetch(request, env);
  }
  return { contents, env, send };
}

test('one code changes only its own profile, including when the request contains a foreign member name', async () => {
  const { contents, send } = fixtures();
  const response = await send('theme', 'PUT', codeAlice, JSON.stringify({ ...theme, member: 'Bob' }));
  assert.equal(response.status, 200);
  assert.deepEqual(contents.has('theme:Bob'), false);
  assert.deepEqual(JSON.parse(contents.get('theme:Alice')), theme);
  assert.equal((await send('theme/Bob', 'PUT', codeAlice, JSON.stringify(theme))).status, 404);
  assert.equal((await send('me', 'GET', codeBob).then(r => r.json())).member, 'Bob');
  assert.equal((await send('theme/Alice')).status, 200);
});

test('anonymous writes, foreign origins, invalid fields and oversized requests are refused', async () => {
  const { contents, send } = fixtures();
  assert.equal((await send('theme', 'PUT', '', JSON.stringify(theme))).status, 401);
  assert.equal((await send('theme', 'PUT', codeAlice, JSON.stringify(theme), 'application/json', 'https://evil.example')).status, 403);
  assert.equal((await send('theme', 'PUT', codeAlice, JSON.stringify({ ...theme, accent: 'url(javascript:1)' }))).status, 400);
  assert.equal((await send('theme', 'PUT', codeAlice, ' '.repeat(4100))).status, 413);
  assert.equal(contents.size, 0);
  assert.equal(validateTheme({ ...theme, tagline: '<script>hi</script>' })?.tagline, '<script>hi</script>');
});

test('only bounded WebP is published and only the owner can remove it', async () => {
  const { contents, send } = fixtures();
  const payload = new Uint8Array(20);
  payload.set(new TextEncoder().encode('RIFF'), 0);
  new DataView(payload.buffer).setUint32(4, payload.length - 8, true);
  payload.set(new TextEncoder().encode('WEBPVP8 '), 8);
  assert.equal(isWebp(payload), true);
  assert.equal((await send('image/banner', 'PUT', codeAlice, '<svg onload="alert(1)">', 'image/webp')).status, 400);
  assert.equal((await send('image/banner', 'PUT', codeAlice, payload, 'image/webp')).status, 200);
  assert.equal(contents.has('image:Alice:banner'), true);
  assert.equal(contents.get('image:Alice:banner') instanceof ArrayBuffer, true);
  assert.equal((await send('image/Alice/banner')).headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal((await send('image/banner', 'DELETE', codeBob)).status, 200);
  assert.equal(contents.has('image:Alice:banner'), true);
  assert.equal((await send('image/banner', 'DELETE', codeAlice)).status, 200);
  assert.equal(contents.has('image:Alice:banner'), false);
});

const catalog = 'window.ALT_F4 = ' + JSON.stringify({ members: [
  { name: 'Alice', links: [{ url: 'https://www.twitch.tv/alice' }] },
  { name: 'Bob', links: [{ url: 'https://twitch.tv/bob' }] },
  { name: 'Draft', draft: true, links: [{ url: 'https://twitch.tv/draft' }] },
  { name: 'Invalid', links: [{ url: 'https://twitch.tv.evil.test/alice' }] }
] }) + ';';

function liveNetwork(url) {
  if (url.endsWith('/members.js')) return Promise.resolve(new Response(catalog));
  if (url.endsWith('/uptime/alice')) return Promise.resolve(new Response('1 hour, 2 minutes'));
  if (url.endsWith('/uptime/bob')) return Promise.resolve(new Response('bob is offline'));
  if (url.endsWith('/viewercount/alice')) return Promise.resolve(new Response('12'));
  if (url.endsWith('/game/alice')) return Promise.resolve(new Response('Test Game'));
  throw new Error('Unexpected upstream URL: ' + url);
}

test('only published Twitch channels are checked and live details are included', async () => {
  assert.deepEqual(liveChannels(catalog), ['alice', 'bob']);
  const live = await collectLive(liveNetwork);
  assert.equal(live.channels.alice.status, 'live');
  assert.equal(live.channels.alice.game, 'Test Game');
  assert.equal(live.channels.alice.viewers, 12);
  assert.equal(live.channels.bob.status, 'offline');
  assert.equal(live.channels.draft, undefined);
});

test('a provider outage cannot turn all channels offline or replace the previous snapshot', async () => {
  const { contents, env } = fixtures();
  contents.set('live:snapshot', JSON.stringify({ updatedAt: new Date(0).toISOString(), channels: { alice: { status: 'live' } } }));
  const request = new Request('https://worker.example/v1/live/refresh', { method: 'POST', headers: { Origin: env.ALLOWED_ORIGINS } });
  const failed = await handle(request, env, async url => url.endsWith('/members.js') ? new Response(catalog) : new Response('Error', { status: 503 }));
  assert.equal(failed.status, 503);
  assert.equal(JSON.parse(contents.get('live:snapshot')).channels.alice.status, 'live');
});

test('manual refresh requires the site origin and reuses a recent status snapshot', async () => {
  const { contents, env } = fixtures();
  let upstreamCalls = 0;
  const network = async url => { upstreamCalls++; return liveNetwork(url); };
  const refresh = origin => new Request('https://worker.example/v1/live/refresh', { method: 'POST', headers: { Origin: origin } });
  assert.equal((await handle(refresh('https://evil.example'), env, network)).status, 403);
  const first = await handle(refresh(env.ALLOWED_ORIGINS), env, network);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).refreshed, true);
  assert.equal(contents.has('live:snapshot'), true);
  const count = upstreamCalls;
  const second = await handle(refresh(env.ALLOWED_ORIGINS), env, network);
  assert.equal((await second.json()).refreshed, false);
  assert.equal(upstreamCalls, count);
  const publicStatus = await handle(new Request('https://worker.example/v1/live', { headers: { Origin: env.ALLOWED_ORIGINS } }), env, network);
  assert.equal(publicStatus.status, 200);
  assert.equal(publicStatus.headers.get('Access-Control-Allow-Origin'), env.ALLOWED_ORIGINS);
  assert.equal((await publicStatus.json()).channels.bob.status, 'offline');
});
