'use strict';

const config = window.ALT_F4 || { preview: false, members: [] };
const allMembers = (Array.isArray(config.members) ? config.members : []).filter(m => m && typeof m.name === 'string');
const members = allMembers.filter(m => config.preview || !m.draft);
const published = allMembers.filter(m => !m.draft);
// Affiliation affects catalogue placement, not publication, live checks or profile URLs.
const isFriend = m => m?.communityStatus === 'friend';
const currentMembers = members.filter(m => !isFriend(m));
const friends = members.filter(isFriend);
const currentPublished = published.filter(m => !isFriend(m));
const $ = id => document.getElementById(id);
const colors = ['#6b4c97', '#386976', '#80566c', '#675579', '#55766d', '#87636b', '#4b6986', '#655294', '#816849'];
const LIVE_URL = (window.ALT_F4_PROFILE_API || '').replace(/\/$/, '') + '/v1/live';
const BACKUP_LIVE_URL = './live.json';
const MAX_AGE = 15 * 60 * 1000;
const BACKUP_MAX_AGE = 20 * 60 * 1000;
const MOODS = {
  horror: { label: 'Хорроры', genres: ['Хорроры'] },
  story: { label: 'Сюжет и приключения', genres: ['Сюжет', 'Приключения', 'РПГ'] },
  coop: { label: 'Кооператив', genres: ['Кооператив'] },
  chat: { label: 'Общение', genres: ['Just chating', 'Just chatting', 'Общение'] }
};
const channelChecks = new Map();
let expiryTimer, liveLoading = true, liveInFlight = false;
let manualInFlight = false, manualNextAt = 0;
let selectedGenre = 'Все', selectedMood = null, showAllGenres = false;
const requestedProfile = new URLSearchParams(location.search).get('streamer');
const profileMode = requestedProfile !== null;
let profileMember = null;
const signatures = new WeakMap();

// An optional public theme must never delay the catalogue or its links.
function decorateMini(card, member) {
  card.classList.add('profile-themed');
  if (member.draft || !window.ALT_F4_PROFILE_API) return;
  import('./mini-profile.mjs?v=studio3').then(({ watchMini }) => {
    if (card.isConnected) watchMini(card, member);
  }).catch(() => { /* Keep the static profile preview. */ });
}

const paths = {
  play: ['m9 5 11 7-11 7z'],
  Twitch: ['M5 3h16v12l-5 5h-4l-3 3v-3H5V3Z', 'M10 7v6M16 7v6'],
  YouTube: ['M21 7s-.2-2-2-2H5C3 5 3 7 3 7s-1 5 0 10c0 0 0 2 2 2h14c2 0 2-2 2-2s1-5 0-10Z', 'm10 9 5 3-5 3Z'],
  Telegram: ['m3 11 18-7-4 17-6-5-3 3v-6l9-6-7 8Z'],
  Kick: ['M5 3h5v6l5-6h5l-7 9 7 9h-5l-5-6v6H5Z'],
  'VK Play': ['m8 5 11 7-11 7Z'],
  Donationalerts: ['M6 3h12l-1 12H7L6 3ZM8 19h8v3H8Z'],
  link: ['m10 14 4-4M8 16l-2 2a3 3 0 0 1-4-4l5-5a3 3 0 0 1 4 0M16 8l2-2a3 3 0 0 1 4 4l-5 5a3 3 0 0 1-4 0']
};

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths[name] || paths.link) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
function safeUrl(value) {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) ? u.href : null; }
  catch { return null; }
}
function safeImage(value) {
  if (typeof value !== 'string' || !value) return null;
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(value)) return value;
  if (safeUrl(value)) return value;
  if (/^(?:\.\/)?(?:avatars|assets)\/[\w./-]+$/i.test(value) && !value.includes('..')) return value;
  return null;
}
function color(m) { return colors[allMembers.indexOf(m) % colors.length] || colors[0]; }
function image(src, cls = '') {
  const img = el('img', cls); img.src = src; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
  img.addEventListener('error', () => img.remove(), { once: true }); return img;
}
const portraits = new Map();
function portrait(m, cls = '') {
  const fallback = safeImage(m.avatar), custom = portraits.get(m.name);
  if (!custom) return fallback ? image(fallback, cls) : null;
  const photo = el('img', cls);
  photo.alt = ''; photo.loading = 'lazy'; photo.decoding = 'async';
  photo.addEventListener('error', () => {
    if (fallback) photo.replaceWith(image(fallback, cls));
    else photo.remove();
  }, { once: true });
  photo.src = custom;
  return photo;
}
async function loadPortraits() {
  if (profileMode || !window.ALT_F4_PROFILE_API) return;
  try {
    const base = new URL(window.ALT_F4_PROFILE_API).origin + '/v1/';
    const response = await fetchTimed(base + 'avatars', { credentials: 'omit' }, 6000);
    if (!response.ok) return;
    const revisions = await response.json();
    if (!revisions || typeof revisions !== 'object' || Array.isArray(revisions)) return;
    let changed = false;
    for (const m of published) {
      const version = revisions[m.name];
      const src = Number.isSafeInteger(version) ? base + 'image/' + encodeURIComponent(m.name) + '/avatar?v=' + version : undefined;
      if (src === portraits.get(m.name)) continue;
      if (src) portraits.set(m.name, src);
      else portraits.delete(m.name);
      changed = true;
    }
    if (changed) {
      $('heroAvatars').replaceChildren(...currentPublished.slice(0, 4).map(m => avatar(m)));
      render();
    }
  } catch { /* Local portraits remain available without the profile service. */ }
}
function avatar(m, cls = '') {
  const node = el('span', 'avatar ' + cls, m.name.slice(0, 2).toUpperCase());
  node.style.setProperty('--member-color', color(m));
  const photo = portrait(m); if (photo) node.append(photo);
  return node;
}
function profileHref(m) { return '?streamer=' + encodeURIComponent(m.name); }
function twitchLogin(m) {
  for (const link of m.links || []) {
    try {
      const u = new URL(link.url), login = u.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
      if (['https:', 'http:'].includes(u.protocol) && ['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'].includes(u.hostname) && /^[a-z0-9_]{1,25}$/.test(login)) return login;
    } catch { /* An invalid link must not break the catalogue. */ }
  }
  return null;
}
const twitchLogins = [...new Set(published.map(twitchLogin).filter(Boolean))].sort();
function fresh(value, maxAge) {
  const age = Date.now() - Date.parse(value);
  return typeof value === 'string' && Number.isFinite(age) && age >= -120000 && age <= maxAge;
}
async function fetchTimed(url, options, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try { return await fetch(url, { ...options, ...(controller ? { signal: controller.signal } : {}) }); }
  finally { if (timer !== null) clearTimeout(timer); }
}
async function readLiveSnapshot(url, timeoutMs, options = {}) {
  const response = await fetchTimed(url, { cache: 'no-store', credentials: 'omit', ...options }, timeoutMs);
  if (!response.ok) throw new Error('Live status HTTP ' + response.status);
  const data = await response.json();
  const maxAge = url === BACKUP_LIVE_URL ? BACKUP_MAX_AGE : MAX_AGE;
  if (!data || !data.channels || typeof data.channels !== 'object' || Array.isArray(data.channels) || !fresh(data.updatedAt, maxAge)) throw new Error('Invalid or stale snapshot');
  return { data, maxAge };
}
function expireChecks() {
  clearTimeout(expiryTimer);
  const now = Date.now();
  let next = Infinity;
  for (const check of channelChecks.values()) {
    if (check.expiresAt >= now) next = Math.min(next, check.expiresAt);
  }
  if (Number.isFinite(next)) expiryTimer = setTimeout(expireChecks, next - now + 1);
  render();
}
function showLiveSnapshot({ data, maxAge }) {
  // A partial outage must not replace a confirmed channel with an unknown one.
  // Keep the latest check per login, not the most recently assembled response.
  let confirmed = 0;
  for (const login of twitchLogins) {
    const row = data.channels[login];
    if (!['live', 'offline'].includes(row?.status) || !fresh(row.checkedAt, maxAge)) continue;
    confirmed++;
    const checkedAt = Date.parse(row.checkedAt);
    const previous = channelChecks.get(login);
    if (previous && (previous.checkedAt > checkedAt || (previous.checkedAt === checkedAt && previous.maxAge <= maxAge))) continue;
    channelChecks.set(login, {
      status: row.status, login, checkedAt, maxAge, expiresAt: Math.min(checkedAt, Date.parse(data.updatedAt)) + maxAge,
      game: row.status === 'live' && typeof row.game === 'string' ? row.game.trim() || undefined : undefined,
      viewers: row.status === 'live' ? row.viewers : undefined
    });
  }
  if (confirmed) liveLoading = false;
  expireChecks();
  return confirmed;
}
function stream(m) {
  const login = twitchLogin(m);
  if (!login) return null;
  const check = channelChecks.get(login);
  return check && check.expiresAt >= Date.now() ? check : { status: 'unknown', login };
}
function isLive(m) { return stream(m)?.status === 'live'; }
function statusLabel(m) {
  const s = stream(m);
  if (!s) return 'КАНАЛЫ АВТОРА';
  if (s.status === 'live') return 'В ЭФИРЕ · TWITCH';
  if (s.status === 'offline') return 'ОФЛАЙН · TWITCH';
  return liveLoading ? 'ПРОВЕРЯЕМ TWITCH' : 'СТАТУС НЕИЗВЕСТЕН';
}
function statusNode(m) { return el('span', 'status ' + (stream(m)?.status || ''), statusLabel(m)); }
function stamp(checks) {
  const times = checks.map(check => check?.checkedAt).filter(Number.isFinite);
  if (!times.length) return '';
  const time = ms => new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const first = time(Math.min(...times)), last = time(Math.max(...times));
  const label = checks.every(check => check?.maxAge === BACKUP_MAX_AGE) ? 'Резервная проверка в ' : 'Проверено в ';
  return label + (first === last ? first : first + '–' + last) + ' · местное время';
}
function externalLink(url, cls, label) {
  const node = el('a', cls, label);
  node.href = url; node.target = '_blank'; node.rel = 'noopener noreferrer'; return node;
}
function replaceWhenChanged(node, signature, build) {
  if (signatures.get(node) === signature) return;
  // Keep the keyboard on the same link if a status refresh reorders cards.
  const key = node.contains(document.activeElement) ? document.activeElement?.dataset.focusKey : null;
  node.replaceChildren(...build()); signatures.set(node, signature);
  if (key) Array.from(node.querySelectorAll('[data-focus-key]')).find(x => x.dataset.focusKey === key)?.focus({ preventScroll: true });
}
function stateSignature(list) { return list.map(m => { const s = stream(m); return [m.name, portraits.get(m.name), s?.status, s?.game, s?.viewers, liveLoading]; }); }

function airCard(m) {
  const s = stream(m), live = s?.status === 'live', direct = live || s?.status === 'unknown';
  const card = direct ? externalLink('https://www.twitch.tv/' + s.login, 'air-card') : el('a', 'air-card');
  if (!direct) card.href = profileHref(m);
  card.setAttribute('aria-label', (live ? 'Смотреть эфир ' : direct ? 'Открыть Twitch: ' : 'Познакомиться: ') + m.name);
  card.dataset.focusKey = 'air-' + m.name;
  card.style.setProperty('--member-color', color(m)); card.append(avatar(m));
  const info = el('div', 'air-identity');
  info.append(direct ? statusNode(m) : el('span', 'status', 'ЗНАКОМЬСЯ СО СТРИМЕРОМ'), el('h3', '', m.name));
  const details = direct && !live ? 'Открыть Twitch ↗' : s?.game || (m.genres || []).slice(0, 2).join(' · ');
  info.append(el('p', '', details || 'Открой канал автора'));
  const play = el('span', 'air-play'); play.append(icon(live ? 'play' : direct ? 'Twitch' : 'link'));
  card.append(info, play); decorateMini(card, m); return card;
}
function renderAir() {
  const active = published.filter(isLive);
  const eligible = published.filter(m => twitchLogin(m));
  const known = eligible.filter(m => ['live', 'offline'].includes(stream(m)?.status));
  $('navLive').hidden = !active.length; $('navLive').textContent = active.length;
  $('airTime').textContent = stamp(known.map(stream));
  const state = $('airStatus'); state.classList.toggle('live-count', active.length > 0);
  if (active.length) state.textContent = 'Сейчас в эфире: ' + active.length + (known.length < eligible.length ? ' · часть статусов недоступна' : ' · на Twitch');
  else if (liveLoading) state.textContent = 'Проверяем эфиры. Пока можно зайти на Twitch напрямую.';
  else if (!eligible.length) state.textContent = 'Знакомься с авторами и выбирай канал по душе.';
  else if (!known.length) state.textContent = 'Не удалось проверить эфиры. Открой канал на Twitch напрямую.';
  else if (known.length < eligible.length) state.textContent = 'Подтверждённых эфиров нет. Каналы с неизвестным статусом можно проверить на Twitch.';
  else state.textContent = 'Сейчас на Twitch перерыв. Самое время познакомиться с авторами.';
  const fallbackStart = published.length ? Math.floor(Date.now() / 86400000) * 3 % published.length : 0;
  const fallback = published.slice(fallbackStart).concat(published.slice(0, fallbackStart));
  const unchecked = fallback.filter(m => stream(m)?.status === 'unknown');
  const shown = active.length ? active : (unchecked.length ? unchecked : fallback).slice(0, 3);
  replaceWhenChanged($('airCards'), JSON.stringify([stateSignature(shown), !!active.length]), () => shown.length ? shown.map(airCard) : [el('div', 'empty', 'Авторы скоро появятся в каталоге.')]);
}

function makeCard(m) {
  const s = stream(m), live = isLive(m);
  const card = el('article', 'member' + (live ? ' is-live' : '')); card.style.setProperty('--member-color', color(m));
  const visual = el(m.draft ? 'div' : 'a', 'card-visual');
  if (!m.draft) { visual.href = profileHref(m); visual.setAttribute('aria-label', 'Открыть профиль ' + m.name); visual.dataset.focusKey = 'avatar-' + m.name; }
  const banner = el('span', 'mini-banner'); banner.setAttribute('aria-hidden', 'true');
  const badge = el('span', 'card-status'); badge.append(statusNode(m));
  visual.append(banner, avatar(m), badge); card.append(visual);
  const body = el('div', 'bodycard'), identity = el('div', 'identity-line'), heading = el('h3');
  if (m.draft) heading.textContent = m.name;
  else { const link = el('a', '', m.name); link.href = profileHref(m); link.dataset.focusKey = 'name-' + m.name; heading.append(link); }
  identity.append(heading);
  if (m.draft || isFriend(m) || (m.role && m.role !== 'Участник')) identity.append(el('span', 'role', m.draft ? 'Черновик' : isFriend(m) ? 'Друг Alt+F4' : m.role));
  body.append(identity);
  if (live) {
    const details = [typeof s.game === 'string' ? s.game : 'Прямой эфир'];
    if (Number.isInteger(s.viewers) && s.viewers >= 0) details.push('Зрителей: ' + s.viewers);
    body.append(el('p', 'card-game', details.join(' · ')));
  }
  body.append(el('p', 'description', m.description || 'Знакомься с автором на его канале.'));
  const tags = el('div', 'tags'), genres = m.genres || [];
  genres.slice(0, 3).forEach(g => tags.append(el('span', 'tag', g)));
  if (genres.length > 3) { const more = el('span', 'tag tag-more', '+' + (genres.length - 3)); more.title = genres.slice(3).join(', '); tags.append(more); }
  body.append(tags);
  const actions = el('div', 'card-actions');
  if (!m.draft) { const profile = el('a', 'card-profile', 'Узнать поближе'); profile.href = profileHref(m); profile.dataset.focusKey = 'profile-' + m.name; actions.append(profile); }
  const links = el('div', 'social-links');
  for (const l of m.links || []) {
    const url = safeUrl(l.url); if (!url) continue;
    const link = externalLink(url, 'social-link'); link.append(icon(l.platform));
    link.setAttribute('aria-label', m.name + ' — ' + l.platform); link.title = l.platform;
    link.dataset.focusKey = m.name + '-' + l.platform; links.append(link);
  }
  actions.append(links); body.append(actions); card.append(body); decorateMini(card, m); return card;
}
const genres = ['Все', ...new Set(members.flatMap(m => m.genres || []))];
function drawFilters() {
  const visible = showAllGenres ? genres : genres.slice(0, 7);
  $('moreGenres').hidden = genres.length <= 7;
  $('moreGenres').textContent = showAllGenres ? 'Свернуть' : 'Все жанры +' + (genres.length - 7);
  $('moreGenres').setAttribute('aria-expanded', String(showAllGenres));
  $('filters').replaceChildren(...visible.map(g => {
    const button = el('button', 'filter' + (!selectedMood && g === selectedGenre ? ' active' : ''), g);
    button.type = 'button'; button.setAttribute('aria-pressed', String(!selectedMood && g === selectedGenre));
    button.addEventListener('click', () => { selectedMood = null; selectedGenre = g; drawFilters(); render(); Array.from($('filters').children).find(x => x.textContent === g)?.focus({ preventScroll: true }); });
    return button;
  }));
  document.querySelectorAll('[data-mood]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mood === selectedMood)));
}
function resetFilters() {
  selectedGenre = 'Все'; selectedMood = null; $('search').value = ''; $('platform').value = 'all'; $('liveOnly').checked = false; drawFilters(); render();
}
function catalogMatches() {
  const q = $('search').value.trim().toLocaleLowerCase('ru'), platform = $('platform').value, liveOnly = $('liveOnly').checked;
  const filtered = members.filter(m => {
    const s = stream(m);
    const hay = [m.name, m.description, ...(m.genres || []), ...(m.games || []), s?.game].join(' ').toLocaleLowerCase('ru');
    const matchesGenre = selectedMood ? (m.genres || []).some(g => MOODS[selectedMood].genres.includes(g)) : selectedGenre === 'Все' || (m.genres || []).includes(selectedGenre);
    return (!q || hay.includes(q)) && (!liveOnly || s?.status === 'live') && matchesGenre && (platform === 'all' || (m.links || []).some(l => safeUrl(l.url) && l.platform === platform));
  });
  return { q, platform, liveOnly, filtered };
}
function renderCatalog() {
  const { q, platform, liveOnly, filtered } = catalogMatches();
  $('surprise').disabled = !filtered.some(m => !m.draft);
  $('surprise').title = $('surprise').disabled ? 'Нет подходящих стримеров. Измени фильтры.' : 'Случайный стример из выбранных';
  filtered.sort((a, b) => Number(isLive(b)) - Number(isLive(a)));
  const teamMatches = filtered.filter(m => !isFriend(m));
  const friendMatches = filtered.filter(isFriend);
  $('resultCount').textContent = 'Участники: ' + teamMatches.length + ' из ' + currentMembers.length + ' · Друзья: ' + friendMatches.length + ' из ' + friends.length + (selectedMood ? ' · ' + MOODS[selectedMood].label : '');
  $('resetFilters').hidden = !(q || platform !== 'all' || liveOnly || selectedGenre !== 'Все' || selectedMood);
  const signature = list => JSON.stringify([q, platform, liveOnly, selectedGenre, selectedMood, stateSignature(list)]);
  replaceWhenChanged($('friendCards'), signature(friendMatches), () => friendMatches.length
    ? friendMatches.map(makeCard)
    : [el('p', 'empty', friends.length ? 'Среди друзей нет совпадений с выбранными фильтрами.' : 'Здесь появятся карточки друзей сообщества.')]);
  replaceWhenChanged($('cards'), signature(teamMatches), () => {
    if (teamMatches.length) return teamMatches.map(makeCard);
    if (friendMatches.length) {
      const empty = el('div', 'empty'), link = el('a', 'text-link', 'Посмотреть в разделе «Друзья Alt+F4»');
      link.href = '#friends'; empty.append(el('p', '', 'Среди участников совпадений нет.'), link); return [empty];
    }
    const empty = el('div', 'empty'); empty.append(el('h3', '', liveOnly ? 'Подходящих эфиров пока нет' : 'Пока никого не нашли'), el('p', '', liveOnly ? 'Попробуй убрать фильтр эфиров — в каталоге есть другие авторы.' : 'Попробуй другой запрос или сбрось фильтры.'));
    const reset = el('button', 'button glass', 'Показать всех'); reset.type = 'button'; reset.addEventListener('click', () => { resetFilters(); $('search').focus(); }); empty.append(reset); return [empty];
  });
}
function render() { if (profileMode) renderProfileLive(); else { renderAir(); renderCatalog(); } }
async function refreshLive() {
  if (document.hidden || liveInFlight || manualInFlight) return;
  liveInFlight = true;
  try {
    await Promise.allSettled([
      readLiveSnapshot(LIVE_URL, 10000).then(showLiveSnapshot),
      readLiveSnapshot(BACKUP_LIVE_URL, 7000).then(showLiveSnapshot)
    ]);
  } finally {
    liveLoading = false; liveInFlight = false; render();
  }
}

function manualFeedback(message, error = false) {
  for (const id of ['checkFeedback', 'profileCheckFeedback']) {
    const node = $(id); if (!node) continue;
    node.textContent = message; node.hidden = !message; node.classList.toggle('is-error', error);
  }
}
function updateManualButtons() {
  for (const button of document.querySelectorAll('[data-manual-check]')) {
    const cooling = Date.now() < manualNextAt;
    button.disabled = manualInFlight || cooling;
    button.textContent = manualInFlight ? 'Проверяем…' : cooling ? 'Повторить через минуту' : 'Проверить сейчас';
  }
}
async function manualCheckLive() {
  if (manualInFlight || Date.now() < manualNextAt) return;
  if (!twitchLogins.length) return;
  manualInFlight = true; updateManualButtons(); manualFeedback('Проверяем эфиры Twitch…');
  try {
    const result = await readLiveSnapshot(LIVE_URL + '/refresh', 12000, { method: 'POST', referrerPolicy: 'no-referrer' });
    const known = showLiveSnapshot(result);
    manualFeedback(result.data.refreshed === false ? 'Данные уже проверены недавно. Следующая проверка — через несколько минут.'
      : known === twitchLogins.length ? 'Проверены все Twitch-каналы.' : 'Проверено ' + known + ' из ' + twitchLogins.length + ' каналов. Для остальных сохраняем только недавние данные.');
  } catch {
    try {
      const known = showLiveSnapshot(await readLiveSnapshot(BACKUP_LIVE_URL, 7000));
      if (!known) throw new Error('No confirmed backup checks');
      manualFeedback('Быстрая проверка недоступна. Используем последние подтверждённые статусы.');
    } catch { manualFeedback('Не удалось обновить статусы. Проверь канал на Twitch напрямую.', true); }
  }
  finally {
    manualNextAt = Date.now() + 60000;
    manualInFlight = false; updateManualButtons(); render();
    setTimeout(updateManualButtons, 60100);
  }
}

async function loadProfileAppearance(member) {
  try {
    const { fetchMemberTheme, applyTheme } = await import('./profile-theme.mjs?v=studio2');
    const result = await fetchMemberTheme(member.name);
    if (result && profileMember === member) applyTheme($('profile'), result.theme, result.images, { ...member, avatar: safeImage(member.avatar) });
  } catch { /* Customization is optional; basic profiles still work. */ }
}

function setupProfile() {
  $('home').hidden = true; $('profile').hidden = false;
  document.querySelectorAll('header a[href^="#"],footer a[href^="#"]').forEach(a => a.href = './index.html' + a.getAttribute('href'));
  profileMember = published.find(m => m.name === requestedProfile) || published.find(m => m.name.toLocaleLowerCase('ru') === requestedProfile.toLocaleLowerCase('ru')) || null;
  const friend = isFriend(profileMember);
  const root = $('profile'), back = el('a', 'profile-back', friend ? 'К друзьям Alt+F4' : 'Все стримеры'); back.href = friend ? './index.html#friends' : './index.html#streamers'; root.append(back);
  if (!profileMember) {
    document.title = 'Стример не найден — ALT+F4';
    const err = el('section', 'profile-error'); err.append(el('h1', '', 'Стример не найден'), el('p', '', 'Возможно, карточка скрыта, удалена или ник изменился.'));
    const link = el('a', 'button primary', 'Вернуться в каталог'); link.href = './index.html#streamers'; err.append(link); root.append(err); return;
  }
  const m = profileMember; document.title = m.name + (friend ? ' — друг Alt+F4' : ' — стример ALT+F4');
  const edit = el('a', 'profile-edit', 'Оформить свою страницу');
  edit.href = './editor.html';
  const tools = el('div', 'profile-tools'); tools.append(back, edit); root.append(tools);
  document.querySelector('meta[name="description"]').content = (m.description || m.name + (friend ? ' — друг Alt+F4' : ' — участник Alt+F4')).slice(0, 180);
  const hero = el('section', 'profile-hero'); hero.append(el('div', 'profile-banner'));
  const header = el('div', 'profile-header'); header.append(avatar(m));
  const identity = el('div', 'profile-identity'); identity.append(el('p', 'eyebrow', friend ? 'ДРУЗЬЯ / ALT+F4' : 'В ТВОЕЙ КОМПАНИИ / ALT+F4'), el('h1', '', m.name), el('p', '', friend ? 'Друг Alt+F4' : (m.role || 'Участник')));
  const share = el('div', 'profile-share'), button = el('button', 'button', 'Копировать ссылку'); button.type = 'button';
  const message = el('p', 'share-message'); message.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
    const url = new URL(profileHref(m), location.href).href;
    try { await navigator.clipboard.writeText(url); message.textContent = 'Ссылка скопирована.'; }
    catch {
      let field = share.querySelector('input');
      if (!field) { field = el('input'); field.readOnly = true; field.setAttribute('aria-label', 'Ссылка на страницу'); share.append(field); }
      field.value = url; field.focus(); field.select(); message.textContent = 'Выдели и скопируй ссылку.';
    }
  });
  share.append(button, message); header.append(identity, share); hero.append(header); root.append(hero);
  const grid = el('div', 'profile-grid'), bio = el('section', 'profile-panel'); bio.append(el('h2', '', 'Знакомься'), el('p', 'profile-desc', m.description || 'Описание пока не добавлено.'));
  const gamesTitle = el('h2', '', 'Во что играю'), games = el('div', 'profile-games');
  gamesTitle.hidden = games.hidden = !m.games?.length;
  (m.games || []).forEach(g => games.append(el('span', 'profile-game', g)));
  bio.append(gamesTitle, games);
  if (m.genres?.length) { bio.append(el('h2', '', 'Что найдёшь на канале')); const tags = el('div', 'tags'); m.genres.forEach(g => tags.append(el('span', 'tag', g))); bio.append(tags); }
  const channels = el('section', 'profile-panel'); channels.append(el('h2', '', 'Заходи на эфир'));
  const live = el('div', 'profile-live'); live.id = 'profileLive'; const links = el('div', 'profile-links'); links.id = 'profileLinks'; channels.append(live);
  if (twitchLogin(m)) {
    const check = el('button', 'check-live profile-check', 'Проверить сейчас'); check.type = 'button'; check.dataset.manualCheck = ''; check.title = 'По нажатию проверка обращается к сервису Alt+F4';
    check.addEventListener('click', manualCheckLive);
    const feedback = el('p', 'check-feedback'); feedback.id = 'profileCheckFeedback'; feedback.hidden = true; feedback.setAttribute('role', 'status');
    channels.append(check, feedback);
  }
  channels.append(links); grid.append(bio, channels); root.append(grid);
  loadProfileAppearance(m);
}
function renderProfileLive() {
  if (!profileMember) return;
  const m = profileMember, s = stream(m), live = $('profileLive');
  live.hidden = !s; live.replaceChildren();
  if (s) {
    live.append(statusNode(m));
    if (s.status === 'live') {
      if (typeof s.game === 'string' && s.game) live.append(el('p', '', s.game));
      if (Number.isInteger(s.viewers) && s.viewers >= 0) live.append(el('p', '', 'Зрителей: ' + s.viewers));
    } else if (s.status === 'unknown' && !liveLoading) live.append(el('p', '', 'Проверь эфир на самом канале.'));
    const time = stamp([s]); if (time) live.append(el('small', '', time));
  }
  replaceWhenChanged($('profileLinks'), JSON.stringify([isLive(m), m.links]), () => {
    const links = (m.links || []).map(l => {
      const url = safeUrl(l.url); if (!url) return null;
      const watch = isLive(m) && twitchLogin({ links: [l] }) === twitchLogin(m);
      const a = externalLink(url, 'profile-link' + (watch ? ' watch' : '')); a.append(icon(l.platform), document.createTextNode(watch ? 'Смотреть на Twitch' : l.platform)); a.dataset.focusKey = 'profile-' + l.platform; return a;
    }).filter(Boolean);
    return links.length ? links : [el('p', 'pending', 'Ссылки пока не добавлены.')];
  });
}

async function loadReleaseDates() {
  if (profileMode) return;
  try {
    const response = await fetchTimed('./releases.json', { cache: 'no-store', credentials: 'omit' }, 6000);
    if (!response.ok) return;
    const { weekStart, weekEnd } = await response.json();
    const [start, end] = [weekStart, weekEnd].map(value => new Date(value + 'T00:00:00Z'));
    if (end - start !== 6 * 86400000 || start.toISOString().slice(0, 10) !== weekStart || end.toISOString().slice(0, 10) !== weekEnd) return;
    const format = (date, year) => date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year, timeZone: 'UTC' });
    const from = start.getUTCMonth() === end.getUTCMonth() ? start.getUTCDate()
      : format(start, start.getUTCFullYear() === end.getUTCFullYear() ? undefined : 'numeric');
    const label = new Date().toLocaleDateString('sv-SE') > weekEnd ? 'Прошлый выпуск' : 'Релизы';
    $('releasesPromoDate').textContent = label + ' · ' + from + '–' + format(end, 'numeric');
  } catch { /* A missing weekly issue leaves the permanent Radar link intact. */ }
}

$('year').textContent = new Date().getFullYear();
$('memberCount').textContent = published.length;
$('communityCount').textContent = currentPublished.length + ' ' + ((currentPublished.length % 100 >= 11 && currentPublished.length % 100 <= 14) ? 'стримеров' : currentPublished.length % 10 === 1 ? 'стример' : [2, 3, 4].includes(currentPublished.length % 10) ? 'стримера' : 'стримеров') + ' — знакомься';
$('heroAvatars').replaceChildren(...currentPublished.slice(0, 4).map(m => avatar(m)));
$('draftNotice').hidden = !config.preview;
const hasTwitch = twitchLogins.length > 0;
$('checkLive').hidden = !hasTwitch; $('checkLive').dataset.manualCheck = '';
$('checkLive').addEventListener('click', manualCheckLive);
const platforms = [...new Set(members.flatMap(m => (m.links || []).filter(l => safeUrl(l.url)).map(l => l.platform)))];
$('platform').replaceChildren(new Option('Все площадки', 'all'), ...platforms.map(p => new Option(p, p)));
for (const [id, event] of [['search', 'input'], ['platform', 'change'], ['liveOnly', 'change']]) $(id).addEventListener(event, render);
$('resetFilters').addEventListener('click', () => { resetFilters(); $('search').focus(); });
$('moreGenres').addEventListener('click', () => { showAllGenres = !showAllGenres; if (!showAllGenres && !genres.slice(0, 7).includes(selectedGenre)) selectedGenre = 'Все'; drawFilters(); render(); });
document.querySelectorAll('[data-mood]').forEach(button => button.addEventListener('click', () => {
  const mood = button.dataset.mood; if (!MOODS[mood]) return;
  selectedMood = mood; selectedGenre = 'Все'; $('search').value = ''; $('platform').value = 'all'; $('liveOnly').checked = false;
  drawFilters(); render(); $('catalogTitle').tabIndex = -1; $('catalogTitle').focus({ preventScroll: true }); $('streamers').scrollIntoView({ block: 'start' });
}));
$('surprise').addEventListener('click', () => {
  const eligible = profileMode ? published.filter(m => m !== profileMember) : catalogMatches().filtered.filter(m => !m.draft);
  const live = eligible.filter(isLive); const pool = live.length ? live : eligible;
  if (pool.length) location.href = profileHref(pool[Math.floor(Math.random() * pool.length)]);
});
function closeMenu() { $('mobileNav').hidden = true; $('menuToggle').setAttribute('aria-expanded', 'false'); $('menuToggle').setAttribute('aria-label', 'Открыть меню'); }
$('menuToggle').addEventListener('click', () => {
  const open = $('mobileNav').hidden; $('mobileNav').hidden = !open; $('menuToggle').setAttribute('aria-expanded', String(open)); $('menuToggle').setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
});
$('mobileNav').querySelectorAll('a').forEach(a => a.addEventListener('click', closeMenu));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('mobileNav').hidden) { closeMenu(); $('menuToggle').focus(); } });
drawFilters();
if (profileMode) { setupProfile(); $('surprise').disabled = !published.some(m => m !== profileMember); }
render(); refreshLive();
loadReleaseDates();
loadPortraits();
setInterval(refreshLive, 120000);
// Re-evaluate freshness after returning to a suspended tab, before the next fetch.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { render(); refreshLive(); loadPortraits(); }
});
