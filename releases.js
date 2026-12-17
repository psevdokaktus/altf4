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
    if (game.date < start || game.date > end) throw new Error('Дата вне выпуска');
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


  function safeLink(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null}catch{return null}}
  function external(label,url){const a=element('a','radar-link',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a}
  function makeArt(item,n){if(!safeLink(item.image))return null;const im=element('img','news-art'); im.src=item.image;im.alt='';im.loading=n<2?'eager':'lazy';im.decoding='async';im.width=640;im.height=340;im.addEventListener('error',()=>im.hidden=true,{once:true});return im}
  function headlines(items=[]){const out=$('headlineList');for(const [n,it] of items.entries()){if(!it.title||!safeLink(it.source))continue;const box=element('article','news-card');const im=makeArt(it,n);if(im)box.append(im);box.append(element('span','chip',it.type+' · '+it.platform),element('h3','',it.title),element('span','radar-date',it.dateLabel),element('p','',it.description),external('Подробнее ↗',it.source));if(n<4)out.append(box);else {let details=out.parentElement.querySelector('.more-news');if(!details){details=element('details','more-news');details.append(element('summary','','Ещё события выпуска ('+(items.length-4)+')'),element('div','radar-highlights'));out.after(details)}details.querySelector('div').append(box)}}}
  const sar=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Saratov',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});

  const budgetCaps=[300,500,1000,2000];
  const rubles=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:0,maximumFractionDigits:2});
  const getPriceRub=it=>it.priceRegion==='RU' && Number.isFinite(it.priceRub) && it.priceRub>=0 ? it.priceRub : null;
  let previousDealsView=null;
  function renderOffers(items,filter,asOf){
    const target=$('offerList');
    const lists={now:[],soon:[],check:[],ended:[]};
    const now=asOf??Date.now();
    const cap=filter.budget==='all'?null:Number(filter.budget);
    for(const it of items){
      if(!it || !it.title || !safeLink(it.source) || (filter.store!=='all' && it.store!==filter.store)) continue;
      const a=Date.parse(it.start), b=Date.parse(it.end);
      if((it.end&&!Number.isFinite(b)) || (it.start&&!Number.isFinite(a))) continue;
      const key=Number.isFinite(b)&&now>=b?'ended':Number.isFinite(a)&&now<a?'soon':it.scheduled?'check':'now';
      const priceRub=getPriceRub(it);
      const eligible=key==='now' && Number.isFinite(b) && priceRub!==null;
      if(cap!==null && (!eligible || priceRub>cap)) continue;
      lists[key].push({it,eligible,priceRub});
    }
    const view=JSON.stringify([filter.store,filter.budget,lists]);
    if(view===previousDealsView) return;
    previousDealsView=view;
    const frag=document.createDocumentFragment();
    let matches=0;
    for(const [key,caption] of Object.entries({now:'Уже действует',soon:'Анонсировано',check:'Наступил срок анонса: проверьте цену',ended:'Завершилось'})){
      if(!lists[key].length)continue;
      matches+=lists[key].length;
      const group=element('section','offer-group '+key);
      group.append(element('h3','',caption));
      const grid=element('div','offer-grid');
      for(const {it,eligible,priceRub} of lists[key]){
        const e=element('article','offer-card');
        const chips=element('div','offer-chip-row');
        chips.append(element('span','chip',it.store+' · '+it.region));
        const tag=eligible?budgetCaps.find(n=>priceRub<=n):null;
        if(tag) chips.append(element('span','offer-budget-tag','До '+rubles.format(tag)));
        e.append(chips,element('h4','',it.title));
        const priceInfo=eligible || key==='ended' ? priceRub : null;
        const offerValue=[it.value,priceInfo===null?null:rubles.format(priceInfo)].filter(Boolean).join(' · ');
        if(offerValue) e.append(element('strong','',(it.scheduled&&key==='soon'?'Анонс: ':it.scheduled?'По анонсу: ':'')+offerValue));
        e.append(element('p','',it.description));
        let dates=it.dateLabel||''; if(!dates)dates=(it.start?'С '+sar.format(Date.parse(it.start)):'')+(it.end?' до '+sar.format(Date.parse(it.end)):'');
        if(dates)e.append(element('span','offer-status',dates));
        const links=element('div','radar-links');
        links.append(external(it.cta||'Источник ↗',it.source));
        if(safeLink(it.shop)&&it.shop!==it.source)links.append(external('В магазин ↗',it.shop));
        e.append(links);grid.append(e);
      }
      group.append(grid);frag.append(group);
    }
    const count='Найдено предложений: '+matches;
    if($('offerCount').textContent!==count) $('offerCount').textContent=count;
    if(!matches){
      const empty=element('div','offer-empty');
      empty.append(element('p','',cap!==null?'Нет действующих предложений с подтверждённой ценой до '+rubles.format(cap)+' для выбранного магазина.':'Для выбранного магазина в этом выпуске пока нет предложений.'));
      if(filter.store!=='all' || cap!==null){
        const reset=element('button','','Сбросить фильтры');reset.type='button';
        reset.addEventListener('click',filter.reset);empty.append(reset);
      }
      frag.append(empty);
    }
    target.replaceChildren(frag);
  }
  function setupOfferFilters(offers){
    const stores=[...document.querySelectorAll('#offers [data-store]')];
    const budgets=[...document.querySelectorAll('#offers [data-budget]')];
    const filter={store:'all',budget:'all',reset:()=>{
      filter.store='all';filter.budget='all';apply();
      budgets.find(b=>b.dataset.budget==='all').focus();
    }};
    const apply=()=>{
      stores.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.store===filter.store)));
      budgets.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.budget===filter.budget)));
      renderOffers(offers,filter);
    };
    stores.forEach(b=>b.addEventListener('click',()=>{filter.store=b.dataset.store;apply()}));
    budgets.forEach(b=>b.addEventListener('click',()=>{filter.budget=b.dataset.budget;apply()}));
    apply();
    if(offers.length)setInterval(apply,60000);
  }
  function render(issue){
    const start=dateFromISO(issue.weekStart),end=dateFromISO(issue.weekEnd),updated=dateFromISO(issue.updatedAt);
    const span=(end-start)/86400000;if(![6,13].includes(span)||!Array.isArray(issue.games))throw new Error('Некорректный период');
    const seen=new Set(),games=issue.games.filter(g=>{try{checkGame(g,issue.weekStart,issue.weekEnd);const id=new URL(g.steam).pathname.match(/^\/app\/(\d+)\//)[1];if(seen.has(id))return false;seen.add(id);return true}catch{return false}});
    $('weekRange').textContent=start.getUTCDate()+' / '+end.getUTCDate();$('weekMonth').textContent=monthFormat.format(start)+' '+end.getUTCFullYear();
    $('issueMeta').textContent='Игр в календаре: '+games.length+' · проверено '+fullFormat.format(updated);
    const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Saratov'});if(today>issue.weekEnd){$('issueMessage').hidden=false;$('issueMessage').textContent='Выпуск завершён. Даты и цены проверяйте на странице магазина.'}
    const groups=new Map();for(const g of games.sort((a,b)=>a.date.localeCompare(b.date)||a.title.localeCompare(b.title,'ru'))){if(!groups.has(g.date))groups.set(g.date,[]);groups.get(g.date).push(g)}
    const fragment=document.createDocumentFragment();let week=-1,first=true;const nav=$('weekLinks');
    for(const [dateText,entries] of groups){const d=dateFromISO(dateText);const idx=Math.floor((d-start)/(7*86400000));
      if(idx!==week){week=idx;const f=new Date(+start+idx*7*86400000),l=new Date(+f+6*86400000),label=f.getUTCDate()+'–'+fullFormat.format(l),id='radar-week-'+(idx+1);const h=element('h3','radar-week',label);h.id=id;fragment.append(h);const jump=element('a','',label);jump.href='#'+id;nav.append(jump)}
      const section=element('section','release-day'),hd=element('div','release-day-head'),lab=element('div');lab.append(element('h4','',dayFormat.format(d)),element('p','',monthFormat.format(d)+' '+d.getUTCFullYear()));hd.append(element('span','release-day-num',String(d.getUTCDate()).padStart(2,'0')),lab);const grid=element('div','release-grid');for(const g of entries){grid.append(card(g,first));first=false}section.append(hd,grid);fragment.append(section);}
    days.replaceChildren(fragment);$('releaseNote').hidden=false;
    headlines(Array.isArray(issue.highlights)?issue.highlights:[]);
    setupOfferFilters(Array.isArray(issue.offers)?issue.offers:[]);
    if(window.__ALT_PREVIEW__){document.querySelectorAll('a[href^="index.html"]').forEach(a=>a.href='https://psevdokaktus.github.io/altf4/'+a.getAttribute('href'))}
    if(suggestionService){import('./suggestions.mjs').then(({mountSuggestions})=>mountSuggestions(days,suggestionService)).catch(()=>{});}
  }
  Promise.resolve().then(()=>window.__RADAR_EMBEDDED__||fetch('releases.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()})).then(render).catch(()=>{ $('issueMeta').textContent='Подборка временно недоступна';$('issueMessage').hidden=false;$('issueMessage').textContent='Не удалось загрузить список. Пожалуйста, обнови страницу.';});
})();
