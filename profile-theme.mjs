export const DEFAULT_THEME = Object.freeze({
  accent: '#ceff63', tagline: '', bannerPosition: 'center', stickerPosition: 'right'
});

export function apiBase() {
  try {
    const url = new URL(window.ALT_F4_PROFILE_API);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return url.origin;
  } catch { /* The editor is not connected yet. */ }
  return null;
}

export function validMember(name) { return /^[a-zA-Z0-9_]{1,32}$/.test(name); }

export function validTheme(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    typeof value.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.accent) &&
    typeof value.tagline === 'string' && value.tagline.length <= 130 && !/[\u0000-\u001f\u007f]/.test(value.tagline) &&
    ['top', 'center', 'bottom'].includes(value.bannerPosition) &&
    ['left', 'right'].includes(value.stickerPosition);
}

export function applyTheme(root, theme, images = {}) {
  if (!root || !validTheme(theme)) return;
  root.classList.add('profile-themed');
  root.style.setProperty('--profile-accent', theme.accent);
  root.style.setProperty('--profile-banner-position', theme.bannerPosition);
  root.classList.toggle('has-profile-background', !!images.background);
  if (images.background) root.style.setProperty('--profile-background-image', `url("${images.background}")`);
  else root.style.removeProperty('--profile-background-image');
  if (images.banner) root.style.setProperty('--profile-banner-image', `url("${images.banner}")`);
  else root.style.removeProperty('--profile-banner-image');
  const identity = root.querySelector('.profile-identity');
  if (identity) {
    let tagline = identity.querySelector('.profile-tagline');
    if (!tagline) { tagline = document.createElement('p'); tagline.className = 'profile-tagline'; identity.append(tagline); }
    tagline.textContent = theme.tagline;
    tagline.hidden = !theme.tagline;
  }
  const hero = root.querySelector('.profile-hero');
  if (hero) {
    hero.querySelector('.profile-sticker')?.remove();
    if (images.sticker) {
      const sticker = document.createElement('img');
      sticker.className = 'profile-sticker ' + (theme.stickerPosition === 'left' ? 'sticker-left' : 'sticker-right');
      sticker.src = images.sticker; sticker.alt = ''; sticker.decoding = 'async';
      hero.append(sticker);
    }
  }
}

function existingImage(src) {
  return new Promise(resolve => {
    const image = new Image();
    let finished = false;
    const finish = result => {
      if (finished) return;
      finished = true; clearTimeout(timer);
      image.onload = image.onerror = null;
      resolve(result);
    };
    const timer = setTimeout(() => { image.src = ''; finish(null); }, 4000);
    image.onload = () => finish(src);
    image.onerror = () => finish(null);
    image.src = src;
  });
}

export async function fetchMemberTheme(member) {
  const base = apiBase();
  if (!base || !validMember(member)) return null;
  const url = base + '/v1/theme/' + encodeURIComponent(member);
  let theme = DEFAULT_THEME;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (response.ok) {
      const data = await response.json();
      if (validTheme(data)) theme = data;
    }
  } catch { /* Render the familiar profile when the API is offline. */ }
  const images = {};
  await Promise.all(['banner', 'background', 'sticker'].map(async slot => {
    const src = await existingImage(base + '/v1/image/' + encodeURIComponent(member) + '/' + slot);
    if (src) images[slot] = src;
  }));
  return { theme, images };
}
