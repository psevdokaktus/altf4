export const DEFAULT_THEME = Object.freeze({
  accent: '#ceff63', tagline: '', bannerPosition: 'center', stickerPosition: 'right',
  scheme: 'graphite', pattern: 'none', frame: 'classic', shape: 'soft', font: 'classic',
  bannerSize: 'medium', stickerSize: 'medium', panel: 'solid', shade: 85, bio: '', games: []
});
export const SLOTS = ['avatar', 'banner', 'background', 'sticker'];

const choices = {
  bannerPosition: ['top', 'center', 'bottom'], stickerPosition: ['left', 'right'],
  scheme: ['graphite', 'midnight', 'berry', 'forest', 'sunset'],
  pattern: ['none', 'grid', 'dots', 'stripes'], frame: ['classic', 'accent', 'glow'],
  shape: ['soft', 'circle', 'square'], font: ['classic', 'wide', 'mono'],
  bannerSize: ['medium', 'small', 'large'], stickerSize: ['medium', 'small', 'large'],
  panel: ['solid', 'glass']
};

export function apiBase() {
  try {
    const url = new URL(window.ALT_F4_PROFILE_API);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return url.origin;
  } catch { /* The editor is not connected yet. */ }
  return null;
}
export function validMember(name) { return typeof name === 'string' && /^[a-zA-Z0-9_]{1,32}$/.test(name); }

export function validTheme(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const theme = { ...DEFAULT_THEME, ...value };
  return typeof value.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.accent) &&
    typeof theme.tagline === 'string' && theme.tagline.length <= 130 && !/[\u0000-\u001f\u007f]/.test(theme.tagline) &&
    typeof theme.bio === 'string' && theme.bio.length <= 500 && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(theme.bio) &&
    Array.isArray(theme.games) && theme.games.length <= 8 && theme.games.every(game =>
      typeof game === 'string' && game.trim() && game.length <= 48 && !/[\u0000-\u001f\u007f]/.test(game)) &&
    Number.isInteger(theme.shade) && theme.shade >= 35 && theme.shade <= 95 &&
    Object.entries(choices).every(([key, options]) => options.includes(theme[key]));
}

export function normalizeTheme(value) {
  const result = { ...DEFAULT_THEME };
  if (validTheme(value)) for (const key of Object.keys(result)) result[key] = value[key] ?? result[key];
  return result;
}

export function applyTheme(root, value, images = {}, member = {}) {
  if (!root || !validTheme(value)) return;
  const theme = normalizeTheme(value);
  root.classList.add('profile-themed');
  for (const key of Object.keys(choices)) root.dataset[key] = theme[key];
  root.style.setProperty('--profile-accent', theme.accent);
  root.style.setProperty('--profile-shade', theme.shade + '%');
  root.style.setProperty('--profile-banner-position', theme.bannerPosition);
  root.classList.toggle('has-profile-background', !!images.background);
  for (const slot of ['background', 'banner']) {
    const property = '--profile-' + slot + '-image';
    if (images[slot]) root.style.setProperty(property, 'url("' + images[slot] + '")');
    else root.style.removeProperty(property);
  }
  const identity = root.querySelector('.profile-identity');
  if (identity) {
    let tagline = identity.querySelector('.profile-tagline');
    if (!tagline) { tagline = document.createElement('p'); tagline.className = 'profile-tagline'; identity.append(tagline); }
    tagline.textContent = theme.tagline;
    tagline.hidden = !theme.tagline;
  }
  const avatar = root.querySelector('.profile-header > .avatar');
  if (avatar) {
    const src = images.avatar || member.avatar;
    let photo = avatar.querySelector('img');
    if (src && photo?.getAttribute('src') !== src) {
      photo = new Image();
      photo.alt = '';
      photo.onerror = () => {
        photo.onerror = () => photo.remove();
        if (images.avatar && member.avatar && src !== member.avatar) photo.src = member.avatar;
        else photo.remove();
      };
      photo.src = src;
      avatar.replaceChildren(member.name?.slice(0, 2).toUpperCase() || '', photo);
    } else if (!src) photo?.remove();
  }
  const hero = root.querySelector('.profile-hero');
  if (hero) {
    let sticker = hero.querySelector('.profile-sticker');
    if (images.sticker) {
      if (!sticker) { sticker = new Image(); sticker.alt = ''; sticker.decoding = 'async'; hero.append(sticker); }
      sticker.className = 'profile-sticker sticker-' + theme.stickerPosition;
      if (sticker.getAttribute('src') !== images.sticker) sticker.src = images.sticker;
    } else sticker?.remove();
  }
  const bio = root.querySelector('.profile-desc');
  if (bio) bio.textContent = theme.bio || member.description || 'Описание пока не добавлено.';
  const games = root.querySelector('.profile-games');
  if (games) {
    const list = theme.games.length ? theme.games : (member.games || []);
    games.hidden = !list.length;
    games.previousElementSibling.hidden = !list.length;
    games.replaceChildren(...list.map(text => {
      const item = document.createElement('span'); item.className = 'profile-game'; item.textContent = text; return item;
    }));
  }
}

export async function timedFetch(url, options = {}, ms = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await fetch(url, { ...options, credentials: 'omit', signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

export async function fetchImages(member) {
  const base = apiBase(), images = {};
  if (!base || !validMember(member)) return images;
  await Promise.all(SLOTS.map(slot => new Promise(resolve => {
    const image = new Image();
    const finish = () => { clearTimeout(timer); image.onload = image.onerror = null; resolve(); };
    const timer = setTimeout(finish, 6000);
    image.onload = () => { images[slot] = image.src; finish(); };
    image.onerror = finish;
    image.src = base + '/v1/image/' + encodeURIComponent(member) + '/' + slot;
  })));
  return images;
}

export async function fetchMemberTheme(member) {
  const base = apiBase();
  if (!base || !validMember(member)) return null;
  const [value, images] = await Promise.all([
    timedFetch(base + '/v1/theme/' + encodeURIComponent(member))
      .then(response => response.ok ? response.json() : null).catch(() => null),
    fetchImages(member)
  ]);
  return { theme: normalizeTheme(value), images };
}
