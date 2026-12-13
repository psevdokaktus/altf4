// Disabled in releases.js until the bot has been configured and tested.
export async function mountSuggestions(days, service) {
  if (!window.HTMLDialogElement || !HTMLDialogElement.prototype.showModal) return;
  const endpoint = new URL(service);
  if (endpoint.protocol !== 'https:' || endpoint.origin !== service) return;
  const response = await fetch(service + '/catalog', {
    cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(6000)
  });
  if (!response.ok) return;
  const { bot, streamers, games } = await response.json();
  if (typeof bot !== 'string' || !/^[a-z][a-z0-9_]{1,28}bot$/i.test(bot) ||
      !Array.isArray(streamers) || !Array.isArray(games) || !streamers.length ||
      streamers.some(name => typeof name !== 'string' || !/^[a-z0-9_]{2,25}$/i.test(name))) return;

  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = new URL('suggestions.css', import.meta.url).href;
  document.head.append(style);
  const dialog = document.createElement('dialog');
  dialog.className = 'suggest-dialog';
  dialog.setAttribute('aria-labelledby', 'suggest-title');
  dialog.setAttribute('aria-describedby', 'suggest-notice');
  dialog.innerHTML = `
    <p class="eyebrow">ПРЕДЛОЖИТЬ СТРИМЕРУ</p>
    <h2 id="suggest-title"></h2>
    <label for="suggest-author">Кому предложить игру?</label>
    <select id="suggest-author" autofocus><option value="" disabled selected>Выбери стримера</option></select>
    <p id="suggest-notice">Напиши боту в Telegram до 300 знаков. После твоего подтверждения текст и твой @ник или имя из Telegram увидят участники общей темы «Игры от зрителей». Это не личное сообщение.</p>
    <div class="suggest-controls">
      <a class="button primary" target="_blank" rel="noopener noreferrer" aria-disabled="true">Перейти в Telegram ↗</a>
      <button type="button">Отмена</button>
    </div>`;
  const select = dialog.querySelector('select');
  const next = dialog.querySelector('a');
  for (const name of streamers) select.add(new Option(name, name));
  let appId;
  select.addEventListener('change', () => {
    if (!streamers.includes(select.value)) return;
    next.href = 'https://t.me/' + bot + '?start=' + appId + '-' + select.value;
    next.removeAttribute('aria-disabled');
  });
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  next.addEventListener('click', () => { if (next.hasAttribute('href')) dialog.close(); });
  for (const steam of days.querySelectorAll('.release-steam')) {
    const id = steam.pathname.match(/^\/app\/([1-9]\d{0,9})\//)?.[1];
    const title = steam.closest('.release-card')?.querySelector('.release-cover-title')?.textContent;
    if (!id || !title || !games.some(game => game?.id === id && game.title === title)) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'suggest-button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.textContent = 'Предложить стримеру';
    button.setAttribute('aria-label', button.textContent + ': ' + title);
    button.addEventListener('click', () => {
      appId = id;
      dialog.querySelector('h2').textContent = title;
      select.value = '';
      next.removeAttribute('href');
      next.setAttribute('aria-disabled', 'true');
      dialog.showModal();
    });
    const row = document.createElement('div');
    row.className = 'suggest-row';
    steam.replaceWith(row);
    row.append(steam, button);
  }
  document.body.append(dialog);
}
