import { apiBase, applyTheme, timedFetch, validMember, validTheme } from './profile-theme.mjs?v=studio2';

// A member can appear in both grids. Share in-flight and resolved reads for
// this page only; don't repeat them on each keystroke or Twitch refresh.
const base = apiBase();
const cache = new Map(), queue = [];
let busy = 0;
function readOnce(path, read) {
  if (!cache.has(path)) {
    cache.set(path, new Promise(resolve => {
      queue.push(async () => {
        busy++;
        try { resolve(await read(base + '/v1/' + path)); }
        catch { resolve(null); }
        finally { busy--; queue.shift()?.(); }
      });
      if (busy < 3) queue.shift()();
    }));
  }
  return cache.get(path);
}

function artwork(name, slot) {
  return readOnce('image/' + name + '/' + slot, async url => {
    const response = await timedFetch(url);
    if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== 'image/webp') return null;
    const blob = await response.blob();
    if (blob.size > 1.5 * 1024 * 1024) return null;
    const src = URL.createObjectURL(blob);
    const image = new Image();
    image.src = src;
    try { await image.decode(); return src; }
    catch { URL.revokeObjectURL(src); return null; }
  });
}

async function personalize(card, member) {
  const name = member.name;
  const theme = await readOnce('theme/' + name, async url => {
    const response = await timedFetch(url);
    return response.ok ? response.json() : null;
  });
  if (!card.isConnected || !validTheme(theme)) return;
  // The full page and miniatures share profile validation, defaults, CSS
  // variables and data attributes. Avatars still use the public revision index.
  applyTheme(card, theme);
  const description = card.querySelector('.description');
  if (description) {
    if (theme.bio) description.textContent = theme.bio;
    if (theme.tagline) {
      const tagline = document.createElement('span');
      tagline.className = 'profile-tagline';
      tagline.textContent = theme.tagline;
      description.prepend(tagline);
    }
  }
  if (navigator.connection?.saveData) return;
  const visual = card.querySelector('.card-visual');
  const banner = await artwork(name, 'banner');
  if (!card.isConnected) return;
  if (banner) {
    card.style.setProperty('--profile-banner-image', 'url("' + banner + '")');
    card.classList.add('has-mini-banner');
  }
  if (!visual) return; // Compact on-air rows don't need background or sticker downloads.
  const [background, sticker] = await Promise.all([artwork(name, 'background'), artwork(name, 'sticker')]);
  if (!card.isConnected) return;
  if (background) {
    card.style.setProperty('--profile-background-image', 'url("' + background + '")');
    card.classList.add('has-profile-background');
  }
  if (sticker) {
    const art = new Image();
    art.src = sticker; art.alt = ''; art.className = 'mini-sticker';
    visual.append(art);
    card.classList.add('has-mini-sticker');
  }
}

const waiting = new Map();
const observer = typeof IntersectionObserver === 'function' && new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting && target.isConnected) continue;
    const member = waiting.get(target);
    waiting.delete(target); observer.unobserve(target);
    if (target.isConnected && member) personalize(target, member);
  }
}, { rootMargin: '180px 0px' });

export function watchMini(card, member) {
  if (!base || !validMember(member.name)) return;
  if (!observer) return personalize(card, member);
  // A filter can remove cards that never entered the viewport.
  for (const node of waiting.keys()) {
    if (!node.isConnected) { observer.unobserve(node); waiting.delete(node); }
  }
  waiting.set(card, member);
  observer.observe(card);
}
