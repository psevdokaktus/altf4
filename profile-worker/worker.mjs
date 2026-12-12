// Cloudflare Worker: per-streamer profile themes and image uploads.
// PROFILE_CODES is a secret JSON object: { "sha256-of-private-code": "MemberName" }.
const MEMBER_RE = /^[a-zA-Z0-9_]{1,32}$/;
const CODE_RE = /^[a-zA-Z0-9_-]{43}$/;
const SLOTS = new Set(['avatar', 'banner', 'background', 'sticker']);
const MAX_AVATAR_BYTES = 256_000;
const MAX_IMAGE_BYTES = 1_500_000;
const MAX_THEME_BYTES = 4_096;
const STYLE_OPTIONS = {
  scheme: ['graphite', 'midnight', 'berry', 'forest', 'sunset'],
  pattern: ['none', 'grid', 'dots', 'stripes'],
  frame: ['classic', 'accent', 'glow'],
  shape: ['soft', 'circle', 'square'],
  font: ['classic', 'wide', 'mono'],
  bannerSize: ['medium', 'small', 'large'],
  stickerSize: ['medium', 'small', 'large'],
  panel: ['solid', 'glass']
};
const IMAGE_TYPE = 'image/webp';
const LIVE_KEY = 'live:snapshot';
const LIVE_COOLDOWN = 5 * 60 * 1000; // DecAPI also caches uptime for about five minutes.
const LIVE_CATALOG = 'https://psevdokaktus.github.io/altf4/members.js';
const UPTIME = /^\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?)(?:(?:,\s*|\s+and\s+|\s+)\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))*$/i;
let liveRefreshInFlight;

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }
});

export function validateTheme(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { accent, tagline, bannerPosition, stickerPosition } = value;
  if (typeof accent !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(accent)) return null;
  if (typeof tagline !== 'string' || tagline.length > 130 || /[\u0000-\u001f\u007f]/.test(tagline)) return null;
  if (!['center', 'top', 'bottom'].includes(bannerPosition)) return null;
  if (!['left', 'right'].includes(stickerPosition)) return null;
  const result = { accent: accent.toLowerCase(), tagline: tagline.trim(), bannerPosition, stickerPosition };
  for (const [key, choices] of Object.entries(STYLE_OPTIONS)) {
    if (!Object.hasOwn(value, key)) continue;
    if (!choices.includes(value[key])) return null;
    result[key] = value[key];
  }
  if (Object.hasOwn(value, 'shade')) {
    if (!Number.isInteger(value.shade) || value.shade < 35 || value.shade > 95) return null;
    result.shade = value.shade;
  }
  if (Object.hasOwn(value, 'bio')) {
    if (typeof value.bio !== 'string' || value.bio.length > 500 || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(value.bio)) return null;
    result.bio = value.bio.trim();
  }
  if (Object.hasOwn(value, 'games')) {
    if (!Array.isArray(value.games) || value.games.length > 8 || value.games.some(game =>
      typeof game !== 'string' || !game.trim() || game.length > 48 || /[\u0000-\u001f\u007f]/.test(game))) return null;
    result.games = [...new Set(value.games.map(game => game.trim()))];
  }
  return result;
}

const imageKey = (member, slot) => slot === 'avatar' ? 'avatar:' + member : 'image:' + member + ':' + slot;

// Only return public image revisions, never member access data. Each upload is one atomic KV write.
let avatarCache;
async function avatarIndex(store) {
  if (avatarCache?.store === store && avatarCache.until > Date.now()) return avatarCache.revisions;
  const revisions = Object.create(null);
  let cursor;
  do {
    const page = await store.list({ prefix: 'avatar:', ...(cursor ? { cursor } : {}) });
    for (const key of page.keys) {
      const name = key.name.slice('avatar:'.length);
      if (MEMBER_RE.test(name) && Number.isSafeInteger(key.metadata?.revision)) revisions[name] = key.metadata.revision;
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  avatarCache = { store, until: Date.now() + 30000, revisions };
  return revisions;
}

// Check the container before serving uploads under a fixed image MIME type.
export function isWebp(bytes) {
  if (bytes.length < 20 || bytes.length > MAX_IMAGE_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const label = (at, word) => [...word].every((character, i) => bytes[at + i] === character.charCodeAt(0));
  return label(0, 'RIFF') && label(8, 'WEBP') && view.getUint32(4, true) === bytes.length - 8 &&
    (label(12, 'VP8 ') || label(12, 'VP8L') || label(12, 'VP8X'));
}

function squareAvatar(bytes) {
  if (bytes.length < 30) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(16, true) > bytes.length - 20) return false;
  let width, height;
  if (bytes[15] === 88) { // VP8X, no animation
    if (bytes[20] & 2) return false;
    width = 1 + view.getUint16(24, true) + (bytes[26] << 16);
    height = 1 + view.getUint16(27, true) + (bytes[29] << 16);
  } else if (bytes[15] === 76) { // VP8L
    if (bytes[20] !== 47) return false;
    const dimensions = view.getUint32(21, true);
    width = 1 + (dimensions & 0x3fff);
    height = 1 + ((dimensions >>> 14) & 0x3fff);
  } else { // VP8
    if (bytes[23] !== 157 || bytes[24] !== 1 || bytes[25] !== 42) return false;
    width = view.getUint16(26, true) & 0x3fff;
    height = view.getUint16(28, true) & 0x3fff;
  }
  return width > 0 && width === height && width <= 512;
}

async function boundedBody(request, limit) {
  const length = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(length) && length > limit) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader(), chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function authenticate(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const code = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!CODE_RE.test(code)) return null;
  let codes;
  try { codes = JSON.parse(env.PROFILE_CODES || '{}'); } catch { return null; }
  if (!codes || typeof codes !== 'object' || Array.isArray(codes)) return null;
  const data = new TextEncoder().encode(code);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  const hash = [...digest].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const member = Object.hasOwn(codes, hash) ? codes[hash] : null;
  return typeof member === 'string' && MEMBER_RE.test(member) ? member : null;
}

function originHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim());
  if (!origin || !allowed.includes(origin)) return null;
  return { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600' };
}

export function liveChannels(source) {
  if (typeof source !== 'string' || source.length > 1_000_000) throw new Error('Invalid catalog');
  const match = source.match(/window\.ALT_F4\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
  if (!match) throw new Error('Invalid catalog');
  const catalog = JSON.parse(match[1]);
  if (!Array.isArray(catalog.members)) throw new Error('Invalid catalog');
  const logins = new Set();
  for (const member of catalog.members) {
    if (member?.draft || !Array.isArray(member?.links)) continue;
    for (const link of member.links) {
      try {
        const url = new URL(link.url), login = url.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
        if (url.protocol === 'https:' && ['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(url.hostname) && /^[a-z0-9_]{1,25}$/.test(login)) logins.add(login);
      } catch { /* Invalid member links are ignored. */ }
    }
  }
  if (!logins.size || logins.size > 35) throw new Error('Invalid channel count');
  return [...logins].sort();
}

async function decapi(endpoint, login, network) {
  const response = await network('https://decapi.me/twitch/' + endpoint + '/' + login, {
    signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'AltF4-community-status/1.2' }
  });
  if (!response.ok) throw new Error('DecAPI unavailable');
  return (await response.text()).trim().slice(0, 4096);
}

async function limitedMap(values, limit, task) {
  let next = 0;
  const result = new Array(values.length);
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      result[index] = await task(values[index]);
    }
  }));
  return result;
}

export async function collectLive(network = fetch) {
  const response = await network(LIVE_CATALOG, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Catalog unavailable');
  const logins = liveChannels(await response.text());
  const checkedAt = new Date().toISOString();
  const rows = await limitedMap(logins, 4, async login => {
    const row = { status: 'unknown', checkedAt };
    try {
      const uptime = await decapi('uptime', login, network);
      if (uptime.toLowerCase() === login + ' is offline') row.status = 'offline';
      else if (UPTIME.test(uptime)) { row.status = 'live'; row.uptime = uptime; }
    } catch { /* A failed request does not prove a channel is offline. */ }
    return [login, row];
  });
  if (!rows.some(([, row]) => row.status !== 'unknown')) throw new Error('Live provider unavailable');
  await limitedMap(rows.filter(([, row]) => row.status === 'live').slice(0, 4), 2, async ([login, row]) => {
    const [viewers, game] = await Promise.allSettled([
      decapi('viewercount', login, network), decapi('game', login, network)
    ]);
    if (viewers.status === 'fulfilled' && /^\d+$/.test(viewers.value)) row.viewers = Number(viewers.value);
    if (game.status === 'fulfilled' && game.value && !/error|not found|no game|is offline|rate limit|^</i.test(game.value)) row.game = game.value.slice(0, 160);
  });
  return { updatedAt: new Date().toISOString(), channels: Object.fromEntries(rows), source: 'cloudflare' };
}

async function storedLive(env) {
  return await env.PROFILES.get(LIVE_KEY, 'json');
}

async function refreshLiveSnapshot(env, network, force = false) {
  if (liveRefreshInFlight) return liveRefreshInFlight;
  liveRefreshInFlight = (async () => {
    const previous = await storedLive(env);
    const age = Date.now() - Date.parse(previous?.updatedAt);
    if (!force && Number.isFinite(age) && age >= 0 && age < LIVE_COOLDOWN) return { ...previous, refreshed: false };
    const current = await collectLive(network);
    await env.PROFILES.put(LIVE_KEY, JSON.stringify(current));
    return { ...current, refreshed: true };
  })();
  try { return await liveRefreshInFlight; }
  finally { liveRefreshInFlight = null; }
}

export async function handle(request, env, network = fetch) {
  if (!env.PROFILES) return json({ error: 'Хранилище не подключено.' }, 503);
  const url = new URL(request.url), path = url.pathname.split('/').filter(Boolean);
  if (path[0] !== 'v1') return json({ error: 'Не найдено.' }, 404);
  const cors = originHeaders(request, env);
  if (request.method === 'OPTIONS') return cors ? new Response(null, { status: 204, headers: cors }) : json({ error: 'Недопустимый адрес сайта.' }, 403);
  const headers = cors || {};

  if (path[1] === 'live' && path.length === 2 && request.method === 'GET') {
    const current = await storedLive(env);
    return current ? json(current, 200, headers) : json({ error: 'Данных об эфирах пока нет.' }, 503, headers);
  }
  if (path[1] === 'live' && path[2] === 'refresh' && path.length === 3 && request.method === 'POST') {
    if (!cors) return json({ error: 'Недопустимый адрес сайта.' }, 403);
    try { return json(await refreshLiveSnapshot(env, network), 200, headers); }
    catch { return json({ error: 'Проверка эфиров временно недоступна.' }, 503, headers); }
  }

  if (request.method === 'GET' && path[1] === 'avatars' && path.length === 2) {
    return json(await avatarIndex(env.PROFILES), 200, { ...headers, 'Cache-Control': 'public, max-age=30' });
  }
  if (request.method === 'GET' && path[1] === 'theme' && path.length === 3 && MEMBER_RE.test(path[2])) {
    const stored = await env.PROFILES.get('theme:' + path[2], 'json');
    return stored ? json(stored, 200, { ...headers, 'Cache-Control': 'public, max-age=30' }) : json({ error: 'Оформление не найдено.' }, 404, headers);
  }
  if (request.method === 'GET' && path[1] === 'image' && path.length === 4 && MEMBER_RE.test(path[2]) && SLOTS.has(path[3])) {
    const bytes = await env.PROFILES.get(imageKey(path[2], path[3]), 'arrayBuffer');
    if (!bytes) return json({ error: 'Картинка не найдена.' }, 404, headers);
    return new Response(bytes, { headers: { ...headers, 'Content-Type': IMAGE_TYPE,
      'Cache-Control': 'public, max-age=30', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox" } });
  }

  if (!cors && request.headers.has('Origin')) return json({ error: 'Недопустимый адрес сайта.' }, 403);
  const member = await authenticate(request, env);
  if (!member) return json({ error: 'Неверный код доступа.' }, 401, headers);
  if (request.method === 'GET' && path[1] === 'me' && path.length === 2) {
    const theme = await env.PROFILES.get('theme:' + member, 'json');
    return json({ member, theme, editorVersion: 2 }, 200, headers);
  }
  if (request.method === 'PUT' && path[1] === 'theme' && path.length === 2) {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) return json({ error: 'Нужен JSON.' }, 415, headers);
    const bytes = await boundedBody(request, MAX_THEME_BYTES);
    if (!bytes) return json({ error: 'Слишком большой запрос.' }, 413, headers);
    let input; try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)); } catch { return json({ error: 'Неправильный JSON.' }, 400, headers); }
    const theme = validateTheme(input);
    if (!theme) return json({ error: 'Проверь поля оформления.' }, 400, headers);
    await env.PROFILES.put('theme:' + member, JSON.stringify(theme));
    return json({ member, theme }, 200, headers);
  }
  if (path[1] === 'image' && path.length === 3 && SLOTS.has(path[2])) {
    const key = imageKey(member, path[2]);
    const avatar = path[2] === 'avatar';
    if (request.method === 'DELETE') {
      await env.PROFILES.delete(key);
      if (avatar) avatarCache = null;
      return json({ member, slot: path[2], deleted: true }, 200, headers);
    }
    if (request.method === 'PUT') {
      if (request.headers.get('Content-Type')?.toLowerCase() !== IMAGE_TYPE) return json({ error: 'Нужна картинка WebP.' }, 415, headers);
      const bytes = await boundedBody(request, avatar ? MAX_AVATAR_BYTES : MAX_IMAGE_BYTES);
      if (!bytes) return json({ error: avatar ? 'Аватар больше 256 КБ.' : 'Картинка больше 1,5 МБ.' }, 413, headers);
      if (!isWebp(bytes)) return json({ error: 'Неправильный файл WebP.' }, 400, headers);
      if (avatar) {
        if (!squareAvatar(bytes)) return json({ error: 'Нужен квадратный аватар до 512 × 512 пикселей.' }, 400, headers);
        await env.PROFILES.put(key, bytes.buffer, { metadata: { revision: Date.now() } });
        avatarCache = null;
      } else await env.PROFILES.put(key, bytes.buffer);
      return json({ member, slot: path[2], saved: true }, 200, headers);
    }
  }
  return json({ error: 'Не найдено.' }, 404, headers);
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      // Never return stack traces, access codes or provider details to the browser.
      console.error('Profile API error:', error?.name || 'Unknown');
      return json({ error: 'Сервис временно недоступен.' }, 503, originHeaders(request, env) || {});
    }
  },
  async scheduled(_event, env) {
    try { await refreshLiveSnapshot(env, fetch, true); }
    catch (error) { console.error('Live status refresh failed:', error?.name || 'Unknown'); }
  }
};
