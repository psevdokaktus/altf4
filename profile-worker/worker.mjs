// Cloudflare Worker: per-streamer profile themes and image uploads.
// PROFILE_CODES is a secret JSON object: { "sha256-of-private-code": "MemberName" }.
const MEMBER_RE = /^[a-zA-Z0-9_]{1,32}$/;
const CODE_RE = /^[a-zA-Z0-9_-]{43}$/;
const SLOTS = new Set(['banner', 'background', 'sticker']);
const MAX_IMAGE_BYTES = 1_500_000;
const MAX_THEME_BYTES = 4_096;
const IMAGE_TYPE = 'image/webp';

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
  return { accent: accent.toLowerCase(), tagline: tagline.trim(), bannerPosition, stickerPosition };
}

// Only a real WebP payload can be served as an uploaded image; SVG and HTML are never accepted.
export function isWebp(bytes) {
  if (bytes.length < 20 || bytes.length > MAX_IMAGE_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const label = (at, word) => [...word].every((character, i) => bytes[at + i] === character.charCodeAt(0));
  return label(0, 'RIFF') && label(8, 'WEBP') && view.getUint32(4, true) === bytes.length - 8 &&
    (label(12, 'VP8 ') || label(12, 'VP8L') || label(12, 'VP8X'));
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
    'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600' };
}

async function handle(request, env) {
  if (!env.PROFILES) return json({ error: 'Хранилище не подключено.' }, 503);
  const url = new URL(request.url), path = url.pathname.split('/').filter(Boolean);
  if (path[0] !== 'v1') return json({ error: 'Не найдено.' }, 404);
  const cors = originHeaders(request, env);
  if (request.method === 'OPTIONS') return cors ? new Response(null, { status: 204, headers: cors }) : json({ error: 'Недопустимый адрес сайта.' }, 403);
  const headers = cors || {};

  if (request.method === 'GET' && path[1] === 'theme' && path.length === 3 && MEMBER_RE.test(path[2])) {
    const stored = await env.PROFILES.get('theme:' + path[2], 'json');
    return stored ? json(stored, 200, { ...headers, 'Cache-Control': 'public, max-age=30' }) : json({ error: 'Оформление не найдено.' }, 404, headers);
  }
  if (request.method === 'GET' && path[1] === 'image' && path.length === 4 && MEMBER_RE.test(path[2]) && SLOTS.has(path[3])) {
    const bytes = await env.PROFILES.get('image:' + path[2] + ':' + path[3], 'arrayBuffer');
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
    return json({ member, theme }, 200, headers);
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
    const key = 'image:' + member + ':' + path[2];
    if (request.method === 'DELETE') {
      await env.PROFILES.delete(key);
      return json({ member, slot: path[2], deleted: true }, 200, headers);
    }
    if (request.method === 'PUT') {
      if (request.headers.get('Content-Type')?.toLowerCase() !== IMAGE_TYPE) return json({ error: 'Нужна картинка WebP.' }, 415, headers);
      const bytes = await boundedBody(request, MAX_IMAGE_BYTES);
      if (!bytes) return json({ error: 'Картинка больше 1,5 МБ.' }, 413, headers);
      if (!isWebp(bytes)) return json({ error: 'Неправильный файл WebP.' }, 400, headers);
      await env.PROFILES.put(key, bytes.buffer);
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
  }
};
