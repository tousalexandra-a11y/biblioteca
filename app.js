'use strict';
const VERSION = 11; // se ve en el menú; subir junto con APP en sw.js
const $ = s => document.querySelector(s), main = $('#main'), sheet = $('#sheet'), box = $('#body');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim();
const STATES = {leido: 'Leído', medias: 'A medias', porleer: 'En casa, sin leer', deseo: 'Lista de deseos'};
const score = b => Number.isInteger(b.score) && b.score >= 0 && b.score <= 5 ? b.score : null; // null: sin puntuar
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const month = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const PRIO = {3: 'Alta', 2: 'Media', 1: 'Baja'};
const TYPES = {frase: 'Frase', nota: 'Nota', referencia: 'Referencia'};
const GENRES = ['Novela', 'Ensayo', 'Biografía', 'Poesía', 'Teatro', 'Cómic', 'Negocios', 'Autoayuda', 'Otro'];
const COLORS = ['#b20101', '#042044', '#8a6f3c', '#2b2b28', '#6b1414', '#3f4a5c', '#66655b', '#7a5230'];

/* ---------- Datos: viven en este dispositivo (IndexedDB) ---------- */
let books = [], notes = [], idb;
const openDB = () => new Promise((ok, ko) => {
  const r = indexedDB.open('biblioteca', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('books', {keyPath: 'id'}); r.result.createObjectStore('notes', {keyPath: 'id'}); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
});
const tx = (store, mode, fn) => new Promise((ok, ko) => {
  const t = idb.transaction(store, mode), r = fn(t.objectStore(store));
  t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => ko(t.error);
});
const listOf = s => s === 'books' ? books : notes;
async function put(store, item) {
  await tx(store, 'readwrite', o => o.put(item));
  const l = listOf(store), i = l.findIndex(x => x.id === item.id);
  i < 0 ? l.push(item) : l[i] = item;
}
async function del(store, id) {
  await tx(store, 'readwrite', o => o.delete(id));
  const l = listOf(store), i = l.findIndex(x => x.id === id);
  if (i >= 0) l.splice(i, 1);
}
const guard = fn => async (...a) => {
  try { return await fn(...a); } catch (e) { console.error(e); toast('No se ha podido guardar. Revisa el espacio libre del iPhone.'); }
};

/* ---------- Portadas ---------- */
const timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
let applePath = 0, googleOff = false;
// Apple admite unas 20 consultas por minuto: se apuntan las últimas para no pasarse, también entre una apertura y otra
let calls = []; try { calls = JSON.parse(localStorage.getItem('apple')) || []; } catch {}
const recent = () => (calls = calls.filter(t => Date.now() - t < 60000 && t <= Date.now())).length;
const note = () => { recent(); calls.push(Date.now()); try { localStorage.setItem('apple', JSON.stringify(calls)); } catch {} };
async function slot() { while (recent() >= 15) await sleep(Math.min(3000, calls[0] + 60100 - Date.now())); await sleep(250); }
// En el iPhone, Apple desvía /search a otra app en algunas consultas: se prueban varias direcciones del mismo buscador
// y se recuerda la que contesta.
const APPLE = ['https://itunes.apple.com/search?', 'https://itunes.apple.com//search?', 'https://itunes.apple.com/WebObjects/MZStoreServices.woa/ws/wsSearch?'];
function appleAsk(base, q) { // JSONP, como documenta Apple
  return new Promise((ok, ko) => {
    const cb = 'ap' + uid(), s = document.createElement('script');
    const end = f => v => { clearTimeout(t); s.remove(); window[cb] = () => {}; f(v); };
    const t = setTimeout(() => end(ko)(Error('sin respuesta')), 7000);
    window[cb] = end(d => ok((d.results || []).filter(r => r.trackName).map(r => ({title: r.trackName, author: r.artistName || '',
      cover: String(r.artworkUrl100 || '').replace(/\/\d+x\d+bb/, '/600x600bb')}))));
    s.onerror = () => end(ko)(Error('bloqueado o desviado')); note();
    s.src = base + new URLSearchParams({term: q, entity: 'ebook', country: 'es', limit: 12, callback: cb});
    document.head.append(s);
  });
}
async function apple(q) {
  let err;
  for (const i of [applePath, ...APPLE.keys()].filter((x, n, l) => l.indexOf(x) === n)) {
    try { const l = await appleAsk(APPLE[i], q); applePath = i; return l; } catch (e) { err = e; }
  }
  throw err;
}
async function openlib(q) {
  const r = await fetch('https://openlibrary.org/search.json?' + new URLSearchParams({q, lang: 'es', limit: 12, fields: 'title,author_name,cover_i,editions,editions.title,editions.cover_i'}), {signal: timeout(9000)});
  if (!r.ok) throw Error(r.status);
  return (await r.json()).docs.map(d => {
    const e = d.editions?.docs?.[0] || {}, id = e.cover_i > 0 ? e.cover_i : d.cover_i;
    return {title: e.title || d.title, author: (d.author_name || [])[0] || '', cover: id > 0 ? `https://covers.openlibrary.org/b/id/${id}-L.jpg` : ''};
  });
}
async function google(q) {
  const r = await fetch('https://www.googleapis.com/books/v1/volumes?' + new URLSearchParams({q, country: 'ES', maxResults: 10}), {signal: timeout(9000)});
  if (!r.ok) throw Error(r.status);
  return ((await r.json()).items || []).map(({volumeInfo: v}) => ({title: v.title, author: (v.authors || [])[0] || '',
    cover: (v.imageLinks?.thumbnail || '').replace('http:', 'https:').replace('&edge=curl', '')}));
}
// Pregunta a todos a la vez. «partial» recibe lo que va llegando; si «enough» se cumple, no espera a los lentos.
function search(q, {partial, enough} = {}) {
  const from = [apple, openlib, ...(googleOff ? [] : [google])], lists = []; let left = from.length, fails = 0, ok = false, end = false;
  const merge = () => {
    const seen = new Set(), out = [];
    for (const b of lists.flat()) {
      if (!b?.title) continue;
      const k = b.cover || norm(b.title + b.author);
      if (!seen.has(k)) { seen.add(k); out.push(b); }
    }
    return out;
  };
  return new Promise(done => from.forEach((ask, i) => ask(q).then(l => { lists[i] = l; if (!i) ok = true; }, e => { fails++; if (ask === google && e.message === '429') googleOff = true; }).then(() => {
    left--; if (end) return; const out = merge();
    if (!left || enough?.(out)) { end = true; done({failed: fails === from.length, out, apple: ok}); } else if (out.length) partial?.(out);
  })));
}
const words = s => norm(s).split(' ').filter(w => w.length > 2);
function matches(b, r) { // 3: título y autor; 2: con subtítulo; 1: título casi igual; 0: no es
  const a = norm(b.title), t = norm(r.title), wa = words(b.author), wr = words(r.author);
  if (!a || !t || !wa.some(w => wr.includes(w))) return 0; // sin autor que coincida no se elige sola
  if (a === t || norm(r.title.split(/[:(]/)[0]) === norm(b.title.split(/[:(]/)[0])) return 3;
  if (t.startsWith(a + ' ')) return 2;
  const x = words(a), y = words(t);
  return x.length > 2 && x.filter(w => y.includes(w)).length / x.length >= .75 ? 1 : 0;
}
const sleep = ms => new Promise(ok => setTimeout(ok, Math.max(0, ms)));
const bestCover = (b, l, min) => { for (let n = 3; n >= min; n--) { const hit = l.find(x => x.cover && matches(b, x) === n); if (hit) return hit.cover; } return ''; };
async function findCover(b) { // cover: '' si no hay; sure: el catálogo principal ha contestado; null: sin conexión
  if (!words(b.author).length) return {cover: '', sure: true}; // hay muchos libros con el mismo título: mejor que la elija la persona
  let sure = true;
  for (const q of [`${b.title} ${b.author}`, b.title, `${b.title.split(/[,:(]/)[0]} ${surname(b.author)}`]) {
    await slot();
    const r = await search(q.trim(), {enough: l => bestCover(b, l, 3)}), c = bestCover(b, r.out, 1);
    if (c) return {cover: c, sure: true};
    if (r.failed) return null;
    sure &&= r.apple;
  }
  return {cover: '', sure};
}
const TRIED = 3; // al mejorar el buscador se sube este número y se reintentan las que faltan
const NEVER = 99; // portada quitada a mano: no se vuelve a buscar sola
let busy = false;
const skipped = new Set();
const work = (text, retry) => { const w = $('#work'); w.hidden = !text; w.innerHTML = text ? `<span>${esc(text)}</span>${retry ? '<button class="txt" data-check>Ver qué falla</button><button class="txt" data-retry>Reintentar</button>' : ''}` : ''; };
const pending = () => books.filter(b => !b.cover && (+b.tried || 0) < TRIED && !skipped.has(b.id));
let lastError = '';
async function fillCovers() { // completa en segundo plano las portadas que falten
  if (busy || !pending().length) return;
  if (!navigator.onLine) return work('Sin conexión: las portadas se buscarán después.', true);
  busy = true; let got = 0, done = 0, unsure = 0, stop = false, quick = true;
  const save = async (id, data) => { const now = books.find(b => b.id === id); if (now && !now.cover) { await put('books', {...now, ...data}); if (data.cover) { got++; render(); } } };
  try {
    let l;
    while ((l = pending()).length) {
      work(`Buscando portadas: ${done + 1} de ${done + l.length}${got ? ` · ${got} ${got === 1 ? 'encontrada' : 'encontradas'}` : ''}${recent() >= 15 ? ' · pausa de unos segundos' : ''}`);
      // Primera vuelta: una consulta rápida por libro, para que las fáciles salgan enseguida
      const easy = quick && l.find(b => b.quick !== TRIED && words(b.author).length);
      if (easy) {
        await slot();
        try {
          const c = bestCover(easy, await apple(`${easy.title} ${easy.author}`), 2);
          if (c) done++;
          await save(easy.id, c ? {cover: c, tried: TRIED} : {quick: TRIED});
          if (!byId(easy.id)) continue;
        } catch (e) { lastError = `Apple: ${e?.message}`; if (recent() > 12) { work('El catálogo pide esperar un momento. Sigo enseguida…'); await sleep(20000); } else quick = false; }
        continue;
      }
      // Segunda vuelta: las difíciles, con más consultas y en todos los catálogos
      const next = l[0], r = await findCover(next);
      if (!r) { stop = true; lastError = 'ningún catálogo responde'; break; }
      done++; if (!r.sure) unsure++;
      skipped.add(next.id);
      if (r.cover || r.sure) await save(next.id, {cover: r.cover, tried: TRIED});
    }
  } catch (e) { console.error(e); lastError = String(e?.message || e); stop = true; } finally { busy = false; }
  if (stop) work('No he podido terminar de buscar las portadas.', true);
  else if (unsure) work(`${got} portadas encontradas. Un catálogo no ha respondido.`, true);
  else { work(''); if (done > 1) toast(`${got} de ${done} portadas encontradas`); }
}
async function retryCovers() {
  if (busy) return toast('Ya las estoy buscando. Deja la app abierta.');
  skipped.clear(); const l = books.filter(b => !b.cover);
  for (const b of l) await put('books', {...b, tried: 0, quick: 0});
  if (!l.length) return toast('Todos tienen portada');
  fillCovers();
}
const safe = u => /^(https:\/\/|data:image\/)/.test(u || '') ? u : '';
function cover(b) {
  const c = COLORS[[...norm(b.title)].reduce((n, x) => n + x.charCodeAt(0), 0) % COLORS.length];
  return `<span class="cv" style="--c:${c}"><b>${esc(b.title)}</b><u>${esc(b.author)}</u>${safe(b.cover) ? `<img src="${esc(b.cover)}" alt="" loading="lazy">` : ''}</span>`;
}
document.addEventListener('error', e => { if (e.target.matches?.('.cv img')) e.target.remove(); }, true);
document.addEventListener('load', e => { if (e.target.matches?.('.cv img') && e.target.naturalWidth < 10) e.target.remove(); }, true);
async function photo(file) {
  const url = URL.createObjectURL(file), img = new Image();
  try {
    img.src = url; await img.decode();
    const k = Math.min(1, 600 / img.naturalWidth), c = document.createElement('canvas');
    c.width = img.naturalWidth * k; c.height = img.naturalHeight * k;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .8);
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- Pantallas ---------- */
const ui = {tab: 'libros', libros: '', deseos: '', notas: '', cifras: '', q: '', sort: {libros: 'new', deseos: 'prio'}};
const noFilter = () => ({score: [], genre: [], year: [], author: '', notes: false});
let F = noFilter();
const nFilters = () => !!ui.libros + F.score.length + F.genre.length + F.year.length + !!F.author + F.notes;
const has = (l, v) => !l.length || l.includes(v || '-'); // '-' es «sin dato»
const passes = b => has(F.score, b.state === 'porleer' || score(b) === null ? '' : String(score(b))) && has(F.genre, norm(b.genre))
  && has(F.year, b.state === 'leido' ? (b.finished || '').slice(0, 4) : '') && (!F.author || norm(b.author) === F.author) && (!F.notes || notes.some(n => n.book === b.id));
const found = b => !ui.q || norm([b.title, b.author, b.genre, b.from, b.why].join(' ')).includes(norm(ui.q));
const SORTS = {libros: {new: 'Recientes', score: 'Mejor nota', title: 'Título', author: 'Autor'}, deseos: {prio: 'Prioridad', new: 'Recientes', title: 'Título'}};
const TITLES = {libros: 'Mi <em>biblioteca</em>', deseos: 'Lista de <em>deseos</em>', notas: 'Frases y <em>notas</em>', cifras: 'Tu lectura en <em>cifras</em>'};
const surname = a => norm(a).split(' ').pop() || 'zzz';
const byId = id => books.find(b => b.id === id);
const chips = (o, sel, attr) => Object.entries(o).map(([k, v]) => `<button type="button" class="chip" ${attr}="${esc(k)}" aria-pressed="${String(sel) === k}">${esc(v)}</button>`).join('');
const art = '<svg viewBox="0 0 220 130" aria-hidden="true" stroke-width="4"><path stroke="none" fill="#b20101" d="M44 30h24v80H44z"/><path stroke="none" fill="#042044" d="M70 18h18v92H70z"/><path stroke="none" fill="#cfb584" d="M90 40h28v70H90z"/><path stroke="none" fill="#8a0000" d="M58 30h10v80H58z"/><path stroke="none" fill="#b89b66" d="M106 40h12v70h-12z"/><path stroke="none" fill="#66655b" d="m122 36 20-6 24 74-20 6z"/><path d="M14 112h192"/></svg>';
const empty = (h, p, btn) => `<div class="empty">${art}<h2>${h}</h2><p>${p}</p>${btn || ''}</div>`;
const noteHTML = (n, showBook) => {
  const b = byId(n.book), meta = [TYPES[n.type], showBook && b && b.title, n.page && 'pág. ' + n.page].filter(Boolean).join(' · ');
  return `<button class="note ${n.type === 'frase' ? 'frase' : ''}" data-note="${esc(n.id)}"><p>${esc(n.type === 'frase' ? `«${n.text}»` : n.text)}</p><small>${esc(meta)}</small></button>`;
};
const mark = b => {
  if (b.state === 'porleer') return ui.tab === 'libros' && !ui.libros ? 'Sin leer' : '';
  if (score(b) !== null) return `<i aria-hidden="true">★</i> ${score(b)}`;
  return b.state === 'medias' && ui.tab === 'libros' && !ui.libros ? 'A medias' : '';
};
const tile = b => { const m = mark(b); return `<button class="bk" data-book="${esc(b.id)}"><span class="pz">${cover(b)}${m ? `<span class="marca">${m}</span>` : ''}</span><span class="t">${esc(b.title)}</span></button>`; };
function render() {
  const t = ui.tab, q = norm(ui.q);
  $('#title').innerHTML = TITLES[t];
  const mine = books.filter(b => b.state !== 'deseo' && passes(b) && found(b));
  const own = books.filter(b => b.state !== 'deseo').length, num = t === 'libros' || t === 'cifras' ? own : t === 'deseos' ? books.length - own : notes.length;
  const shown = mine.filter(b => !ui.libros || b.state === ui.libros).length;
  $('#count').textContent = `${t === 'libros' && shown < num ? shown + ' de ' : ''}${num} ${t === 'notas' ? (num === 1 ? 'nota' : 'notas') : num === 1 ? 'libro' : 'libros'}`;
  document.querySelectorAll('nav [data-tab]').forEach(b => b.dataset.tab === t ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#seg').innerHTML = t === 'cifras' || t === 'libros' ? '' : t === 'notas' ? chips({'': 'Todo', frase: 'Frases', nota: 'Notas', referencia: 'Referencias'}, ui.notas, 'data-seg')
    : (g => g.length > 1 ? chips(Object.fromEntries([['', 'Todos'], ...g.map(x => [x, x])]), g.includes(ui.deseos) ? ui.deseos : (ui.deseos = ''), 'data-seg') : (ui.deseos = '', ''))([...new Set(books.filter(b => b.state === 'deseo' && b.genre).map(b => b.genre))].sort());
  $('.find').hidden = t === 'cifras';
  if (t === 'cifras') { main.innerHTML = stats(); return; }
  $('#filter').hidden = t !== 'libros'; $('#filter').lastChild.textContent = 'Filtros' + (nFilters() ? ` ${nFilters()}` : ''); $('#filter').setAttribute('aria-pressed', nFilters() > 0);
  const so = $('#sort'); so.hidden = t === 'notas';
  if (SORTS[t]) so.innerHTML = Object.entries(SORTS[t]).map(([k, v]) => `<option value="${k}" ${ui.sort[t] === k ? 'selected' : ''}>${v}</option>`).join('');
  const add = '<button class="btn" data-add>Añadir un libro</button>', none = empty('Nada con esa búsqueda', 'Prueba con otra palabra.');
  if (t === 'notas') {
    const l = notes.filter(n => (!ui.notas || n.type === ui.notas) && (!q || norm([n.text, byId(n.book)?.title, byId(n.book)?.author].join(' ')).includes(q))).sort((a, b) => b.created - a.created);
    main.innerHTML = l.length ? `<div class="list">${l.map(n => noteHTML(n, true)).join('')}</div>` : q ? none
      : empty('Guarda lo que subrayas', 'Frases, notas y referencias de tus libros, todas juntas aquí.', '<button class="btn" data-newnote>Escribir la primera</button>');
    return;
  }
  const s = ui.sort[t], state = ui.libros;
  const l = (t === 'deseos' ? books.filter(b => b.state === 'deseo' && (!ui.deseos || b.genre === ui.deseos) && found(b)) : mine.filter(b => !state || b.state === state))
    .sort((a, b) => s === 'title' ? a.title.localeCompare(b.title, 'es') : s === 'author' ? surname(a.author).localeCompare(surname(b.author), 'es')
      : s === 'score' ? (score(b) ?? -1) - (score(a) ?? -1) || a.title.localeCompare(b.title, 'es')
      : s === 'prio' ? (b.prio || 0) - (a.prio || 0) || b.created - a.created : (b.moved || b.created) - (a.moved || a.created));
  if (!l.length) {
    main.innerHTML = t === 'libros' && nFilters() ? empty('Ningún libro con estos filtros', 'Prueba a quitar alguno.', '<button class="btn" data-clear>Quitar filtros</button>') : q ? none : t === 'deseos' ? empty('¿Qué te apetece leer?', 'Apunta el libro, quién te lo descubrió y por qué lo quieres.', add)
      : empty('Tu estantería está vacía', 'Añade un libro y buscaremos su portada.', add + '<p></p><button class="btn alt" data-bulk>Pegar una lista de libros</button>');
    return;
  }
  main.innerHTML = t === 'libros'
    ? `<div class="rej">${l.map(tile).join('')}</div>`
    : `<div class="list">${l.map(b => `<button class="row" data-book="${esc(b.id)}"><span class="pz">${cover(b)}</span><div><h3>${esc(b.title)}</h3><p class="soft">${esc(b.author)}</p>${b.from ? `<p><strong>Procedencia:</strong> ${esc(b.from)}</p>` : ''}${b.why ? `<p>${esc(b.why)}</p>` : ''}${b.prio ? `<span class="tag p${+b.prio}">Prioridad ${PRIO[b.prio].toLowerCase()}</span>` : ''}${b.genre ? `<span class="tag">${esc(b.genre)}</span>` : ''}</div></button>`).join('')}</div>`;
}

/* ---------- Filtros ---------- */
function filterSheet() {
  current = {kind: 'filter', d: 0, orig: '0'};
  const own = books.filter(b => b.state !== 'deseo');
  const group = (title, k, ops) => `<div class="f">${title}<div class="chips">${ops.map(([v, n]) => `<button type="button" class="chip" data-f="${k}" data-v="${esc(v)}" aria-pressed="${F[k].includes(v)}">${esc(n)}</button>`).join('')}</div></div>`;
  const genres = tally(own, b => b.genre).map(x => x[0]).sort((a, b) => a.localeCompare(b, 'es')), authors = tally(own, b => b.author).map(x => x[0]).sort((a, b) => a.localeCompare(b, 'es'));
  const years = [...new Set(own.filter(b => b.state === 'leido' && b.finished).map(b => b.finished.slice(0, 4)))].sort().reverse();
  show(`${bar('Filtros')}<div class="in"><div class="f" style="margin-top:0">Lectura<div class="chips" id="fs">${chips({'': 'Todos', leido: 'Leídos', medias: 'A medias', porleer: 'Sin leer'}, ui.libros, 'data-v')}</div></div>
${group('Nota', 'score', [...[5, 4, 3, 2, 1, 0].map(n => [String(n), '★ ' + n]), ['-', 'Sin nota']])}
${genres.length ? group('Tipo de libro', 'genre', [...genres.map(g => [norm(g), g]), ['-', 'Sin tipo']]) : ''}
${years.length ? group('Terminado en', 'year', [...years.map(y => [y, y]), ['-', 'Sin fecha']]) : ''}
<label class="f">Autor<select id="fa"><option value="">Todos</option>${authors.map(a => `<option value="${esc(norm(a))}" ${norm(a) === F.author ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
<div class="f">Frases y notas<div class="chips"><button type="button" class="chip" id="fn" aria-pressed="${F.notes}">Con frases o notas</button></div></div></div>
<div class="pie"><button type="button" class="btn alt" id="fc">Quitar todos</button><button type="button" class="btn" data-close id="fv"></button></div>`);
  const upd = () => { render(); const n = books.filter(b => b.state !== 'deseo' && passes(b) && found(b) && (!ui.libros || b.state === ui.libros)).length; $('#fv').textContent = `Ver ${plural(n, 'libro', 'libros')}`; };
  box.onclick = e => {
    if (current?.kind !== 'filter') return;
    const b = e.target.closest('button'); if (!b) return; const {f, v} = b.dataset;
    if (f) { F[f] = F[f].includes(v) ? F[f].filter(x => x !== v) : [...F[f], v]; b.setAttribute('aria-pressed', F[f].includes(v)); }
    else if (b.parentNode.id === 'fs') { ui.libros = v; b.parentNode.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); }
    else if (b.id === 'fn') { F.notes = !F.notes; b.setAttribute('aria-pressed', F.notes); }
    else if (b.id === 'fc') { F = noFilter(); ui.libros = ''; filterSheet(); return; }
    else return;
    upd();
  };
  $('#fa').onchange = e => { F.author = e.target.value; upd(); };
  upd();
}

/* ---------- Estadísticas ---------- */
const nf = n => n.toLocaleString('es', {maximumFractionDigits: 1});
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const bars = l => { const m = Math.max(1, ...l.map(x => x[1])); return `<div class="barras">${l.map(([n, v]) => `<div class="barra"><span>${esc(n)}</span><div><i style="width:${100 * v / m}%" ${v ? '' : 'hidden'}></i></div><b>${v}</b></div>`).join('')}</div>`; };
const tally = (l, f) => { const m = new Map(); for (const x of l) { const k = (f(x) || '').trim(); if (k) { const g = m.get(norm(k)) || [k, 0]; g[1]++; m.set(norm(k), g); } } return [...m.values()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es')); };
function stats() {
  const read = books.filter(b => b.state === 'leido'), half = books.filter(b => b.state === 'medias').length, home = books.filter(b => b.state === 'porleer').length;
  if (!read.length && !half) return empty('Aún no hay cifras', 'Cuando marques libros como leídos, aquí verás tus estadísticas.', '<button class="btn" data-add>Añadir un libro</button>');
  const rated = read.filter(b => score(b) !== null), avg = rated.length ? rated.reduce((n, b) => n + score(b), 0) / rated.length : null;
  const dated = read.filter(b => /^\d{4}(-\d{2})?$/.test(b.finished || '')), now = month().slice(0, 4);
  const years = [...new Set([now, ...dated.map(b => b.finished.slice(0, 4))])].sort().reverse(), y = years.includes(ui.cifras) ? ui.cifras : now;
  const inYear = dated.filter(b => b.finished.startsWith(y)), per = Array.from({length: 12}, (_, i) => inYear.filter(b => +b.finished.slice(5) === i + 1).length), top = Math.max(1, ...per);
  const names = MONTHS;
  const genres = tally(read, b => b.genre), authors = tally(read, b => b.author).filter(x => x[1] > 1).slice(0, 6), best = [...rated].sort((a, b) => score(b) - score(a) || (b.finished || '').localeCompare(a.finished || '')).filter(b => score(b) >= 4).slice(0, 6);
  const left = (n, t) => n ? `<p class="soft pie">${t}</p>` : '';
  return `<div class="cifras"><div><b>${read.length}</b>${read.length === 1 ? 'leído' : 'leídos'}</div><div><b>${avg === null ? '–' : nf(avg)}</b>nota media</div><div><b>${dated.filter(b => b.finished.startsWith(now)).length}</b>leídos en ${now}</div></div>
<section><h2>Libros por mes</h2>${years.length > 1 ? `<div class="chips">${chips(Object.fromEntries(years.map(x => ['y' + x, x])), 'y' + y, 'data-year')}</div>` : ''}
${per.some(Boolean) ? `<div class="meses" role="img" aria-label="${esc(`${y}: ` + per.map((n, i) => n ? `${names[i]}, ${n}` : '').filter(Boolean).join('; '))}">${per.map((n, i) => `<div><b>${n || ''}</b><i style="height:${n ? 100 * n / top : 0}px"></i><span>${names[i][0].toUpperCase()}</span></div>`).join('')}</div>` : `<p class="soft">${inYear.length ? `${plural(inYear.length, 'libro', 'libros')} en ${y}, sin mes.` : `Sin libros con fecha en ${y}.`}</p>`}
${left(read.length - dated.length, `${plural(read.length - dated.length, 'leído no tiene', 'leídos no tienen')} fecha. Ábrelos y pon cuándo los terminaste para que cuenten aquí.`)}</section>
<section><h2>Tus notas</h2>${rated.length ? bars([5, 4, 3, 2, 1, 0].map(n => ['★ ' + n, rated.filter(b => score(b) === n).length])) : '<p class="soft">Abre un libro leído y ponle nota del 0 al 5.</p>'}${rated.length ? left(read.length - rated.length, `${plural(read.length - rated.length, 'libro', 'libros')} sin puntuar.`) : ''}${read.length > rated.length ? '<button class="txt" data-unrated>Ver los que faltan por puntuar</button>' : ''}</section>
${best.length ? `<section><h2>Los que más te han gustado</h2><div class="rej">${best.map(tile).join('')}</div></section>` : ''}
<section><h2>Por tipo de libro</h2>${genres.length ? bars(genres.slice(0, 8)) : '<p class="soft">Elige el tipo de tus libros y verás qué lees más.</p>'}${genres.length ? left(read.length - genres.reduce((n, x) => n + x[1], 0), `${plural(read.length - genres.reduce((n, x) => n + x[1], 0), 'libro', 'libros')} sin tipo.`) : ''}</section>
${authors.length ? `<section><h2>Autores que repites</h2>${bars(authors)}</section>` : ''}
<section><h2>Estado de tus libros</h2>${bars([['Leídos', read.length], ['A medias', half], ['Sin leer', home], ['Deseos', books.length - read.length - half - home]])}</section>`;
}

/* ---------- Hojas ---------- */
let current = null; // {kind, d (borrador), orig}
function show(html) { box.innerHTML = html; if (!sheet.open) sheet.showModal(); sheet.scrollTop = 0; }
const bar = (t, save) => `<div class="bar"><h2>${t}</h2>${save ? '<button class="btn" type="submit">Guardar</button>' : ''}<button type="button" class="round" data-close aria-label="Cerrar"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>`;
function close(done) {
  const c = current; current = null; document.body.append($('#toast')); sheet.close(); box.innerHTML = '';
  if (!done && c && JSON.stringify(c.d) !== c.orig) toast('Cambios sin guardar', 'Recuperar', () => (c.kind === 'book' ? bookSheet : noteSheet)(c.d, c.orig));
}
function toast(text, label, fn) {
  const t = $('#toast'); t.innerHTML = `<span>${esc(text)}</span>${label ? `<button>${esc(label)}</button>` : ''}`;
  (sheet.open ? sheet : document.body).append(t); t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), label ? 7000 : 3500);
  if (label) t.querySelector('button').onclick = () => { t.classList.remove('on'); fn(); };
}
/* ---------- Leer el texto de una imagen, sin que salga del dispositivo ---------- */
const OCR = new URL('ocr/', location.href).href;
const script = src => new Promise((ok, ko) => { const e = document.createElement('script'); e.src = src; e.onload = ok; e.onerror = () => { e.remove(); ko(Error('ocr')); }; document.head.append(e); });
async function readText(file, tell) {
  const url = URL.createObjectURL(file), img = new Image(); let w;
  try {
    img.src = url; await img.decode();
    const k = 1600 / Math.max(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    if (!window.Tesseract) await script(OCR + 'tesseract.min.js');
    w = await Tesseract.createWorker('spa+cat', 1, {workerPath: OCR + 'worker.min.js', corePath: OCR + 'tesseract-core-simd-lstm.wasm.js', langPath: OCR.slice(0, -1), workerBlobURL: false,
      logger: m => m.status === 'recognizing text' && tell(m.progress)});
    await w.setParameters({tessedit_pageseg_mode: '11'}); // texto suelto: portadas y capturas
    const {data} = await w.recognize(c, {}, {blocks: true});
    return pickLines((data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines)).map(l => ({text: l.text, conf: l.confidence, h: l.bbox.y1 - l.bbox.y0, y: l.bbox.y0})));
  } finally { URL.revokeObjectURL(url); w?.terminate(); }
}
const NOISE = /^(comprar|anadir|cesta|buscar|compartir|seguir|siguiendo|me gusta|responder|enviar|ver mas|mas|inicio|perfil|publicaciones?|comentarios?|best ?seller|tapa (dura|blanda)|envio.*|disponible.*|edicion.*|debolsillo|booket|planeta|anagrama|alfaguara)$/;
function pickLines(l) { // líneas legibles, las de letra más grande primero
  const seen = new Set();
  return l.map(x => ({...x, text: x.text.replace(/[^\p{L}\p{N}\s'’.,:¿?¡!-]/gu, ' ').replace(/\s+/g, ' ').trim()}))
    .filter(x => { const n = norm(x.text), letters = n.replace(/[^a-zñ]/g, '').length; if (x.conf < 55 || letters < 3 && !/^\d{4}$/.test(n) || !words(n).length || NOISE.test(n) || seen.has(n)) return false; seen.add(n); return true; })
    .sort((a, b) => b.h - a.h).slice(0, 12);
}
const overlap = (b, text) => { // cuánto del título y del autor aparece en la imagen
  const all = words(text), seen = w => all.some(o => o === w || o.length > 3 && w.includes(o) && o.length / w.length > .6), t = words(b.title.split(/[:(]/)[0]), a = words(b.author), part = l => l.length ? l.filter(seen).length / l.length : 0;
  return part(t) * 2 + part(a);
};
async function searchLines(lines) {
  const text = lines.map(l => l.text).join(' '), top = lines.slice(0, 4), out = []; let failed = true;
  const byY = l => [...l].sort((a, b) => a.y - b.y).map(x => x.text).join(' ');
  for (const q of [...new Set([byY(top.slice(0, 2)), byY(top.slice(0, 3)), top[0]?.text, top[1]?.text].filter(Boolean))]) {
    const r = await search(q, {enough: l => l.some(b => overlap(b, text) >= 2.5)}); failed &&= r.failed; out.push(...r.out);
    if (r.failed || out.some(b => overlap(b, text) >= 2.5)) break;
  }
  const seen = new Set();
  return {failed, out: out.map(b => ({b, n: overlap(b, text)})).filter(x => x.n >= 1 && !seen.has(x.b.cover || x.b.title) && seen.add(x.b.cover || x.b.title)).sort((x, y) => y.n - x.n || !!y.b.cover - !!x.b.cover).map(x => x.b)};
}

function addSheet(state) {
  current = {kind: 'add', state, d: 0, orig: '0'};
  show(`${bar('Añadir libro')}<div class="in"><label class="f" style="margin:0">Título o autor<input id="find" type="search" autocomplete="off" placeholder="Rayuela, Cortázar"></label><label class="btn alt pic">Usar una foto o captura<input type="file" id="pic" accept="image/*" hidden></label><div id="shot" hidden><img alt="Imagen elegida"><div><p class="soft">Toca lo que quieras buscar:</p><div class="chips" id="lines"></div></div></div><p id="msg" class="soft" role="status"></p><ul class="res" id="res"></ul><button class="btn alt" id="manual">Escribirlo a mano</button></div>`);
  const inp = $('#find'), msg = $('#msg'), res = $('#res'); let timer, run = 0, found = [], picked = [];
  const blank = o => bookSheet({title: '', author: '', cover: '', genre: '', state, from: '', why: '', prio: state === 'deseo' ? 2 : 0, ...o});
  const list = r => {
    found = r.out.slice(0, 20);
    msg.textContent = r.failed ? 'Los buscadores no responden. Puedes escribirlo a mano.' : found.length ? '' : 'No aparece. Prueba con otras palabras o escríbelo a mano.';
    res.innerHTML = found.map((b, i) => `<li><button class="row" data-i="${i}">${cover(b)}<div><h3>${esc(b.title)}</h3><p class="soft">${esc(b.author)}</p></div></button></li>`).join('');
  };
  inp.focus();
  $('#pic').onchange = async e => {
    const file = e.target.files[0]; if (!file) return; e.target.value = ''; inp.blur(); clearTimeout(timer);
    const me = ++run, here = () => me === run && res.isConnected, box2 = $('#shot'), im = box2.querySelector('img');
    if (im.src) URL.revokeObjectURL(im.src); im.src = URL.createObjectURL(file); box2.hidden = false; $('#lines').innerHTML = res.innerHTML = inp.value = ''; box2.lastChild.hidden = true; picked = [];
    msg.textContent = 'Preparando el lector… La primera vez tarda un poco más.';
    try {
      const l = await readText(file, p => { if (here()) msg.textContent = `Leyendo el texto… ${Math.round(p * 100)} %`; });
      if (!here()) return;
      if (!l.length) { msg.textContent = 'No he podido leer texto en esa imagen. Escribe el título arriba.'; return; }
      box2.lastChild.hidden = false; $('#lines').innerHTML = l.map(x => `<button type="button" class="chip" aria-pressed="false" data-line="${esc(x.text)}">${esc(x.text)}</button>`).join('');
      msg.textContent = 'Buscando el libro…';
      const r = await searchLines(l); if (here()) { list(r); if (!r.failed && !r.out.length) msg.textContent = 'No lo reconozco. Toca arriba el título o el autor para buscarlo.'; }
    } catch (err) { console.error(err); if (here()) msg.textContent = 'No he podido leer esa imagen. Escribe el título arriba.'; }
  };
  $('#lines').onclick = e => {
    const b = e.target.closest('[data-line]'); if (!b) return; const v = b.dataset.line;
    picked = picked.includes(v) ? picked.filter(x => x !== v) : [...picked, v]; b.setAttribute('aria-pressed', picked.includes(v));
    inp.value = picked.join(' '); inp.oninput();
  };
  inp.oninput = () => {
    clearTimeout(timer); const q = inp.value.trim(), me = ++run;
    if (q.length < 3) { res.innerHTML = msg.textContent = ''; return; }
    msg.textContent = 'Buscando…';
    timer = setTimeout(async () => { const here = () => me === run && res.isConnected, sorted = l => [...l].sort((a, b) => !!b.cover - !!a.cover);
      const r = await search(q, {partial: l => { if (here()) list({out: sorted(l)}); }}); if (here()) list({...r, out: sorted(r.out)}); }, 600);
  };
  res.onclick = e => { const b = e.target.closest('[data-i]'); if (b) blank(found[b.dataset.i]); };
  $('#manual').onclick = () => blank(picked.length ? {title: picked[0], author: picked[1] || ''} : {title: inp.value.trim()});
}
function bookSheet(d, orig) {
  d = {...d}; current = {kind: 'book', d, orig: orig ?? (d.id ? JSON.stringify(d) : '')};
  const own = notes.filter(n => n.book === d.id && d.id).sort((a, b) => a.created - b.created);
  show(`<form>${bar(d.id ? 'Libro' : 'Nuevo libro', true)}<div class="in">
<div class="head"><div><div id="cv" class="pz">${cover(d)}</div><button type="button" class="txt" id="chg">Cambiar portada</button></div><div><label class="f">Título<input name="title" required value="${esc(d.title)}" autocomplete="off"></label><label class="f">Autor<input name="author" value="${esc(d.author)}" autocomplete="off"></label></div></div>
<div id="covers" hidden><p id="cmsg" class="soft" role="status"></p><div class="pick" id="pick"></div><label class="btn alt" style="display:inline-flex;align-items:center">Usar una foto<input type="file" id="file" accept="image/*" hidden></label> <button type="button" class="btn alt" id="nocv">Quitar portada</button></div>
<div class="f">Dónde está<div class="chips" data-g="state">${chips(STATES, d.state, 'data-v')}</div></div>
<div data-if="done"><div class="f">¿Cuándo lo terminaste?<div class="fin"><select id="fm" aria-label="Mes"><option value="">Mes</option>${MONTHS.map((m, i) => `<option value="${String(i + 1).padStart(2, '0')}">${m[0].toUpperCase() + m.slice(1)}</option>`).join('')}</select><select id="fy" aria-label="Año"><option value="">Año</option>${Array.from({length: Math.max(60, new Date().getFullYear() - (+(d.finished || '').slice(0, 4) || 9999) + 1)}, (_, i) => `<option>${new Date().getFullYear() - i}</option>`).join('')}</select><button type="button" class="chip" id="now">Este mes</button></div></div></div>
<div data-if="read"><div class="f">Tu nota<div class="nota6" id="score">${[0, 1, 2, 3, 4, 5].map(n => `<button type="button" data-n="${n}" aria-label="${n} de 5">${n}</button>`).join('')}</div></div></div>
<div data-if="wish"><div class="f">Prioridad<div class="chips" data-g="prio">${[3, 2, 1].map(k => chips({[k]: PRIO[k]}, d.prio, 'data-v')).join('')}</div></div></div>
<div class="f">Tipo de libro<div class="chips" data-g="genre">${chips(Object.fromEntries([...GENRES, ...(d.genre && !GENRES.includes(d.genre) ? [d.genre] : [])].map(g => [g, g])), d.genre, 'data-v')}</div></div>
<div data-if="from"><label class="f">Procedencia<input name="from" value="${esc(d.from)}" autocomplete="off" placeholder="Quién o qué te lo descubrió"></label><label class="f">Por qué lo quiero<textarea name="why">${esc(d.why)}</textarea></label></div>
${d.id ? `<div class="f">Frases y notas</div>${own.map(n => noteHTML(n)).join('')}<div class="acts"><button type="button" class="btn alt" data-newnote="${esc(d.id)}">Añadir frase o nota</button><button type="button" class="btn alt" id="del">Eliminar libro</button></div>` : ''}</div></form>`);
  const vis = () => { const w = d.state === 'deseo'; for (const [k, v] of Object.entries({read: d.state === 'leido' || d.state === 'medias', done: d.state === 'leido', wish: w, from: w || d.from || d.why})) box.querySelector(`[data-if=${k}]`).hidden = !v; };
  vis();
  const paint = () => $('#score').querySelectorAll('button').forEach(x => { const n = +x.dataset.n, v = score(d); x.setAttribute('aria-pressed', v === n); x.classList.toggle('si', v !== null && (v ? n > 0 && n <= v : n === 0)); });
  paint();
  $('#score').onclick = e => { const b = e.target.closest('[data-n]'); if (b) { d.score = score(d) === +b.dataset.n ? null : +b.dataset.n; paint(); } }; // tocar la misma nota la quita
  const setEnd = v => { d.finished = v || ''; $('#fy').value = d.finished.slice(0, 4); $('#fm').value = d.finished.slice(5); $('#now').setAttribute('aria-pressed', d.finished === month()); };
  if (d.finished) setEnd(d.finished);
  $('#now').onclick = () => setEnd(d.finished === month() ? '' : month());
  $('#fy').onchange = () => setEnd($('#fy').value && $('#fy').value + ($('#fm').value ? '-' + $('#fm').value : '')); // basta con el año
  $('#fm').onchange = () => { const y = $('#fy').value || ($('#fm').value ? String(new Date().getFullYear() - ($('#fm').value > month().slice(5))) : ''); setEnd(y && y + ($('#fm').value ? '-' + $('#fm').value : '')); };
  const draw = () => $('#cv').innerHTML = cover(d);
  const form = box.querySelector('form');
  form.oninput = e => { if (e.target.name) { d[e.target.name] = e.target.value; if (/title|author/.test(e.target.name) && !d.cover) draw(); } };
  form.querySelectorAll('[data-g]').forEach(g => g.onclick = e => {
    const b = e.target.closest('[data-v]'); if (!b) return; const k = g.dataset.g; let v = b.dataset.v;
    if (k !== 'state' && String(d[k]) === v) v = ''; // tocar otra vez lo quita
    d[k] = k === 'prio' ? +v : v;
    g.querySelectorAll('[data-v]').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === v));
    if (k === 'state' && v === 'deseo' && !d.prio) { d.prio = 2; form.querySelector('[data-g=prio] [data-v="2"]').setAttribute('aria-pressed', true); }
    if (k === 'state' && v === 'leido' && !d.finished && d.id && byId(d.id)?.state !== 'leido') setEnd(month()); // acaba de pasar a leído
    vis();
  });
  $('#chg').onclick = async () => {
    const c = $('#covers'), m = $('#cmsg'), p = $('#pick'); c.hidden = false;
    if (!d.title.trim()) { m.textContent = 'Escribe antes el título.'; return; }
    m.textContent = 'Buscando portadas…'; p.innerHTML = '';
    const r = await search(`${d.title} ${d.author}`.trim(), {enough: l => bestCover(d, l, 3) && l.filter(x => x.cover).length > 3}); if (!m.isConnected) return;
    const l = r.out.filter(x => x.cover); m.textContent = r.failed ? 'No hay conexión con los buscadores.' : l.length ? 'Toca la que quieras.' : 'No hemos encontrado portada. Puedes usar una foto.';
    p.innerHTML = l.map((x, i) => `<button type="button" data-i="${i}" aria-pressed="${x.cover === d.cover}" aria-label="${esc(x.title)}">${cover(x)}</button>`).join('');
    p.onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; d.cover = l[b.dataset.i].cover; draw(); p.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
  };
  $('#nocv').onclick = () => { d.cover = ''; d.tried = NEVER; draw(); };
  $('#file').onchange = async e => { const f = e.target.files[0]; if (f) try { d.cover = await photo(f); draw(); } catch { $('#cmsg').textContent = 'No se ha podido abrir esa foto.'; } };
  form.onsubmit = guard(async e => {
    e.preventDefault(); d.title = d.title.trim(); if (!d.title) return;
    d.author = d.author.trim(); d.genre = (d.genre || '').trim();
    const old = d.id && byId(d.id), now = Date.now();
    const b = {...d, id: d.id || uid(), created: d.created || now, moved: old && old.state === d.state ? old.moved || old.created : now};
    if (old && (old.title !== b.title || old.author !== b.author)) b.tried = false;
    if (!old && books.some(x => norm(x.title) === norm(b.title) && norm(x.author) === norm(b.author))) toast('Ojo, ya tenías este libro. Lo he añadido igualmente.');
    else toast(old ? 'Guardado' : `Añadido: ${STATES[b.state].toLowerCase()}`);
    await put('books', b); close(true);
    if (ui.tab !== 'cifras' || !old) { if (b.state === 'deseo') ui.tab = 'deseos'; else { ui.tab = 'libros'; if (!old && ui.libros !== b.state) ui.libros = ''; } }
    render(); fillCovers();
  });
  if (d.id) $('#del').onclick = guard(async () => {
    const b = byId(d.id), ns = notes.filter(n => n.book === d.id);
    for (const n of ns) await del('notes', n.id); await del('books', b.id); close(true); render();
    toast(ns.length ? `Eliminado con sus ${ns.length} notas` : 'Libro eliminado', 'Deshacer', guard(async () => { await put('books', b); for (const n of ns) await put('notes', n); render(); }));
  });
}
function noteSheet(d, orig) {
  d = {type: 'frase', text: '', page: '', book: '', ...d}; current = {kind: 'note', d, orig: orig ?? JSON.stringify(d)};
  show(`<form>${bar(d.id ? 'Editar' : 'Frase o nota', true)}<div class="in"><div class="chips" style="margin:0" id="ty">${chips(TYPES, d.type, 'data-v')}</div>
<label class="f">Texto<textarea name="text" required style="min-height:150px">${esc(d.text)}</textarea></label>
<label class="f">Libro<select name="book"><option value="">Sin libro</option>${[...books].sort((a, b) => a.title.localeCompare(b.title, 'es')).map(b => `<option value="${esc(b.id)}" ${b.id === d.book ? 'selected' : ''}>${esc(b.title)}</option>`).join('')}</select></label>
<label class="f">Página<input name="page" inputmode="numeric" value="${esc(d.page)}" autocomplete="off"></label>
<div class="acts">${d.id ? '<button type="button" class="btn alt" id="copy">Copiar</button><button type="button" class="btn alt" id="del">Eliminar</button>' : ''}</div></div></form>`);
  const form = box.querySelector('form');
  form.oninput = e => { if (e.target.name) d[e.target.name] = e.target.value; };
  $('#ty').onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; d.type = b.dataset.v; $('#ty').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
  form.onsubmit = guard(async e => {
    e.preventDefault(); d.text = d.text.trim(); if (!d.text) return;
    await put('notes', {...d, id: d.id || uid(), created: d.created || Date.now()}); close(true); render(); toast('Guardado');
  });
  if (!d.id) { if (!d.text) form.text.focus(); return; }
  $('#copy').onclick = async () => { const b = byId(d.book); try { await navigator.clipboard.writeText(`«${d.text}»${b ? ` — ${b.title}${b.author ? ', ' + b.author : ''}${d.page ? ', pág. ' + d.page : ''}` : ''}`); $('#copy').textContent = 'Copiado'; } catch { $('#copy').textContent = 'No se ha podido copiar'; } };
  $('#del').onclick = guard(async () => { const n = notes.find(x => x.id === d.id); await del('notes', n.id); close(true); render(); toast('Eliminada', 'Deshacer', guard(async () => { await put('notes', n); render(); })); });
}
function parseList(t) { // un libro por línea: Título — Autor
  return t.split('\n').map(l => l.replace(/^\s*(?:[-•*]\s+|\d+[.)]\s+)/, '').trim()).filter(Boolean).map(l => {
    const [title, author = ''] = l.split(/\s+[—–-]\s+|\t|\s*[|;]\s*/); return {title: title.trim(), author: author.trim()};
  }).filter(b => b.title);
}
function bulkSheet() {
  current = {kind: 'bulk', d: 0, orig: '0'};
  show(`${bar('Pegar una lista')}<div class="in"><label class="f" style="margin:0">Un libro por línea: Título — Autor<textarea id="lst" style="min-height:220px" placeholder="Rayuela — Julio Cortázar"></textarea></label><div class="f">Añadirlos como<div class="chips" id="bs">${chips(STATES, 'leido', 'data-v')}</div></div><div class="acts"><button class="btn" id="go">Añadir libros</button></div><p id="bm" class="soft" role="status"></p></div>`);
  let st = 'leido';
  $('#bs').onclick = e => { const b = e.target.closest('[data-v]'); if (b) { st = b.dataset.v; $('#bs').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); } };
  $('#go').onclick = guard(async () => {
    const l = parseList($('#lst').value); if (!l.length) { $('#bm').textContent = 'Pega al menos un libro.'; return; }
    $('#go').disabled = true; const have = new Set(books.map(b => norm(b.title) + '|' + norm(b.author))); let n = 0; const now = Date.now();
    for (const b of l) { const k = norm(b.title) + '|' + norm(b.author); if (have.has(k)) continue; have.add(k); await put('books', {...b, id: uid(), state: st, cover: '', genre: '', from: '', why: '', prio: st === 'deseo' ? 2 : 0, created: now - n, moved: now - n}); n++; }
    F = noFilter(); close(true); if (st === 'deseo') ui.tab = 'deseos'; else { ui.tab = 'libros'; ui.libros = ''; } render();
    toast(`${plural(n, 'añadido', 'añadidos')}${l.length > n ? `, ${l.length - n} ya estaban` : ''}. Buscando portadas…`); fillCovers();
  });
}
function moreSheet() {
  current = {kind: 'more', d: 0, orig: '0'}; const last = +localStorage.getItem('backup');
  show(`${bar('Tus datos')}<div class="in"><p style="margin-top:0">Todo se guarda solo en este dispositivo. Haz una copia de vez en cuando: si borras la app, se pierde lo que no hayas copiado. La copia también sirve para pasar tus libros, notas y portadas a otro dispositivo.</p><p class="soft">${last ? 'Última copia: ' + new Date(last).toLocaleDateString('es', {day: 'numeric', month: 'long', year: 'numeric'}) : 'Aún no has hecho ninguna copia.'}</p><div class="acts"><button class="btn" id="exp">Guardar copia</button><label class="btn alt" style="display:inline-flex;align-items:center">Recuperar copia<input type="file" id="imp" accept=".json,application/json" hidden></label></div><div class="acts"><button class="btn alt" data-bulk>Pegar una lista de libros</button><button class="btn alt" id="retry">Buscar portadas que faltan</button><button class="btn alt" data-check>Comprobar buscadores</button></div><p id="mm" role="status"></p><p class="soft">Versión ${VERSION}</p></div>`);
  $('#exp').onclick = async () => {
    const d = new Date(), name = `biblioteca-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    const f = new File([JSON.stringify({app: 'biblioteca', v: 1, books, notes})], name, {type: 'application/json'});
    try {
      if (navigator.canShare?.({files: [f]})) await navigator.share({files: [f]});
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); }
      localStorage.setItem('backup', Date.now()); $('#mm').textContent = 'Copia preparada.';
    } catch (e) { if (e.name !== 'AbortError') $('#mm').textContent = 'No se ha podido crear la copia.'; }
  };
  $('#imp').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text()); if (j.app !== 'biblioteca' || !Array.isArray(j.books) || !Array.isArray(j.notes)) throw 0;
      const bs = j.books.filter(b => b && typeof b.id === 'string' && b.title && STATES[b.state]), ns = j.notes.filter(n => n && typeof n.id === 'string' && n.text && TYPES[n.type]);
      const ids = new Map(), key = b => norm(b.title) + '|' + norm(b.author), free = [...books]; let added = 0; // free: los de aquí que aún no se han emparejado
      for (const b of bs) { // si el libro ya está aquí se actualiza con lo que traiga la copia, no se duplica
        const old = free.find(x => x.id === b.id) || free.find(x => key(x) === key(b) && !bs.some(y => y.id === x.id)), full = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== '' && v !== null));
        if (old) free.splice(free.indexOf(old), 1); else added++;
        ids.set(b.id, old ? old.id : b.id);
        await put('books', {...b, ...old, ...full, id: ids.get(b.id), title: String(b.title), prio: PRIO[b.prio] ? +b.prio : 0});
      }
      for (const n of ns) await put('notes', {...n, book: ids.get(n.book) || n.book || ''});
      close(true); render(); toast(`${plural(added, 'libro añadido', 'libros añadidos')} y ${bs.length - added} actualizados`); fillCovers();
    } catch { $('#mm').textContent = 'Ese archivo no es una copia de tu biblioteca.'; }
  };
  $('#retry').onclick = guard(async () => { close(true); scrollTo(0, 0); await retryCovers(); });
}

/* ---------- Comprobación de los buscadores ---------- */
async function checkSheet() {
  current = {kind: 'check', d: 0, orig: '0'};
  const b = {title: 'Patria', author: 'Fernando Aramburu'}, q = `${b.title} ${b.author}`; // un libro que está en todos los catálogos
  show(`${bar('Comprobar buscadores')}<div class="in"><p style="margin-top:0">Pruebo cada catálogo desde este dispositivo con «${esc(b.title)}». Tarda menos de un minuto.</p><ul class="check" id="ck"></ul><div class="acts"><button class="btn" id="cc" hidden>Copiar resultado</button></div></div>`);
  const ul = $('#ck'), lines = [], sec = t => ((Date.now() - t) / 1000).toFixed(1).replace('.', ',') + ' s';
  const add = (ok, name, text) => { lines.push(`${ok === null ? '·' : ok ? 'SÍ' : 'NO'} ${name}: ${text}`); if (ul.isConnected) ul.insertAdjacentHTML('beforeend', `<li><b class="${ok === false ? 'mal' : ''}">${ok === null ? '·' : ok ? '✓' : '✕'}</b><span><strong>${esc(name)}</strong><br>${esc(text)}</span></li>`); };
  const ios = navigator.userAgent.match(/(?:iPhone )?OS ([\d_]+)/), ver = navigator.userAgent.match(/Version\/([\d.]+)/);
  add(null, 'App', `versión ${VERSION}, ${matchMedia('(display-mode: standalone)').matches || navigator.standalone ? 'desde el icono' : 'desde el navegador'}, ${ios ? 'iOS ' + ios[1].replace(/_/g, '.') : 'ordenador'}${ver ? ', Safari ' + ver[1] : ''}, ${navigator.onLine ? 'con' : 'sin'} conexión`);
  add(null, 'Tus libros', `${books.length} en total, ${books.filter(x => x.cover).length} con portada, ${pending().length} pendientes de buscar`);
  add(null, 'Búsqueda en marcha', `${busy ? $('#work').innerText || 'sí' : 'no'}${lastError ? '. Último fallo: ' + lastError : ''}`);
  const img = {};
  const ask = async (name, fn) => {
    const t = Date.now();
    try { const l = await fn(), c = l.filter(x => x.cover); if (c[0]) img[name.split(' (')[0]] ||= c[0].cover; add(true, name, `${plural(l.length, 'resultado', 'resultados')}, ${c.length} con portada, ${l.some(x => x.cover && matches(b, x)) ? 'lo encuentra' : 'no lo encuentra'} (${sec(t)})`); }
    catch (e) { add(false, name, `${/^\d+$/.test(e?.message) ? 'error ' + e.message : e?.message || e?.name || 'no responde'} (${sec(t)})`); }
  };
  for (const [i, u] of APPLE.entries()) await ask(`Apple (vía ${i + 1})`, () => appleAsk(u, q));
  await ask('Open Library', () => openlib(q));
  await ask('Google Libros', () => google(q));
  for (const [name, u] of Object.entries(img)) {
    const t = Date.now(), ok = await new Promise(f => { const x = new Image(); x.onload = () => f(x.naturalWidth > 9); x.onerror = () => f(false); setTimeout(() => f(false), 9000); x.src = u; });
    add(ok, `Imagen de ${name}`, `${ok ? 'se ve' : 'no se carga'} (${sec(t)})`);
  }
  if (!ul.isConnected) return;
  const c = $('#cc'); c.hidden = false;
  c.onclick = async () => { try { await navigator.clipboard.writeText(lines.join('\n')); c.textContent = 'Copiado'; } catch { c.textContent = 'Haz una captura de pantalla'; } };
}

/* ---------- Eventos ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return; const x = t.dataset;
  if ('close' in x) close();
  else if (x.tab) { ui.tab = x.tab; ui.q = $('#q').value = ''; render(); scrollTo(0, 0); }
  else if ('seg' in x) { ui[ui.tab] = x.seg; render(); }
  else if (x.year) { ui.cifras = x.year.slice(1); const y = scrollY; render(); scrollTo(0, y); }
  else if (x.book) bookSheet(byId(x.book));
  else if (x.note) { if (dirty()) return toast('Guarda antes los cambios del libro'); noteSheet(notes.find(n => n.id === x.note)); }
  else if ('newnote' in x) { if (dirty()) return toast('Guarda antes los cambios del libro'); noteSheet({book: x.newnote}); }
  else if ('bulk' in x) bulkSheet();
  else if ('add' in x) addSheet(ui.tab === 'deseos' ? 'deseo' : ui.libros || 'leido');
  else if (t.id === 'add') ui.tab === 'notas' ? noteSheet({}) : addSheet(ui.tab === 'deseos' ? 'deseo' : ui.libros || 'leido');
  else if (t.id === 'more') moreSheet();
  else if (t.id === 'filter') filterSheet();
  else if ('check' in x) checkSheet();
  else if ('retry' in x) guard(retryCovers)();
  else if ('unrated' in x) { F = {...noFilter(), score: ['-']}; ui.libros = 'leido'; ui.tab = 'libros'; ui.q = $('#q').value = ''; render(); scrollTo(0, 0); }
  else if ('clear' in x) { F = noFilter(); ui.libros = ''; render(); }
});
const dirty = () => current?.kind === 'book' && JSON.stringify(current.d) !== current.orig;
sheet.addEventListener('cancel', e => { e.preventDefault(); close(); });
sheet.addEventListener('click', e => { if (e.target === sheet) close(); });
$('#q').oninput = e => { ui.q = e.target.value; render(); };
$('#sort').onchange = e => { ui.sort[ui.tab] = e.target.value; render(); };
addEventListener('online', fillCovers);
(async () => {
  try {
    idb = await openDB(); books = await tx('books', 'readonly', o => o.getAll()); notes = await tx('notes', 'readonly', o => o.getAll());
    navigator.storage?.persist?.(); render(); fillCovers();
  } catch (e) { console.error(e); main.innerHTML = empty('No se puede guardar aquí', 'Abre la app fuera del modo privado de Safari.'); }
})();
if ('serviceWorker' in navigator && location.protocol === 'https:') { // al publicar una versión nueva, la app se recarga sola
  const had = !!navigator.serviceWorker.controller; let stale = false;
  const refresh = () => { if (stale && !sheet.open) location.reload(); };
  navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(reg => document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); })).catch(console.error);
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) { stale = true; refresh(); } });
  sheet.addEventListener('close', () => setTimeout(refresh, 8000)); // deja tiempo a «Deshacer» y «Recuperar»
}
