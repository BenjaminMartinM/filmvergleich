/* Kubatur – Oberfläche und Werkzeuge. */
'use strict';
{
const K = Kernel, { add, sub, mul, dot, cross, len, dist, norm, lerp, EPS } = K;
const $ = id => document.getElementById(id);
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1], AX = { x: X, y: Y, z: Z };
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// ---------- Zustand ----------
const S = {
  root: new K.Mesh(), path: [], sel: none(), past: [], future: [],
  pre: null, preSel: null,         // Vorschau während eines Werkzeugs
  lock: null, shiftDir: null, alt: false, shift: false,
  mx: -1, my: -1, inside: false, snap: null, ref: null, refEdge: null,
  mat: '#b5523b', last: null, dirty: true, moved: false,
};
const set = { unit: 'm', nav: 'pad', grid: true, shadow: true, axes: true, name: 'Gartenhaus' };
function none() { return { E: new Set(), F: new Set(), G: new Set() }; }
const isEmpty = s => !s || !(s.E.size + s.F.size + s.G.size + (s.V ? s.V.size : 0));
const store = { get(k) { try { return JSON.parse(localStorage.getItem('kubatur.' + k)); } catch { return null; } }, put(k, v) { try { localStorage.setItem('kubatur.' + k, JSON.stringify(v)); return true; } catch { return false; } } };

let view;
try { view = new View($('gl')); } catch (e) {
  $('view').insertAdjacentHTML('beforeend', '<div id="fatal"><p>Dieser Browser stellt kein WebGL2 bereit. Kubatur läuft in aktuellen Versionen von Safari, Chrome und Firefox.</p></div>');
  throw e;
}
const cam = view.cam, ctx = $('over').getContext('2d');
view.onrestore = () => refresh();

// ---------- Maße ----------
const UNIT = { mm: 1, cm: 10, dm: 100, m: 1000, km: 1e6 };
const num = (x, d) => x.toLocaleString('de-DE', { maximumFractionDigits: d });
const fmt = v => { const d = { mm: 1, cm: 2, m: 3 }[set.unit]; return num(v / UNIT[set.unit], d) + ' ' + set.unit; };
const fmtA = v => set.unit === 'mm' ? num(v, 0) + ' mm²' : set.unit === 'cm' ? num(v / 100, 1) + ' cm²' : num(v / 1e6, 3) + ' m²';
const fmtV = v => set.unit === 'm' ? num(v / 1e9, 3) + ' m³' : num(v / 1000, 1) + ' cm³';
function parseLen(t) {
  const m = /^([+-]?\d*(?:[.,]\d+)?)\s*(mm|cm|dm|m|km)?$/i.exec(t.trim());
  if (!m || !/\d/.test(m[1])) return null;
  return parseFloat(m[1].replace(',', '.')) * UNIT[(m[2] || set.unit).toLowerCase()];
}
const parseNum = t => { const m = /^([+-]?\d*(?:[.,]\d+)?)$/.exec(t.trim()); return m && /\d/.test(m[1]) ? parseFloat(m[1].replace(',', '.')) : null; };
/** Schrittweite, die beim aktuellen Zoom gerade noch sichtbar ist: 1, 2, 5, 10 … */
function step(p) {
  const s = cam.pixel(p), e = Math.pow(10, Math.floor(Math.log10(s)));
  return Math.max(0.1, [1, 2, 5, 10].find(k => k * e >= s * 0.95) * e);
}
const snapLen = (v, p) => { const s = step(p); return Math.round(Math.round(v / s) * s * 1e4) / 1e4; };

// ---------- Netz und Verlauf ----------
function act() { let m = S.root; for (const g of S.path) m = m.G.get(g).mesh; return m; }
function put(root, path, mesh) {
  if (!path.length) return mesh;
  const m = root.clone(), g = m.G.get(path[0]);
  m.G.set(path[0], { ...g, mesh: put(g.mesh, path.slice(1), mesh) });
  return m;
}
const keep = () => ({ root: S.root, path: S.path, sel: S.sel });
function commit(mesh, sel, last) {
  S.past.push(keep());
  if (S.past.length > 200) S.past.shift();
  S.future = [];
  S.root = put(S.root, S.path, mesh);
  S.sel = sel || S.sel;
  S.pre = S.preSel = null;
  S.last = last || null;
  S.ref = S.snap = null;
  pendingMove = S.inside;
  refresh(); save();
}
function travel(from, to) {
  if (!S[from].length) return;
  tool.cancel && tool.cancel();
  S[to].push(keep());
  Object.assign(S, S[from].pop());
  S.last = null; S.pre = S.preSel = null;
  refresh(); save();
}
let undoAt = 0;
const once = f => () => { const t = performance.now(); if (t - undoAt < 40) return; undoAt = t; f(); };
const undo = once(() => travel('past', 'future')), redo = once(() => travel('future', 'past'));
/** Letzten Schritt mit neuem Wert wiederholen (Maß nach dem Klick eintippen) */
function again(fn) { Object.assign(S, S.past.pop()); refresh(); fn(); }

let saveT = 0, saveWarned = false;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(saveNow, 400);
}
function saveNow() {
  clearTimeout(saveT);
  if (!store.put('doc', { root: K.toJSON(S.root), cam: cam.state() }) && !saveWarned) { saveWarned = true; toast('Automatisches Speichern ist hier nicht möglich. Bitte über Datei → Sichern speichern.'); }
  store.put('set', set);
}
addEventListener('pagehide', saveNow);

// ---------- Szene ----------
let items = [], pickItems = [];
function flatten(pre) {
  const out = [], P = S.path;
  const walk = (mesh, path, mat) => {
    const inAct = P.every((g, i) => path[i] === g), m = pre && inAct && path.length === P.length ? pre : mesh;
    out.push({ mesh: m, mat, path, act: inAct });
    for (const [id, g] of m.G) walk(g.mesh, [...path, id], g.mat || mat);
  };
  walk(S.root, [], null);
  return out;
}
function refresh() {
  const m = act();
  for (const [k, src] of [['E', m.E], ['F', m.F], ['G', m.G]]) for (const id of S.sel[k]) if (!src.has(id)) { S.sel = { E: filt(S.sel.E, m.E), F: filt(S.sel.F, m.F), G: filt(S.sel.G, m.G) }; break; }
  pickItems = flatten(null);
  items = S.pre ? flatten(S.pre) : pickItems;
  view.setItems(items);
  $('undo').disabled = !S.past.length; $('redo').disabled = !S.future.length;
  $('crumb').hidden = !S.path.length;
  if (S.path.length) { let g, q = S.root; for (const id of S.path) { g = q.G.get(id); q = g.mesh; } $('crumb').firstChild.textContent = 'In Gruppe „' + g.name + '“'; }
  info(); paintSel(); S.dirty = true;
}
const filt = (s, m) => new Set([...s].filter(x => m.has(x)));
function preview(mesh, sel) { S.pre = mesh; S.preSel = sel || null; items = flatten(mesh); view.setItems(items); paintSel(); S.dirty = true; }
function clearPreview() { if (S.pre) { S.pre = S.preSel = null; items = pickItems; view.setItems(items); paintSel(); } S.dirty = true; }

let selT = [], selE = [], hovT = [], hovC = null, selC = null;
function triOf(mesh, fids, out = []) { for (const f of fids) { const x = mesh.F.get(f); if (x) for (const v of mesh.tris(x)) out.push(...mesh.V.get(v)); } return out; }
function edgeOf(mesh, eids, out = []) { for (const e of eids) { const x = mesh.E.get(e); if (x) out.push(...mesh.V.get(x.a), ...mesh.V.get(x.b)); } return out; }
function boxEdges(lo, hi, out) {
  const p = i => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  for (const [a, b] of [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]) out.push(...p(a), ...p(b));
}
function paintSel() {
  const m = S.pre || act(), s = S.pre ? S.preSel || none() : S.sel;
  selT = triOf(m, s.F); selE = edgeOf(m, s.E);
  for (const id of s.G) { const g = m.G.get(id); if (g) { const b = g.mesh.info(); boxEdges(b.lo, b.hi, selE); } }
  S.dirty = true;
}
function hover(tri, col) { if (tri.length || hovT.length) S.dirty = true; hovT = tri; hovC = col || null; }
function setSel(s) { S.sel = s; paintSel(); info(); }

// ---------- Fangen ----------
const inGroup = (it, ex) => ex && ex.G && ex.G.has(it.path[S.path.length]) && it.act;
const isActive = it => it.act && it.path.length === S.path.length;
const lockDir = () => S.lock ? AX[S.lock] : S.shiftDir;

function skipper(ex, only) {
  if (!ex && !only) return null;
  return (it, f) => (only && !it.act) || inGroup(it, ex) || !!(ex && isActive(it) && ex.F && ex.F.has(f));
}
function hidden(p, s, skip) {
  const r = cam.ray(s[0], s[1]), h = pickFace(pickItems, r, skip);
  return !!h && h.t < dot(sub(p, r.o), r.d) - cam.pixel(p) * 4;
}
/** Nächste sichtbare Kante am Mauszeiger */
function edgeAt(mx, my, R, ex, only) {
  const cand = [], skip = skipper(ex, only);
  for (const it of pickItems) {
    if ((only && !it.act) || inGroup(it, ex)) continue;
    const pr = new Map(), at = v => { let s = pr.get(v); if (!s) pr.set(v, s = cam.project(it.mesh.V.get(v))); return s; };
    for (const [id, e] of it.mesh.E) {
      if (e.soft || (ex && isActive(it) && ex.E && ex.E.has(id))) continue;
      const a = at(e.a), b = at(e.b);
      if (a[2] <= 0 || b[2] <= 0) continue;
      const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, s = l ? Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / l)) : 0;
      const d = Math.hypot(a[0] + dx * s - mx, a[1] + dy * s - my);
      if (d < R) cand.push({ d, it, id, t: s * a[2] / (b[2] + s * (a[2] - b[2])), s: [a[0] + dx * s, a[1] + dy * s] });
    }
  }
  cand.sort((a, b) => a.d - b.d);
  for (const c of cand.slice(0, 12)) {
    const e = c.it.mesh.E.get(c.id), p = lerp(c.it.mesh.V.get(e.a), c.it.mesh.V.get(e.b), c.t);
    if (!hidden(p, c.s, skip)) return { p, item: c.it, eid: c.id, d: c.d, t: c.t };
  }
  return null;
}
function pointAt(mx, my, ex) {
  const cand = [], skip = skipper(ex);
  const test = (p, R, kind, it, v) => { const s = cam.project(p); if (s[2] <= 0) return; const d = Math.hypot(s[0] - mx, s[1] - my); if (d < R) cand.push({ d: d + (kind === 'end' ? 0 : 2), p, s, kind, item: it, v }); };
  test([0, 0, 0], 10, 'origin');
  for (const it of pickItems) {
    if (inGroup(it, ex)) continue;
    const m = it.mesh, mine = ex && isActive(it);
    for (const [v, p] of m.V) if (!(mine && ex.V && ex.V.has(v))) test(p, 11, 'end', it, v);
    for (const [id, e] of m.E) if (!e.soft && !e.curve && !(mine && ex.E && ex.E.has(id))) test(lerp(m.V.get(e.a), m.V.get(e.b), 0.5), 9, 'mid', it);
    for (const c of m.info().centers) test(c, 9, 'center', it);
  }
  cand.sort((a, b) => a.d - b.d);
  for (const c of cand.slice(0, 16)) if (c.kind === 'center' || c.kind === 'origin' || !hidden(c.p, c.s, skip)) return c;
  return null;
}
/** Parameter des Punkts auf der Geraden A + s·d, der dem Sehstrahl am nächsten liegt */
function onLine(A, d, ray) {
  const w = sub(A, ray.o), b = dot(d, ray.d), den = 1 - b * b;
  if (den < 1e-4) return null;
  return (b * dot(ray.d, w) - dot(d, w)) / den;
}
function hitPlane(ray, n, p) {
  const k = dot(ray.d, n);
  if (Math.abs(k) < 0.03) return null;
  const t = dot(sub(p, ray.o), n) / k;
  return t > 0 ? add(ray.o, mul(ray.d, t)) : null;
}
const NAME = { end: 'Endpunkt', mid: 'Mittelpunkt', center: 'Zentrum', origin: 'Ursprung', edge: 'Auf Kante', face: 'Auf Fläche', x: 'Auf roter Achse', y: 'Auf grüner Achse', z: 'Auf blauer Achse', par: 'Parallel zur Kante', perp: 'Senkrecht zur Kante', from: 'Auf Höhe des Punkts' };
const COL = { end: '#1f9d4d', mid: '#0aa5c9', center: '#7a3fd1', origin: '#e0a100', edge: '#d9342b', face: '#1a56f0', par: '#c22fbf', perp: '#c22fbf', from: '#5b616d' };
const axisCol = k => theme()[k];

/** Fangpunkt unter der Maus: {p, kind, label, col, face, edge, dir, from} */
function snapAt(mx, my, { anchor = null, ex = null, free = false } = {}) {
  const ray = cam.ray(mx, my), hit = pickFace(pickItems, ray, skipper(ex)), pt = pointAt(mx, my, ex);
  const mk = (p, kind, o = {}) => ({ p, kind, label: NAME[kind], col: COL[kind] || axisCol(kind), ray, hit, ...o });
  if (pt) dwell(pt);
  const L = lockDir();
  if (anchor && L && !free) {
    const kind = S.lock || ['x', 'y', 'z'].find(k => Math.abs(dot(AX[k], L)) > 0.9999) || 'par';
    const ref = pt || (hit && Math.abs(dot(hit.item.mesh.F.get(hit.fid).n, L)) > 0.999 ? { p: hit.p, kind: 'face' } : null);
    if (ref) { const p = add(anchor, mul(L, dot(sub(ref.p, anchor), L))); return mk(p, kind, { dir: L, locked: true, from: ref.p, label: NAME[kind] + ' · bis ' + NAME[ref.kind].replace('Auf ', '') }); }
    const s = onLine(anchor, L, ray);
    return mk(s === null ? anchor : add(anchor, mul(L, snapLen(s, anchor))), kind, { dir: L, locked: true });
  }
  if (pt) return mk(pt.p, pt.kind, { item: pt.item, v: pt.v, point: true });
  const ed = edgeAt(mx, my, 7, ex);
  if (ed) S.refEdge = ed;
  if (anchor && !free) {
    const dirs = [['x', X, 7], ['y', Y, 7], ['z', Z, 7]];
    const re = S.refEdge && S.refEdge.item.mesh.E.get(S.refEdge.eid);
    if (re) {
      const V = S.refEdge.item.mesh.V, d = norm(sub(V.get(re.b), V.get(re.a))), n = hit ? hit.item.mesh.F.get(hit.fid).n : Z;
      const off = v => [X, Y, Z].every(a => Math.abs(dot(a, v)) < 0.9999);
      if (off(d)) { dirs.push(['par', d, 5]); const q = cross(n, d); if (len(q) > 0.1) dirs.push(['perp', norm(q), 5]); }
    }
    const a2 = cam.project(anchor);
    let best = null;
    for (const [k, d, R] of dirs) {
      const s = onLine(anchor, d, ray);
      if (s === null) continue;
      const p = add(anchor, mul(d, s)), q = cam.project(p), px = Math.hypot(q[0] - mx, q[1] - my);
      if (q[2] > 0 && px < R && Math.hypot(q[0] - a2[0], q[1] - a2[1]) > 14 && (!best || px < best.px)) best = { k, d, s, p, px };
    }
    if (best) {
      if (ed) {   // Schnitt von Achse und Kante
        const e = ed.item.mesh.E.get(ed.eid), a = ed.item.mesh.V.get(e.a), u = norm(sub(ed.item.mesh.V.get(e.b), a)), w = sub(anchor, a), b = dot(best.d, u), den = 1 - b * b;
        if (den > 1e-6) {
          const s = (b * dot(u, w) - dot(best.d, w)) / den, p = add(anchor, mul(best.d, s));
          if (Math.abs(len(cross(sub(p, a), u))) < 0.05) return mk(p, best.k, { dir: best.d, edge: ed, label: NAME[best.k] + ' · auf Kante' });
        }
        if (ed.d + 2 < best.px || b > 0.9999) return mk(ed.p, 'edge', { edge: ed, item: ed.item });
      }
      if (S.ref) {
        const p = add(anchor, mul(best.d, dot(sub(S.ref, anchor), best.d))), q = cam.project(p);
        if (Math.hypot(q[0] - mx, q[1] - my) < 9 && dist(p, S.ref) > 1) return mk(p, best.k, { dir: best.d, from: S.ref, label: NAME[best.k] + ' · auf Höhe des Punkts' });
      }
      return mk(add(anchor, mul(best.d, snapLen(best.s, anchor))), best.k, { dir: best.d });
    }
  }
  if (ed) return mk(ed.p, 'edge', { edge: ed, item: ed.item });
  // Ebene unter der Maus, dazu Hilfslinien durch den zuletzt berührten Punkt
  let p, n, o = {}, kind;
  if (hit) { p = hit.p; n = hit.item.mesh.F.get(hit.fid).n; kind = 'face'; o = { item: hit.item, face: hit }; }
  else {
    const base = anchor || [0, 0, 0], f = cam.fwd, side = Math.abs(f[0]) > Math.abs(f[1]) ? X : Y;
    n = Math.abs(f[2]) > 0.06 ? Z : side;
    p = hitPlane(ray, n, n === Z ? [0, 0, 0] : base);
    if (!p) { n = side; p = hitPlane(ray, n, base) || base; }
    const s = step(p), k = n === Z ? 2 : n === X ? 0 : 1;
    p = p.map((c, i) => i === k ? c : Math.round(c / s) * s);
    kind = 'ground';
  }
  if (S.ref && Math.abs(dot(sub(S.ref, p), n)) < 0.05) for (const k of ['x', 'y', 'z']) {
    const d = AX[k];
    if (Math.abs(dot(d, n)) > 1e-6) continue;
    const s = onLine(S.ref, d, ray), q = s !== null && add(S.ref, mul(d, snapLen(s, S.ref))), c = q && cam.project(q);
    if (c && Math.hypot(c[0] - mx, c[1] - my) < 6) return mk(q, 'from', { ...o, from: S.ref, col: axisCol(k) });
  }
  return mk(p, kind, { ...o, label: kind === 'face' ? NAME.face : '' });
}
let dwellT = 0, dwellP = null;
function dwell(pt) {
  if (dwellP && dist(dwellP, pt.p) < EPS) return;
  dwellP = pt.p; clearTimeout(dwellT);
  dwellT = setTimeout(() => { if (S.snap && dist(S.snap.p, dwellP) < EPS) S.ref = dwellP; dwellP = null; }, 180);
}

/** Was liegt unter der Maus: {k: 'E'|'F'|'G', ids, hit} im aktiven Netz */
function entityAt(mx, my, edges = true) {
  const ray = cam.ray(mx, my), hit = pickFace(pickItems, ray, skipper(null, true)), ed = edges ? edgeAt(mx, my, 6, null, true) : null;
  const it = ed ? ed.item : hit && hit.item;
  if (!it) return null;
  if (it.path.length > S.path.length) return { k: 'G', ids: [it.path[S.path.length]], hit };
  const inf = it.mesh.info();
  if (ed) { const c = it.mesh.E.get(ed.eid).curve; return { k: 'E', ids: c ? inf.curves.get(c) : [ed.eid], hit }; }
  const g = inf.smooth.get(hit.fid);
  return { k: 'F', ids: g ? [...g.keys()] : [hit.fid], hit };
}
const selOf = e => { const s = none(); if (e) for (const i of e.ids) s[e.k].add(i); return s; };
/** Alles, was sich mit der Auswahl bewegt, vom Fangen ausschließen */
function exOf(s) {
  const m = act(), V = new Set(s.V || []), E = new Set(), F = new Set();
  for (const e of s.E) { const x = m.E.get(e); V.add(x.a); V.add(x.b); }
  for (const f of s.F) for (const l of m.F.get(f).loops) for (const v of l) V.add(v);
  if (V.size) {
    for (const [id, x] of m.E) if (V.has(x.a) || V.has(x.b)) E.add(id);
    for (const [id, f] of m.F) if (f.loops.some(l => l.some(v => V.has(v)))) F.add(id);
  }
  return { V, E, F, G: s.G };
}

// ---------- Zeichenebene ----------
function drawPlane(s) {
  let n, u = null;
  if (S.lock) n = AX[S.lock];
  else if (s.face || (s.hit && s.kind !== 'ground' && Math.abs(dot(sub(s.p, s.hit.p), s.hit.item.mesh.F.get(s.hit.fid).n)) < 0.05)) {
    const h = s.face || s.hit, f = h.item.mesh.F.get(h.fid);
    n = dot(f.n, cam.fwd) > 0 ? mul(f.n, -1) : f.n;
    const l = h.item.mesh.pts(f.loops[0]), es = l.map((p, i) => sub(l[(i + 1) % l.length], p)), flat = Math.abs(n[2]) > 0.999;
    if (flat && !es.some(e => Math.abs(e[0]) < 1e-3 * len(e) || Math.abs(e[1]) < 1e-3 * len(e))) u = norm(es.reduce((a, b) => len(a) > len(b) ? a : b));
  } else { const f = cam.fwd; n = Math.abs(f[2]) > 0.06 ? Z : Math.abs(f[0]) > Math.abs(f[1]) ? X : Y; }
  return frame(n, u);
}
function frame(n, u) { if (!u) u = Math.abs(n[2]) > 0.999 ? X : norm(cross(Z, n)); return { n, u, v: cross(n, u) }; }
function inPlane(s, pl, o) {
  const q = sub(s.p, mul(pl.n, dot(sub(s.p, o), pl.n)));
  if (s.point || s.kind === 'edge' || s.from || s.dir) return q;
  return hitPlane(s.ray, pl.n, o) || q;
}
/** Zweiter Punkt außerhalb der Ebene, aber achsparallel zum ersten: Ebene wechseln */
function replane(pl, a, s) {
  if (S.lock) return frame(AX[S.lock]);
  if (!s.point && s.kind !== 'edge' && !s.dir) return pl;
  const d = sub(s.p, a);
  if (Math.abs(dot(d, pl.n)) < 0.05) return pl;
  const k = ['x', 'y', 'z'].filter(c => Math.abs(dot(d, AX[c])) < 0.05);
  return k.length === 1 ? frame(AX[k[0]]) : pl;
}

// ---------- Werkzeuge ----------
const ICON = {
  select: '<path class="f" d="M6 3v16l4.2-3.8L13 21l2.6-1.2-2.8-5.6 5.4-.6z"/><path d="M6 3v16l4.2-3.8L13 21l2.6-1.2-2.8-5.6 5.4-.6z"/>',
  erase: '<path class="f" d="m9 8 7 7-4 4H8l-4-4z"/><path d="m13.5 4.5 6 6a1.5 1.5 0 0 1 0 2L13 19H8.500l-4-4a1.500 1.500 0 0 1 0-2l7-8.500a1.500 1.500 0 0 1 2 0zM9 8.500l7 7M13 19h7"/>',
  paint: '<path class="f" d="M4 12h14l-7 7.500z"/><path d="m10.500 4.500 8 7.500-7 7a1.500 1.500 0 0 1-2 0L4 13.500a1.500 1.500 0 0 1 0-2zM4 12h14.500M8.500 2.500l3 3"/><path class="s" d="M20.500 15c1 1.500 1.600 2.500 1.600 3.300a1.600 1.600 0 0 1-3.200 0c0-.8.6-1.800 1.600-3.300z"/>',
  line: '<path class="f" d="m15 5 4 4L8 20l-4.500.500L4 16z"/><path d="M4 20.200 5 15.500 16 4.500a2 2 0 0 1 2.800 0l.7.700a2 2 0 0 1 0 2.800L8.500 19zM14 6.500l3.500 3.500"/>',
  arc: '<path d="M4 17a8.500 8.500 0 0 1 16 0"/><path d="M4 17h16" stroke-dasharray="1.500 3"/><circle class="s" cx="4" cy="17" r="1.900"/><circle class="s" cx="20" cy="17" r="1.900"/><circle class="s" cx="12" cy="11.200" r="1.900"/>',
  rect: '<path class="f" d="M4 6h16v12H4z"/><path d="M4 6h16v12H4z"/><circle class="s" cx="4" cy="18" r="1.900"/><circle class="s" cx="20" cy="6" r="1.900"/>',
  circle: '<circle class="f" cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="8.500"/><path d="m12 12 6-6"/><circle class="s" cx="12" cy="12" r="1.700"/>',
  poly: '<path class="f" d="m12 3.500 7.500 4.250v8.500L12 20.500l-7.500-4.250v-8.500z"/><path d="m12 3.500 7.500 4.250v8.500L12 20.500l-7.500-4.250v-8.500z"/><circle class="s" cx="12" cy="12" r="1.700"/>',
  push: '<path class="f" d="m12 9 8 3.500-8 3.500-8-3.500z"/><path d="m4 12.500 8 3.500 8-3.500v4.500l-8 4-8-4zM12 16v5M4 12.500l4.500-2M20 12.500l-4.500-2M12 12.500V2.500M8.800 5.700 12 2.500l3.200 3.200"/>',
  offset: '<path d="M4 4h16v16H4z"/><path class="f" d="M8.500 8.500h7v7h-7z"/><path d="M8.500 8.500h7v7h-7z"/>',
  move: '<path d="M12 2.500v19M2.500 12h19M9.200 5.300 12 2.500l2.800 2.800M9.200 18.700l2.800 2.800 2.800-2.800M5.300 9.200 2.500 12l2.800 2.800M18.700 9.200l2.800 2.800-2.800 2.800"/>',
  rotate: '<path d="M19.500 9A8.300 8.300 0 1 0 20.300 13.500M20.300 4v5.300H15"/><circle class="s" cx="12" cy="12.300" r="1.800"/>',
  scale: '<path class="f" d="M3.500 11.500h9v9h-9z"/><path d="M3.500 11.500h9v9h-9zM8 6V3.500h12.500V16H18M12.500 11.500l5-5M13.700 6.300h4v4"/>',
  tape: '<path class="f" d="m3 15.500 12.500-12.500 5.500 5.500L8.500 21z"/><path d="m3 15.500 12.500-12.500 5.500 5.500L8.500 21zM6.200 12.300l2.300 2.300M9.300 9.200l3.200 3.200M12.400 6.100l2.300 2.300"/>',
  orbit: '<circle class="f" cx="12" cy="12" r="4.500"/><circle cx="12" cy="12" r="4.500"/><path d="M3 9.500c-1 3 3 6 9 6s10-3 9-6M18 8.500l3 .800.600-3"/>',
  pan: '<path class="f" d="M8 12.500V7l8-1 2.500 3v6l-3.500 6h-5z"/><path d="M8 13V6.200a1.500 1.500 0 0 1 3 0V11M11 10.500V4.500a1.500 1.500 0 0 1 3 0v6M14 10.500V6a1.500 1.500 0 0 1 3 0v6M17 9a1.500 1.500 0 0 1 3 0v5.500c0 4-2.500 6.500-6 6.500-3 0-4.500-1.200-6-3.500l-3.200-4.800c-.900-1.500 1-2.700 2.200-1.500L8 13"/>',
  fit: '<path d="M4 8.500V4h4.500M15.500 4H20v4.500M20 15.500V20h-4.500M8.500 20H4v-4.500"/><path class="f" d="m12 7.500 4 2.200v4.600l-4 2.200-4-2.200V9.700z"/><path d="m12 7.500 4 2.200v4.600l-4 2.200-4-2.200V9.700zM8 9.700l4 2.300 4-2.300M12 12v4.500"/>',
};
const RAIL = [['select', 'Auswählen', 'Leer'], ['erase', 'Radieren', 'E'], ['paint', 'Einfärben', 'B'], ['tape', 'Messen', 'T'], 0,
  ['line', 'Linie', 'L'], ['arc', 'Bogen', 'A'], ['rect', 'Rechteck', 'R'], ['circle', 'Kreis', 'C'], ['poly', 'Vieleck', 'N'], ['offset', 'Versatz', 'F'], 0,
  ['push', 'Drücken/Ziehen', 'P'], ['move', 'Verschieben, kopieren', 'M'], ['rotate', 'Drehen', 'Q'], ['scale', 'Skalieren', 'S'], 0,
  ['orbit', 'Umkreisen', 'O'], ['pan', 'Verschieben der Ansicht', 'H'], ['fit', 'Alles zeigen', '⇧Z']];
const COPYKEY = isMac ? '⌥' : 'Alt';

/** Gemeinsame Bedienung: Klick–bewegen–Klick und Ziehen–Loslassen */
const pull = (o) => Object.assign({
  on: false,
  down() { if (this.on) this.end(); else { this.begin(); this.t0 = performance.now(); } this.move(); },
  up(dragged) { if (dragged && this.on) { this.move(); this.end(); this.move(); } },
  cancel() { const was = this.on; this.on = false; clearPreview(); hover([]); return was; },
}, o);
const at = (o) => S.snap = snapAt(S.mx, S.my, o);

const tools = {
  select: {
    hint: 'Klicken wählt Kante, Fläche oder Gruppe. <b>Doppelklick</b> nimmt Angrenzendes mit oder öffnet eine Gruppe, <b>Dreifachklick</b> alles Verbundene. Rahmen aufziehen: nach rechts nur Umschlossenes, nach links auch Berührtes.',
    move() { S.snap = null; if (S.press && S.moved) this.box = [S.px, S.py, S.mx, S.my]; S.dirty = true; },
    down(e) {
      const now = performance.now(), same = now - (this.t || 0) < 380 && Math.hypot(S.mx - this.x, S.my - this.y) < 6;
      this.n = same ? this.n + 1 : 1; this.t = now; this.x = S.mx; this.y = S.my;
      const h = entityAt(S.mx, S.my);
      if (!h) { if (!S.shift) { if (S.path.length && this.n === 1) leaveGroup(); else setSel(none()); } return; }
      const m = act();
      if (this.n === 2 && h.k === 'G') return enterGroup(h.ids[0]);
      let s = selOf(h);
      if (this.n === 2 && h.k === 'F') for (const [e, fs] of m.info().ef) if (fs.some(f => s.F.has(f))) s.E.add(e);
      if (this.n === 2 && h.k === 'E') for (const e of h.ids) for (const f of m.info().ef.get(e)) s.F.add(f);
      if (this.n >= 3 && h.k !== 'G') s = connected(m, s);
      if (S.shift) {
        const c = { E: new Set(S.sel.E), F: new Set(S.sel.F), G: new Set(S.sel.G) };
        for (const k of ['E', 'F', 'G']) for (const i of s[k]) if (this.n === 1 && c[k].has(i)) c[k].delete(i); else c[k].add(i);
        s = c;
      }
      setSel(s);
    },
    up(dragged) {
      if (dragged && this.box) {
        const s = inBox(this.box);
        if (S.shift) for (const k of ['E', 'F', 'G']) for (const i of S.sel[k]) s[k].add(i);
        setSel(s);
      }
      this.box = null; S.dirty = true;
    },
    cancel() { if (this.box) { this.box = null; return true; } if (!isEmpty(S.sel)) { setSel(none()); return true; } if (S.path.length) { leaveGroup(); return true; } },
    draw() {
      if (!this.box) return;
      const [a, b, c, d] = this.box, cross_ = c < a;
      ctx.fillStyle = theme().sel + '22'; ctx.strokeStyle = theme().sel; ctx.lineWidth = 1.2; ctx.setLineDash(cross_ ? [5, 4] : []);
      ctx.beginPath(); ctx.rect(a, b, c - a, d - b); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
    },
  },

  erase: {
    hint: `Über Kanten klicken oder ziehen löscht sie samt angrenzender Flächen. Mit <b>${COPYKEY}</b> werden Kanten weichgezeichnet.`,
    enter() { this.s = none(); },
    move() {
      S.snap = null;
      if (S.press) {
        const h = entityAt(S.mx, S.my);
        if (h && h.k !== 'F') for (const i of h.ids) this.s[h.k].add(i);
        this.mark();
      }
    },
    mark() { selC = '#d9342b'; selT = []; selE = edgeOf(act(), this.s.E); for (const g of this.s.G) { const b = act().G.get(g).mesh.info(); boxEdges(b.lo, b.hi, selE); } S.dirty = true; },
    down() { this.move(); },
    up() {
      const s = this.s; this.s = none(); selC = null;
      if (isEmpty(s)) return paintSel();
      const m = act().clone();
      if (S.alt) for (const e of s.E) m.E.set(e, { ...m.E.get(e), soft: true });
      else K.remove(m, s);
      commit(m, none());
    },
    cancel() { this.s = none(); selC = null; paintSel(); },
  },

  paint: {
    hint: `Fläche oder Gruppe anklicken, um sie einzufärben. <b>${COPYKEY}</b>-Klick übernimmt eine Farbe.`,
    enter() { this.auto = !document.body.classList.contains('panel'); document.body.classList.add('panel'); },
    move() { S.snap = null; const h = entityAt(S.mx, S.my, false); hover(h && h.k === 'F' ? triOf(act(), h.ids) : h ? triOfGroup(h.ids[0]) : [], S.mat); if (S.press && !S.alt) this.apply(h); },
    down() {
      const h = entityAt(S.mx, S.my, false);
      if (S.alt) { if (h) setMat((h.k === 'F' ? act().F.get(h.ids[0]).mat : act().G.get(h.ids[0]).mat || h.hit.item.mesh.F.get(h.hit.fid).mat) || '#ffffff'); return; }
      this.apply(h);
    },
    apply(h) {
      if (!h) return;
      const src = act(), mat = S.mat === '#ffffff' && h.k === 'G' ? null : S.mat;
      const ids = h.k === 'F' && S.sel.F.has(h.ids[0]) ? [...S.sel.F] : h.ids;
      if (ids.every(i => src[h.k].get(i).mat === mat)) return;
      const m = src.clone();
      for (const i of ids) m[h.k].set(i, { ...m[h.k].get(i), mat });
      commit(m);
    },
    up() {}, cancel() { hover([]); },
  },

  tape: pull({
    hint() { return this.on ? 'Zweiten Punkt anklicken.' : 'Zwei Punkte anklicken, um den Abstand zu messen.'; },
    begin() { this.a = S.snap.p; this.b = null; this.on = true; },
    move() { const s = at({ anchor: this.on ? this.a : null }); if (this.on) { this.b = s.p; measure('Abstand', fmt(dist(this.a, s.p))); } },
    end() { this.b = S.snap.p; this.on = false; },
    cancel() { const w = this.on || this.b; this.on = false; this.a = this.b = null; return w; },
    draw() {
      if (!this.a || !this.b) return;
      const d = sub(this.b, this.a);
      seg(this.a, this.b, theme().edge, 1.8, [6, 4]); dotAt(this.a, theme().edge); dotAt(this.b, theme().edge);
      label(lerp(this.a, this.b, 0.5), fmt(len(d)));
    },
  }),

  line: pull({
    hint() { return this.on ? 'Nächsten Punkt anklicken oder <b>Länge eintippen</b> und Enter. Pfeiltasten sperren eine Achse, Esc beendet.' : 'Startpunkt anklicken. Geschlossene Linienzüge werden zu Flächen.'; },
    begin() { this.a = S.snap.p; this.on = true; },
    move() { const s = at({ anchor: this.on ? this.a : null }); if (this.on) measure('Länge', fmt(dist(this.a, s.p))); },
    end() { this.go(this.a, S.snap.p); },
    go(a, b) {
      if (dist(a, b) < EPS) return;
      const m = act().clone(), n = m.F.size;
      K.stitch(m, [{ a, b }], [], { fill: true });
      this.on = m.F.size <= n; this.a = b;
      const u = norm(sub(b, a));
      commit(m, none(), { parse: t => { const l = parseLen(t); return l && (() => this.go(a, add(a, mul(u, l)))); } });
    },
    value(t) { const l = parseLen(t); if (!l || dist(this.a, S.snap.p) < EPS) return false; this.go(this.a, add(this.a, mul(norm(sub(S.snap.p, this.a)), l))); return true; },
    draw() { if (this.on && S.snap) { seg(this.a, S.snap.p, S.snap.dir ? S.snap.col : theme().edge, S.snap.locked ? 3 : 1.8); if (dist(this.a, S.snap.p) > EPS) label(lerp(this.a, S.snap.p, 0.5), fmt(dist(this.a, S.snap.p))); } },
  }),

  rect: pull({
    hint() { return this.on ? 'Gegenüberliegende Ecke anklicken oder Maße eintippen, z. B. <b>4;3</b>. Pfeiltasten drehen die Ebene.' : 'Erste Ecke anklicken. Pfeiltasten: Ebene quer zur roten (→), grünen (←) oder blauen (↑) Achse.'; },
    begin() { this.a = S.snap.p; this.pl = drawPlane(S.snap); this.on = true; },
    move() {
      const s = at(this.on ? { anchor: this.a, free: true } : { free: true });
      if (!this.on) return;
      const pl = this.cur = replane(this.pl, this.a, s), q = inPlane(s, pl, this.a), exact = s.point || s.kind === 'edge' || s.from;
      let w = dot(sub(q, this.a), pl.u), h = dot(sub(q, this.a), pl.v);
      if (!exact) { w = snapLen(w, q); h = snapLen(h, q); }
      this.sq = !exact && Math.abs(Math.abs(w) - Math.abs(h)) < 7 * cam.pixel(q) && Math.abs(w) > EPS;
      if (this.sq) h = Math.sign(h || 1) * Math.abs(w);
      this.w = w; this.h = h;
      if (this.sq) S.snap = { ...s, p: this.pts(w, h, pl)[2], label: 'Quadrat', col: COL.par, kind: 'par' };
      measure('Maße', fmt(Math.abs(w)) + '; ' + fmt(Math.abs(h)));
    },
    pts(w, h, pl) { const a = this.a, b = add(a, mul(pl.u, w)); return [a, b, add(b, mul(pl.v, h)), add(a, mul(pl.v, h))]; },
    end() { this.go(this.a, this.w, this.h, this.cur); },
    go(a, w, h, pl) {
      if (Math.abs(w) < EPS || Math.abs(h) < EPS) return;
      this.a = a; this.on = false;
      const m = act().clone();
      K.stitch(m, K.ring(this.pts(w, h, pl)), [], { fill: true });
      commit(m, none(), { parse: t => { const v = this.two(t, w, h); return v && (() => this.go(a, v[0], v[1], pl)); } });
    },
    two(t, w, h) {
      const p = t.split(/\s*[;x×*]\s*/i).map(x => x === '' ? NaN : parseLen(x));
      if (p.length !== 2 || p.every(Number.isNaN) || p.includes(null)) return null;
      return [Number.isNaN(p[0]) ? w : p[0] * Math.sign(w || 1), Number.isNaN(p[1]) ? h : p[1] * Math.sign(h || 1)];
    },
    value(t) { const v = this.two(t, this.w, this.h); if (!v) return false; this.go(this.a, v[0], v[1], this.cur); return true; },
    draw() { if (this.on && this.cur) { const p = this.pts(this.w, this.h, this.cur); area(p); label(lerp(p[0], p[1], 0.5), fmt(Math.abs(this.w))); label(lerp(p[1], p[2], 0.5), fmt(Math.abs(this.h))); } },
  }),

  circle: round('circle', 24), poly: round('poly', 6),

  arc: pull({
    n: 12,
    hint() { return !this.on ? 'Startpunkt des Bogens anklicken.' : !this.b ? 'Endpunkt anklicken oder Sehnenlänge eintippen.' : 'Wölbung ziehen oder Stichhöhe eintippen. <b>16s</b> setzt die Segmente.'; },
    begin() { this.a = S.snap.p; this.pl = drawPlane(S.snap); this.b = null; this.on = true; },
    move() {
      const s = at({ anchor: this.on && !this.b ? this.a : null, free: !!this.b });
      if (!this.on) return;
      if (!this.b) return measure('Länge', fmt(dist(this.a, s.p)));
      const d = norm(sub(this.b, this.a)), mid = lerp(this.a, this.b, 0.5), n = norm(cross(cross(d, this.pl.n), d)), up = norm(cross(n, d)), q = inPlane(s, { n }, this.a), c = dist(this.a, this.b) / 2;
      let h = dot(sub(q, mid), up);
      if (!s.point) h = snapLen(h, mid);
      this.half = Math.abs(Math.abs(h) - c) < 8 * cam.pixel(mid);
      if (this.half) { h = Math.sign(h) * c; S.snap = { ...s, p: add(mid, mul(up, h)), label: 'Halbkreis', col: COL.par, kind: 'par' }; }
      this.h = mul(up, h);
      measure('Stichhöhe', fmt(Math.abs(h)));
    },
    end() { if (!this.b) { if (dist(this.a, S.snap.p) > EPS) this.b = S.snap.p; } else this.go(this.a, this.b, this.h, this.n); },
    up(dragged) { if (dragged && this.on && !this.b) this.end(); },
    go(a, b, h, n) {
      if (len(h) < EPS) return;
      this.on = false; this.b = null;
      const m = act().clone();
      K.stitch(m, K.chain(K.arcPts(a, b, h, n), K.newId()), [], { fill: true });
      commit(m, none(), { parse: t => { const s = /^(\d+)\s*s$/i.exec(t), l = parseLen(t); return s ? () => this.go(a, b, h, Math.max(2, Math.min(200, +s[1]))) : l && (() => this.go(a, b, mul(norm(h), l), n)); } });
    },
    value(t) {
      const s = /^(\d+)\s*s$/i.exec(t), l = parseLen(t);
      if (s) { this.n = Math.max(2, Math.min(200, +s[1])); return true; }
      if (!l) return false;
      if (!this.b) { if (dist(this.a, S.snap.p) < EPS) return false; this.b = add(this.a, mul(norm(sub(S.snap.p, this.a)), l)); return true; }
      this.go(this.a, this.b, mul(norm(this.h), l), this.n); return true;
    },
    draw() { if (!this.on) return; if (!this.b) seg(this.a, S.snap.p, S.snap.dir ? S.snap.col : theme().edge, 1.8); else if (this.h) { path(K.arcPts(this.a, this.b, this.h, this.n), theme().edge, 2); seg(this.a, this.b, theme().edge, 1, [4, 4]); } },
  }),

  push: pull({
    hint() { return this.on ? 'Ziehen, klicken oder <b>Abstand eintippen</b> und Enter.' : `Fläche anklicken und herausziehen oder hineindrücken. Doppelklick wiederholt das letzte Maß. Mit <b>${COPYKEY}</b> bleibt die alte Fläche stehen.`; },
    begin() {
      const h = entityAt(S.mx, S.my, false);
      if (!h) return;
      if (h.k === 'G') return toast('Das ist eine Gruppe. Mit Auswählen doppelklicken, um sie zu öffnen.');
      if (h.ids.length > 1) return toast('Gewölbte Flächen lassen sich nicht ziehen. Nimm eine ebene Fläche.');
      const m = act(), f = m.F.get(h.ids[0]);
      Object.assign(this, { on: true, f: h.ids[0], p: h.hit.p, n: dot(f.n, cam.fwd) > 0 ? -1 : 1, d: 0, keep: null });
      this.N = mul(f.n, this.n);
      this.ex = { F: new Set([this.f]) };
      // Gegenflächen in beide Richtungen: dort endet das Ziehen
      this.stop = [1, -1].map(s => {
        const ray = { o: this.p, d: mul(this.N, s) }, r = pickFace(pickItems.filter(isActive), ray, (it, x) => x === this.f || Math.abs(dot(sub(m.V.get(m.F.get(x).loops[0][0]), this.p), this.N)) < 0.05 && Math.abs(dot(m.F.get(x).n, this.N)) > 0.999);
        return r && Math.abs(dot(m.F.get(r.fid).n, this.N)) > 0.9999 ? r.t : Infinity;
      });
      hover([]);
    },
    move() {
      if (!this.on) {
        S.snap = null;
        const h = entityAt(S.mx, S.my, false);
        hover(h && h.k === 'F' && h.ids.length === 1 ? triOf(act(), h.ids) : []);
        return;
      }
      const s = snapAt(S.mx, S.my, { ex: this.ex, free: true }), A = this.p;
      let d = null, lab = '';
      const f = s.face && s.item.mesh.F.get(s.face.fid);
      if (s.point || s.kind === 'edge') { d = dot(sub(s.p, A), this.N); lab = 'Bis ' + s.label.replace('Auf ', ''); }
      else if (f && Math.abs(dot(f.n, this.N)) > 0.9999) { d = dot(sub(s.p, A), this.N); lab = 'Bis Fläche'; }
      if (d === null || Math.abs(d) < EPS) { const t = onLine(A, this.N, cam.ray(S.mx, S.my)); d = t === null ? this.d : snapLen(t, A); lab = ''; }
      this.stop.forEach((t, i) => { const k = i ? -d : d; if (k > t || Math.abs(k - t) < 8 * cam.pixel(A)) { d = i ? -t : t; lab = 'Bis Fläche'; } });
      const same = Math.abs(d - this.d) < 1e-6 && this.altWas === S.alt;
      this.d = d; this.altWas = S.alt;
      S.snap = { p: add(A, mul(this.N, d)), label: lab, col: COL.face, kind: lab ? 'face' : '', from: lab ? s.p : null };
      measure('Abstand', fmt(Math.abs(d)));
      if (same) return;
      if (Math.abs(d) < EPS) return clearPreview();
      const m = act().clone();
      K.pushPull(m, this.f, d * this.n, S.alt ? true : null);
      preview(m);
    },
    end() {
      let d = this.d;
      if (Math.abs(d) < EPS && this.lastD && performance.now() - this.t0 < 380) d = this.lastD;
      const { f, n } = this;
      this.on = false;
      if (Math.abs(d) < EPS) return clearPreview();
      this.go(f, d, n, S.alt ? true : null);
    },
    go(f, d, n, keep_) {
      this.lastD = d; this.on = false;
      const m = act().clone();
      K.pushPull(m, f, d * n, keep_);
      commit(m, none(), { parse: t => { const l = parseLen(t); return l && (() => this.go(f, l * Math.sign(d), n, keep_)); } });
    },
    value(t) { const l = parseLen(t); if (!l) return false; this.go(this.f, l * (this.d < 0 ? -1 : 1), this.n, S.alt ? true : null); return true; },
    draw() { if (this.on) { const q = add(this.p, mul(this.N, this.d)); seg(this.p, q, theme().sel, 1.5, [4, 3]); if (Math.abs(this.d) > EPS) label(lerp(this.p, q, 0.5), fmt(Math.abs(this.d))); } },
  }),

  offset: pull({
    hint() { return this.on ? 'Abstand ziehen, klicken oder eintippen.' : 'Fläche anklicken, um ihren Rand nach innen oder außen zu versetzen.'; },
    begin() {
      const h = entityAt(S.mx, S.my, false);
      if (!h || h.k !== 'F' || h.ids.length > 1) return h && toast(h.k === 'G' ? 'Das ist eine Gruppe. Mit Auswählen doppelklicken, um sie zu öffnen.' : 'Versatz geht nur auf ebenen Flächen.');
      const m = act(), f = m.F.get(h.ids[0]), l = f.loops[0], c = l.map((v, i) => m.E.get(m.edgeBetween(v, l[(i + 1) % l.length])).curve);
      Object.assign(this, { on: true, n: f.n, pts: m.pts(l), curve: c[0] && c.every(x => x === c[0]), d: 0, ring: null });
      hover(triOf(m, h.ids));
    },
    move() {
      if (!this.on) { S.snap = null; const h = entityAt(S.mx, S.my, false); hover(h && h.k === 'F' && h.ids.length === 1 ? triOf(act(), h.ids) : []); return; }
      const ray = cam.ray(S.mx, S.my), q = hitPlane(ray, this.n, this.pts[0]);
      S.snap = null;
      if (!q) return;
      let best = Infinity;
      this.pts.forEach((a, i) => { const b = this.pts[(i + 1) % this.pts.length], u = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(q, a), u) / dot(u, u))); best = Math.min(best, dist(q, add(a, mul(u, t)))); });
      const [u, v] = K.basis(this.n), to = p => [dot(p, u), dot(p, v)], [x, y] = to(q);
      const d = snapLen(best, q) * (K.inLoops(x, y, [this.pts.map(to)]) ? 1 : -1), r = Math.abs(d) > EPS && K.offsetLoop(this.pts, this.n, d);
      if (r) { this.d = d; this.ring = r; }
      measure('Abstand', fmt(Math.abs(this.d)));
    },
    end() { this.on = false; if (this.ring) this.go(this.pts, this.n, this.d, this.curve); },
    go(pts, n, d, curve) {
      const r = K.offsetLoop(pts, n, d);
      if (!r) { toast('So weit lässt sich dieser Rand nicht versetzen.'); return false; }
      this.on = false;
      const m = act().clone();
      K.stitch(m, K.ring(r, curve ? K.newId() : 0), [], { fill: true });
      commit(m, none(), { parse: t => { const l = parseLen(t); return l && K.offsetLoop(pts, n, l * Math.sign(d)) && (() => this.go(pts, n, l * Math.sign(d), curve)); } });
      return true;
    },
    value(t) { const l = parseLen(t); return !!l && this.go(this.pts, this.n, l * (this.d < 0 ? -1 : 1), this.curve); },
    draw() { if (this.on && this.ring) path([...this.ring, this.ring[0]], theme().sel, 2.2); },
  }),

  move: pull({
    copy: false,
    hint() { return this.on ? `Ziel anklicken oder <b>Länge eintippen</b>. ${COPYKEY} schaltet Kopieren ${this.copy ? 'aus' : 'ein'}, Pfeiltasten sperren eine Achse.` : `Greifpunkt anklicken: bewegt die Auswahl oder das Element unter der Maus. <b>${COPYKEY}</b> kopiert; danach macht <b>5x</b> eine Reihe.`; },
    begin() {
      let s = S.sel;
      if (isEmpty(s)) {
        if (S.snap.kind === 'end' && isActive(S.snap.item)) s = { ...none(), V: new Set([S.snap.v]) };
        else s = selOf(entityAt(S.mx, S.my));
        this.own = true;
      } else this.own = false;
      if (isEmpty(s)) return toast('Hier ist nichts zum Verschieben.');
      Object.assign(this, { on: true, s, a: S.snap.p, copy: S.alt, ex: exOf(s), v: null });
      hover([]);
    },
    key(k) { if (k === 'Alt' && this.on) { this.copy = !this.copy; this.v = null; return true; } },
    move() {
      const s = at({ anchor: this.on ? this.a : null, ex: this.on && !this.copy ? this.ex : null });
      if (!this.on) {
        if (isEmpty(S.sel)) { const h = s.kind === 'end' && s.item && isActive(s.item) ? null : entityAt(S.mx, S.my); hover(h && h.k === 'F' ? triOf(act(), h.ids) : h && h.k === 'G' ? triOfGroup(h.ids[0]) : []); }
        return;
      }
      const v = sub(s.p, this.a);
      measure('Länge', fmt(len(v)));
      if (this.v && dist(v, this.v) < 1e-6) return;
      this.v = v;
      if (len(v) < EPS) return clearPreview();
      const m = act().clone(), r = shift(m, this.s, p => add(p, v), this.copy);
      preview(m, r);
    },
    end() { const v = sub(S.snap.p, this.a); this.on = false; if (len(v) < EPS) return clearPreview(); this.go(this.s, v, this.copy, 1, false); },
    go(s, v, copy, n, div) {
      const m = act().clone(), own = this.own, r = copy ? many(m, s, n, i => p => add(p, mul(v, div ? i / n : i))) : shift(m, s, p => add(p, v), false);
      this.on = false;
      commit(m, own && !copy ? none() : r, { parse: t => { const c = copy && times(t), l = parseLen(t); return c ? () => this.go(s, v, copy, c.n, c.div) : l && (() => this.go(s, mul(norm(v), l), copy, n, div)); } });
    },
    value(t) { const l = parseLen(t), v = this.v; if (!l || !v || len(v) < EPS) return false; this.go(this.s, mul(norm(v), l), this.copy, 1, false); return true; },
    draw() { if (this.on && S.snap) { seg(this.a, S.snap.p, S.snap.dir ? S.snap.col : theme().dim, S.snap.locked ? 2.6 : 1.5, [5, 4]); if (dist(this.a, S.snap.p) > EPS) label(lerp(this.a, S.snap.p, 0.5), fmt(dist(this.a, S.snap.p)) + (this.copy ? ' · Kopie' : '')); } },
  }),

  rotate: pull({
    hint() { return !this.on ? 'Drehpunkt anklicken. Pfeiltasten legen die Drehachse fest.' : !this.r ? 'Bezugsrichtung anklicken.' : `Drehen und klicken oder <b>Winkel eintippen</b>. ${COPYKEY} schaltet Kopieren ${this.copy ? 'aus' : 'ein'}.`; },
    begin() {
      let s = S.sel;
      this.own = isEmpty(s);
      if (this.own) s = selOf(entityAt(S.mx, S.my));
      if (isEmpty(s)) return toast('Zuerst etwas auswählen, dann drehen.');
      Object.assign(this, { on: true, s, c: S.snap.p, pl: drawPlane(S.snap), r: null, ang: 0, copy: S.alt, ex: exOf(s) });
    },
    key(k) { if (k === 'Alt' && this.on) { this.copy = !this.copy; this.was = null; return true; } if (this.on && !this.r && S.lock) this.pl = frame(AX[S.lock]); },
    move() {
      const s = at({ anchor: this.on ? this.c : null, free: true, ex: this.on && this.r && !this.copy ? this.ex : null });
      this.show = this.on ? this.pl : drawPlane(s);
      if (!this.on) return;
      const q = sub(inPlane(s, this.pl, this.c), this.c);
      if (len(q) < EPS) return;
      let a = Math.atan2(dot(q, this.pl.v), dot(q, this.pl.u));
      const near = Math.round(a / (Math.PI / 12)) * Math.PI / 12;
      if (!this.r) { if (!s.point && Math.abs(a - near) < 0.06) a = near; this.a0 = a; return; }
      let w = a - this.r.a;
      const g = Math.round(w / (Math.PI / 12)) * Math.PI / 12, one = Math.PI / 180;
      if (!s.point) w = Math.abs(w - g) < 0.05 ? g : Math.round(w / one) * one;
      while (w > Math.PI) w -= 2 * Math.PI;
      while (w <= -Math.PI) w += 2 * Math.PI;
      this.ang = w;
      measure('Winkel', num(Math.abs(w) * 180 / Math.PI, 2) + '°');
      if (this.was === w) return;
      this.was = w;
      if (Math.abs(w) < 1e-7) return clearPreview();
      const m = act().clone();
      preview(m, shift(m, this.s, K.rotator(this.c, this.pl.n, w), this.copy));
    },
    end() {
      if (!this.r) { this.r = { a: this.a0 || 0 }; this.was = null; return; }
      this.on = false;
      if (Math.abs(this.ang) < 1e-7) return clearPreview();
      this.go(this.s, this.c, this.pl.n, this.ang, this.copy, 1, false);
    },
    up(dragged) { if (dragged && this.on && !this.r) this.end(); },
    go(s, c, n, w, copy, k, div) {
      const m = act().clone(), own = this.own, r = copy ? many(m, s, k, i => K.rotator(c, n, div ? w * i / k : w * i)) : shift(m, s, K.rotator(c, n, w), false);
      this.on = false;
      commit(m, own && !copy ? none() : r, { parse: t => { const x = copy && times(t), a = parseNum(t.replace('°', '')); return x ? () => this.go(s, c, n, w, copy, x.n, x.div) : a && (() => this.go(s, c, n, a * Math.PI / 180 * Math.sign(w), copy, k, div)); } });
    },
    value(t) { const a = parseNum(t.replace('°', '')); if (!a || !this.r) return false; this.go(this.s, this.c, this.pl.n, a * Math.PI / 180 * (this.ang < 0 ? -1 : 1), this.copy, 1, false); return true; },
    draw() {
      const pl = this.show, s = S.snap;
      if (!pl || !s) return;
      const c = this.on ? this.c : s.p, R = 62 * cam.pixel(c), P = a => add(c, add(mul(pl.u, Math.cos(a) * R), mul(pl.v, Math.sin(a) * R)));
      const k = ['x', 'y', 'z'].find(k => Math.abs(dot(AX[k], pl.n)) > 0.999), col = k ? axisCol(k) : theme().edge;
      const pts = Array.from({ length: 49 }, (_, i) => P(i / 48 * 2 * Math.PI));
      path(pts, col, 2, col + '22');
      for (let i = 0; i < 24; i++) seg(P(i * Math.PI / 12), lerp(P(i * Math.PI / 12), c, i % 2 ? 0.07 : 0.14), col, 1.2);
      if (this.on) {
        const a = this.r ? this.r.a : this.a0 || 0;
        seg(c, lerp(c, P(a), 1.5), theme().edge, 1.5, [4, 3]);
        if (this.r) { seg(c, lerp(c, P(a + this.ang), 1.5), theme().sel, 2.2); label(lerp(c, P(a + this.ang / 2), 1.25), num(Math.abs(this.ang) * 180 / Math.PI, 1) + '°' + (this.copy ? ' · Kopie' : '')); }
      }
    },
  }),

  scale: pull({
    hint() { return this.on ? 'Ziehen, klicken oder Faktor (<b>1,5</b>) bzw. Länge (<b>2 m</b>) eintippen.' : isEmpty(S.sel) ? 'Element anklicken, das skaliert werden soll.' : `Griff ziehen: Ecken skalieren gleichmäßig, Seiten in eine Richtung. Mit <b>${COPYKEY}</b> um die Mitte.`; },
    grips() {
      const m = act(), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], grow = p => p.forEach((c, i) => { lo[i] = Math.min(lo[i], c); hi[i] = Math.max(hi[i], c); });
      for (const v of exOf(S.sel).V) grow(m.V.get(v));
      for (const g of S.sel.G) { const b = m.G.get(g).mesh.info(); grow(b.lo); grow(b.hi); }
      const out = [], flat = [0, 1, 2].map(i => hi[i] - lo[i] < EPS);
      for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (let z = -1; z < 2; z++) {
        const s = [x, y, z], k = s.filter(c => c).length;
        if (!k || s.some((c, i) => c && flat[i]) || (k !== 1 && k !== flat.filter(f => !f).length)) continue;
        out.push({ s, p: s.map((c, i) => c < 0 ? lo[i] : c > 0 ? hi[i] : (lo[i] + hi[i]) / 2) });
      }
      return { lo, hi, out };
    },
    pick() { let b = null; if (!isEmpty(S.sel)) for (const g of this.grips().out) { const q = cam.project(g.p), d = Math.hypot(q[0] - S.mx, q[1] - S.my); if (d < 14 && (!b || d < b.d)) b = { ...g, d }; } return b; },
    begin() {
      const g = this.pick();
      if (!g) return setSel(selOf(entityAt(S.mx, S.my)));
      const { lo, hi } = this.grips();
      Object.assign(this, { on: true, g, lo, hi, s: S.sel, f: 1, ex: exOf(S.sel) });
    },
    move() {
      if (!this.on) { S.snap = null; this.h = this.pick(); S.dirty = true; return; }
      const { g, lo, hi } = this, mid = lerp(lo, hi, 0.5), o = S.alt ? mid : g.s.map((c, i) => c < 0 ? hi[i] : c > 0 ? lo[i] : mid[i]), d = sub(g.p, o), L = len(d), u = mul(d, 1 / L);
      const s = snapAt(S.mx, S.my, { ex: this.ex, free: true }), one = g.s.filter(c => c).length === 1;
      let t = s.point ? dot(sub(s.p, o), u) : onLine(o, u, cam.ray(S.mx, S.my));
      if (t === null) return;
      if (!s.point) t = one ? snapLen(t, o) : Math.round(t / L * 20) / 20 * L;
      let f = t / L;
      if (Math.abs(f) < 0.01) f = 0.01 * (f < 0 ? -1 : 1);
      S.snap = { p: add(o, mul(u, f * L)), label: s.point ? s.label : '', col: COL.end, kind: '' };
      this.o = o; this.one = one; this.L = L;
      measure('Faktor', num(f, 3) + (one ? ' = ' + fmt(Math.abs(f * L)) : ''));
      if (this.f === f) return;
      this.f = f;
      const m = act().clone();
      preview(m, shift(m, this.s, this.fn(o, f, g.s), false));
    },
    fn(o, f, s) { return p => p.map((c, i) => s[i] ? o[i] + (c - o[i]) * f : c); },
    end() { this.on = false; if (this.f === 1) return clearPreview(); this.go(this.s, this.o, this.f, this.g.s, this.L); },
    go(s, o, f, d, L) {
      this.on = false;
      const m = act().clone();
      commit(m, shift(m, s, this.fn(o, f, d), false), { parse: t => { const v = this.fac(t, L, f); return v && (() => this.go(s, o, v, d, L)); } });
    },
    fac(t, L, f) { const n = parseNum(t); if (n) return n; const l = /[a-z]/i.test(t) && parseLen(t); return l ? l / L * Math.sign(f || 1) : null; },
    value(t) { const v = this.fac(t, this.L, this.f); if (!v || !this.o) return false; this.go(this.s, this.o, v, this.g.s, this.L); return true; },
    draw() {
      if (this.on || isEmpty(S.sel)) return;
      const { lo, hi, out } = this.grips(), e = [];
      boxEdges(lo, hi, e);
      for (let i = 0; i < e.length; i += 6) seg(e.slice(i, i + 3), e.slice(i + 3, i + 6), theme().sel, 1);
      for (const g of out) { const q = cam.project(g.p), h = this.h && dist(this.h.p, g.p) < EPS; if (q[2] <= 0) continue; ctx.fillStyle = h ? '#e2543d' : '#2fae5f'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.rect(q[0] - 5, q[1] - 5, 10, 10); ctx.fill(); ctx.stroke(); }
    },
  }),

  paste: pull({
    hint: 'Klicken setzt die Kopie ab.',
    enter() { this.on = true; const b = this.clip.info(); this.a = [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, b.lo[2]]; },
    move() { const s = at({}), v = sub(s.p, this.a); this.v = v; const m = act().clone(); preview(m, K.insert(m, this.clip.map(p => add(p, v)))); },
    down() { this.move(); const m = act().clone(), s = K.insert(m, this.clip.map(p => add(p, this.v))); this.on = false; commit(m, s); setTool('move'); },
    up() {}, cancel() { clearPreview(); setTool('select'); return true; },
  }),

  orbit: { hint: 'Ziehen umkreist das Modell. Geht auch jederzeit mit gedrückter rechter oder mittlerer Maustaste.', nav: 'orbit' },
  pan: { hint: 'Ziehen verschiebt die Ansicht.', nav: 'pan' },
};

/** Kreis und Vieleck */
function round(kind, n) {
  return pull({
    n,
    hint() { return (this.on ? 'Radius ziehen, klicken oder eintippen.' : 'Mittelpunkt anklicken.') + ` <b>${this.n}s</b> eintippen setzt die Zahl der Seiten.`; },
    begin() { this.c = S.snap.p; this.pl = drawPlane(S.snap); this.on = true; this.r = 0; },
    move() {
      const s = at(this.on ? { anchor: this.c, free: true } : { free: true });
      if (!this.on) return;
      this.cur = replane(this.pl, this.c, s);
      const q = inPlane(s, this.cur, this.c), d = sub(q, this.c);
      this.r = s.point || s.kind === 'edge' ? len(d) : snapLen(len(d), this.c);
      this.ref = kind === 'poly' && len(d) > EPS ? norm(d) : this.cur.u;
      measure('Radius', fmt(this.r));
    },
    end() { if (this.r > EPS) this.go(this.c, this.cur, this.r, this.n, this.ref); },
    go(c, pl, r, sides, ref) {
      this.on = false;
      const m = act().clone();
      K.stitch(m, K.ring(K.circlePts(c, pl.n, r, sides, ref), kind === 'circle' ? K.newId() : 0), [], { fill: true });
      commit(m, none(), { parse: t => { const s = this.sides(t), l = parseLen(t); return s ? () => { this.n = s; this.go(c, pl, r, s, ref); } : l > 0 && (() => this.go(c, pl, l, sides, ref)); } });
    },
    sides(t) { const s = /^(\d+)\s*s$/i.exec(t); return s ? Math.max(3, Math.min(200, +s[1])) : 0; },
    value(t) { const s = this.sides(t); if (s) { this.n = s; return true; } const l = parseLen(t); if (!(l > 0) || !this.on) return false; this.go(this.c, this.cur, l, this.n, this.ref); return true; },
    idle(t) { const s = this.sides(t); if (s) this.n = s; return !!s; },
    draw() { if (this.on && this.r > EPS) { const p = K.circlePts(this.c, this.cur.n, this.r, this.n, this.ref); area(p); const q = add(this.c, mul(this.ref, this.r)); seg(this.c, q, theme().edge, 1, [4, 3]); label(lerp(this.c, q, 0.5), fmt(this.r)); } },
  });
}

const times = t => { const a = /^(?:[*x]\s*(\d+)|(\d+)\s*[*x])$/i.exec(t), b = /^\/\s*(\d+)$/.exec(t), n = +(a ? a[1] || a[2] : b && b[1]); return n > 0 && n <= 500 ? { n, div: !!b } : null; };
function shift(m, s, fn, copy) { return copy ? K.insert(m, K.extract(act(), s).map(fn)) : K.transform(m, s, fn); }
function many(m, s, n, fnOf) {
  const clip = K.extract(act(), s), out = none();
  for (let i = 1; i <= n; i++) { const r = K.insert(m, clip.map(fnOf(i))); for (const k of ['E', 'F', 'G']) for (const x of r[k]) out[k].add(x); }
  return out;
}
function connected(m, s) {
  const { ef } = m.info(), out = none(), seenV = new Set(), q = [];
  const push = v => { if (!seenV.has(v)) { seenV.add(v); q.push(v); } };
  for (const e of s.E) { push(m.E.get(e).a); push(m.E.get(e).b); }
  for (const f of s.F) m.F.get(f).loops.flat().forEach(push);
  while (q.length) for (const e of m.ve().get(q.pop())) if (!out.E.has(e)) { out.E.add(e); const x = m.E.get(e); push(x.a); push(x.b); for (const f of ef.get(e)) { out.F.add(f); m.F.get(f).loops.flat().forEach(push); } }
  return out;
}
function inBox([a, b, c, d]) {
  const any = c < a, x0 = Math.min(a, c), x1 = Math.max(a, c), y0 = Math.min(b, d), y1 = Math.max(b, d), s = none(), m = act();
  const inside = p => { const q = cam.project(p); return q[2] > 0 && q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1; };
  const hits = (p, r) => {
    if (inside(p) || inside(r)) return true;
    const u = cam.project(p), v = cam.project(r);
    if (u[2] <= 0 || v[2] <= 0) return false;
    let t0 = 0, t1 = 1;
    for (const [o, e, lo, hi] of [[u[0], v[0], x0, x1], [u[1], v[1], y0, y1]]) {
      const k = e - o;
      if (Math.abs(k) < 1e-9) { if (o < lo || o > hi) return false; continue; }
      const p0 = (lo - o) / k, p1 = (hi - o) / k;
      t0 = Math.max(t0, Math.min(p0, p1)); t1 = Math.min(t1, Math.max(p0, p1));
    }
    return t0 <= t1;
  };
  const scan = mesh => {
    let all = true, one = false;
    for (const e of mesh.E.values()) { const p = mesh.V.get(e.a), r = mesh.V.get(e.b); if (!(inside(p) && inside(r))) all = false; if (any && !one && hits(p, r)) one = true; }
    for (const g of mesh.G.values()) { const r = scan(g.mesh); all = all && r.all; one = one || r.one; }
    return { all, one };
  };
  for (const [id, e] of m.E) { const p = m.V.get(e.a), r = m.V.get(e.b); if (any ? hits(p, r) : inside(p) && inside(r)) s.E.add(id); }
  for (const [id, f] of m.F) { const l = f.loops.flat(); if (any ? f.loops.some(l => l.some((v, i) => s.E.has(m.edgeBetween(v, l[(i + 1) % l.length])))) : l.every(v => inside(m.V.get(v)))) s.F.add(id); }
  for (const [id, g] of m.G) { const r = scan(g.mesh); if (any ? r.one : r.all) s.G.add(id); }
  return s;
}
function triOfGroup(id) { const out = []; for (const it of pickItems) if (it.act && it.path[S.path.length] === id) triOf(it.mesh, it.mesh.F.keys(), out); return out; }

// ---------- Befehle ----------
function enterGroup(id) { tool.cancel && tool !== tools.select && tool.cancel(); S.path = [...S.path, id]; S.sel = none(); S.last = null; refresh(); }
function leaveGroup() {
  const id = S.path[S.path.length - 1], m0 = act();
  S.path = S.path.slice(0, -1);
  S.sel = none(); S.last = null;
  if (m0.empty) { const m = act().clone(); m.G.delete(id); S.root = put(S.root, S.path, m); }
  else S.sel.G.add(id);
  refresh();
}
const hasSel = () => { if (isEmpty(S.sel)) { toast('Zuerst etwas auswählen.'); return false; } return true; };
const cmd = {
  group() { if (!hasSel()) return; const m = act().clone(), id = K.makeGroup(m, S.sel, 'Gruppe ' + (countGroups(S.root) + 1)); if (id) commit(m, { ...none(), G: new Set([id]) }); },
  explode() { if (!S.sel.G.size) return toast('Zuerst eine Gruppe auswählen.'); const m = act().clone(), out = none(); for (const g of S.sel.G) { const r = K.explode(m, g); for (const k of ['E', 'F', 'G']) for (const x of r[k]) out[k].add(x); } commit(m, out); },
  del() { if (isEmpty(S.sel)) return; const m = act().clone(); K.remove(m, S.sel); commit(m, none()); },
  copy() { if (!hasSel()) return; tools.paste.clip = K.extract(act(), S.sel); toast('Kopiert. Mit ' + (isMac ? '⌘V' : 'Strg+V') + ' einsetzen.'); },
  cut() { if (!hasSel()) return; tools.paste.clip = K.extract(act(), S.sel); cmd.del(); },
  paste() { if (!tools.paste.clip) return toast('Noch nichts kopiert.'); setTool('paste'); if (S.inside) tool.move(); },
  all() { const m = act(); setTool('select'); setSel({ E: new Set(m.E.keys()), F: new Set(m.F.keys()), G: new Set(m.G.keys()) }); },
  flip(i) { if (!hasSel()) return; const m = act().clone(), b = K.extract(act(), S.sel).info(), c = (b.lo[i] + b.hi[i]) / 2; commit(m, K.transform(m, S.sel, p => p.map((v, k) => k === i ? 2 * c - v : v))); },
  neu() { S.path = []; S.sel = none(); commit(new K.Mesh(), none()); set.name = 'Ohne Titel'; $('name').value = set.name; view.cam.load({ t: [1500, 1500, 0], d: 11000, y: 2.2, p: -0.42 }); save(); toast('Neues Modell. Rückgängig holt das alte zurück.'); },
  open() { if (navigator.userActivation && !navigator.userActivation.isActive) return dialog('Datei öffnen', '<p>Wähle eine mit Kubatur gesicherte Datei.</p>', 'Datei auswählen', () => $('file').click()); $('file').click(); },
  save() { saveFile(fileName() + '.kubatur.json', JSON.stringify({ app: 'kubatur', version: 1, name: set.name, unit: set.unit, camera: cam.state(), root: K.toJSON(S.root) }), 'application/json'); },
  stl() { const t = meshes(S.root); if (!t.tris.length) return toast('Es gibt noch keine Flächen zum Exportieren.'); saveFile(fileName() + '.stl', stl(t.tris), 'model/stl').then(ok => ok && !t.closed && toast('Exportiert. Achtung: Nicht alle Körper sind geschlossen, das kann beim 3D-Druck stören.')); },
  obj() { if (!meshes(S.root).tris.length) return toast('Es gibt noch keine Flächen zum Exportieren.'); const [o, m] = obj(); saveFile(fileName() + '-obj.zip', zip([['modell.obj', o], ['modell.mtl', m]]), 'application/zip'); },
  png() { paintNow(true); $('gl').toBlob(b => b && saveFile(fileName() + '.png', b, 'image/png'), 'image/png'); S.dirty = true; },
};
const countGroups = m => { let n = m.G.size; for (const g of m.G.values()) n += countGroups(g.mesh); return n; };
const fileName = () => (set.name || 'Modell').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Modell';

// ---------- Dateien ----------
let downloads, inClaude = !!(window.claude && claude.use);
async function saveFile(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (inClaude) {
    if (downloads === undefined) toast('Einen Moment …');
    const d = await dlReady;
    if (!d) { toast('Sichern ist in dieser Ansicht nicht möglich. Öffne Kubatur in Claude auf dem Mac oder im Browser.'); return false; }
    try { await d.save({ filename: name, data: blob }); toast('Gesichert: ' + name); return true; } catch (e) { if (e && e.code !== 'declined') toast('Sichern hat nicht geklappt. Bitte noch einmal versuchen.'); return false; }
  }
  const a = document.createElement('a'), u = URL.createObjectURL(blob);
  a.href = u; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 10000);
  toast('Gesichert: ' + name);
  return true;
}
const dlReady = inClaude ? claude.use('downloads').then(d => downloads = d, () => downloads = null) : null;

function meshes(m, mat = null, out = { tris: [], closed: true }) {
  if (m.F.size) { if (!m.closed()) out.closed = false; for (const t of m.outward()) out.tris.push({ ...t, mat: m.F.get(t.id).mat || mat || '#ffffff' }); }
  for (const g of m.G.values()) meshes(g.mesh, g.mat || mat, out);
  return out;
}
function stl(tris) {
  const b = new ArrayBuffer(84 + tris.length * 50), v = new DataView(b);
  v.setUint32(80, tris.length, true);
  tris.forEach((t, i) => {
    const n = norm(cross(sub(t.b, t.a), sub(t.c, t.a)));
    [n, t.a, t.b, t.c].flat().forEach((x, k) => v.setFloat32(84 + i * 50 + k * 4, x, true));
  });
  return b;
}
function obj() {
  const mats = new Map(), v = [], ix = new Map(), o = ['# Kubatur, Maße in mm, Z nach oben', 'mtllib modell.mtl'];
  const vi = p => { const k = p.map(c => c.toFixed(4)).join(' '); if (!ix.has(k)) { ix.set(k, ix.size + 1); v.push('v ' + k); } return ix.get(k); };
  const by = new Map();
  for (const t of meshes(S.root).tris) { if (!by.has(t.mat)) by.set(t.mat, []); by.get(t.mat).push('f ' + vi(t.a) + ' ' + vi(t.b) + ' ' + vi(t.c)); }
  const f = [];
  for (const [m, l] of by) { mats.set(m, 'farbe_' + m.slice(1)); f.push('usemtl ' + mats.get(m), ...l); }
  const mtl = [...mats].map(([m, n]) => { const c = [1, 3, 5].map(i => (parseInt(m.slice(i, i + 2), 16) / 255).toFixed(4)).join(' '); return `newmtl ${n}\nKd ${c}\nd ${m.length > 7 ? (parseInt(m.slice(7), 16) / 255).toFixed(3) : 1}\n`; }).join('\n');
  return [[...o, ...v, ...f, ''].join('\n'), mtl];
}
/** Kleines ZIP ohne Kompression */
function zip(files) {
  const T = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? n >>> 1 ^ 0xedb88320 : n >>> 1; return n >>> 0; });
  const crc = d => { let c = ~0; for (const b of d) c = T[(c ^ b) & 255] ^ c >>> 8; return ~c >>> 0; };
  const enc = new TextEncoder(), parts = [], dir = [];
  let off = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46)), s = crc(d);
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(12, 33, true); h.setUint32(14, s, true); h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, n.length, true);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(14, 33, true); c.setUint32(16, s, true); c.setUint32(20, d.length, true); c.setUint32(24, d.length, true); c.setUint16(28, n.length, true); c.setUint32(42, off, true);
    parts.push(h.buffer, n, d); dir.push(c.buffer, n); off += 30 + n.length + d.length;
  }
  const size = dir.reduce((s, x) => s + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...dir, e.buffer], { type: 'application/zip' });
}
async function openFile(f) {
  try {
    const j = JSON.parse(await f.text());
    if (j.app !== 'kubatur') throw new Error('fremde Datei');
    const root = K.fromJSON(j.root);
    S.path = []; S.sel = none(); setTool('select');
    commit(root, none());
    set.name = String(j.name || f.name.replace(/(\.kubatur)?\.json$/i, '')).slice(0, 60); $('name').value = set.name;
    if (UNIT[j.unit] && ['mm', 'cm', 'm'].includes(j.unit)) set.unit = j.unit;
    if (j.camera) cam.load(j.camera); else fit();
    save(); toast('Geöffnet: ' + set.name);
  } catch { toast('Diese Datei ist kein Kubatur-Modell.'); }
}
$('file').onchange = e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) openFile(f); });

// ---------- Kamera ----------
let anim = null;
function glide(to) {
  const from = cam.state(), t0 = performance.now();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { cam.load({ ...from, ...to }); S.dirty = true; return; }
  let dy = to.y - from.y; dy -= Math.round(dy / (2 * Math.PI)) * 2 * Math.PI;
  anim = t => { const k = Math.min(1, (t - t0) / 260), e = k * k * (3 - 2 * k); cam.load({ t: lerp(from.t, to.t, e), d: from.d + (to.d - from.d) * e, y: from.y + dy * e, p: from.p + (to.p - from.p) * e, o: cam.ortho }); S.dirty = true; if (k === 1) { anim = null; save(); } };
}
function fitState(y = cam.yaw, p = cam.pitch) {
  const b = S.root.info();
  let l = b.lo, h = b.hi;
  if (!isFinite(l[0])) { l = [0, 0, 0]; h = [4000, 4000, 1500]; }
  const c = new Camera(), mid = lerp(l, h, 0.5), a = cam.w / cam.h;
  c.yaw = y; c.pitch = p;
  let d = 10;
  for (let i = 0; i < 8; i++) {
    const q = sub([i & 1 ? h[0] : l[0], i & 2 ? h[1] : l[1], i & 4 ? h[2] : l[2]], mid);
    d = Math.max(d, Math.max(Math.abs(dot(q, c.right)) / a, Math.abs(dot(q, c.up))) * 1.12 / cam.tan - (cam.ortho ? 0 : dot(q, c.fwd)));
  }
  return { t: mid, d, y, p };
}
const fit = () => glide(fitState());
const VIEWS = [['Iso', 2.2, -0.5], ['Oben', Math.PI / 2, -1.5706], ['Vorne', Math.PI / 2, 0], ['Rechts', Math.PI, 0], ['Hinten', -Math.PI / 2, 0], ['Links', 0, 0]];
const pivot = () => { const h = pickFace(pickItems, cam.ray(S.mx, S.my)); if (h) return h.p; const b = S.root.info(); return isFinite(b.lo[0]) ? lerp(b.lo, b.hi, 0.5) : cam.target; };
function underMouse() {
  const r = cam.ray(S.mx, S.my), h = pickFace(pickItems, r);
  if (h) return h.p;
  const g = hitPlane(r, Z, [0, 0, 0]);
  if (g && dist(g, cam.eye) < cam.dist * 4) return g;
  return add(cam.eye, mul(r.d, dot(sub(cam.target, cam.eye), cam.fwd) / Math.max(0.2, dot(r.d, cam.fwd)))).map((c, i) => cam.ortho ? cam.target[i] : c);
}
function nav(mode, dx, dy) {
  if (mode === 'orbit') cam.orbit(dx * 0.0065, dy * 0.0065, S.pivot || (S.pivot = pivot()));
  else cam.pan(dx, dy, S.pivot || (S.pivot = underMouse()));
  S.dirty = true; S.camMoved = true;
}

// ---------- Eingabe ----------
let tool = tools.select, toolName = 'select', navDrag = null, pendingMove = false;
const touches = new Map();
function setTool(n) {
  if (n === 'fit') return fit();
  if (tool.cancel) { if (tool !== tools.select) { const p = tool; tool = tools.select; p.cancel(); } }
  if (toolName === 'paint' && n !== 'paint' && tools.paint.auto) document.body.classList.remove('panel');
  toolName = n; tool = tools[n];
  S.snap = null; S.lock = S.shiftDir = null; selC = null; hover([]); S.last = n === 'paste' ? null : S.last;
  tool.enter && tool.enter();
  for (const b of $('rail').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.t === n);
  $('over').style.cursor = tool.nav ? 'grab' : n === 'select' ? 'default' : 'crosshair';
  measure('Maß', ''); hint();
  if (S.inside && tool.move) pendingMove = true;
  S.dirty = true;
}
function hint() { const h = typeof tool.hint === 'function' ? tool.hint() : tool.hint; if (h !== hint.v) $('hint').innerHTML = hint.v = h; }
const over = $('over');
const place = e => { const r = over.getBoundingClientRect(); S.mx = e.clientX - r.left; S.my = e.clientY - r.top; S.alt = e.altKey; S.shift = e.shiftKey; };
over.addEventListener('pointerdown', e => {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  closeMenus(); S.inside = true;
  try { over.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) { S.press = false; tool.cancel && tool.cancel(); place(e); S.pivot = null; navDrag = { mode: 'touch' }; return; }
    if (touches.size > 2) return;
  }
  place(e); S.px = S.mx; S.py = S.my; S.moved = false;
  const mode = e.button === 1 || e.button === 2 ? (e.shiftKey ? 'pan' : 'orbit') : tool.nav && e.button === 0 ? (e.shiftKey ? 'pan' : tool.nav) : null;
  if (mode) { S.pivot = null; S.pivot = mode === 'orbit' ? pivot() : underMouse(); navDrag = { mode, x: e.clientX, y: e.clientY }; over.style.cursor = 'grabbing'; e.preventDefault(); return; }
  if (e.button) return;
  S.press = true;
  if (tool !== tools.select && tool.move) tool.move();
  tool.down(e); hint(); S.dirty = true;
});
over.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
    const o = touches.get(e.pointerId), n = [e.clientX, e.clientY];
    if (navDrag && touches.size === 2) {
      const other = [...touches].find(([id]) => id !== e.pointerId)[1], d0 = Math.hypot(o[0] - other[0], o[1] - other[1]), d1 = Math.hypot(n[0] - other[0], n[1] - other[1]);
      cam.zoom(d0 / Math.max(d1, 1), S.pivot || (S.pivot = pivot())); nav('orbit', (n[0] - o[0]) / 2, (n[1] - o[1]) / 2);
      touches.set(e.pointerId, n); return;
    }
    touches.set(e.pointerId, n);
  }
  if (navDrag) { if (navDrag.x !== undefined) { nav(navDrag.mode, e.clientX - navDrag.x, e.clientY - navDrag.y); navDrag.x = e.clientX; navDrag.y = e.clientY; } return; }
  place(e); S.inside = true;
  if (S.press && Math.hypot(S.mx - S.px, S.my - S.py) > 5) S.moved = true;
  pendingMove = true;
});
const lift = e => {
  touches.delete(e.pointerId);
  if (navDrag) { if (!touches.size) { navDrag = null; S.pivot = null; over.style.cursor = tool.nav ? 'grab' : tool === tools.select ? 'default' : 'crosshair'; save(); } return; }
  if (!S.press) return;
  place(e);
  if (pendingMove) { pendingMove = false; tool.move(); }
  S.press = false;
  tool.up(S.moved); hint(); S.dirty = true;
};
over.addEventListener('pointerup', lift);
over.addEventListener('pointercancel', e => { touches.delete(e.pointerId); navDrag = null; S.press = false; tool.cancel && tool.cancel(); });
over.addEventListener('pointerleave', () => { S.inside = false; if (!S.press && !(tool.on)) { S.snap = null; hover([]); S.dirty = true; } });
over.addEventListener('contextmenu', e => e.preventDefault());
let wheelT = 0;
over.addEventListener('wheel', e => {
  e.preventDefault(); place(e); S.inside = true;
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1, dx = e.deltaX * k, dy = e.deltaY * k;
  if (e.ctrlKey || e.metaKey || set.nav === 'maus') { const f = Math.exp(Math.max(-80, Math.min(80, dy || dx)) * (e.ctrlKey ? 0.011 : 0.0028)); cam.zoom(f, underMouse()); S.dirty = S.camMoved = true; }
  else nav(e.shiftKey ? 'pan' : 'orbit', -dx || (e.shiftKey && !dx ? -dy : 0), e.shiftKey && !dx ? 0 : -dy);
  clearTimeout(wheelT); wheelT = setTimeout(() => { S.pivot = null; save(); }, 180);
}, { passive: false });
let gz = 1;
over.addEventListener('gesturestart', e => { e.preventDefault(); gz = e.scale; }, { passive: false });
over.addEventListener('gesturechange', e => { e.preventDefault(); if (touches.size) return; cam.zoom(gz / e.scale, underMouse()); gz = e.scale; S.dirty = S.camMoved = true; }, { passive: false });
over.addEventListener('gestureend', e => { e.preventDefault(); save(); }, { passive: false });

const KEYS = { ' ': 'select', e: 'erase', b: 'paint', t: 'tape', l: 'line', a: 'arc', r: 'rect', c: 'circle', n: 'poly', f: 'offset', p: 'push', m: 'move', q: 'rotate', s: 'scale', o: 'orbit', h: 'pan' };
const val = $('val');
addEventListener('keydown', e => {
  if ($('dlg').open) return;
  const typing = e.target === val, field = typing || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  const mod = e.metaKey || e.ctrlKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (mod && !e.altKey) {
    if (field && ['c', 'v', 'x', 'a', 'z'].includes(k)) return;
    const f = { z: e.shiftKey ? redo : undo, y: redo, c: cmd.copy, x: cmd.cut, v: cmd.paste, a: cmd.all, s: cmd.save, o: cmd.open, g: e.shiftKey ? cmd.explode : cmd.group }[k];
    if (f && !(k === 'c' && String(getSelection()))) { e.preventDefault(); f(); hint(); }
    return;
  }
  if (typing) {
    if (e.key === 'Enter') { e.preventDefault(); enterValue(); } else if (e.key === 'Escape') { e.preventDefault(); val.blur(); measure.typing = false; pendingMove = true; }
    return;
  }
  if (field) { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); return; }
  if (e.key === 'Shift') { S.shift = true; if (!e.repeat && S.snap && S.snap.dir) { S.shiftDir = S.snap.dir; pendingMove = true; } return; }
  if (e.key === 'Alt') { e.preventDefault(); if (e.repeat) return; S.alt = true; tool.key && tool.key('Alt'); pendingMove = true; hint(); return; }
  if (/^[0-9,.\-/]$/.test(e.key)) { e.preventDefault(); measure.typing = true; val.value = e.key; val.focus(); val.setSelectionRange(9, 9); return; }
  const ax = { ArrowRight: 'x', ArrowLeft: 'y', ArrowUp: 'z', ArrowDown: null }[e.key];
  if (ax !== undefined) { e.preventDefault(); S.lock = S.lock === ax ? null : ax; tool.key && tool.key('lock'); pendingMove = true; return; }
  if (e.key === 'Escape') { e.preventDefault(); if (closeMenus()) return; if (!(tool.cancel && tool.cancel()) && tool !== tools.select) setTool('select'); hint(); measure('Maß', ''); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (tool.cancel && tool !== tools.select) tool.cancel(); cmd.del(); return; }
  if (e.target.tagName === 'BUTTON' && (e.key === 'Enter' || (e.key === ' ' && e.target.matches(':focus-visible')))) return;
  if (k === '?') { e.preventDefault(); return help(); }
  if (k === 'z' && e.shiftKey) { e.preventDefault(); return fit(); }
  if (k === 'g') { e.preventDefault(); return e.shiftKey ? cmd.explode() : cmd.group(); }
  if (KEYS[k]) { e.preventDefault(); setTool(KEYS[k]); }
});
addEventListener('keyup', e => {
  if (e.key === 'Shift') { S.shift = false; if (S.shiftDir) { S.shiftDir = null; pendingMove = true; } }
  if (e.key === 'Alt') { S.alt = false; pendingMove = true; }
});
addEventListener('blur', () => { S.shift = S.alt = false; S.shiftDir = null; });

function measure(lab, txt) { if ($('vlab').textContent !== lab) $('vlab').textContent = lab; if (!measure.typing && document.activeElement !== val) val.value = txt; }
val.addEventListener('focus', () => { measure.typing = true; });
val.addEventListener('blur', () => { measure.typing = false; });
function enterValue() {
  const t = val.value.trim().replace(/\s*°$/, '');
  measure.typing = false; val.blur();
  if (!t) return;
  let ok = false;
  if (tool.on && tool.value) ok = tool.value(t);
  if (!ok && !tool.on && S.last) { const f = S.last.parse(t); if (f) { again(f); ok = true; } }
  if (!ok && !tool.on && tool.idle) ok = tool.idle(t);
  if (!ok) toast(tool.on || S.last ? 'Das Maß „' + t + '“ passt hier nicht. Beispiele: 250 mm, 2,5 m, 4;3' : 'Beginne mit einem Werkzeug, dann lässt sich das Maß eintippen.');
  measure('Maß', t);
  pendingMove = S.inside && tool.on; hint(); S.dirty = true;
}

// ---------- Zeichnen ----------
const dark = matchMedia('(prefers-color-scheme: dark)');
const LIGHT = { sky: '#7db9ea', hor: '#e9f3fa', gnd: '#d3cdbf', ln: '#aaa493', edge: '#23262d', sel: '#1a56f0', x: '#d9342b', y: '#1f9d4d', z: '#2b62e3', dim: '#5b616d' };
const DARK = { sky: '#0d1526', hor: '#38465c', gnd: '#2c2f36', ln: '#4a4e58', edge: '#0b0c0f', sel: '#4c86ff', x: '#ff6a5e', y: '#4fce7f', z: '#6d9bff', dim: '#c9ced8' };
const theme = () => { const t = document.documentElement.dataset.theme; return t === 'dark' || (t !== 'light' && dark.matches) ? DARK : LIGHT; };
dark.addEventListener('change', () => S.dirty = true);
new MutationObserver(() => S.dirty = true).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

function clip(a, b) {
  if (cam.ortho) return [a, b];
  const n = cam.dist * 1e-3, da = cam.depth(a), db = cam.depth(b);
  if (da < n && db < n) return null;
  if (da < n) a = lerp(a, b, (n - da) / (db - da)); else if (db < n) b = lerp(b, a, (n - db) / (da - db));
  return [a, b];
}
function seg(a, b, col, w = 1.5, dash = []) {
  const c = clip(a, b);
  if (!c) return;
  const p = cam.project(c[0]), q = cam.project(c[1]);
  ctx.strokeStyle = col; ctx.lineWidth = w; ctx.setLineDash(dash); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); ctx.setLineDash([]);
}
function path(pts, col, w, fill) {
  if (pts.some(p => cam.project(p)[2] <= 0)) return pts.slice(1).forEach((p, i) => seg(pts[i], p, col, w));
  ctx.beginPath(); pts.forEach((p, i) => { const q = cam.project(p); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineJoin = 'round'; ctx.stroke();
}
const area = pts => path([...pts, pts[0]], theme().edge, 1.8, theme().sel + '26');
function dotAt(p, col) { const q = cam.project(p); if (q[2] <= 0) return; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(q[0], q[1], 3.5, 0, 7); ctx.fill(); }
let taken = [];   // Flächen der Maßschilder im aktuellen Bild
function label(p, t, col = '#16181d') {
  const q = cam.project(p);
  if (q[2] <= 0) return;
  ctx.font = '600 13px -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif';
  const w = ctx.measureText(t).width + 14;
  taken.push([q[0] - w / 2, q[1] - 11, w, 22]);
  ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect(q[0] - w / 2, q[1] - 11, w, 22, 6); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t, q[0], q[1] + 0.5);
}
function marker(s) {
  const q = cam.project(s.p);
  if (q[2] <= 0) return;
  if (s.from) { seg(s.from, s.p, s.col || '#5b616d', 1.3, [2, 4]); dotAt(s.from, s.col || '#5b616d'); }
  if (!s.kind || s.kind === 'ground') { ctx.fillStyle = theme().edge; ctx.beginPath(); ctx.arc(q[0], q[1], 2.6, 0, 7); ctx.fill(); }
  else {
    ctx.fillStyle = s.col; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath();
    if (s.kind === 'edge') ctx.rect(q[0] - 4.5, q[1] - 4.5, 9, 9);
    else if (s.kind === 'face') { ctx.moveTo(q[0], q[1] - 6); ctx.lineTo(q[0] + 6, q[1]); ctx.lineTo(q[0], q[1] + 6); ctx.lineTo(q[0] - 6, q[1]); ctx.closePath(); }
    else ctx.arc(q[0], q[1], 5.2, 0, 7);
    ctx.fill(); ctx.stroke();
  }
  if (s.label) {
    ctx.font = '13px -apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(s.label).width, spots = [[16, 26], [-w - 16, 26], [16, -26], [-w - 16, -26], [20, 52]].map(([i, j]) => [Math.max(10, Math.min(q[0] + i, cam.w - w - 16)), Math.max(14, Math.min(q[1] + j, cam.h - 16))]);
    const [x, y] = spots.find(([x, y]) => !taken.some(r => x - 9 < r[0] + r[2] && x + w + 9 > r[0] && y - 13 < r[1] + r[3] && y + 13 > r[1])) || spots[0];
    ctx.fillStyle = '#ffffffee'; ctx.beginPath(); ctx.roundRect(x - 7, y - 11, w + 14, 22, 6); ctx.fill();
    ctx.fillStyle = '#1c1f26'; ctx.fillText(s.label, x, y + 0.5);
  }
}
function paintNow(clean) {
  view.draw({ theme: theme(), grid: set.grid, shadow: set.shadow, axes: set.axes && !clean, selT: clean ? [] : selT, selE: clean ? [] : selE, selC, hovT: clean ? [] : hovT, hovC, dpr: devicePixelRatio || 1 });
}
function frameLoop(t) {
  requestAnimationFrame(frameLoop);
  if (anim) anim(t);
  if (pendingMove && !navDrag) { pendingMove = false; if (tool.move && S.mx >= 0) { try { tool.move(); } catch (e) { console.error(e); tool.on = false; clearPreview(); } hint(); S.dirty = true; } }
  if (S.camMoved) { S.camMoved = false; }
  if (!S.dirty) return;
  S.dirty = false;
  paintNow();
  const r = devicePixelRatio || 1;
  ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, cam.w, cam.h); taken = [];
  if (tool.draw) tool.draw();
  if (S.snap) marker(S.snap);
}
const ro = new ResizeObserver(() => {
  const r = $('view').getBoundingClientRect(), d = devicePixelRatio || 1;
  if (!r.width || !r.height) return;
  cam.w = r.width; cam.h = r.height;
  for (const c of [$('gl'), over]) { c.width = Math.round(r.width * d); c.height = Math.round(r.height * d); }
  S.dirty = true;
});

// ---------- Seitenleiste ----------
const MATS = [['Weiß', '#ffffff'], ['Putz', '#ece5d6'], ['Beton', '#b9b8b3'], ['Schiefer', '#4d535c'], ['Ziegel', '#b5523b'], ['Terrakotta', '#d9805a'],
  ['Kiefer', '#e2b877'], ['Eiche', '#b98548'], ['Nussbaum', '#6e4a30'], ['Stahl', '#8d97a3'], ['Glas', '#9fd0e880'], ['Schwarz', '#26282c'],
  ['Rot', '#d8392f'], ['Orange', '#f08a24'], ['Gelb', '#f5c832'], ['Rasen', '#7fae4a'], ['Tanne', '#2f6b46'], ['Blau', '#2f6fd6']];
const cssCol = m => m.length > 7 ? `linear-gradient(135deg,${m} 50%,${m.slice(0, 7)} 50%)` : m;
function setMat(m) {
  S.mat = m;
  const k = MATS.find(x => x[1] === m);
  $('matname').textContent = k ? k[0] : 'Eigene Farbe ' + m.slice(0, 7);
  $('matown').value = m.slice(0, 7);
  for (const b of $('mats').children) b.setAttribute('aria-pressed', b.dataset.m === m);
}
$('mats').innerHTML = MATS.map(([n, c]) => `<button data-m="${c}" aria-label="${n}" data-tip="${n}" style="background:${cssCol(c)}"></button>`).join('');
$('mats').onclick = e => { const m = e.target.dataset.m; if (m) { setMat(m); pickMat(); } };
$('matown').oninput = e => setMat(e.target.value);
$('matown').onchange = pickMat;
/** Mit Auswahl direkt einfärben, sonst das Farbwerkzeug nehmen */
function pickMat() {
  if (S.sel.F.size || S.sel.G.size) {
    const m = act().clone();
    for (const f of S.sel.F) m.F.set(f, { ...m.F.get(f), mat: S.mat });
    for (const g of S.sel.G) m.G.set(g, { ...m.G.get(g), mat: S.mat });
    commit(m, none());
  } else if (tool !== tools.paint) setTool('paint');
}
function info() {
  const box = $('info').lastElementChild, m = act(), s = S.sel, rows = [];
  if (box.contains(document.activeElement)) document.activeElement.blur();
  box.textContent = '';
  const n = s.E.size + s.F.size + s.G.size;
  const dl = document.createElement('dl');
  if (!n) {
    const c = { e: 0, f: 0 }, walk = q => { c.e += q.E.size; c.f += q.F.size; for (const g of q.G.values()) walk(g.mesh); };
    walk(S.root);
    rows.push(['Kanten', num(c.e, 0)], ['Flächen', num(c.f, 0)], ['Gruppen', num(countGroups(S.root), 0)]);
  } else if (n === 1 && s.G.size) {
    const id = [...s.G][0], g = m.G.get(id), b = g.mesh.info(), d = sub(b.hi, b.lo), i = document.createElement('input');
    i.id = 'gname'; i.value = g.name; i.maxLength = 80; i.setAttribute('aria-label', 'Name der Gruppe');
    i.onchange = () => { const q = act().clone(), x = q.G.get(id); if (x && i.value.trim()) { q.G.set(id, { ...x, name: i.value.trim() }); commit(q); } };
    box.append(i);
    rows.push(['Breite (rot)', fmt(d[0])], ['Tiefe (grün)', fmt(d[1])], ['Höhe (blau)', fmt(d[2])]);
    if (g.mesh.F.size && !g.mesh.G.size && g.mesh.F.size < 1500) { const c = g.mesh.closed(); if (c) rows.push(['Volumen', fmtV(g.mesh.volume())]); rows.push(['Körper', c ? 'geschlossen' : 'offen']); }
  } else {
    if (s.F.size) { let a = 0; for (const f of s.F) a += m.area(m.F.get(f)); rows.push([s.F.size === 1 ? 'Fläche' : s.F.size + ' Flächen', fmtA(a)]); }
    if (s.E.size) { let l = 0; for (const e of s.E) { const x = m.E.get(e); l += dist(m.V.get(x.a), m.V.get(x.b)); } rows.push([s.E.size === 1 ? 'Kante' : s.E.size + ' Kanten', fmt(l)]); }
    if (s.G.size) rows.push(['Gruppen', String(s.G.size)]);
  }
  for (const [k, v] of rows) { const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.textContent = v; dl.append(a, b); }
  box.append(dl);
  if (n) {
    const r = document.createElement('div'); r.className = 'row';
    for (const [t, f] of [n === 1 && s.G.size ? ['Öffnen', () => enterGroup([...s.G][0])] : ['Gruppieren', cmd.group], ...(s.G.size ? [['Auflösen', cmd.explode]] : []), ['Löschen', cmd.del]]) { const b = document.createElement('button'); b.textContent = t; b.onclick = f; r.append(b); }
    box.append(r);
  }
}

// ---------- Menüs, Hilfe ----------
const C = isMac ? '⌘' : 'Strg+';
const MENU = {
  file: [['Neu', cmd.neu], ['Öffnen …', cmd.open, C + 'O'], ['Sichern', cmd.save, C + 'S'], 0, ['Für 3D-Druck exportieren (STL)', cmd.stl], ['Für andere 3D-Programme (OBJ)', cmd.obj], ['Bild der Ansicht (PNG)', cmd.png], 0, ['Beispielmodell laden', () => { S.path = []; S.sel = none(); commit(sample(), none()); set.name = 'Gartenhaus'; $('name').value = set.name; fit(); }]],
  edit: [['Alles auswählen', cmd.all, C + 'A'], ['Kopieren', cmd.copy, C + 'C'], ['Ausschneiden', cmd.cut, C + 'X'], ['Einsetzen', cmd.paste, C + 'V'], ['Löschen', cmd.del, '⌫'], 0, ['Gruppieren', cmd.group, 'G'], ['Gruppe auflösen', cmd.explode, '⇧G'], 0, ['Spiegeln entlang Rot', () => cmd.flip(0)], ['Spiegeln entlang Grün', () => cmd.flip(1)], ['Spiegeln entlang Blau', () => cmd.flip(2)]],
  view: [...VIEWS.map(([n, y, p]) => [n, () => glide(fitState(y, p))]), ['Alles zeigen', fit, '⇧Z'], 0,
    ['Perspektive', () => { cam.ortho = !cam.ortho; S.dirty = true; save(); }, '', () => !cam.ortho], ['Raster', () => flip('grid'), '', () => set.grid], ['Schatten', () => flip('shadow'), '', () => set.shadow], ['Achsen', () => flip('axes'), '', () => set.axes], 0, 'unit'],
};
const flip = k => { set[k] = !set[k]; S.dirty = true; save(); };
function openMenu(k) {
  const p = $('p-' + k), was = !p.hidden;
  closeMenus();
  if (was) return;
  p.textContent = '';
  for (const it of MENU[k]) {
    if (!it) { p.append(document.createElement('hr')); continue; }
    if (it === 'unit') {
      const d = document.createElement('div'); d.className = 'seg';
      for (const u of ['mm', 'cm', 'm']) { const b = document.createElement('button'); b.textContent = u; b.setAttribute('aria-pressed', set.unit === u); b.onclick = () => { set.unit = u; closeMenus(); info(); save(); S.dirty = true; }; d.append(b); }
      p.append(d); continue;
    }
    const b = document.createElement('button'); b.textContent = it[0];
    if (it[2]) { const q = document.createElement('kbd'); q.textContent = it[2]; b.append(q); }
    if (it[3]) { b.setAttribute('role', 'menuitemcheckbox'); b.setAttribute('aria-checked', it[3]()); }
    b.onclick = () => { closeMenus(); it[1](); hint(); };
    p.append(b);
  }
  p.hidden = false; $('m-' + k).setAttribute('aria-expanded', 'true');
}
function closeMenus() { let was = false; for (const k in MENU) { if (!$('p-' + k).hidden) was = true; $('p-' + k).hidden = true; $('m-' + k).setAttribute('aria-expanded', 'false'); } return was; }
for (const k in MENU) { $('m-' + k).onclick = () => openMenu(k); $('m-' + k).onpointerenter = () => { if (Object.keys(MENU).some(j => j !== k && !$('p-' + j).hidden)) openMenu(k); }; }
addEventListener('pointerdown', e => { if (!e.target.closest('.menu')) closeMenus(); });

function dialog(title, html, go, fn) {
  const d = $('dlg');
  d.innerHTML = `<h2>${title}</h2>${html}<button class="go">${go}</button>`;
  d.lastElementChild.onclick = () => { d.close(); fn && fn(); };
  d.showModal();
}
$('dlg').addEventListener('click', e => { if (e.target === $('dlg')) $('dlg').close(); });
const NAVTXT = { pad: [['Zwei Finger', 'Umkreisen'], ['⇧ + zwei Finger', 'Verschieben'], ['Auf-/Zuziehen', 'Zoomen']], maus: [['Rad', 'Zoomen'], ['Rechte Taste', 'Umkreisen'], ['⇧ + rechte Taste', 'Verschieben']] };
function help() {
  const row = a => a.map(([x, y]) => `<dt>${x}</dt><dd>${y}</dd>`).join('');
  dialog('So geht’s', `<p>Zeichne mit <b>Rechteck</b> einen Umriss auf den Boden, nimm <b>Drücken/Ziehen</b> und zieh die Fläche hoch. Zeichne auf eine Wand ein weiteres Rechteck und drücke es bis zur Rückseite durch: Das gibt ein Fenster.</p>
  <p>Jedes Maß lässt sich eintippen, während du ziehst oder direkt danach: <b>2,5</b> und Enter, auch mit Einheit wie <b>40cm</b>. Teile, die nicht aneinanderkleben sollen, zuerst <b>gruppieren</b>.</p>
  <div class="cols"><div><h3>Werkzeuge</h3><dl>${row(RAIL.filter(Boolean).map(r => [r[1], r[2] === 'Leer' ? 'Leertaste' : r[2]]))}</dl></div>
  <div><h3>Beim Zeichnen</h3><dl>${row([['Rote, grüne, blaue Achse', '→ ← ↑'], ['Richtung halten', '⇧'], ['Abbrechen', 'Esc'], ['Kopieren beim Verschieben', COPYKEY], ['Fünf Kopien in Reihe', '5x Enter'], ['Vier Kopien dazwischen', '/4 Enter'], ['Kreis mit 48 Seiten', '48s Enter']])}</dl>
  <h3>Ansicht (${set.nav === 'pad' ? 'Trackpad' : 'Maus'})</h3><dl>${row(NAVTXT[set.nav])}</dl>
  <h3>Bearbeiten</h3><dl>${row([['Rückgängig, wiederholen', C + 'Z, ⇧' + C + 'Z'], ['Gruppieren, auflösen', 'G, ⇧G'], ['Sichern, öffnen', C + 'S, ' + C + 'O']])}</dl></div></div>`, 'Loslegen');
}
let toastT = 0;
function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => e.hidden = true, 3600); }

$('rail').innerHTML = RAIL.map(r => r ? `<button data-t="${r[0]}" aria-label="${r[1]}" data-tip="${r[1]}|${r[2] === 'Leer' ? 'Leertaste' : r[2]}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[r[0]]}</svg></button>` : '<hr>').join('');
$('rail').onclick = e => { const b = e.target.closest('button'); if (b) { setTool(b.dataset.t); b.blur(); } };
$('views').innerHTML = VIEWS.slice(0, 4).map((v, i) => `<button data-i="${i}">${v[0]}</button>`).join('');
$('views').onclick = e => { const v = VIEWS[e.target.dataset.i]; if (v) glide(fitState(v[1], v[2])); e.target.blur(); };
$('undo').onclick = undo; $('redo').onclick = redo; $('help').onclick = help;
$('pbtn').onclick = () => { document.body.classList.toggle('panel'); tools.paint.auto = false; };
$('crumb').lastElementChild.onclick = leaveGroup;
$('name').onchange = e => { set.name = e.target.value.trim() || 'Ohne Titel'; e.target.value = set.name; save(); };
function paintNav() { for (const b of $('navseg').children) b.setAttribute('aria-pressed', b.dataset.v === set.nav); $('navkeys').innerHTML = NAVTXT[set.nav].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join(''); }
$('navseg').onclick = e => { if (e.target.dataset.v) { set.nav = e.target.dataset.v; paintNav(); save(); } };
// Kurzinfos an Schaltflächen
addEventListener('pointerover', e => {
  const b = e.pointerType !== 'touch' && e.target.closest && e.target.closest('[data-tip]'), t = $('tip');
  if (!b) { t.hidden = true; return; }
  const [a, k] = b.dataset.tip.split('|'), r = b.getBoundingClientRect(), side = !!b.closest('nav');
  t.textContent = a; if (k) { const q = document.createElement('kbd'); q.textContent = k; t.append(q); }
  t.hidden = false;
  const w = t.offsetWidth;
  t.style.left = (side ? r.right + 8 : Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2))) + 'px';
  t.style.top = (side ? r.top + r.height / 2 - 14 : r.bottom + 6) + 'px';
});

// ---------- Beispielmodell ----------
function sample() {
  const root = new K.Mesh();
  const fresh = fn => { const m = new K.Mesh(); fn(m); return m; };
  const face = (m, pts) => K.stitch(m, K.ring(pts), [], { fill: true });
  const push = (m, p, dir, d) => { const f = K.faceAt(m, p, dir); K.pushPull(m, f, d * Math.sign(dot(m.F.get(f).n, dir))); };
  const box = (m, x, y, z, w, d, h) => { face(m, [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]]); push(m, [x + w / 2 + 0.1, y + d / 2 + 0.07, z], Z, h); };
  const color = (m, c, test) => { for (const [id, f] of m.F) if (!test || test(f, m)) m.F.set(id, { ...f, mat: c }); return m; };
  const group = (name, mesh, mat, into = root) => { const id = K.newId(); into.G.set(id, { name, mesh, mat: mat || null }); return id; };
  const W = 4200, D = 3000, H = 2200, R = 1150, T = 140, B = 150;
  const walls = fresh(m => {
    face(m, [[0, 0, B], [W, 0, B], [W, D, B], [0, D, B]]);
    face(m, [[T, T, B], [W - T, T, B], [W - T, D - T, B], [T, D - T, B]]);
    push(m, [T / 2, D / 2 + 1, B], Z, H);
    const z = B + H;
    for (const [x, s] of [[0, 1], [W, -1]]) { face(m, [[x, 0, z], [x, D, z], [x, D / 2, z + R]]); push(m, [x, D / 2 + 3, z + R / 3], [s, 0, 0], T); }
    const cut = (a, b, c, d) => { face(m, [[a, 0, c], [b, 0, c], [b, 0, d], [a, 0, d]]); push(m, [(a + b) / 2 + 1, 0, (c + d) / 2 + 2], Y, T); };
    cut(600, 1500, B, B + 2000); cut(2250, 3650, B + 900, B + 1900);
    face(m, [[W, 1050, B + 900], [W, 1950, B + 900], [W, 1950, B + 1900], [W, 1050, B + 1900]]); push(m, [W, 1501, B + 1402], [-1, 0, 0], T);
    color(m, '#c9443a'); color(m, '#e2b877', (f, q) => Math.abs(f.n[2]) > 0.9 && f.d * f.n[2] < B + 1);
  });
  group('Wände', walls);
  group('Dach', fresh(m => {
    const s = R / (D / 2), o = 320, t = 110, z = B + H, x = -260, P = (y, h) => [x, y, h];
    face(m, [P(-o, z - s * o), P(D / 2, z + R), P(D + o, z - s * o), P(D + o, z - s * o + t), P(D / 2, z + R + t), P(-o, z - s * o + t)]);
    push(m, [x, D / 2 + 1, z + R + t / 2 - 2], X, W + 520);
  }), '#4d535c');
  const frame_ = (x, w, z, h, pane) => fresh(m => {
    face(m, [[x, 40, z], [x + w, 40, z], [x + w, 40, z + h], [x, 40, z + h]]);
    face(m, [[x + 60, 40, z + 60], [x + w - 60, 40, z + 60], [x + w - 60, 40, z + h - 60], [x + 60, 40, z + h - 60]]);
    push(m, [x + 30, 40, z + h / 2 + 3], Y, 60);
    color(m, '#ffffff');
    color(m, pane, f => f.loops.length === 1 && Math.abs(f.n[1]) > 0.9);
  });
  group('Fenster', fresh(m => { group('Flügel links', frame_(2250, 700, B + 900, 1000, '#9fd0e880'), null, m); group('Flügel rechts', frame_(2950, 700, B + 900, 1000, '#9fd0e880'), null, m); }));
  group('Seitenfenster', frame_(0, 900, 0, 1000, '#9fd0e880').map(p => [W - p[1], 1050 + p[0], B + 900 + p[2]]));
  const turn = K.rotator([600, 0, 0], Z, -1.15);
  group('Tür', fresh(m => { box(m, 610, 10, B + 10, 880, 45, 1985); }).map(turn), '#2f6b46');
  group('Terrasse', fresh(m => { box(m, -200, -1700, 0, W + 400, D + 1900, B); }), '#b9b8b3');
  const cyl = (m, x, y, z, r, h, n = 24) => { K.stitch(m, K.ring(K.circlePts([x, y, z], Z, r, n), K.newId()), [], { fill: true }); push(m, [x + 1, y + 0.7, z], Z, h); };
  group('Tisch', fresh(m => {
    group('Platte', fresh(q => cyl(q, 3100, -900, B + 700, 520, 40, 36)), '#e2b877', m);
    group('Fuß', fresh(q => { cyl(q, 3100, -900, B, 240, 30); cyl(q, 3100, -900, B + 30, 45, 670); }), '#26282c', m);
  }));
  for (const [i, x, y] of [[1, 2250, -820], [2, 3880, -1050]]) group('Hocker ' + i, fresh(m => cyl(m, x, y, B, 190, 440)), '#f5c832');
  const cone = (m, x, y, z, r, h, n = 20) => {
    const b = K.circlePts([x, y, z], Z, r, n), t = [x, y, z + h], c = K.newId();
    K.stitch(m, [...K.ring(b, c), ...b.map(p => ({ a: p, b: t, soft: true }))], [{ loops: [b] }, ...b.map((p, i) => ({ loops: [[p, b[(i + 1) % n], t]] }))]);
  };
  const tree = (x, y, k) => fresh(m => {
    group('Stamm', fresh(q => cyl(q, x, y, 0, 130 * k, 700 * k, 12)), '#6e4a30', m);
    [[600, 1150, 1500], [1500, 920, 1350], [2350, 660, 1250]].forEach(([z, r, h], i) => group('Etage ' + (i + 1), fresh(q => cone(q, x, y, z * k, r * k, h * k)), '#2f6b46', m));
  });
  group('Tanne', tree(-2100, 2300, 1.15)); group('Kleine Tanne', tree(6100, 3300, 0.75));
  return root;
}

// ---------- Einbettung in Claude: Desktop-App, Neuladen ----------
async function shell() {
  if (!inClaude) return;
  try {
    const d = await claude.use('desktop');
    if (!d) return;
    if (d.app && d.app.dock) {
      const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
      g.fillStyle = '#7db9ea'; g.beginPath(); g.roundRect(12, 12, 232, 232, 52); g.fill();
      const poly = (col, p) => { g.fillStyle = col; g.beginPath(); p.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill(); };
      poly('#ffffff', [[128, 52], [204, 94], [128, 136], [52, 94]]); poly('#f2b632', [[52, 94], [128, 136], [128, 216], [52, 174]]); poly('#e2543d', [[204, 94], [128, 136], [128, 216], [204, 174]]);
      d.app.dock.setIcon(c.toDataURL('image/png')).catch(() => {});
      if (d.Menu) {
        const items = k => MENU[k].filter(i => i !== 'unit').map(i => i ? { label: i[0], click: () => { i[1](); hint(); } } : { type: 'separator' });
        d.Menu.setApplicationMenu([{ label: 'Datei', submenu: items('file') }, { role: 'editMenu' }, { label: 'Modell', submenu: items('edit') }, { label: 'Ansicht', submenu: items('view') },
          { label: 'Werkzeuge', submenu: RAIL.map(r => r ? { label: r[1], click: () => setTool(r[0]) } : { type: 'separator' }) }, { role: 'windowMenu' }]).catch(() => {});
      }
    } else if (d.install && await d.install.state() === 'available') {
      $('inst').hidden = false;
      $('inst').onclick = () => d.install.request().then(r => { if (r === 'installed') $('inst').hidden = true; }).catch(() => {});
    }
  } catch (e) { console.warn(e); }
}

function start(data) {
  const s = store.get('set'), doc = (data && data.doc) || store.get('doc');
  if (s) for (const k in set) if (typeof s[k] === typeof set[k]) set[k] = s[k];
  if (!UNIT[set.unit]) set.unit = 'm';
  let ok = false;
  if (doc) try { S.root = K.fromJSON(doc.root); cam.load(doc.cam); ok = true; } catch (e) { console.warn(e); }
  const r = $('view').getBoundingClientRect(); cam.w = r.width || 800; cam.h = r.height || 600;
  if (!ok) { S.root = sample(); const f = fitState(2.05, -0.3); cam.load(f); }
  $('name').value = set.name;
  setMat(S.mat); paintNav(); refresh(); setTool('select'); ro.observe($('view'));
  requestAnimationFrame(frameLoop); shell();
  if (!ok) toast('Beispielmodell geladen. Datei → Neu beginnt mit einer leeren Fläche.');
}
globalThis.kubatur = { S, cam, act }; // für die Konsole und Tests
const hot = window.claude && claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => ({ doc: { root: K.toJSON(S.root), cam: cam.state() } }));
if (hot && hot.ready) hot.ready(start); else start(hot && hot.data);
}
