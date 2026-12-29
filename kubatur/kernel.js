/* Kubatur – Geometriekern.
 *
 * Ein Netz (Mesh) besteht aus Punkten V, Kanten E, ebenen Flächen F und Untergruppen G.
 * Alles liegt in Millimetern. Punkte, Kanten und Flächen werden nie verändert, nur ersetzt:
 * clone() ist dadurch billig, und Rückgängig hebt einfach alte Netze auf.
 *
 * Grundidee: Flächen sind immer Regionen im Kantennetz ihrer Ebene. Jede Änderung fügt
 * Kanten ein (stitch) und lässt die betroffenen Ebenen neu aufteilen (rebuildPlane).
 */
'use strict';
(function (root) {
  const earcut = root.earcut || (typeof require === 'function' && require('./earcut.min.js'));
  const EPS = 0.01;          // Punkte näher als das gelten als gleich
  const PLANE_EPS = 0.02;    // Abstand zur Ebene, der noch als eben gilt
  let uid = 1;
  const newId = () => uid++;

  // ---------- Vektoren ----------
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  /** Zwei Achsen in der Ebene mit Normale n; u × v = n. */
  function basis(n) {
    const a = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    const u = norm(cross(a, n));
    return [u, cross(n, u)];
  }

  /** Ebene eines Polygons (Newell), oder null bei Fläche null. */
  function planeOf(pts) {
    const o = pts[0], n = [0, 0, 0];
    for (let i = 0; i < pts.length; i++) {
      const a = sub(pts[i], o), b = sub(pts[(i + 1) % pts.length], o), c = cross(a, b);
      n[0] += c[0]; n[1] += c[1]; n[2] += c[2];
    }
    const l = len(n);
    if (l < 1e-6) return null;
    const m = mul(n, 1 / l);
    let d = 0;
    for (const p of pts) d += dot(m, p);
    return { n: m, d: d / pts.length, area: l / 2 };
  }
  const onPlane = (pl, p) => Math.abs(dot(pl.n, p) - pl.d) < PLANE_EPS;

  function pointOnSeg(p, a, b) {
    for (let i = 0; i < 3; i++) if ((p[i] < a[i] - EPS && p[i] < b[i] - EPS) || (p[i] > a[i] + EPS && p[i] > b[i] + EPS)) return false;
    const d = sub(b, a), L = len(d);
    if (L < EPS) return false;
    const t = dot(sub(p, a), d) / L;
    if (t < EPS || t > L - EPS) return false;
    return dist(p, add(a, mul(d, t / L))) < EPS;
  }

  /** Gerade-gegen-Ungerade-Test über alle Ringe (Löcher inklusive). */
  function inLoops(x, y, loops) {
    let c = false;
    for (const l of loops) {
      for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
        const a = l[i], b = l[j];
        if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
      }
    }
    return c;
  }
  function area2(l) {
    let s = 0;
    for (let i = 0, j = l.length - 1; i < l.length; j = i++) s += l[j][0] * l[i][1] - l[i][0] * l[j][1];
    return s / 2;
  }
  function triangulate2(loops) {
    const flat = [], holes = [];
    loops.forEach((l, i) => { if (i) holes.push(flat.length / 2); for (const p of l) flat.push(p[0], p[1]); });
    return { idx: earcut(flat, holes, 2), flat };
  }
  /** Ein Punkt sicher im Inneren: Schwerpunkt des größten Dreiecks. */
  function interior2(loops) {
    const { idx, flat } = triangulate2(loops);
    let best = -1, r = null;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 2, b = idx[i + 1] * 2, c = idx[i + 2] * 2;
      const s = Math.abs((flat[b] - flat[a]) * (flat[c + 1] - flat[a + 1]) - (flat[c] - flat[a]) * (flat[b + 1] - flat[a + 1]));
      if (s > best) { best = s; r = [(flat[a] + flat[b] + flat[c]) / 3, (flat[a + 1] + flat[b + 1] + flat[c + 1]) / 3]; }
    }
    return best > 1e-6 ? r : null;
  }

  const triCache = new WeakMap();
  const infoCache = new WeakMap();

  class Mesh {
    constructor() {
      this.V = new Map();   // id -> [x, y, z]
      this.E = new Map();   // id -> {a, b, soft, curve}
      this.F = new Map();   // id -> {loops: [[Punkt-ids]], n, d, mat}
      this.G = new Map();   // id -> {name, mesh, mat}
      this._ve = null;
      this.touched = null;
      this.loose = null;    // Kanten ohne Fläche, die ein Werkzeug stehen lassen soll
    }
    clone() {
      const m = new Mesh();
      m.V = new Map(this.V); m.E = new Map(this.E); m.F = new Map(this.F); m.G = new Map(this.G);
      return m;
    }
    get empty() { return !this.E.size && !this.G.size; }

    // ----- Nachbarschaften -----
    ve() {
      if (!this._ve) {
        const m = this._ve = new Map();
        for (const v of this.V.keys()) m.set(v, new Set());
        for (const [id, e] of this.E) { m.get(e.a).add(id); m.get(e.b).add(id); }
      }
      return this._ve;
    }
    edgeBetween(a, b) {
      const s = this.ve().get(a);
      if (s) for (const id of s) { const e = this.E.get(id); if (e.a === b || e.b === b) return id; }
      return 0;
    }
    /** Kante -> angrenzende Flächen */
    ef() {
      const m = new Map();
      for (const id of this.E.keys()) m.set(id, []);
      for (const [fid, f] of this.F) for (const l of f.loops) for (let i = 0; i < l.length; i++) {
        const e = this.edgeBetween(l[i], l[(i + 1) % l.length]);
        if (e) m.get(e).push(fid);
      }
      return m;
    }

    // ----- Rohe Änderungen -----
    addV(p) { const id = newId(); this.V.set(id, [p[0], p[1], p[2]]); if (this._ve) this._ve.set(id, new Set()); return id; }
    addE(a, b, soft, curve) {
      const id = newId();
      this.E.set(id, { a, b, soft: !!soft, curve: curve || 0 });
      if (this._ve) { this._ve.get(a).add(id); this._ve.get(b).add(id); }
      return id;
    }
    delE(id) {
      const e = this.E.get(id);
      if (!e) return;
      this.E.delete(id);
      if (this._ve) { this._ve.get(e.a).delete(id); this._ve.get(e.b).delete(id); }
      if (this.touched) this.touched.delete(id);
    }
    dropOrphans() {
      const ve = this.ve();
      for (const v of [...this.V.keys()]) if (!ve.get(v).size) { this.V.delete(v); ve.delete(v); }
    }
    findV(p) {
      for (const [id, q] of this.V) {
        if (Math.abs(q[0] - p[0]) < EPS && Math.abs(q[1] - p[1]) < EPS && Math.abs(q[2] - p[2]) < EPS) return id;
      }
      return 0;
    }
    splitEdge(id, v) {
      const e = this.E.get(id), t = this.touched && this.touched.has(id), lone = this.loose && this.loose.has(id);
      this.delE(id);
      for (const w of [e.a, e.b]) {
        const h = this.edgeBetween(w, v) || this.addE(w, v, e.soft, e.curve);
        if (t) this.touched.add(h);
        if (lone) this.loose.add(h);
      }
      for (const [fid, f] of this.F) {
        let hit = false;
        const loops = f.loops.map(l => {
          for (let i = 0; i < l.length; i++) {
            const a = l[i], b = l[(i + 1) % l.length];
            if ((a === e.a && b === e.b) || (a === e.b && b === e.a)) { hit = true; const r = l.slice(); r.splice(i + 1, 0, v); return r; }
          }
          return l;
        });
        if (hit) this.F.set(fid, { ...f, loops });
      }
    }
    /** Punkt holen oder anlegen; liegt er auf einer Kante, wird sie geteilt. */
    vertexAt(p) {
      const have = this.findV(p);
      if (have) return have;
      const hits = [];
      for (const [id, e] of this.E) if (pointOnSeg(p, this.V.get(e.a), this.V.get(e.b))) hits.push(id);
      const v = this.addV(p);
      for (const id of hits) this.splitEdge(id, v);
      return v;
    }
    /** Strecke einfügen: verschmilzt mit Punkten, teilt gekreuzte Kanten. */
    addSegment(p, q, soft, curve) {
      const a = this.vertexAt(p), b = this.vertexAt(q);
      if (a === b) return;
      const A = this.V.get(a), B = this.V.get(b), D = sub(B, A), L = len(D), u = mul(D, 1 / L);
      const [x0, y0, z0] = [0, 1, 2].map(i => Math.min(A[i], B[i]) - EPS), [x1, y1, z1] = [0, 1, 2].map(i => Math.max(A[i], B[i]) + EPS);
      const stops = [[0, a], [L, b]], on = new Set([a, b]);
      for (const [v, P] of this.V) {
        if (P[0] < x0 || P[0] > x1 || P[1] < y0 || P[1] > y1 || P[2] < z0 || P[2] > z1 || on.has(v)) continue;
        const t = dot(sub(P, A), u);
        if (t > 0 && t < L && dist(P, add(A, mul(u, t))) < EPS) { stops.push([t, v]); on.add(v); }
      }
      const near = [];
      for (const [id, e] of this.E) {
        const P = this.V.get(e.a), Q = this.V.get(e.b);
        if ((P[0] < x0 && Q[0] < x0) || (P[0] > x1 && Q[0] > x1) || (P[1] < y0 && Q[1] < y0) ||
          (P[1] > y1 && Q[1] > y1) || (P[2] < z0 && Q[2] < z0) || (P[2] > z1 && Q[2] > z1)) continue;
        if (!on.has(e.a) && !on.has(e.b)) near.push([id, P, Q]);
      }
      for (const [id, P, Q] of near) {
        const M = dist(P, Q), w = mul(sub(Q, P), 1 / M), r = sub(A, P), k = dot(u, w), den = 1 - k * k;
        if (den < 1e-12) continue;
        const du = dot(u, r), dw = dot(w, r), t = (k * dw - du) / den, s = (dw - k * du) / den;
        if (t < EPS || t > L - EPS || s < EPS || s > M - EPS) continue;
        const X = add(P, mul(w, s));
        if (dist(X, add(A, mul(u, t))) > EPS) continue;
        let v = this.findV(X);
        if (!v) v = this.addV(X);
        this.splitEdge(id, v);
        if (!on.has(v)) { stops.push([t, v]); on.add(v); }
      }
      stops.sort((x, y) => x[0] - y[0]);
      for (let i = 1; i < stops.length; i++) {
        const e = this.edgeBetween(stops[i - 1][1], stops[i][1]) || this.addE(stops[i - 1][1], stops[i][1], soft, curve);
        if (this.touched) this.touched.add(e);
      }
    }

    // ----- Flächen einer Ebene neu aufteilen -----
    /** polys: zusätzliche Polygone in dieser Ebene. mode 'add' vereinigt, 'xor' schaltet um.
     *  fill: Kanten, an denen neu geschlossene Ringe automatisch gefüllt werden. */
    rebuildPlane(pl, polys, mode, fill, mat) {
      const [u, v] = basis(pl.n), P2 = new Map();
      for (const [id, p] of this.V) if (onPlane(pl, p)) P2.set(id, [dot(p, u), dot(p, v)]);
      const old = [];
      for (const [id, f] of this.F) {
        if (f.loops.every(l => l.every(w => P2.has(w)))) old.push({ id, f, loops: f.loops.map(l => l.map(w => P2.get(w))) });
      }
      const extra = (polys || []).map(p => ({ mat: p.mat, loops: p.loops.map(l => l.map(q => [dot(q, u), dot(q, v)])) }));
      const adj = new Map();
      const link = (a, b, e) => { let s = adj.get(a); if (!s) adj.set(a, s = new Map()); s.set(b, e); };
      for (const [id, e] of this.E) if (P2.has(e.a) && P2.has(e.b)) { link(e.a, e.b, id); link(e.b, e.a, id); }

      const cut = (a, b) => { adj.get(a).delete(b); adj.get(b).delete(a); };
      const prune = () => {
        const q = [...adj.keys()].filter(w => adj.get(w).size < 2);
        while (q.length) {
          const w = q.pop(), s = adj.get(w);
          if (!s) continue;
          if (s.size === 1) { const [o] = s.keys(); cut(w, o); if (adj.get(o).size < 2) q.push(o); }
          if (!s.size) adj.delete(w);
        }
      };
      // Umläufe verfolgen; Brücken (beide Seiten im selben Umlauf) begrenzen nichts und fallen weg.
      let cycles;
      for (;;) {
        prune();
        const ring = new Map();
        for (const [w, s] of adj) {
          const c = P2.get(w);
          ring.set(w, [...s.keys()].map(o => { const p = P2.get(o); return [Math.atan2(p[1] - c[1], p[0] - c[0]), o]; })
            .sort((x, y) => x[0] - y[0]).map(x => x[1]));
        }
        cycles = [];
        const owner = new Map(), bridges = [];
        for (const [a0, s0] of adj) for (const b0 of s0.keys()) {
          if (owner.has(a0 + '>' + b0)) continue;
          const cyc = { v: [], i: cycles.length };
          let a = a0, b = b0;
          do {
            owner.set(a + '>' + b, cyc.i);
            if (owner.get(b + '>' + a) === cyc.i) bridges.push([a, b]);
            cyc.v.push(a);
            const r = ring.get(b), k = r.indexOf(a), c = r[(k - 1 + r.length) % r.length];
            a = b; b = c;
          } while (a !== a0 || b !== b0);
          cycles.push(cyc);
        }
        if (!bridges.length) break;
        for (const [a, b] of bridges) cut(a, b);
      }
      // Zusammenhangskomponenten
      const comp = new Map();
      let nc = 0;
      for (const s of adj.keys()) {
        if (comp.has(s)) continue;
        nc++; const q = [s]; comp.set(s, nc);
        while (q.length) for (const o of adj.get(q.pop()).keys()) if (!comp.has(o)) { comp.set(o, nc); q.push(o); }
      }
      // Umläufe an mehrfach berührten Punkten in einfache Ringe zerlegen
      const simple = l => {
        const out = [], st = [], pos = new Map();
        for (const w of l) {
          if (pos.has(w)) {
            const sub = st.splice(pos.get(w));
            for (const x of sub) pos.delete(x);
            if (sub.length > 2) out.push(sub);
          }
          pos.set(w, st.length); st.push(w);
        }
        if (st.length > 2) out.push(st);
        return out;
      };
      const regions = [], outers = [];
      for (const c of cycles) {
        const A = area2(c.v.map(w => P2.get(w))), parts = simple(c.v);
        if (A > 1e-4) {
          const rated = parts.map(l => [area2(l.map(w => P2.get(w))), l]).sort((x, y) => y[0] - x[0]);
          const o = rated[0][1];
          regions.push({ area: rated[0][0], comp: comp.get(o[0]), loops: rated.map(x => x[1]), o2: [o.map(w => P2.get(w))] });
        } else if (A < -1e-4) outers.push({ comp: comp.get(c.v[0]), parts });
      }
      regions.sort((x, y) => x.area - y.area);
      for (const h of outers) {
        const p = P2.get(h.parts[0][0]);
        const r = regions.find(r => r.comp !== h.comp && inLoops(p[0], p[1], r.o2));
        if (r) r.loops.push(...h.parts);
      }

      const keyOf = ls => ls.map(l => [...l].sort((a, b) => a - b).join(',')).sort().join('|');
      const reuse = new Map(old.map(o => [keyOf(o.f.loops), o.id]));
      const made = [];
      for (const r of regions) {
        const p = interior2(r.loops.map(l => l.map(w => P2.get(w))));
        if (!p) continue;
        const was = old.find(o => inLoops(p[0], p[1], o.loops));
        const hits = extra.filter(o => inLoops(p[0], p[1], o.loops));
        let on = mode === 'xor' ? !!was !== (hits.length % 2 === 1) : !!was || hits.length > 0;
        if (!on && fill) on = r.loops[0].some((a, i) => fill.has(adj.get(a).get(r.loops[0][(i + 1) % r.loops[0].length])));
        if (!on) continue;
        const m = was ? was.f.mat : hits.length ? hits[0].mat : mat;
        const key = keyOf(r.loops), id = reuse.get(key);
        made.push([id || newId(), id && this.F.get(id).mat === m ? this.F.get(id) : { loops: r.loops, n: pl.n, d: pl.d, mat: m || null }]);
      }
      for (const o of old) this.F.delete(o.id);
      for (const [id, f] of made) this.F.set(id, f);
    }

    // ----- Abgeleitetes -----
    pts(l) { return l.map(v => this.V.get(v)); }
    /** Dreiecke einer Fläche als flache Liste von Punkt-ids */
    tris(f) {
      let t = triCache.get(f);
      if (!t) {
        const [u, v] = basis(f.n), ids = f.loops.flat();
        t = triangulate2(f.loops.map(l => l.map(w => { const p = this.V.get(w); return [dot(p, u), dot(p, v)]; }))).idx.map(i => ids[i]);
        triCache.set(f, t);
      }
      return t;
    }
    interior(f) {
      const t = this.tris(f);
      let best = -1, r = null;
      for (let i = 0; i < t.length; i += 3) {
        const a = this.V.get(t[i]), b = this.V.get(t[i + 1]), c = this.V.get(t[i + 2]), s = len(cross(sub(b, a), sub(c, a)));
        if (s > best) { best = s; r = mul(add(add(a, b), c), 1 / 3); }
      }
      return r;
    }
    area(f) {
      const t = this.tris(f);
      let s = 0;
      for (let i = 0; i < t.length; i += 3) s += len(cross(sub(this.V.get(t[i + 1]), this.V.get(t[i])), sub(this.V.get(t[i + 2]), this.V.get(t[i])))) / 2;
      return s;
    }
    /** Weiche Flächenverbände und Kurven; pro Netz einmal berechnet (Netz danach nicht mehr ändern). */
    info() {
      let r = infoCache.get(this);
      if (r) return r;
      const ef = this.ef(), smooth = new Map(), nb = new Map();
      for (const [e, fs] of ef) if (this.E.get(e).soft && fs.length === 2) {
        const [a, b] = fs;
        for (const [x, y] of [[a, b], [b, a]]) { if (!nb.has(x)) nb.set(x, []); nb.get(x).push(y); }
      }
      for (const s of nb.keys()) {
        if (smooth.has(s)) continue;
        const g = new Map([[s, 1]]), q = [s];
        while (q.length) {
          const x = q.pop();
          for (const y of nb.get(x)) if (!g.has(y)) { g.set(y, dot(this.F.get(x).n, this.F.get(y).n) < 0 ? -g.get(x) : g.get(x)); q.push(y); }
        }
        for (const x of g.keys()) smooth.set(x, g);
      }
      const curves = new Map();
      for (const [id, e] of this.E) if (e.curve) { if (!curves.has(e.curve)) curves.set(e.curve, []); curves.get(e.curve).push(id); }
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      const grow = p => { for (let i = 0; i < 3; i++) { if (p[i] < lo[i]) lo[i] = p[i]; if (p[i] > hi[i]) hi[i] = p[i]; } };
      for (const p of this.V.values()) grow(p);
      for (const g of this.G.values()) { const b = g.mesh.info(); if (b.lo[0] <= b.hi[0]) { grow(b.lo); grow(b.hi); } }
      const centers = [];
      for (const ids of curves.values()) {
        if (ids.length < 5) continue;
        const e0 = this.E.get(ids[0]), e1 = this.E.get(ids[Math.floor(ids.length / 3)]), e2 = this.E.get(ids[Math.floor(ids.length * 2 / 3)]);
        const c = circumcenter(this.V.get(e0.a), this.V.get(e1.a), this.V.get(e2.a));
        if (c && Math.abs(dist(c, this.V.get(e0.b)) - dist(c, this.V.get(e0.a))) < 0.05) centers.push(c);
      }
      r = { ef, smooth, curves, centers, lo, hi };
      infoCache.set(this, r);
      return r;
    }
    /** Affine Abbildung des ganzen Netzes. */
    map(fn) {
      const m = new Mesh();
      for (const [id, p] of this.V) m.V.set(id, fn(p));
      m.E = new Map(this.E);
      for (const [id, f] of this.F) {
        const pl = planeOf(m.pts(f.loops[0]));
        if (!pl) continue;
        const g = { loops: f.loops, n: pl.n, d: pl.d, mat: f.mat };
        triCache.set(g, this.tris(f));
        m.F.set(id, g);
      }
      for (const [id, g] of this.G) m.G.set(id, { ...g, mesh: g.mesh.map(fn) });
      return m;
    }
    /** Ist jede Kante von einer geraden Zahl Flächen umgeben, ist der Körper geschlossen. */
    closed() {
      if (!this.F.size) return false;
      for (const fs of this.info().ef.values()) if (!fs.length || fs.length % 2) return false;
      return true;
    }
    /** Dreiecke mit nach außen zeigender Umlaufrichtung (für STL und Volumen). */
    outward() {
      const all = [];
      for (const [id, f] of this.F) {
        const t = this.tris(f);
        for (let i = 0; i < t.length; i += 3) {
          let a = this.V.get(t[i]), b = this.V.get(t[i + 1]), c = this.V.get(t[i + 2]);
          if (dot(cross(sub(b, a), sub(c, a)), f.n) < 0) [b, c] = [c, b];
          all.push({ id, a, b, c });
        }
      }
      const flip = new Map(), dir = norm([0.5377, 0.2718, 0.7981]);
      for (const [id, f] of this.F) {
        const o = add(this.interior(f), mul(f.n, EPS * 2));
        let k = 0;
        for (const t of all) if (rayTri(o, dir, t.a, t.b, t.c) > 0) k++;
        flip.set(id, k % 2 === 1);
      }
      return all.map(t => flip.get(t.id) ? { id: t.id, a: t.a, b: t.c, c: t.b } : t);
    }
    volume() {
      let s = 0;
      for (const t of this.outward()) s += dot(t.a, cross(t.b, t.c)) / 6;
      return Math.abs(s);
    }
  }

  function circumcenter(a, b, c) {
    const u = sub(b, a), v = sub(c, a), w = cross(u, v), k = 2 * dot(w, w);
    if (k < 1e-6) return null;
    return add(a, mul(add(mul(cross(w, u), dot(v, v)), mul(cross(v, w), dot(u, u))), 1 / k));
  }

  /** Strahl gegen Dreieck, beidseitig; liefert t oder -1. */
  function rayTri(o, d, a, b, c) {
    const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2], e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) return -1;
    const inv = 1 / det, tx = o[0] - a[0], ty = o[1] - a[1], tz = o[2] - a[2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) return -1;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < 0 || u + v > 1) return -1;
    return (e2x * qx + e2y * qy + e2z * qz) * inv;
  }

  // ---------- Einfügen ----------
  /** Kanten und Polygone in ein Netz einnähen.
   *  segs: [{a, b, soft, curve}] mit Punkten, polys: [{loops: [[Punkte]], mat}] */
  function stitch(m, segs, polys, { mode = 'add', fill = false, extra = null, mat = null } = {}) {
    m.touched = new Set(extra || []);
    for (const s of segs) m.addSegment(s.a, s.b, s.soft, s.curve);
    const planes = [], same = (pl, pts) => pts.every(p => onPlane(pl, p));
    for (const q of polys) {
      const pl = planeOf(q.loops[0]);
      if (!pl) continue;
      let hit = planes.find(x => same(x, q.loops[0]) && Math.abs(dot(x.n, pl.n)) > 0.99);
      if (!hit) planes.push(hit = { n: pl.n, d: pl.d, polys: [] });
      hit.polys.push(q);
    }
    const know = (pl) => { if (!planes.some(x => Math.abs(dot(x.n, pl.n)) > 1 - 1e-9 && Math.abs(x.d - Math.sign(dot(x.n, pl.n)) * pl.d) < PLANE_EPS)) planes.push({ n: pl.n, d: pl.d, polys: [] }); };
    for (const e of m.touched) {
      const x = m.E.get(e), a = m.V.get(x.a), b = m.V.get(x.b);
      for (const f of m.F.values()) if (onPlane(f, a) && onPlane(f, b)) know(f);
    }
    if (fill) for (const e of m.touched) for (const pl of fillPlanes(m, e)) know(pl);
    for (const pl of planes) m.rebuildPlane(pl, pl.polys, mode, fill ? m.touched : null, mat);
    const t = m.touched;
    m.touched = null;
    return t;
  }

  /** Ebenen, in denen eine neue Kante einen Ring schließen könnte. */
  function fillPlanes(m, e) {
    const x = m.E.get(e), A = m.V.get(x.a), dir = norm(sub(m.V.get(x.b), A)), out = [];
    const seen = new Set([e]);
    const walk = v => {
      const P = m.V.get(v);
      for (const g of m.ve().get(v)) {
        if (seen.has(g)) continue;
        seen.add(g);
        const y = m.E.get(g), o = y.a === v ? y.b : y.a, c = cross(dir, norm(sub(m.V.get(o), P)));
        if (len(c) < 1e-5) walk(o);
        else { const n = norm(c); out.push({ n, d: dot(n, A) }); }
      }
    };
    walk(x.a); walk(x.b);
    return out;
  }

  /** Punkte auflösen, die nur noch eine gerade Kante unterbrechen. */
  function dissolve(m, vids) {
    for (const v of vids) {
      const s = m.V.has(v) && m.ve().get(v);
      if (!s || s.size !== 2) continue;
      const [i, j] = s, e = m.E.get(i), f = m.E.get(j);
      if (e.soft !== f.soft || e.curve !== f.curve) continue;
      const a = e.a === v ? e.b : e.a, b = f.a === v ? f.b : f.a;
      if (!pointOnSeg(m.V.get(v), m.V.get(a), m.V.get(b)) || m.edgeBetween(a, b)) continue;
      m.delE(i); m.delE(j);
      m.addE(a, b, e.soft, e.curve);
      m.V.delete(v); m._ve.delete(v);
      for (const [fid, x] of m.F) if (x.loops.some(l => l.includes(v))) m.F.set(fid, { ...x, loops: x.loops.map(l => l.filter(w => w !== v)) });
    }
  }

  const coplanar = (m, f, g) => Math.abs(dot(f.n, g.n)) > 0.999 && g.loops[0].every(v => onPlane(f, m.V.get(v)));

  /** Kanten zwischen zwei Flächen derselben Ebene entfernen und die Flächen vereinen. */
  function mergeAcross(m, eids) {
    const ef = m.ef(), planes = [], ends = new Set();
    for (const e of eids) {
      if (!m.E.has(e)) continue;
      const fs = ef.get(e);
      if (fs.length !== 2 || fs[0] === fs[1]) continue;
      const f = m.F.get(fs[0]), g = m.F.get(fs[1]);
      if (!coplanar(m, f, g)) continue;
      const x = m.E.get(e);
      ends.add(x.a); ends.add(x.b);
      m.delE(e);
      if (!planes.some(p => p === f || (Math.abs(dot(p.n, f.n)) > 1 - 1e-9 && onPlane(p, m.V.get(x.a))))) planes.push(f);
    }
    for (const p of planes) m.rebuildPlane(p, null, 'add');
    return ends;
  }

  // ---------- Werkzeuge ----------
  /** Gehört die Fläche zu keinem geschlossenen Körper? Dann bleibt beim Ziehen ein Boden stehen. */
  function isSheet(m, fid) {
    const ef = m.ef(), comp = new Set([fid]), q = [fid], fe = new Map();
    for (const [e, fs] of ef) for (const f of fs) { if (!fe.has(f)) fe.set(f, []); fe.get(f).push(e); }
    while (q.length) for (const e of fe.get(q.pop()) || []) for (const g of ef.get(e)) if (!comp.has(g)) { comp.add(g); q.push(g); }
    // Drei leicht schräge Geraden durch die Fläche: Ein Körper wird außer hier noch ungerade oft getroffen
    const f = m.F.get(fid), o = m.interior(f), [u, v] = basis(f.n);
    let sheet = 0;
    for (const [a, b] of [[0.0137, 0.0071], [-0.0093, 0.0162], [0.0048, -0.0211]]) {
      const d = norm(add(f.n, add(mul(u, a), mul(v, b)))), back = mul(d, -1);
      let k = 0;
      for (const g of comp) {
        if (g === fid) continue;
        const t = m.tris(m.F.get(g));
        for (let i = 0; i < t.length; i += 3) {
          const A = m.V.get(t[i]), B = m.V.get(t[i + 1]), C = m.V.get(t[i + 2]);
          if (rayTri(o, d, A, B, C) > 0 || rayTri(o, back, A, B, C) > 0) k++;
        }
      }
      if (k % 2 === 0) sheet++;
    }
    return sheet > 1;
  }

  /** Drücken/Ziehen: Prismenrand und Bestand werden Modulo 2 überlagert.
   *  Dadurch verschwinden Wände beim Eindrücken, und durchgedrückte Flächen werden zu Löchern. */
  function pushPull(m, fid, distance, keep) {
    const f = m.F.get(fid);
    if (!f || Math.abs(distance) < EPS) return null;
    if (keep === undefined || keep === null) keep = isSheet(m, fid);
    const off = mul(f.n, distance), segs = [], polys = [], orig = [], curves = new Map();
    m.loose = new Set();
    for (const [e, fs] of m.ef()) if (!fs.length) m.loose.add(e);
    const nc = c => { if (!c) return 0; if (!curves.has(c)) curves.set(c, newId()); return curves.get(c); };
    const baseLoops = f.loops.map(l => m.pts(l));
    for (const l of f.loops) {
      const es = l.map((a, i) => m.edgeBetween(a, l[(i + 1) % l.length]));
      l.forEach((a, i) => {
        const b = l[(i + 1) % l.length], x = m.E.get(es[i]), y = m.E.get(es[(i - 1 + l.length) % l.length]);
        const A = m.V.get(a), B = m.V.get(b);
        orig.push(es[i]);
        segs.push({ a: add(A, off), b: add(B, off), soft: x.soft, curve: nc(x.curve) });
        segs.push({ a: A, b: add(A, off), soft: !!x.curve && x.curve === y.curve });
        polys.push({ loops: [[A, B, add(B, off), add(A, off)]], mat: f.mat });
      });
    }
    polys.push({ loops: baseLoops.map(l => l.map(p => add(p, off))), mat: f.mat });
    if (!keep) polys.push({ loops: baseLoops, mat: f.mat });
    const t = stitch(m, segs, polys, { mode: 'xor', extra: orig });
    // Aufräumen: Kanten ohne Fläche, Nähte in gleicher Ebene, überflüssige Punkte
    const ends = new Set(), topD = f.d + distance, seams = [];
    for (const e of t) {
      if (!m.E.has(e)) continue;
      const x = m.E.get(e);
      ends.add(x.a); ends.add(x.b);
      const top = Math.abs(dot(f.n, m.V.get(x.a)) - topD) < PLANE_EPS && Math.abs(dot(f.n, m.V.get(x.b)) - topD) < PLANE_EPS;
      if (!top) seams.push(e);
    }
    for (const v of mergeAcross(m, seams)) ends.add(v);
    for (const [e, fs] of m.ef()) if (!fs.length && !m.loose.has(e)) { const x = m.E.get(e); ends.add(x.a); ends.add(x.b); m.delE(e); }
    m.loose = null;
    m.dropOrphans();
    dissolve(m, ends);
    return faceAt(m, add(interiorOf(baseLoops), off), f.n);
  }
  function interiorOf(loops) {
    const pl = planeOf(loops[0]), [u, v] = basis(pl.n), p = interior2(loops.map(l => l.map(q => [dot(q, u), dot(q, v)])));
    return add(add(mul(u, p[0]), mul(v, p[1])), mul(pl.n, pl.d));
  }
  function faceAt(m, p, n) {
    for (const [id, f] of m.F) {
      if (Math.abs(dot(f.n, n)) < 0.999 || !onPlane(f, p)) continue;
      const [u, v] = basis(f.n);
      if (inLoops(dot(p, u), dot(p, v), f.loops.map(l => m.pts(l).map(q => [dot(q, u), dot(q, v)])))) return id;
    }
    return 0;
  }

  /** Auswahl {V, E, F, G} mit fn abbilden. copy: Original stehen lassen. Liefert die neue Auswahl. */
  function transform(m, sel, fn, copy) {
    const MV = new Set(sel.V || []), SE = new Set(sel.E || []), SF = new Set(sel.F || []);
    for (const f of SF) for (const l of m.F.get(f).loops) l.forEach((v, i) => { MV.add(v); if (copy) SE.add(m.edgeBetween(v, l[(i + 1) % l.length])); });
    for (const e of SE) { const x = m.E.get(e); MV.add(x.a); MV.add(x.b); }
    const at = v => MV.has(v) ? fn(m.V.get(v)) : m.V.get(v);
    const segs = [], polys = [], curves = new Map();
    const nc = c => { if (!c || !copy) return c; if (!curves.has(c)) curves.set(c, newId()); return curves.get(c); };
    const wantE = [], wantF = [];
    for (const e of sel.E || []) { const x = m.E.get(e); wantE.push([at(x.a), at(x.b)]); }
    for (const id of SF) {
      const f = m.F.get(id), pl = planeOf(f.loops[0].map(at));
      if (pl) wantF.push([fn(m.interior(f)), pl.n]);
    }
    const goneF = [], goneE = [];
    for (const [id, f] of m.F) {
      if (copy ? !SF.has(id) : !f.loops.some(l => l.some(v => MV.has(v)))) continue;
      goneF.push(id);
      const loops = f.loops.map(l => l.map(at)), pl = planeOf(loops[0]);
      if (pl && loops.every(l => l.every(p => onPlane(pl, p)))) { polys.push({ loops, mat: f.mat }); continue; }
      // Nicht mehr eben: an den Diagonalen falten
      const t = m.tris(f), diag = new Map();
      for (let i = 0; i < t.length; i += 3) {
        const tri = [t[i], t[i + 1], t[i + 2]], tp = tri.map(at), q = planeOf(tp);
        if (q) polys.push({ loops: [tp], mat: f.mat });
        tri.forEach((a, k) => {
          const b = tri[(k + 1) % 3], key = Math.min(a, b) + '_' + Math.max(a, b);
          if (!diag.has(key)) diag.set(key, { a, b, n: [] });
          diag.get(key).n.push(q && q.n);
        });
      }
      for (const x of diag.values()) {
        if (x.n.length === 2 && x.n[0] && x.n[1] && Math.abs(dot(x.n[0], x.n[1])) < 1 - 1e-9) segs.push({ a: at(x.a), b: at(x.b) });
      }
    }
    for (const [id, x] of m.E) {
      if (copy ? !SE.has(id) : !MV.has(x.a) && !MV.has(x.b)) continue;
      goneE.push(id);
      segs.push({ a: at(x.a), b: at(x.b), soft: x.soft, curve: nc(x.curve) });
    }
    if (!copy) {
      for (const f of goneF) m.F.delete(f);
      for (const e of goneE) m.delE(e);
      m.dropOrphans();
    }
    stitch(m, segs, polys);
    m.dropOrphans();
    const out = { E: new Set(), F: new Set(), G: new Set() };
    for (const g of sel.G || []) {
      const x = m.G.get(g), id = copy ? newId() : g;
      m.G.set(id, { ...x, mesh: x.mesh.map(fn) });
      out.G.add(id);
    }
    for (const [a, b] of wantE) { const p = m.findV(a), q = m.findV(b), e = p && q && m.edgeBetween(p, q); if (e) out.E.add(e); }
    for (const [p, n] of wantF) { const f = faceAt(m, p, n); if (f) out.F.add(f); }
    return out;
  }

  /** Löschen: Kante zwischen zwei gleich liegenden Flächen vereint sie, sonst gehen die Flächen mit. */
  function remove(m, sel) {
    for (const g of sel.G || []) m.G.delete(g);
    for (const f of sel.F || []) m.F.delete(f);
    const ef = m.ef(), soft = [], ends = new Set();
    for (const e of sel.E || []) {
      if (!m.E.has(e)) continue;
      const fs = ef.get(e), x = m.E.get(e);
      ends.add(x.a); ends.add(x.b);
      if (fs.length === 2 && fs[0] !== fs[1] && coplanar(m, m.F.get(fs[0]), m.F.get(fs[1]))) { soft.push([e, fs]); continue; }
      soft.push([e, fs, true]);
    }
    for (const [, fs, hard] of soft) if (hard) for (const f of fs) m.F.delete(f);
    const merge = [];
    for (const [e, fs, hard] of soft) {
      if (!hard && fs.every(f => m.F.has(f))) { merge.push(e); continue; }
      for (const f of fs) m.F.delete(f);
    }
    // Erst jetzt trennen: vorher braucht jede Vereinigung noch beide Flächen
    const planes = [];
    for (const e of merge) for (const f of ef.get(e)) if (m.F.has(f) && !planes.includes(m.F.get(f))) planes.push(m.F.get(f));
    for (const [e] of soft) m.delE(e);
    const done = [];
    for (const p of planes) {
      if (done.some(q => Math.abs(dot(p.n, q.n)) > 1 - 1e-9 && Math.abs(q.d - Math.sign(dot(p.n, q.n)) * p.d) < PLANE_EPS)) continue;
      done.push(p);
      m.rebuildPlane(p, null, 'add');
    }
    m.dropOrphans();
    dissolve(m, ends);
  }

  /** Ring parallel versetzen (d > 0 nach innen). Umgeklappte Seiten fallen weg. */
  function offsetLoop(pts, n, d) {
    const pl = planeOf(pts);
    if (!pl) return null;
    const s = dot(pl.n, n) < 0 ? -1 : 1;
    let edges = pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length], u = norm(sub(q, p));
      return { p: add(p, mul(cross(n, u), d * s)), u };
    });
    // gleich gerichtete Nachbarn zusammenfassen
    edges = edges.filter((e, i) => len(cross(e.u, edges[(i - 1 + edges.length) % edges.length].u)) > 1e-7);
    for (let guard = 0; guard < pts.length; guard++) {
      if (edges.length < 3) return null;
      const c = edges.map((e, i) => {
        const f = edges[(i - 1 + edges.length) % edges.length], w = cross(f.u, e.u), k = dot(w, w);
        if (k < 1e-12) return null;
        return add(f.p, mul(f.u, dot(cross(sub(e.p, f.p), e.u), w) / k));
      });
      if (c.some(x => !x)) return null;
      const bad = edges.map((e, i) => dot(sub(c[(i + 1) % c.length], c[i]), e.u));
      const worst = bad.indexOf(Math.min(...bad));
      if (bad[worst] > EPS) return c;
      if (bad.filter(x => x < EPS).length === edges.length) return null;
      edges.splice(worst, 1);
    }
    return null;
  }

  /** Auswahl in ein eigenes Netz auslagern. Liefert die id der neuen Gruppe. */
  function makeGroup(m, sel, name) {
    const g = extract(m, sel);
    if (g.empty) return 0;
    const SF = new Set(sel.F || []), ef = m.ef(), drop = new Set(sel.E || []);
    for (const f of SF) for (const l of m.F.get(f).loops) l.forEach((v, i) => drop.add(m.edgeBetween(v, l[(i + 1) % l.length])));
    for (const f of SF) m.F.delete(f);
    for (const e of drop) if (ef.get(e).every(f => SF.has(f))) m.delE(e);
    for (const id of sel.G || []) m.G.delete(id);
    m.dropOrphans();
    const id = newId();
    m.G.set(id, { name, mesh: g, mat: null });
    return id;
  }
  /** Auswahl als neues Netz kopieren. */
  function extract(m, sel) {
    const g = new Mesh(), es = new Set(sel.E || []);
    for (const f of sel.F || []) {
      g.F.set(f, m.F.get(f));
      for (const l of m.F.get(f).loops) l.forEach((v, i) => es.add(m.edgeBetween(v, l[(i + 1) % l.length])));
    }
    for (const e of es) { const x = m.E.get(e); g.E.set(e, x); g.V.set(x.a, m.V.get(x.a)); g.V.set(x.b, m.V.get(x.b)); }
    for (const id of sel.G || []) g.G.set(id, m.G.get(id));
    return g;
  }
  /** Netz g in m einnähen; liefert die Auswahl der eingefügten Teile. */
  function insert(m, g, mat) {
    const segs = [], polys = [], curves = new Map(), nc = c => { if (!c) return 0; if (!curves.has(c)) curves.set(c, newId()); return curves.get(c); };
    for (const x of g.E.values()) segs.push({ a: g.V.get(x.a), b: g.V.get(x.b), soft: x.soft, curve: nc(x.curve) });
    for (const f of g.F.values()) polys.push({ loops: f.loops.map(l => g.pts(l)), mat: f.mat || mat || null });
    const E = new Set([...stitch(m, segs, polys)].filter(e => m.E.has(e))), F = new Set(), G = new Set();
    for (const f of g.F.values()) { const id = faceAt(m, g.interior(f), f.n); if (id) F.add(id); }
    for (const x of g.G.values()) { const id = newId(); m.G.set(id, x); G.add(id); }
    return { E, F, G };
  }
  function explode(m, gid) {
    const g = m.G.get(gid);
    m.G.delete(gid);
    return insert(m, g.mesh, g.mat);
  }

  // ---------- Formen ----------
  const ring = (pts, curve) => pts.map((p, i) => ({ a: p, b: pts[(i + 1) % pts.length], curve }));
  const chain = (pts, curve) => pts.slice(1).map((p, i) => ({ a: pts[i], b: p, curve }));
  function circlePts(c, n, r, sides, ref) {
    let [u] = basis(n);
    if (ref) { const w = sub(ref, mul(n, dot(ref, n))); if (len(w) > 1e-9) u = norm(w); }
    const v = cross(n, u), out = [];
    for (let i = 0; i < sides; i++) { const a = i / sides * 2 * Math.PI; out.push(add(c, add(mul(u, Math.cos(a) * r), mul(v, Math.sin(a) * r)))); }
    return out;
  }
  /** Bogen über der Sehne a–b mit Stichhöhe h (Vektor). */
  function arcPts(a, b, h, sides) {
    const H = len(h), c = dist(a, b) / 2;
    if (H < EPS) return [a, b];
    const up = norm(h), mid = lerp(a, b, 0.5), r = (c * c + H * H) / (2 * H), o = add(mid, mul(up, H - r)), x = norm(sub(b, a));
    const w = Math.atan2(c, r - H), out = [a];
    for (let i = 1; i < sides; i++) { const t = -w + 2 * w * i / sides; out.push(add(o, add(mul(x, Math.sin(t) * r), mul(up, Math.cos(t) * r)))); }
    out.push(b);
    return out;
  }
  function rotator(c, axis, ang) {
    const k = norm(axis), s = Math.sin(ang), q = Math.cos(ang);
    return p => { const v = sub(p, c); return add(c, add(add(mul(v, q), mul(cross(k, v), s)), mul(k, dot(k, v) * (1 - q)))); };
  }

  // ---------- Speichern ----------
  const r5 = x => Math.round(x * 1e5) / 1e5;
  function toJSON(m) {
    const ix = new Map(), cv = new Map();
    const v = [...m.V].map(([id, p], i) => { ix.set(id, i); return p.map(r5); });
    const c = x => { if (!x) return 0; if (!cv.has(x)) cv.set(x, cv.size + 1); return cv.get(x); };
    return {
      v,
      e: [...m.E.values()].map(x => [ix.get(x.a), ix.get(x.b), x.soft ? 1 : 0, c(x.curve)]),
      f: [...m.F.values()].map(f => ({ l: f.loops.map(l => l.map(w => ix.get(w))), ...(f.mat ? { m: f.mat } : {}) })),
      g: [...m.G.values()].map(g => ({ name: g.name, ...(g.mat ? { m: g.mat } : {}), mesh: toJSON(g.mesh) })),
    };
  }
  const isColor = s => typeof s === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(s);
  function fromJSON(j) {
    const m = new Mesh(), cv = new Map();
    if (!j || !Array.isArray(j.v) || !Array.isArray(j.e) || !Array.isArray(j.f)) throw new Error('kein Modell');
    const ids = j.v.map(p => { if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) throw new Error('ungültiger Punkt'); return m.addV(p); });
    const at = i => { if (!ids[i]) throw new Error('ungültiger Verweis'); return ids[i]; };
    for (const [a, b, s, c] of j.e) { if (c && !cv.has(c)) cv.set(c, newId()); m.addE(at(a), at(b), s, c ? cv.get(c) : 0); }
    for (const f of j.f) {
      const loops = f.l.map(l => l.map(at)), pl = planeOf(m.pts(loops[0]));
      if (pl) m.F.set(newId(), { loops, n: pl.n, d: pl.d, mat: isColor(f.m) ? f.m : null });
    }
    for (const g of j.g || []) m.G.set(newId(), { name: String(g.name || 'Gruppe').slice(0, 80), mat: isColor(g.m) ? g.m : null, mesh: fromJSON(g.mesh) });
    return m;
  }

  const Kernel = {
    EPS, add, sub, mul, dot, cross, len, dist, norm, lerp, basis, planeOf, onPlane, rayTri, inLoops, newId,
    Mesh, stitch, pushPull, transform, remove, offsetLoop, makeGroup, explode, extract, insert, faceAt, isSheet,
    ring, chain, circlePts, arcPts, rotator, toJSON, fromJSON,
  };
  root.Kernel = Kernel;
  if (typeof module === 'object' && module.exports) module.exports = Kernel;
})(typeof globalThis !== 'undefined' ? globalThis : this);
