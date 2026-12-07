import { DEFAULT_THEME, apiBase, applyTheme, fetchMemberTheme, validMember, validTheme } from './profile-theme.mjs';

const $ = id => document.getElementById(id);
const SLOTS = ['banner', 'background', 'sticker'];
const MAX_UPLOAD = 1_500_000;
let code = '', member = '', theme = { ...DEFAULT_THEME }, images = {};
let temporaryUrls = [];

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('is-error', error);
}
function url(path) { return apiBase() + '/v1/' + path; }
async function call(path, options = {}) {
  const headers = { ...options.headers, Authorization: 'Bearer ' + code };
  const response = await fetch(url(path), { ...options, headers, signal: AbortSignal.timeout(20000), cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Ошибка сервиса (' + response.status + ').');
  return body;
}
function currentTheme() {
  return { accent: $('accent').value, tagline: $('tagline').value.trim(),
    bannerPosition: $('bannerPosition').value, stickerPosition: $('stickerPosition').value };
}
function fillTheme(value) {
  theme = validTheme(value) ? value : { ...DEFAULT_THEME };
  for (const key of ['accent', 'tagline', 'bannerPosition', 'stickerPosition']) $(key).value = theme[key];
}
function preview() {
  const draft = currentTheme();
  if (validTheme(draft)) applyTheme($('preview'), draft, images);
}
function releaseUrls() {
  temporaryUrls.forEach(src => URL.revokeObjectURL(src)); temporaryUrls = [];
}
async function login(privateCode) {
  code = privateCode.trim();
  if (!apiBase()) { status('Редактор ещё не подключён к сервису. Администратор завершает настройку.', true); return; }
  status('Проверяем код…');
  try {
    const result = await call('me');
    const published = (window.ALT_F4?.members || []).some(m => m.name === result.member && !m.draft);
    if (!validMember(result.member) || !published) throw new Error('Для этой страницы пока нет опубликованного профиля.');
    member = result.member;
    $('code').value = '';
    $('loginForm').hidden = true; $('editor').hidden = false;
    $('memberName').textContent = member;
    $('previewName').textContent = member;
    $('viewProfile').href = './index.html?streamer=' + encodeURIComponent(member);
    fillTheme(result.theme);
    const current = await fetchMemberTheme(member);
    images = current?.images || {};
    preview();
    status('Редактор открыт. Ты можешь менять только свою страницу.');
  } catch (error) {
    code = '';
    status(error.message || 'Не удалось открыть редактор.', true);
  }
}
function logout() {
  code = ''; member = ''; images = {}; releaseUrls();
  $('editor').hidden = true; $('loginForm').hidden = false; status('Ты вышел из редактора.');
}

// Re-encoding via canvas strips EXIF/location metadata and limits dimensions and upload size.
async function compressedWebp(file, slot) {
  if (file.size > 15_000_000) throw new Error('Файл больше 15 МБ. Выбери изображение поменьше.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Поддерживаются только PNG, JPG и WebP.');
  const bitmap = await createImageBitmap(file);
  try {
    const max = slot === 'banner' ? [1920, 1080] : slot === 'background' ? [1600, 1200] : [700, 700];
    let scale = Math.min(1, max[0] / bitmap.width, max[1] / bitmap.height);
    for (let attempt = 0; attempt < 4; attempt++) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', attempt ? 0.72 : 0.85));
      if (blob?.type === 'image/webp' && blob.size <= MAX_UPLOAD) return blob;
      scale *= 0.7;
    }
    throw new Error('Не удалось уменьшить картинку до 1,5 МБ. Выбери другую.');
  } finally { bitmap.close(); }
}

$('loginForm').addEventListener('submit', event => { event.preventDefault(); login($('code').value); });
$('logout').addEventListener('click', logout);
for (const key of ['accent', 'tagline', 'bannerPosition', 'stickerPosition']) $(key).addEventListener('input', preview);
$('themeForm').addEventListener('submit', async event => {
  event.preventDefault();
  const draft = currentTheme();
  if (!validTheme(draft)) { status('Проверь поля оформления.', true); return; }
  status('Сохраняем оформление…');
  try { const result = await call('theme', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) });
    theme = result.theme; status('Стиль сохранён. На сайте изменения появятся примерно в течение минуты.');
  } catch (error) { status(error.message || 'Не удалось сохранить.', true); }
});

for (const slot of SLOTS) {
  $(slot + 'File').addEventListener('change', async event => {
    const input = event.target, file = input.files?.[0];
    if (!file || !member) return;
    input.disabled = true; status('Готовим и загружаем изображение…');
    try {
      const blob = await compressedWebp(file, slot);
      await call('image/' + slot, { method: 'PUT', headers: { 'Content-Type': 'image/webp' }, body: blob });
      const local = URL.createObjectURL(blob); temporaryUrls.push(local); images[slot] = local;
      preview(); status('Изображение загружено. На сайте появится примерно в течение минуты.');
    } catch (error) { status(error.message || 'Не удалось загрузить изображение.', true); }
    finally { input.disabled = false; input.value = ''; }
  });
  document.querySelector('[data-remove="' + slot + '"]').addEventListener('click', async () => {
    if (!member) return;
    status('Удаляем изображение…');
    try { await call('image/' + slot, { method: 'DELETE' });
      delete images[slot]; preview(); status('Изображение убрано. На сайте обновится примерно в течение минуты.');
    } catch (error) { status(error.message || 'Не удалось удалить изображение.', true); }
  });
}

if (!apiBase()) status('Редактор ещё не подключён к сервису. Администратор завершает настройку.', true);
