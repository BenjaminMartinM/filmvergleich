// Prüft den Geometriekern: node --test kubatur/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const K = require('./kernel.js');

const rect = (m, a, b, c, d, o = {}) => K.stitch(m, K.ring([a, b, c, d]), [], { fill: true, ...o });
const box = (w, d, h, x = 0, y = 0, z = 0) => {
  const m = new K.Mesh();
  rect(m, [x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]);
  K.pushPull(m, [...m.F.keys()][0], h * Math.sign(m.F.get([...m.F.keys()][0]).n[2]));
  return m;
};
const count = m => [m.V.size, m.E.size, m.F.size];
const at = (m, p, n) => { const f = K.faceAt(m, p, n); assert.ok(f, 'keine Fläche bei ' + p); return f; };
/** Fläche in Richtung dir um d schieben, unabhängig vom Vorzeichen der Normale */
const push = (m, p, dir, d, keep) => { const f = at(m, p, dir); return K.pushPull(m, f, d * Math.sign(K.dot(m.F.get(f).n, dir)), keep); };
const near = (a, b, e = 1e-3) => assert.ok(Math.abs(a - b) <= e * Math.max(1, Math.abs(b)), a + ' ≠ ' + b);

test('geschlossener Linienzug wird zur Fläche', () => {
  const m = new K.Mesh(), p = [[0, 0, 0], [100, 0, 0], [100, 80, 0]];
  K.stitch(m, [{ a: p[0], b: p[1] }], [], { fill: true });
  K.stitch(m, [{ a: p[1], b: p[2] }], [], { fill: true });
  assert.equal(m.F.size, 0);
  K.stitch(m, [{ a: p[2], b: p[0] }], [], { fill: true });
  assert.deepEqual(count(m), [3, 3, 1]);
});

test('Quader ziehen', () => {
  const m = box(100, 50, 30);
  assert.deepEqual(count(m), [8, 12, 6]);
  assert.ok(m.clone().closed());
  near(m.volume(), 150000);
});

test('Quader höher und niedriger ziehen hinterlässt keine Nähte', () => {
  const m = box(100, 50, 30);
  push(m, [50, 25, 30], [0, 0, 1], 20);
  assert.deepEqual(count(m), [8, 12, 6]);
  near(m.clone().volume(), 250000);
  push(m, [50, 25, 50], [0, 0, 1], -40);
  assert.deepEqual(count(m), [8, 12, 6]);
  near(m.clone().volume(), 50000);
});

test('Linie teilt Fläche, Löschen heilt sie', () => {
  const m = box(100, 50, 30);
  const t = K.stitch(m, [{ a: [40, 0, 30], b: [40, 50, 30] }], [], { fill: true });
  assert.deepEqual(count(m), [10, 15, 7]);
  K.remove(m, { E: t });
  assert.deepEqual(count(m), [8, 12, 6]);
});

test('Stufe: halbe Oberseite hochziehen', () => {
  const m = box(100, 50, 30);
  K.stitch(m, [{ a: [40, 0, 30], b: [40, 50, 30] }], [], { fill: true });
  push(m, [20, 25, 30], [0, 0, 1], 20);
  assert.deepEqual(count(m), [12, 18, 8]);
  assert.ok(m.clone().closed());
  near(m.clone().volume(), 150000 + 40 * 50 * 20);
});

test('Rechteck auf Fläche: Vertiefung und Durchbruch', () => {
  const m = box(100, 50, 30);
  rect(m, [20, 10, 30], [40, 10, 30], [40, 30, 30], [20, 30, 30]);
  assert.equal(m.F.size, 7);
  const a = m.clone();
  push(a, [30, 20, 30], [0, 0, 1], -10);
  assert.deepEqual(count(a), [16, 24, 11]);
  near(a.clone().volume(), 150000 - 400 * 10);
  push(m, [30, 20, 30], [0, 0, 1], -30);
  assert.deepEqual(count(m), [16, 24, 10]);
  assert.ok(m.clone().closed());
  near(m.clone().volume(), 150000 - 400 * 30);
  assert.equal([...m.F.values()].filter(f => f.loops.length === 2).length, 2);
});

test('Zylinder: weiche Mantelkanten, verlängern ohne Naht', () => {
  const m = new K.Mesh();
  K.stitch(m, K.ring(K.circlePts([0, 0, 0], [0, 0, 1], 50, 24), K.newId()), [], { fill: true });
  assert.deepEqual(count(m), [24, 24, 1]);
  push(m, [0.5, 0.3, 0], [0, 0, 1], 80);
  assert.deepEqual(count(m), [48, 72, 26]);
  assert.equal([...m.E.values()].filter(e => e.soft).length, 24);
  push(m, [0.5, 0.3, 80], [0, 0, 1], 20);
  assert.deepEqual(count(m), [48, 72, 26]);
  near(m.clone().volume(), 0.5 * 24 * 2500 * Math.sin(2 * Math.PI / 24) * 100);
  assert.equal(m.clone().info().smooth.size, 24);
});

test('Loch im Zylinder durch Bohren', () => {
  const m = box(100, 100, 20);
  K.stitch(m, K.ring(K.circlePts([50, 50, 20], [0, 0, 1], 20, 24), K.newId()), [], { fill: true });
  push(m, [50.5, 50.3, 20], [0, 0, 1], -20);
  assert.ok(m.clone().closed());
  assert.equal(m.F.size, 6 + 24);
});

test('Wände: Ring aus Versatz hochziehen, Boden bleibt', () => {
  const m = new K.Mesh();
  rect(m, [0, 0, 0], [4000, 0, 0], [4000, 3000, 0], [0, 3000, 0]);
  const f = m.F.get([...m.F.keys()][0]);
  const inner = K.offsetLoop(m.pts(f.loops[0]), f.n, 200);
  assert.equal(inner.length, 4);
  K.stitch(m, K.ring(inner), [], { fill: true });
  assert.equal(m.F.size, 2);
  push(m, [100, 1500, 0], [0, 0, 1], 2500);
  // Boden innen, Bodenring, Deckring, 8 Wände
  assert.deepEqual(count(m), [16, 24, 11]);
  // Fenster durch die Wand
  rect(m, [1000, 0, 900], [2000, 0, 900], [2000, 0, 2100], [1000, 0, 2100]);
  push(m, [1500, 0, 1500], [0, 1, 0], 200);
  assert.equal(m.F.size, 11 + 4);
  // Tür bis zum Boden
  rect(m, [2500, 0, 0], [3300, 0, 0], [3300, 0, 2000], [2500, 0, 2000]);
  push(m, [2900, 0, 1000], [0, 1, 0], 200);
  assert.equal([...m.F.values()].filter(f => Math.abs(f.n[1]) > 0.9 && f.loops.length === 2).length, 2);
});

test('Satteldach: Firstlinie anheben faltet die Giebel mit', () => {
  const m = box(400, 300, 200);
  const t = K.stitch(m, [{ a: [0, 150, 200], b: [400, 150, 200] }], [], { fill: true });
  const sel = K.transform(m, { E: t }, p => K.add(p, [0, 0, 120]));
  assert.equal(sel.E.size, 1);
  assert.deepEqual(count(m), [10, 15, 7]);
  assert.ok(m.clone().closed());
  near(m.clone().volume(), 400 * 300 * 200 + 400 * 300 * 120 / 2);
});

test('Ecke verschieben faltet nicht ebene Flächen', () => {
  const m = box(100, 100, 100), v = m.findV([100, 100, 100]);
  K.transform(m, { V: [v] }, p => K.add(p, [30, 20, 40]));
  assert.ok(m.clone().closed());
  assert.equal(m.F.size, 9);
});

test('Kopieren, Gruppieren, Auflösen', () => {
  const m = box(100, 50, 30), all = { F: new Set(m.F.keys()) };
  const c = K.transform(m, all, p => K.add(p, [200, 0, 0]), true);
  assert.deepEqual(count(m), [16, 24, 12]);
  assert.equal(c.F.size, 6);
  const g = K.makeGroup(m, c, 'Kiste');
  assert.deepEqual(count(m), [8, 12, 6]);
  assert.deepEqual(count(m.G.get(g).mesh), [8, 12, 6]);
  K.transform(m, { G: [g] }, p => K.add(p, [-100, 0, 0]));
  const s = K.explode(m, g);
  assert.equal(s.F.size, 6);
  assert.deepEqual(count(m), [12, 20, 11]);
});

test('Körper nebeneinander verschmelzen beim Ziehen', () => {
  const m = box(100, 50, 30);
  rect(m, [100, 0, 0], [160, 0, 0], [160, 50, 0], [100, 50, 0]);
  push(m, [130, 25, 0], [0, 0, 1], 30);
  assert.ok(m.clone().closed());
  near(m.clone().volume(), 160 * 50 * 30);
});

test('Seite über eine aufgezeichnete Linie hinweg eindrücken lässt nichts übrig', () => {
  const m = box(1000, 800, 400);
  rect(m, [200, 100, 400], [500, 100, 400], [500, 500, 400], [200, 500, 400]);
  push(m, [0, 400.5, 200.3], [-1, 0, 0], -300);
  assert.ok(m.clone().closed());
  near(m.clone().volume(), 700 * 800 * 400);
});

test('Freie Linie überlebt das Ziehen daneben', () => {
  const m = box(100, 50, 30);
  K.stitch(m, [{ a: [-50, 0, 15], b: [150, 0, 15] }], [], { fill: true });
  push(m, [50, 25, 30], [0, 0, 1], 20);
  assert.ok([...m.E.values()].filter(e => m.V.get(e.a)[2] === 15 && m.V.get(e.b)[2] === 15).length === 3);
});

test('Kreuzende Linien teilen sich', () => {
  const m = new K.Mesh();
  rect(m, [0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0]);
  K.stitch(m, [{ a: [0, 50, 0], b: [100, 50, 0] }, { a: [50, 0, 0], b: [50, 100, 0] }], [], { fill: true });
  assert.deepEqual(count(m), [9, 12, 4]);
});

test('Gedrehter Körper bleibt sauber', () => {
  const m = box(100, 50, 30), all = { F: new Set(m.F.keys()) };
  K.transform(m, all, K.rotator([13, 7, 3], [1, 2, 3], 0.7));
  assert.deepEqual(count(m), [8, 12, 6]);
  const f = [...m.F.keys()][0], n = m.F.size;
  K.pushPull(m, f, 12);
  assert.equal(m.F.size, n);
  assert.ok(m.clone().closed());
});

test('Speichern und Laden', () => {
  const m = box(100, 50, 30);
  K.makeGroup(m, { F: new Set(m.F.keys()) }, 'A');
  rect(m, [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]);
  const n = K.fromJSON(JSON.parse(JSON.stringify(K.toJSON(m))));
  assert.deepEqual(count(n), count(m));
  assert.equal(n.G.size, 1);
  near([...n.G.values()][0].mesh.volume(), 150000);
  assert.throws(() => K.fromJSON({ v: [[0, 0]], e: [], f: [] }));
});

test('Bogen und Versatz', () => {
  const a = K.arcPts([0, 0, 0], [100, 0, 0], [0, 50, 0], 12);
  assert.equal(a.length, 13);
  near(a[6][1], 50);
  const l = K.offsetLoop([[0, 0, 0], [100, 0, 0], [100, 40, 0], [0, 40, 0]], [0, 0, 1], 25);
  assert.equal(l, null);
});

test('Tempo: Lochplatte mit 100 Bohrungen', () => {
  const m = box(1000, 1000, 10), t0 = Date.now();
  for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) {
    const x = 50 + i * 100, y = 50 + j * 100;
    K.stitch(m, K.ring(K.circlePts([x, y, 10], [0, 0, 1], 20, 24), K.newId()), [], { fill: true });
  }
  const t1 = Date.now();
  push(m, [50.5, 50.3, 10], [0, 0, 1], -10);
  console.log('  100 Kreise', t1 - t0, 'ms, eine Bohrung', Date.now() - t1, 'ms');
  assert.equal(m.F.size, 6 + 99 + 24);
});
