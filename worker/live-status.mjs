// Public status endpoint for Alt+F4. Deploy with worker/wrangler.jsonc.
// Cloudflare caches successful responses; DecAPI sees server requests, not visitors' browsers.
const CATALOG_URL = 'https://raw.githubusercontent.com/psevdokaktus/altf4/main/members.js';
const ORIGIN = 'https://psevdokaktus.github.io';
const LOGIN = /^[a-z0-9_]{1,25}$/;
const DURATION = /^\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?)(?:(?:,\s*|\s+and\s+|\s+)\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))*$/i;
const HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': ORIGIN, 'X-Content-Type-Options': 'nosniff' };

function reply(body, status, cache) {
  return new Response(JSON.stringify(body), { status, headers: { ...HEADERS, 'Cache-Control': cache } });
}

function getLogins(text) {
  const match = text.match(/window\.ALT_F4\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
  if (!match) throw new Error('Catalog format changed');
  const catalog = JSON.parse(match[1]);
  if (!Array.isArray(catalog.members)) throw new Error('Catalog members missing');
  const logins = new Set();
  for (const member of catalog.members) {
    if (member.draft || !Array.isArray(member.links)) continue;
    for (const link of member.links) {
      try {
        const url = new URL(link.url);
        const login = url.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
        if (url.protocol === 'https:' && ['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(url.hostname) && LOGIN.test(login)) logins.add(login);
      } catch { /* Ignore malformed participant links. */ }
    }
  }
  // Free Workers allow 50 subrequests: catalog + 40 statuses + 8 live details.
  if (logins.size > 40) throw new Error('More than 40 Twitch channels');
  return [...logins].sort();
}

async function textFrom(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'AltF4-community-status/2.0' } });
  if (!response.ok) throw new Error('Upstream HTTP ' + response.status);
  return (await response.text()).trim();
}

async function limitedMap(values, limit, task) {
  let next = 0;
  const results = new Array(values.length);
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await task(values[index]);
    }
  }));
  return results;
}

async function check(login) {
  const row = { status: 'unknown', checkedAt: new Date().toISOString() };
  try {
    const uptime = await textFrom('https://decapi.me/twitch/uptime/' + login);
    if (uptime.toLowerCase() === login + ' is offline') row.status = 'offline';
    else if (DURATION.test(uptime)) { row.status = 'live'; row.uptime = uptime; }
  } catch { /* Unknown is safer than showing a stale live badge. */ }
  row.checkedAt = new Date().toISOString();
  return [login, row];
}

async function addDetails([login, row]) {
  if (row.status !== 'live') return;
  try {
    const viewers = await textFrom('https://decapi.me/twitch/viewercount/' + login);
    if (/^\d+$/.test(viewers)) row.viewers = Number(viewers);
  } catch { /* Details are optional. */ }
  try {
    const game = await textFrom('https://decapi.me/twitch/game/' + login);
    if (game && !/error|not found|no game|is offline|rate limit|^</i.test(game)) row.game = game.slice(0, 160);
  } catch { /* Details are optional. */ }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.pathname !== '/live.json' || url.search) return reply({ error: 'Not found' }, 404, 'no-store');
    try {
      const logins = getLogins(await textFrom(CATALOG_URL));
      const rows = await limitedMap(logins, 3, check);
      if (rows.length && rows.every(([, row]) => row.status === 'unknown')) throw new Error('No confirmed Twitch status');
      await limitedMap(rows.filter(([, row]) => row.status === 'live').slice(0, 4), 3, addDetails);
      return reply({ updatedAt: new Date().toISOString(), channels: Object.fromEntries(rows) }, 200, 'public, max-age=120');
    } catch { return reply({ error: 'Status temporarily unavailable' }, 503, 'no-store'); }
  }
};
