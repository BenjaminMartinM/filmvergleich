/* Kubatur – Kamera, WebGL-Darstellung und Treffertests. */
'use strict';
(function (root) {
  const K = root.Kernel, { add, sub, mul, dot, cross, len, norm } = K;

  // ---------- Kamera ----------
  /** Blick auf target aus Abstand dist; yaw um die Hochachse, pitch nach oben. */
  class Camera {
    constructor() { this.target = [0, 0, 0]; this.dist = 9000; this.yaw = 2.2; this.pitch = -0.45; this.ortho = false; this.fov = 0.61; this.w = 1; this.h = 1; }
    get fwd() { const c = Math.cos(this.pitch); return [c * Math.cos(this.yaw), c * Math.sin(this.yaw), Math.sin(this.pitch)]; }
    get right() { return [Math.sin(this.yaw), -Math.cos(this.yaw), 0]; }
    get up() { return cross(this.right, this.fwd); }
    get eye() { return sub(this.target, mul(this.fwd, this.dist)); }
    get tan() { return Math.tan(this.fov / 2); }
    state() { return { t: this.target, d: this.dist, y: this.yaw, p: this.pitch, o: this.ortho }; }
    load(s) {
      if (!s || !Array.isArray(s.t) || ![...s.t, s.d, s.y, s.p].every(Number.isFinite)) return;
      this.target = s.t; this.dist = s.d; this.yaw = s.y; this.pitch = s.p; this.ortho = !!s.o;
    }
    depth(p) { return dot(sub(p, this.eye), this.fwd); }
    /** Weltlänge eines Bildpunkts in der Tiefe von p */
    pixel(p) { return 2 * this.tan * (this.ortho ? this.dist : Math.max(this.depth(p), 1)) / this.h; }
    /** Bildschirmpunkt [x, y, Tiefe]; Tiefe <= 0 liegt hinter der Kamera */
    project(p) {
      const q = sub(p, this.eye), z = dot(q, this.fwd), s = this.h / 2 / this.tan / (this.ortho ? this.dist : Math.max(z, 1e-6));
      return [this.w / 2 + dot(q, this.right) * s, this.h / 2 - dot(q, this.up) * s, this.ortho ? 1 : z];
    }
    ray(x, y) {
      const a = (x - this.w / 2) / (this.h / 2) * this.tan, b = -(y - this.h / 2) / (this.h / 2) * this.tan;
      const f = this.fwd, r = this.right, u = this.up;
      if (this.ortho) return { o: add(add(sub(this.eye, mul(f, 1e6)), mul(r, a * this.dist)), mul(u, b * this.dist)), d: f };
      return { o: this.eye, d: norm(add(f, add(mul(r, a), mul(u, b)))) };
    }
    orbit(dx, dy, pivot) {
      const q = sub(this.target, pivot), l = [dot(q, this.right), dot(q, this.up), dot(q, this.fwd)];
      this.yaw -= dx;
      this.pitch = Math.max(-1.5706, Math.min(1.5706, this.pitch - dy));
      this.target = add(pivot, add(add(mul(this.right, l[0]), mul(this.up, l[1])), mul(this.fwd, l[2])));
    }
    pan(dx, dy, at) {
      const s = this.pixel(at);
      this.target = add(this.target, add(mul(this.right, -dx * s), mul(this.up, dy * s)));
    }
    zoom(f, at) {
      const d = Math.max(1, Math.min(1e7, this.dist * f)), k = d / this.dist;
      this.target = add(at, mul(sub(this.target, at), k));
      this.dist = d;
    }
  }

  // ---------- Aufbereitete Netze ----------
  const geoCache = new WeakMap();
  /** Dreiecke eines Netzes: Positionen, Flächen-ids, geglättete Normalen */
  function geo(m) {
    let g = geoCache.get(m);
    if (g) return g;
    const { smooth } = m.info(), tp = [], tn = [], tf = [], sums = new Map();
    for (const [id, grp] of smooth) {
      const f = m.F.get(id), n = mul(f.n, grp.get(id));
      let s = sums.get(grp);
      if (!s) sums.set(grp, s = new Map());
      for (const l of f.loops) for (const v of l) s.set(v, s.has(v) ? add(s.get(v), n) : n);
    }
    for (const [id, f] of m.F) {
      const t = m.tris(f), s = smooth.has(id) ? sums.get(smooth.get(id)) : null;
      for (let i = 0; i < t.length; i++) {
        const p = m.V.get(t[i]), n = s ? norm(s.get(t[i])) : f.n;
        tp.push(p[0], p[1], p[2]); tn.push(n[0], n[1], n[2]);
        if (i % 3 === 0) tf.push(id);
      }
    }
    g = { tp: new Float64Array(tp), tn, tf };
    geoCache.set(m, g);
    return g;
  }

  function rayBox(o, d, lo, hi) {
    let a = -Infinity, b = Infinity;
    for (let i = 0; i < 3; i++) {
      if (Math.abs(d[i]) < 1e-12) { if (o[i] < lo[i] - 1 || o[i] > hi[i] + 1) return false; continue; }
      let t0 = (lo[i] - 1 - o[i]) / d[i], t1 = (hi[i] + 1 - o[i]) / d[i];
      if (t0 > t1) [t0, t1] = [t1, t0];
      a = Math.max(a, t0); b = Math.min(b, t1);
    }
    return b >= Math.max(a, 0);
  }

  /** Nächste getroffene Fläche: {t, p, item, fid} oder null. skip(item, fid) blendet Flächen aus. */
  function pickFace(items, ray, skip) {
    const { o, d } = ray;
    let best = Infinity, bi = null, bf = 0;
    for (const it of items) {
      const inf = it.mesh.info();
      if (!it.mesh.F.size || !rayBox(o, d, inf.lo, inf.hi)) continue;
      const { tp, tf } = geo(it.mesh);
      for (let i = 0, k = 0; k < tf.length; k++, i += 9) {
        const ax = tp[i], ay = tp[i + 1], az = tp[i + 2];
        const e1x = tp[i + 3] - ax, e1y = tp[i + 4] - ay, e1z = tp[i + 5] - az, e2x = tp[i + 6] - ax, e2y = tp[i + 7] - ay, e2z = tp[i + 8] - az;
        const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x, det = e1x * px + e1y * py + e1z * pz;
        if (det < 1e-9 && det > -1e-9) continue;
        const inv = 1 / det, tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az, u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (t > 1e-6 && t < best && !(skip && skip(it, tf[k]))) { best = t; bi = it; bf = tf[k]; }
      }
    }
    return bi ? { t: best, p: add(o, mul(d, best)), item: bi, fid: bf } : null;
  }

  // ---------- WebGL ----------
  const HEAD = '#version 300 es\nprecision highp float;\n';
  const SH = {
    bg: [`uniform vec3 R,U,D,E;uniform vec2 S;uniform float O;out vec3 o,d;
      void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2)*2.-1.;vec3 q=R*p.x*S.x+U*p.y*S.y;
      o=E+q*O;d=D+q*(1.-O);gl_Position=vec4(p,1.,1.);}`,
    `in vec3 o,d;uniform vec3 sky,hor,gnd,ln;uniform float G,grid;out vec4 c;
      float g(vec2 p,float s){vec2 q=p/s,w=fwidth(q),a=abs(fract(q-.5)-.5)/max(w,1e-6);
        return (1.-min(min(a.x,a.y),1.))*clamp(1.4-max(w.x,w.y)*5.,0.,1.);}
      void main(){vec3 r=normalize(d);float t=-o.z/r.z;vec2 p=o.xy+r.xy*t;
      float l=max(g(p,G)*.45,g(p,G*10.)*.9);
      vec3 a=mix(hor,sky,smoothstep(0.,.55,r.z)),b=mix(gnd,ln,l*grid*smoothstep(.02,.16,abs(r.z)));
      b=mix(hor,b,smoothstep(0.,.10,abs(r.z)));
      c=vec4(t>0.&&abs(r.z)>1e-5?(o.z>0.?b:mix(b,sky,.35)):a,1.);}`],
    face: [`layout(location=0)in vec3 p;layout(location=1)in vec3 n;layout(location=2)in vec4 k;uniform mat4 M;uniform vec3 L;uniform float sh;
      out vec3 w,m;out vec4 q;invariant gl_Position;
      void main(){vec3 x=p;if(sh>.5){x.z=max(x.z,0.);x-=L*(x.z/L.z);}w=x;m=n;q=k;gl_Position=M*vec4(x,1.);}`,
    `in vec3 w,m;in vec4 q;uniform vec3 E,D,L,fc;uniform float sh,fade,O;out vec4 c;
      void main(){if(sh>.5){c=vec4(0.,0.,0.,.2);return;}
      vec3 v=O>.5?-D:normalize(E-w),g=normalize(cross(dFdx(w),dFdy(w)));if(dot(g,v)<0.)g=-g;
      vec3 n=normalize(m);if(dot(n,g)<0.)n=-n;
      float s=.60+.32*max(dot(n,L),0.)+.08*n.z+.06*max(dot(n,v),0.);
      c=vec4(mix(q.rgb*min(s,1.04),fc,fade),q.a);}`],
    edge: [`layout(location=0)in vec3 a;layout(location=1)in vec3 b;uniform mat4 M;uniform vec2 V;uniform float W,Z;
      void main(){vec4 A=M*vec4(a,1.),B=M*vec4(b,1.);float e=1e-3;
      float na=A.z+A.w,nb=B.z+B.w;
      if(na<e&&nb<e){gl_Position=vec4(2.,2.,2.,1.);return;}
      if(na<e)A=mix(A,B,(e-na)/(nb-na));else if(nb<e)B=mix(B,A,(e-nb)/(na-nb));
      vec2 s=(B.xy/B.w-A.xy/A.w)*V;float l=length(s);s=l>1e-6?s/l:vec2(1.,0.);
      int i=gl_VertexID;vec4 P=(i&1)==0?A:B;float h=(i&2)==0?-1.:1.;float x=(i&1)==0?-1.:1.;
      P.xy+=(vec2(-s.y,s.x)*h+s*x*.5)*W/V*P.w;P.z-=Z*P.w;gl_Position=P;}`,
    `uniform vec4 C;out vec4 c;void main(){c=C;}`],
    mark: [`layout(location=0)in vec3 p;uniform mat4 M;invariant gl_Position;void main(){gl_Position=M*vec4(p,1.);}`,
      `uniform vec4 C;uniform float dots;out vec4 c;void main(){vec2 f=mod(gl_FragCoord.xy,dots*3.);
      if(dots>0.&&(f.x>dots||f.y>dots)){c=vec4(C.rgb,C.a*.35);return;}c=C;}`],
  };
  const hex = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16) / 255);

  class View {
    constructor(canvas) {
      this.canvas = canvas;
      this.cam = new Camera();
      const gl = this.gl = canvas.getContext('webgl2', { antialias: true, stencil: true, alpha: false });
      if (!gl) throw new Error('WebGL2 fehlt');
      this.cache = new Map();
      this.sun = norm([-0.45, -0.62, 1.05]);
      this.init();
      canvas.addEventListener('webglcontextlost', e => e.preventDefault());
      canvas.addEventListener('webglcontextrestored', () => { this.cache.clear(); this.init(); this.onrestore && this.onrestore(); });
    }
    init() {
      const gl = this.gl;
      this.pr = {};
      for (const k in SH) {
        const p = gl.createProgram();
        SH[k].forEach((src, i) => {
          const s = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
          gl.shaderSource(s, HEAD + src); gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(k + ': ' + gl.getShaderInfoLog(s));
          gl.attachShader(p, s);
        });
        gl.linkProgram(p);
        const u = {};
        for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const x = gl.getActiveUniform(p, i).name; u[x] = gl.getUniformLocation(p, x); }
        this.pr[k] = { p, u };
      }
      this.empty = gl.createVertexArray();
      this.dyn = { sel: this.buffer(3), selE: this.lines(), hov: this.buffer(3), axes: this.lines() };
    }
    buffer(...sizes) {
      const gl = this.gl, vao = gl.createVertexArray(), bufs = sizes.map(() => gl.createBuffer());
      gl.bindVertexArray(vao);
      sizes.forEach((s, i) => { gl.bindBuffer(gl.ARRAY_BUFFER, bufs[i]); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, s, gl.FLOAT, false, 0, 0); });
      return { vao, bufs, n: 0 };
    }
    lines() {
      const gl = this.gl, vao = gl.createVertexArray(), b = gl.createBuffer();
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, b);
      for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12); gl.vertexAttribDivisor(i, 1); }
      return { vao, bufs: [b], n: 0 };
    }
    fill(b, arrays, n) {
      const gl = this.gl;
      b.bufs.forEach((x, i) => { gl.bindBuffer(gl.ARRAY_BUFFER, x); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arrays[i]), gl.DYNAMIC_DRAW); });
      b.n = n;
      return b;
    }
    free(b) { this.gl.deleteVertexArray(b.vao); for (const x of b.bufs) this.gl.deleteBuffer(x); }
    setItems(items) {
      const seen = new Set();
      for (const it of items) {
        const key = it.mesh;
        seen.add(key);
        const c = this.cache.get(key);
        if (c && c.mat === it.mat) continue;
        if (c) for (const b of c.b) this.free(b);
        const g = geo(it.mesh), solid = [[], [], []], glass = [[], [], []], lines = [];
        g.tf.forEach((fid, k) => {
          const s = it.mesh.F.get(fid).mat || it.mat || '#ffffff', c3 = hex(s), a = s.length > 7 ? parseInt(s.slice(7), 16) / 255 : 1, t = a < 1 ? glass : solid;
          for (let i = k * 9; i < k * 9 + 9; i++) { t[0].push(g.tp[i]); t[1].push(g.tn[i]); }
          for (let i = 0; i < 3; i++) t[2].push(c3[0], c3[1], c3[2], a);
        });
        for (const e of it.mesh.E.values()) if (!e.soft) lines.push(...it.mesh.V.get(e.a), ...it.mesh.V.get(e.b));
        this.cache.set(key, { mat: it.mat, b: [this.fill(this.buffer(3, 3, 4), solid, solid[0].length / 3), this.fill(this.buffer(3, 3, 4), glass, glass[0].length / 3), this.fill(this.lines(), [lines], lines.length / 6)] });
      }
      for (const [k, c] of this.cache) if (!seen.has(k)) { for (const b of c.b) this.free(b); this.cache.delete(k); }
      this.items = items;
      const lo = [0, 0, 0], hi = [0, 0, 0];
      for (const it of items) { const b = it.mesh.info(); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.lo[i]); hi[i] = Math.max(hi[i], b.hi[i]); } }
      this.bounds = [lo, hi];
    }
    matrix() {
      const c = this.cam, e = c.eye, f = c.fwd, r = c.right, u = c.up;
      let n = Infinity, x = -Infinity;
      const [lo, hi] = this.bounds;
      for (let i = 0; i < 8; i++) {
        const p = [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]], h = Math.max(p[2], 0);
        for (const q of [p, [p[0] - this.sun[0] * h / this.sun[2], p[1] - this.sun[1] * h / this.sun[2], 0]]) { const d = dot(sub(q, e), f); n = Math.min(n, d); x = Math.max(x, d); }
      }
      const pad = (x - n) * 0.05 + 10;
      x += pad; n -= pad;
      const s = 1 / c.tan, a = c.w / c.h;
      let P;
      if (c.ortho) {
        const k = s / c.dist;
        P = [k / a, 0, 0, 0, 0, k, 0, 0, 0, 0, -2 / (x - n), 0, 0, 0, -(x + n) / (x - n), 1];
      } else {
        x = Math.max(x, 10); n = Math.max(n, x * 2e-4, 0.5);
        P = [s / a, 0, 0, 0, 0, s, 0, 0, 0, 0, -(x + n) / (x - n), -1, 0, 0, -2 * x * n / (x - n), 0];
      }
      const V = [r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, e), -dot(u, e), dot(f, e), 1], M = new Float32Array(16);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) M[i * 4 + j] += P[k * 4 + j] * V[i * 4 + k];
      return M;
    }
    /** o: {theme, grid, shadow, axes, selT, selE, hovT, hovC, dpr} */
    draw(o) {
      const gl = this.gl, c = this.cam, T = o.theme, W = this.canvas.width, H = this.canvas.height, M = this.matrix(), a = c.w / c.h, pr = this.pr;
      const use = k => { gl.useProgram(pr[k].p); return pr[k].u; };
      gl.viewport(0, 0, W, H);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.depthMask(true); gl.disable(gl.POLYGON_OFFSET_FILL);
      // Himmel und Boden
      let u = use('bg');
      const k = c.ortho ? c.dist * c.tan : c.tan;
      gl.uniform3fv(u.R, c.right); gl.uniform3fv(u.U, c.up); gl.uniform3fv(u.D, c.fwd); gl.uniform3fv(u.E, c.ortho ? sub(c.eye, mul(c.fwd, c.dist * 20)) : c.eye);
      gl.uniform2f(u.S, k * a, k); gl.uniform1f(u.O, c.ortho ? 1 : 0);
      for (const n of ['sky', 'hor', 'gnd', 'ln']) gl.uniform3fv(u[n], hex(T[n]));
      gl.uniform1f(u.G, Math.pow(10, Math.floor(Math.log10(Math.max(c.dist, 1) / 4)))); gl.uniform1f(u.grid, o.grid ? 1 : 0);
      gl.bindVertexArray(this.empty); gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Flächen
      u = use('face');
      gl.uniformMatrix4fv(u.M, false, M); gl.uniform3fv(u.L, this.sun); gl.uniform3fv(u.E, c.eye); gl.uniform3fv(u.D, c.fwd); gl.uniform1f(u.O, c.ortho ? 1 : 0); gl.uniform3fv(u.fc, hex(T.gnd));
      const each = (i, fn) => { for (const it of this.items) { const b = this.cache.get(it.mesh).b[i]; if (b.n) { fn && fn(it); gl.bindVertexArray(b.vao); gl.drawArrays(gl.TRIANGLES, 0, b.n); } } };
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      if (o.shadow && c.eye[2] > 0) {
        gl.uniform1f(u.sh, 1); gl.enable(gl.BLEND); gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL, 0, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
        each(0);
        gl.disable(gl.STENCIL_TEST); gl.disable(gl.BLEND);
      }
      gl.uniform1f(u.sh, 0);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.2, 2);
      const fade = it => gl.uniform1f(u.fade, it.act ? 0 : 0.6);
      each(0, fade);
      // Achsen und Kanten
      const lines = (b, col, w, z) => { if (!b.n) return; gl.uniform4fv(u.C, col); gl.uniform1f(u.W, w * o.dpr); gl.uniform1f(u.Z, z); gl.bindVertexArray(b.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.n); };
      const edgeSetup = () => { u = use('edge'); gl.uniformMatrix4fv(u.M, false, M); gl.uniform2f(u.V, W, H); };
      edgeSetup(); gl.enable(gl.BLEND);
      if (o.axes) {
        const A = 4e5;
        [[0, T.x], [1, T.y], [2, T.z]].forEach(([i, col]) => {
          const p = [0, 0, 0], q = [0, 0, 0]; p[i] = A; q[i] = -A;
          this.fill(this.dyn.axes, [[0, 0, 0, ...p]], 1); lines(this.dyn.axes, [...hex(col), 0.95], 1.4, 0);
          this.fill(this.dyn.axes, [[0, 0, 0, ...q]], 1); lines(this.dyn.axes, [...hex(col), 0.3], 1.2, 0);
        });
      }
      const ink = hex(T.edge);
      for (const it of this.items) lines(this.cache.get(it.mesh).b[2], [...ink, it.act ? 1 : 0.28], 1.25, 1e-5);
      // Glas
      u = use('face'); gl.uniform1f(u.sh, 0);
      gl.depthMask(false); each(1, fade); gl.depthMask(true);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      // Hervorhebungen
      const mark = (b, tri, col, dots) => {
        if (!tri || !tri.length) return;
        this.fill(b, [tri], tri.length / 3);
        u = use('mark'); gl.uniformMatrix4fv(u.M, false, M); gl.uniform4fv(u.C, col); gl.uniform1f(u.dots, dots * o.dpr);
        gl.bindVertexArray(b.vao); gl.drawArrays(gl.TRIANGLES, 0, b.n);
      };
      mark(this.dyn.hov, o.hovT, [...hex(o.hovC || T.sel), 0.28], 0);
      mark(this.dyn.sel, o.selT, [...hex(T.sel), 0.85], 1);
      if (o.selE && o.selE.length) { this.fill(this.dyn.selE, [o.selE], o.selE.length / 6); edgeSetup(); lines(this.dyn.selE, [...hex(o.selC || T.sel), 1], 2.6, 4e-5); }
      gl.bindVertexArray(null);
    }
  }

  Object.assign(root, { View, Camera, pickFace, geo });
})(globalThis);
