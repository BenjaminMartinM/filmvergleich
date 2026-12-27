'use strict';
const $ = i => document.getElementById(i);
const LIST = 'filmvergleich-app-v1', KEY = 'filmvergleich-omdb-key';
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const enc = encodeURIComponent;
const PORTALS = [
  { k: 'imdb', n: 'IMDb', max: 10, show: v => v.toFixed(1).replace('.', ','), url: f => 'https://www.imdb.com/title/' + enc(f.id) + '/' },
  { k: 'rt', n: 'Rotten Tomatoes', max: 100, show: v => v + ' %', url: f => 'https://www.rottentomatoes.com/search?search=' + enc(f.orig) },
  { k: 'mc', n: 'Metacritic', max: 100, show: v => String(v), url: f => 'https://www.metacritic.com/search/' + enc(f.orig) + '/' }];
const SORT = [['avg', 'Schnitt'], ['imdb', 'IMDb'], ['rt', 'Rotten Tomatoes'], ['mc', 'Metacritic']];
const read = k => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* privater Modus */ } };

const sample = (id, title, year, imdb, rt, mc) => ({ id, title, orig: title, year, imdb, rt, mc, date: '' });
let state = { sort: 'avg', films: [
  sample('tt0468569', 'The Dark Knight', '2008', 9, 94, 84),
  sample('tt1375666', 'Inception', '2010', 8.8, 87, 74),
  sample('tt0816692', 'Interstellar', '2014', 8.7, 73, 74)] };
try { const o = JSON.parse(read(LIST)); if (o && Array.isArray(o.films)) state = o; } catch { /* Beispiele behalten */ }
let key = read(KEY) || '';
let hits = [], run = 0;
const save = () => write(LIST, JSON.stringify(state));

const avg = f => {
  const a = PORTALS.filter(p => f[p.k] != null).map(p => f[p.k] * 100 / p.max);
  return a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
};
const val = (f, k) => (k === 'avg' ? avg(f) : f[k]) ?? -1;

function draw() {
  $('sort').innerHTML = SORT.map(([k, n]) => `<button data-s="${k}" aria-pressed="${state.sort === k}">${n}</button>`).join('');
  const best = {};
  PORTALS.forEach(p => { best[p.k] = Math.max(...state.films.map(f => val(f, p.k))); });
  state.films.sort((a, b) => val(b, state.sort) - val(a, state.sort) || val(b, 'avg') - val(a, 'avg'));
  $('list').innerHTML = state.films.map(f => `<li><div class="main"><h2>${esc(f.title)} <small>${esc(f.year)}</small></h2>${PORTALS.map(p => {
    const v = f[p.k], top = state.films.length > 1 && v != null && v === best[p.k];
    return `<a class="row" target="_blank" rel="noopener" href="${esc(p.url(f))}"><span>${p.n}${top ? '<em>Bester</em>' : ''}</span><span class="num">${v == null ? '–' : p.show(v)}</span><span class="track"><i style="width:${v == null ? 0 : v * 100 / p.max}%"></i></span></a>`;
  }).join('')}<div class="foot"><span>${f.date ? 'Stand ' + esc(f.date) : 'Beispiel, Stand Dez. 2026'}${f.wiki?.length ? '<br>' + esc(f.wiki.join(' und ')) + ' aus Wikipedia' : ''}</span><button data-r="${esc(f.id)}">Aktualisieren</button><button data-x="${esc(f.id)}">Entfernen</button></div></div>
    <div class="avg"><b>${avg(f) ?? '–'}</b>Schnitt</div></li>`).join('') || '<li class="empty" style="display:block;mask:none;-webkit-mask:none">Noch keine Filme. Gib oben einen Titel ein.</li>';
}
function drawHits() {
  $('hits').innerHTML = hits.map((h, i) => `<button data-h="${i}">${esc(h.title)}<small>${esc([h.year, h.info].filter(Boolean).join(', '))}</small></button>`).join('');
}
function say(text, label, fn) {
  $('msg').textContent = text;
  if (fn) { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; $('msg').append(' ', b); }
}
function setup(open, text = '') { $('setup').hidden = !open; $('ck').hidden = open; $('kmsg').textContent = text; }

async function getJson(url) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
  try { return await (await fetch(url, { signal: c.signal, cache: 'no-store' })).json(); }
  catch { throw new Error('net'); }
  finally { clearTimeout(t); }
}
async function omdb(params, k = key) {
  const r = await getJson('https://www.omdbapi.com/?' + new URLSearchParams({ ...params, apikey: k }));
  if (r.Response === 'True') return r;
  const e = String(r.Error || '');
  if (/limit/i.test(e)) throw new Error('limit');
  if (/api key/i.test(e)) throw new Error('key');
  return null;
}
function explain(e) {
  if (e.message === 'key') { setup(true, 'OMDb kennt diesen Schlüssel nicht. Hast du den Link in der E-Mail schon angetippt?'); say('Bitte prüfe deinen Schlüssel.'); }
  else if (e.message === 'limit') say('Das Tageslimit von OMDb ist erreicht. Morgen geht es weiter.');
  else if (e.message === 'net') say('Keine Verbindung zu OMDb. Prüfe dein Internet und versuch es noch einmal.');
  else { console.error(e); say('Das hat nicht geklappt. Versuch es noch einmal.'); }
}

// Neue Filme haben bei OMDb oft noch keine Kritikerwertungen, im Wikipedia-Artikel stehen sie meist schon.
const percent = (n, max = 100) => (n != null && +n <= max ? +n : null);
function parseReviews(text) {
  const rt = [...text.matchAll(/Rotten Tomatoes([^%\n]{0,140}?)\b(\d{1,3})%([^"“\n]{0,70})/g)]
    .find(m => /critic|review|approval|rating|positive/i.test(m[1] + m[3]) && !/Metacritic|audience/i.test(m[1]));
  const mc = text.match(/\b(\d{1,3}) out of 100 on Metacritic/) || text.match(/Metacritic(?:(?!Rotten Tomatoes)[^\n]){0,160}?\b(\d{1,3})(?: out of |\/)100/);
  return { rt: percent(rt?.[2]), mc: percent(mc?.[1]) };
}
async function wikipedia(id) {
  const api = (host, p) => getJson(`https://${host}/w/api.php?` + new URLSearchParams({ format: 'json', origin: '*', ...p }));
  const item = (await api('www.wikidata.org', { action: 'query', list: 'search', srsearch: 'haswbstatement:P345=' + id, srlimit: '1' })).query?.search?.[0]?.title;
  if (!item) return {};
  const page = (await api('www.wikidata.org', { action: 'wbgetentities', ids: item, props: 'sitelinks', sitefilter: 'enwiki' })).entities?.[item]?.sitelinks?.enwiki?.title;
  if (!page) return {};
  const pages = (await api('en.wikipedia.org', { action: 'query', prop: 'extracts', explaintext: '1', redirects: '1', titles: page })).query?.pages || {};
  return parseReviews(Object.values(pages)[0]?.extract || '');
}

// Deutsche Titel: Wikidata liefert zum Titel die IMDb-Nummer.
async function wikidata(q) {
  const api = p => getJson('https://www.wikidata.org/w/api.php?' + new URLSearchParams({ format: 'json', origin: '*', ...p }));
  const found = (await api({ action: 'wbsearchentities', search: q, language: 'de', uselang: 'de', type: 'item', limit: '20' })).search || [];
  if (!found.length) return [];
  const ents = (await api({ action: 'wbgetentities', ids: found.map(x => x.id).join('|'), props: 'claims' })).entities || {};
  return found.flatMap(x => {
    const claims = ents[x.id]?.claims || {}, first = p => claims[p]?.[0]?.mainsnak?.datavalue?.value;
    const id = first('P345');
    if (!/^tt\d+$/.test(id || '')) return [];
    return [{ id, title: x.label || q, info: x.description || '', year: (first('P577')?.time || '').slice(1, 5) }];
  });
}
async function searchOmdb(q) {
  const r = await omdb({ s: q, type: 'movie' });
  const one = r ? null : await omdb({ t: q, type: 'movie' });
  return (r?.Search || (one ? [one] : [])).map(m => ({ id: m.imdbID, title: m.Title, year: m.Year, info: '' }));
}
async function search(q) {
  const me = ++run;
  hits = []; drawHits(); say('Sucht …');
  try {
    const [a, b] = await Promise.all([searchOmdb(q), wikidata(q).catch(() => [])]);
    if (me !== run) return;
    const byId = new Map(b.map(h => [h.id, h]));
    a.forEach(h => byId.set(h.id, byId.has(h.id) ? { ...byId.get(h.id), year: h.year } : h));
    const low = q.toLowerCase(), exact = h => +(h.title.toLowerCase() === low);
    hits = [...byId.values()].sort((x, y) => exact(y) - exact(x)).slice(0, 10);
    drawHits();
    say(hits.length ? 'Welchen Film meinst du?' : 'Nichts gefunden. Probier den Originaltitel.');
  } catch (e) { if (me === run) explain(e); }
}
const number = s => { const n = parseFloat(s); return Number.isFinite(n) ? n : null; };
async function load(id, title) {
  const me = ++run;
  say('Lädt Wertungen …');
  try {
    const m = await omdb({ i: id });
    if (me !== run) return;
    if (!m) { say('Zu diesem Film hat OMDb keine Daten.'); return; }
    const rt = (m.Ratings || []).find(r => r.Source === 'Rotten Tomatoes');
    const f = { id, title: title || m.Title, orig: m.Title, year: m.Year, imdb: number(m.imdbRating), rt: number(rt?.Value), mc: number(m.Metascore), date: new Date().toLocaleDateString('de-DE') };
    state.films = state.films.filter(x => x.id !== id).concat(f);
    save(); hits = []; drawHits(); draw(); $('q').value = '';
    if (f.rt == null || f.mc == null) {
      say('Sucht fehlende Wertungen …');
      let found = null;
      try { found = await wikipedia(id); } catch { /* Meldung unten */ }
      f.wiki = PORTALS.filter(p => f[p.k] == null && found?.[p.k] != null).map(p => { f[p.k] = found[p.k]; return p.n; });
      if (state.films.includes(f)) { save(); draw(); }
      if (me !== run) return;
      if (!found) { say(f.title + ' ist drin. Fehlende Wertungen ließen sich gerade nicht nachladen. Tippe später auf „Aktualisieren“.'); return; }
    }
    say(f.title + (avg(f) == null ? ' ist drin, hat aber noch keine Wertungen.' : ' ist auf dem neuesten Stand.'));
  } catch (e) { if (me === run) explain(e); }
}

$('kf').addEventListener('submit', async e => {
  e.preventDefault();
  const k = $('key').value.trim();
  if (!k) return;
  $('ks').disabled = true; $('kmsg').textContent = 'Prüft …';
  try { await omdb({ i: 'tt1375666' }, k); key = k; write(KEY, k); $('key').value = ''; setup(false); say('Fertig. Such jetzt deinen ersten Film.'); }
  catch (err) { $('kmsg').textContent = err.message === 'key' ? 'OMDb kennt diesen Schlüssel nicht. Hast du den Link in der E-Mail schon angetippt?' : err.message === 'limit' ? 'Das Tageslimit dieses Schlüssels ist erreicht.' : 'Keine Verbindung zu OMDb. Versuch es noch einmal.'; }
  finally { $('ks').disabled = false; }
});
$('ck').addEventListener('click', () => { setup(true); scrollTo({ top: 0 }); $('key').focus(); });
$('f').addEventListener('submit', e => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!key) { setup(true, 'Trag zuerst deinen Schlüssel ein.'); $('key').focus(); return; }
  if (q) { $('q').blur(); search(q); }
});
$('hits').addEventListener('click', e => { const h = hits[e.target.closest('button')?.dataset.h]; if (h) load(h.id, h.title); });
$('sort').addEventListener('click', e => { const k = e.target.dataset.s; if (k) { state.sort = k; save(); draw(); } });
$('list').addEventListener('click', e => {
  const { r, x } = e.target.dataset;
  if (r) {
    scrollTo({ top: 0 });
    if (key) load(r, state.films.find(f => f.id === r).title); else setup(true, 'Trag zuerst deinen Schlüssel ein.');
  }
  if (x) {
    const f = state.films.find(y => y.id === x);
    state.films = state.films.filter(y => y.id !== x); save(); draw();
    say(f.title + ' entfernt.', 'Rückgängig', () => { if (!state.films.some(y => y.id === x)) state.films.push(f); save(); draw(); say(''); });
  }
});
setup(!key);
draw();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
