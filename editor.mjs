import { DEFAULT_THEME, SLOTS, apiBase, applyTheme, fetchImages, normalizeTheme, timedFetch, validMember, validTheme } from './profile-theme.mjs?v=studio2';

const $ = id => document.getElementById(id);
const palettes = {
  graphite: ['Графит', '#35343f', '#ceff63'], midnight: ['Ночь', '#293677', '#8cc9ff'],
  berry: ['Ягода', '#672e66', '#f2a8ff'], forest: ['Лес', '#1a5149', '#7ceac4'],
  sunset: ['Закат', '#79352e', '#ffb078']
};
const slotNames = { avatar: 'аватарку', banner: 'баннер', background: 'фон', sticker: 'декор' };
const fields = Object.keys(DEFAULT_THEME).filter(key => key !== 'scheme');
const pending = new Map();
let code = '', member = null, saved = null, originals = {}, scheme, busy = false;

function status(message, error = false) {
  const node = member ? $('status') : $('loginStatus');
  node.textContent = message;
  node.classList.toggle('is-error', error);
}
async function call(path, options = {}) {
  const headers = { ...options.headers, Authorization: 'Bearer ' + code };
  let response;
  try {
    response = await timedFetch(apiBase() + '/v1/' + path, { ...options, headers, cache: 'no-store' }, 25000);
  } catch {
    throw new Error('Не удалось связаться с сервисом. Проверь подключение и повтори попытку.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.member) throw new Error(body?.error || 'Не удалось получить ответ от сервиса.');
  if (member && body.member !== member.name) throw new Error('Профиль изменился. Войди заново.');
  return body;
}

function draft() {
  const result = { ...DEFAULT_THEME, scheme };
  for (const key of fields) result[key] = $(key).value.trim();
  result.shade = Number(result.shade);
  result.games = [...new Set(result.games.split('\n').map(game => game.trim()).filter(Boolean))];
  return result;
}
function fill(theme) {
  scheme = theme.scheme;
  for (const key of fields) $(key).value = key === 'games' ? theme.games.join('\n') : theme[key];
}
function dirty() {
  return !!member && (pending.size > 0 || JSON.stringify(draft()) !== JSON.stringify(saved));
}
function updateActions() {
  $('fields').disabled = $('logout').disabled = busy;
  $('save').disabled = $('undo').disabled = busy || !dirty();
}
function setBusy(value) { busy = value; updateActions(); }
function showTab(id) {
  if (id !== 'identity') showMode('preview');
  for (const button of document.querySelectorAll('[data-tab]')) {
    const active = button.dataset.tab === id;
    button.setAttribute('aria-pressed', String(active));
    $(button.dataset.tab).hidden = !active;
  }
}
function showMode(id) {
  for (const button of document.querySelectorAll('[data-mode]')) {
    const active = button.dataset.mode === id;
    button.setAttribute('aria-pressed', String(active));
    $(button.dataset.mode).hidden = !active;
  }
}
function choosePalette(key) {
  scheme = key;
  $('accent').value = palettes[key][2];
  refresh();
}
for (const [key, [name, swatch, pick]] of Object.entries(palettes)) {
  const button = document.createElement('button');
  button.type = 'button'; button.dataset.schemeKey = key;
  button.append(document.createElement('i'), name);
  button.style.setProperty('--swatch', swatch); button.style.setProperty('--pick', pick);
  button.addEventListener('click', () => choosePalette(key));
  $('palettes').append(button);
}
for (const button of document.querySelectorAll('[data-tab]')) button.addEventListener('click', () => showTab(button.dataset.tab));
for (const button of document.querySelectorAll('[data-mode]')) button.addEventListener('click', () => showMode(button.dataset.mode));
for (const row of document.querySelectorAll('[data-row]')) {
  const slot = row.dataset.row;
  const thumb = new Image(); thumb.alt = ''; thumb.hidden = true; thumb.id = slot + 'Thumb';
  const input = document.createElement('input');
  input.type = 'file'; input.hidden = true; input.id = slot + 'File';
  input.accept = 'image/png,image/jpeg,image/webp';
  const choose = document.createElement('button');
  choose.type = 'button'; choose.className = 'button glass'; choose.dataset.choose = slot;
  choose.textContent = 'Выбрать ' + slotNames[slot];
  const remove = document.createElement('button');
  remove.type = 'button'; remove.className = 'plain remove'; remove.dataset.remove = slot;
  remove.textContent = 'Убрать'; remove.setAttribute('aria-label', 'Убрать ' + slotNames[slot]);
  row.append(thumb, input, choose, remove);
}
function tags(container, names, className = 'tag') {
  container.replaceChildren(...names.map(name => {
    const tag = document.createElement('span'); tag.className = className; tag.textContent = name; return tag;
  }));
}
function initPreview() {
  for (const id of ['memberName', 'previewName', 'cardName']) $(id).textContent = member.name;
  $('viewProfile').href = './index.html?streamer=' + encodeURIComponent(member.name);
  $('previewRole').textContent = member.role || 'Участник';
  $('cardRole').textContent = member.role && member.role !== 'Участник' ? member.role : '';
  $('cardDescription').textContent = member.description || 'Знакомься с автором на его канале.';
  $('genreTitle').hidden = !member.genres?.length;
  tags($('previewGenres'), member.genres || []);
  const genres = (member.genres || []).slice(0, 3);
  if (member.genres?.length > 3) genres.push('+' + (member.genres.length - 3));
  tags($('cardGenres'), genres);
  tags($('channels'), (member.links || []).map(link => link.platform), 'profile-link');
  $('bio').placeholder = member.description || 'Чем запоминаются твои эфиры?';
  $('games').placeholder = member.games?.join('\n') || 'По одной игре в строке';
  for (const node of document.querySelectorAll('.avatar')) node.textContent = member.name.slice(0, 2).toUpperCase();
}
function drawPortrait(src) {
  for (const target of [$('editPhoto'), $('previewCard').querySelector('.avatar'), $('previewCard').querySelector('.card-visual')]) {
    const backdrop = target.classList.contains('card-visual');
    const old = target.querySelector(backdrop ? '.backdrop' : 'img');
    if (!src) { old?.remove(); continue; }
    if (old?.getAttribute('src') === src) continue;
    const img = new Image(); img.alt = ''; img.src = src;
    if (backdrop) img.className = 'backdrop';
    img.onerror = () => img.remove();
    old?.remove(); target.prepend(img);
  }
}
function refresh(announce = true) {
  const theme = draft(), images = { ...originals };
  for (const [slot, change] of pending) images[slot] = change?.url;
  for (const slot of SLOTS) {
    document.querySelector('[data-remove="' + slot + '"]').hidden = !images[slot];
    if (slot === 'avatar') continue;
    const thumb = $(slot + 'Thumb');
    thumb.hidden = !images[slot];
    if (thumb.hidden) thumb.removeAttribute('src');
    else if (thumb.getAttribute('src') !== images[slot]) thumb.src = images[slot];
  }
  for (const button of $('palettes').children) button.setAttribute('aria-pressed', String(scheme === button.dataset.schemeKey));
  $('shadeValue').textContent = theme.shade + '%';
  $('accentHex').textContent = theme.accent.toUpperCase();
  for (const key of ['bio', 'tagline']) $(key + 'Count').textContent = $(key).value.length + ' / ' + $(key).maxLength;
  const valid = validTheme(theme);
  if (valid) applyTheme($('preview'), theme, images, member);
  drawPortrait(images.avatar || member.avatar);
  updateActions();
  if (!valid) status('Проверь текст и список игр. Допустимо до 8 игр по 48 символов в каждой строке.', true);
  else if (announce) status(dirty() ? 'Правки видны только тебе. Сохрани их для публикации.' : 'Всё сохранено.');
}

function release(url) { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); }
function discard() {
  for (const image of pending.values()) release(image?.url);
  pending.clear();
}
function stage(slot, blob) {
  release(pending.get(slot)?.url);
  if (blob) pending.set(slot, { blob, url: URL.createObjectURL(blob) });
  else if (originals[slot]) pending.set(slot, null);
  else pending.delete(slot);
  refresh();
}
$('themeForm').addEventListener('input', event => { if (event.target.type !== 'file' && member) refresh(); });
$('defaults').addEventListener('click', () => {
  const { bio, games, tagline } = draft();
  fill({ ...DEFAULT_THEME, bio, games, tagline });
  refresh();
});
$('undo').addEventListener('click', () => { discard(); fill(saved); refresh(); status('Вернули сохранённый вариант.'); });
window.addEventListener('beforeunload', event => {
  if (dirty()) { event.preventDefault(); event.returnValue = ''; }
});
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('login').disabled) return;
  if (!apiBase()) return status('Сервис профилей пока недоступен.', true);
  code = $('code').value.trim();
  $('login').disabled = true;
  status('Открываем профиль…');
  try {
    const result = await call('me');
    const profile = window.ALT_F4?.members?.find(m => m.name === result.member && !m.draft);
    if (!validMember(result.member) || !profile) throw new Error('Для этого кода нет опубликованного профиля.');
    if (result.editorVersion !== 2) throw new Error('Редактор обновляется. Повтори вход через несколько минут.');
    originals = await fetchImages(profile.name);
    member = profile;
    saved = normalizeTheme(result.theme);
    $('code').value = '';
    $('welcome').hidden = true; $('editor').hidden = false;
    initPreview(); fill(saved); showTab('identity'); showMode('preview'); refresh(false);
    status('Открыт твой профиль. Изменения появятся на сайте после сохранения.');
  } catch (error) {
    member = null; code = ''; $('welcome').hidden = false; $('editor').hidden = true;
    status(error.message || 'Не удалось открыть редактор.', true);
  } finally { $('login').disabled = false; }
});
$('logout').addEventListener('click', () => {
  if (dirty() && !confirm('Выйти и отменить несохранённые правки?')) return;
  discard(); Object.values(originals).forEach(release);
  member = null; code = ''; saved = null; originals = {};
  $('editor').hidden = true; $('welcome').hidden = false;
  $('themeForm').reset(); $('code').value = '';
  $('previewCard').querySelector('.backdrop')?.remove();
  status('Ты вышел из редактора.'); $('code').focus();
});

$('themeForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !dirty()) return;
  const theme = draft();
  if (!validTheme(theme)) { showTab('identity'); refresh(); return; }
  setBusy(true);
  let partial = false;
  try {
    for (const [slot, change] of pending) {
      status('Обновляем ' + slotNames[slot] + '…');
      await call('image/' + slot, change ? {
        method: 'PUT', body: change.blob, headers: { 'Content-Type': 'image/webp' }
      } : { method: 'DELETE' });
      release(originals[slot]);
      if (change) originals[slot] = change.url;
      else delete originals[slot];
      pending.delete(slot); partial = true;
    }
    if (JSON.stringify(theme) !== JSON.stringify(saved)) {
      status('Сохраняем оформление…');
      const result = await call('theme', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(theme) });
      saved = normalizeTheme(result.theme);
      fill(saved);
    }
    refresh(false);
    status('Сохранено. На сайте правки появятся примерно через минуту.');
  } catch (error) {
    status((partial ? 'Часть изменений уже сохранена. ' : '') + error.message + ' Остальные правки можно сохранить повторно.', true);
  } finally { setBusy(false); }
});

// Only the cropped/re-encoded file is submitted. Original photographs stay in the browser.
async function decode(file) {
  if (file.size > 15_000_000) throw new Error('Выбери файл до 15 МБ.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Нужна картинка в формате PNG, JPG или WebP.');
  const src = URL.createObjectURL(file), image = new Image();
  try {
    image.src = src;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    return image;
  } catch { throw new Error('Не удалось открыть картинку. Проверь файл или выбери другой.'); }
  finally { URL.revokeObjectURL(src); }
}
async function encode(source, slot) {
  const [width, height] = [source.naturalWidth || source.width, source.naturalHeight || source.height];
  const [maxWidth, maxHeight] = { avatar: [512, 512], banner: [1920, 1080], background: [1600, 1200], sticker: [700, 700] }[slot];
  let scale = Math.min(1, maxWidth / width, maxHeight / height);
  const limit = slot === 'avatar' ? 256000 : 1500000;
  const canvas = document.createElement('canvas');
  for (let attempt = 0; attempt < 5; attempt++) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', attempt ? .72 : .88));
    if (!blob || blob.type !== 'image/webp') throw new Error('Браузер не смог сохранить WebP. Открой редактор в свежей версии Chrome или Firefox.');
    if (blob.size <= limit) return blob;
    scale *= .8;
  }
  throw new Error('Не удалось уменьшить картинку. Попробуй файл поменьше.');
}

const canvas = $('cropView'), ctx = canvas.getContext('2d'), size = canvas.width;
let cropImage, x, y, ratio, pointer;
function drawCrop() {
  const width = cropImage.naturalWidth * ratio, height = cropImage.naturalHeight * ratio;
  x = Math.max(size - width, Math.min(0, x));
  y = Math.max(size - height, Math.min(0, y));
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cropImage, x, y, width, height);
  $('scaleValue').textContent = $('zoom').value + '%';
}
function beginCrop(image) {
  cropImage = image; $('zoom').value = 100;
  ratio = size / Math.min(image.naturalWidth, image.naturalHeight);
  x = (size - image.naturalWidth * ratio) / 2;
  y = (size - image.naturalHeight * ratio) / 2;
  drawCrop(); $('crop').showModal(); canvas.focus();
}
$('zoom').addEventListener('input', () => {
  const next = size / Math.min(cropImage.naturalWidth, cropImage.naturalHeight) * Number($('zoom').value) / 100;
  x = size / 2 + (x - size / 2) * next / ratio;
  y = size / 2 + (y - size / 2) * next / ratio;
  ratio = next; drawCrop();
});
canvas.addEventListener('pointerdown', event => {
  if (!event.isPrimary) return;
  canvas.setPointerCapture(event.pointerId);
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
canvas.addEventListener('pointermove', event => {
  if (event.pointerId !== pointer?.id) return;
  const scale = size / canvas.getBoundingClientRect().width;
  x += (event.clientX - pointer.x) * scale; y += (event.clientY - pointer.y) * scale;
  pointer.x = event.clientX; pointer.y = event.clientY;
  drawCrop();
});
canvas.addEventListener('lostpointercapture', () => { pointer = null; });
canvas.addEventListener('keydown', event => {
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (!dir) return;
  event.preventDefault(); x += dir[0] * 8; y += dir[1] * 8; drawCrop();
});
$('crop').addEventListener('close', () => {
  cropImage = pointer = null; ctx.clearRect(0, 0, size, size);
});
$('cancelCrop').addEventListener('click', () => $('crop').close());
$('useCrop').addEventListener('click', async () => {
  setBusy(true);
  const frame = document.createElement('canvas');
  frame.width = frame.height = size;
  frame.getContext('2d').drawImage(canvas, 0, 0);
  $('crop').close();
  try { stage('avatar', await encode(frame, 'avatar')); }
  catch (error) { status(error.message, true); }
  finally { setBusy(false); }
});

for (const slot of SLOTS) {
  const input = $(slot + 'File');
  document.querySelector('[data-choose="' + slot + '"]').addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files?.[0]; input.value = '';
    if (!file || !member || busy) return;
    setBusy(true);
    try {
      const image = await decode(file);
      if (slot === 'avatar') beginCrop(image);
      else stage(slot, await encode(image, slot));
    } catch (error) { status(error.message || 'Не удалось подготовить изображение.', true); }
    finally { setBusy(false); }
  });
  document.querySelector('[data-remove="' + slot + '"]').addEventListener('click', () => stage(slot, null));
}
