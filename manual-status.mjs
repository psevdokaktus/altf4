// Loaded only when a visitor asks to check Twitch channels now.
const DURATION = /^\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?)(?:(?:,\s*|\s+and\s+|\s+)\d+\s+(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))*$/i;

async function textFrom(endpoint, login, signal, request) {
  const response = await request('https://decapi.me/twitch/' + endpoint + '/' + login, {
    cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
  });
  if (!response.ok) throw new Error('DecAPI HTTP ' + response.status);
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

async function checkChannel(login, signal, request) {
  const row = { status: 'unknown', checkedAt: new Date().toISOString() };
  try {
    const uptime = await textFrom('uptime', login, signal, request);
    if (uptime.toLowerCase() === login + ' is offline') row.status = 'offline';
    else if (DURATION.test(uptime)) { row.status = 'live'; row.uptime = uptime; }
  } catch { /* An error is not proof that the channel is offline. */ }
  row.checkedAt = new Date().toISOString();
  return [login, row];
}

async function addDetails([login, row], signal, request) {
  const [viewers, game] = await Promise.allSettled([
    textFrom('viewercount', login, signal, request), textFrom('game', login, signal, request)
  ]);
  if (viewers.status === 'fulfilled' && /^\d+$/.test(viewers.value)) row.viewers = Number(viewers.value);
  if (game.status === 'fulfilled' && game.value && !/error|not found|no game|is offline|rate limit|^</i.test(game.value)) row.game = game.value.slice(0, 160);
}

export async function checkAll(logins, request = fetch) {
  const channels = [...new Set(logins.filter(login => /^[a-z0-9_]{1,25}$/.test(login)))];
  const signal = AbortSignal.timeout(30000);
  const rows = await limitedMap(channels, 4, login => checkChannel(login, signal, request));
  const known = rows.filter(([, row]) => row.status !== 'unknown').length;
  if (known) await limitedMap(rows.filter(([, row]) => row.status === 'live').slice(0, 4), 2, row => addDetails(row, signal, request));
  return { rows, known };
}
