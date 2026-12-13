(() => {
  'use strict';

  // Empty until the separate bot and its forum topic have been verified.
  const suggestionService = 'https://altf4-game-suggestions.kserbinin30.workers.dev';

  const $ = id => document.getElementById(id);
  const days = $('releaseDays');
  const menu = $('mobileNav');
  const toggle = $('menuToggle');
  const dayFormat = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
  const fullFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });

  function closeMenu() {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Открыть меню');
  }
  toggle.addEventListener('click', () => {
    const open = menu.hidden;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
  });
  menu.querySelectorAll('a').forEach(link => link.addEventListener('click', closeMenu));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menu.hidden) { closeMenu(); toggle.focus(); }
  });
  $('year').textContent = new Date().getFullYear();

  function dateFromISO(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Дата указана неверно');
    const date = new Date(`${value}T00:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error('Дата указана неверно');
    return date;
  }

  function checkGame(game, start, end) {
    if (!game || typeof game.title !== 'string' || !game.title.trim() ||
        typeof game.genre !== 'string' || !game.genre.trim() ||
        typeof game.description !== 'string' || !game.description.trim()) throw new Error('Неполная карточка игры');
    dateFromISO(game.date);
    if (game.date < start || game.date > end) throw new Error('Релиз не входит в неделю');
    try {
      const steam = new URL(game.steam);
      const image = new URL(game.screenshot);
      const appId = steam.pathname.match(/^\/app\/(\d+)\//)?.[1];
      if (steam.protocol !== 'https:' || steam.hostname !== 'store.steampowered.com' || !appId ||
          image.protocol !== 'https:' || image.hostname !== 'shared.akamai.steamstatic.com' ||
          !image.pathname.startsWith(`/store_item_assets/steam/apps/${appId}/`) ||
          !/\/ss_[a-f0-9]+\.1920x1080\.jpg$/.test(image.pathname)) throw new Error('Недопустимая ссылка');
    } catch { throw new Error('Некорректная ссылка Steam или кадра'); }
  }

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function card(game, first) {
    const article = element('article', 'release-card');
    const cover = element('a', 'release-cover');
    cover.href = game.steam;
    cover.target = '_blank';
    cover.rel = 'noopener noreferrer';
    cover.setAttribute('aria-label', `${game.title} — открыть в Steam`);
    const image = element('img');
    image.src = game.screenshot;
    image.alt = `Кадр из игры ${game.title}`;
    image.width = 1920;
    image.height = 1080;
    image.loading = first ? 'eager' : 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => { image.hidden = true; cover.classList.add('image-unavailable'); }, { once: true });
    cover.append(image, element('span', 'release-cover-date', fullFormat.format(dateFromISO(game.date))), element('span', 'release-cover-title', game.title));

    const info = element('div', 'release-info');
    const tags = element('div', 'release-tags');
    tags.append(element('span', '', game.genre));
    if (game.earlyAccess) tags.append(element('span', 'early-access', 'Ранний доступ'));
    const steamLink = element('a', 'release-steam', 'Открыть в Steam ↗');
    steamLink.href = game.steam;
    steamLink.target = '_blank';
    steamLink.rel = 'noopener noreferrer';
    info.append(tags, element('p', '', game.description), steamLink);
    article.append(cover, info);
    return article;
  }

  function render(issue) {
    const start = dateFromISO(issue.weekStart);
    const end = dateFromISO(issue.weekEnd);
    const updated = dateFromISO(issue.updatedAt);
    if (end.getTime() - start.getTime() !== 6 * 86400000 || !Array.isArray(issue.games) || !issue.games.length) throw new Error('Неверные данные недели');
    const unique = new Set();
    issue.games.forEach(game => {
      checkGame(game, issue.weekStart, issue.weekEnd);
      if (unique.has(game.steam)) throw new Error('Повтор игры');
      unique.add(game.steam);
    });

    $('weekRange').textContent = `${String(start.getUTCDate()).padStart(2, '0')} / ${String(end.getUTCDate()).padStart(2, '0')}`;
    $('weekMonth').textContent = start.getUTCMonth() === end.getUTCMonth()
      ? `${monthFormat.format(start)} ${end.getUTCFullYear()}`
      : `${monthFormat.format(start)} — ${monthFormat.format(end)} ${end.getUTCFullYear()}`;
    $('issueMeta').textContent = `${issue.games.length} ${issue.games.length === 1 ? 'игра' : issue.games.length < 5 ? 'игры' : 'игр'} · проверено ${fullFormat.format(updated)}`;

    const today = new Date().toLocaleDateString('sv-SE');
    if (today > issue.weekEnd) {
      const warning = $('issueMessage');
      warning.textContent = 'Неделя этой подборки закончилась. Новую подборку ещё готовим; перед покупкой проверь актуальную дату в Steam.';
      warning.hidden = false;
    }

    const grouped = new Map();
    [...issue.games].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'ru')).forEach(game => {
      if (!grouped.has(game.date)) grouped.set(game.date, []);
      grouped.get(game.date).push(game);
    });
    const fragment = document.createDocumentFragment();
    let first = true;
    for (const [dateText, games] of grouped) {
      const date = dateFromISO(dateText);
      const section = element('section', 'release-day');
      const head = element('div', 'release-day-head');
      const labels = element('div');
      const heading = element('h3', '', dayFormat.format(date));
      labels.append(heading, element('p', '', `${monthFormat.format(date)} ${date.getUTCFullYear()}`));
      head.append(element('span', 'release-day-num', String(date.getUTCDate()).padStart(2, '0')), labels);
      const grid = element('div', 'release-grid');
      for (const game of games) { grid.append(card(game, first)); first = false; }
      section.append(head, grid);
      fragment.append(section);
    }
    days.replaceChildren(fragment);
    $('releaseNote').hidden = false;
    if (suggestionService) {
      import('./suggestions.mjs').then(({ mountSuggestions }) => mountSuggestions(days, suggestionService))
        .catch(() => { /* An optional service must never block the release list. */ });
    }
  }

  fetch('releases.json', { cache: 'no-store' })
    .then(response => { if (!response.ok) throw new Error('Подборка недоступна'); return response.json(); })
    .then(render)
    .catch(() => {
      $('issueMeta').textContent = 'Подборка временно недоступна';
      const message = $('issueMessage');
      message.textContent = 'Не удалось загрузить список игр. Обнови страницу чуть позже.';
      message.classList.add('is-error');
      message.hidden = false;
    });
})();
