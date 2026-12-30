// Izris 3D polja na grafičnem procesorju (expo-gl). Geometrija se naloži enkrat ob novem rezultatu,
// ob vrtenju se spremeni le pogled, zato telefon med potegom prsta skoraj nima dela.

import type { ExpoWebGLRenderingContext } from 'expo-gl';
import type { Palette } from './charts';
import { backToFront, heatColor, type Heat } from './heat3d';
import { dashedLoop, PD, PHONE, type V3, type View3 } from './view3d';

export interface Scene {
  palette: Palette;
  /** vse v enotah dolžine osi */
  loop: V3[];
  dots: V3[];
  axis: V3;
  /** posneto ozadje */
  bg: V3[] | null;
  /** heatmap namesto krivulje */
  heat: Heat | null;
  heatRamp: [number, number, number][];
}

type RGB = [number, number, number];
const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as RGB;

// skupno vsem programom: pogled z rahlo perspektivo (enaka kot v SVG različici)
const COMMON = `
precision highp float;
uniform mat3 uRot; uniform vec2 uHalf; uniform float uR; uniform float uPx;
vec3 proj(vec3 p) { vec3 q = uRot * p; return vec3(q.xy * (uR / (1.0 - q.z / 7.0)), q.z); }
vec4 clip(vec2 px, float z) { return vec4(px / uHalf, -z / 4.0, 1.0); }
`;
// črta kot ploščica stalne širine na zaslonu (GL črte so široke le 1 piko)
const LINE_VS = `${COMMON}
attribute vec3 aA; attribute vec3 aB; attribute float aSide;
uniform float uW; uniform float uCap;
void main() {
  vec3 a = proj(aA), b = proj(aB);
  vec2 d = a.xy - b.xy; float l = length(d);
  d = l > 0.001 ? d / l : vec2(1.0, 0.0);
  float h = 0.5 * uW * uPx;
  gl_Position = clip(a.xy + vec2(-d.y, d.x) * aSide * h + d * h * uCap, a.z);
}`;
const FLAT_FS = `
precision mediump float;
uniform vec4 uCol;
void main() { gl_FragColor = vec4(uCol.rgb * uCol.a, uCol.a); }`;
const TRI_VS = `${COMMON}
attribute vec3 aP; attribute vec3 aC;
varying vec3 vC;
void main() { vec3 p = proj(aP); vC = aC; gl_Position = clip(p.xy, p.z); }`;
const TRI_FS = `
precision mediump float;
varying vec3 vC; uniform float uA;
void main() { gl_FragColor = vec4(vC * uA, uA); }`;
const POINT_VS = `${COMMON}
attribute vec3 aP; attribute vec4 aC;
uniform float uSize;
varying vec4 vCol;
void main() { vec3 p = proj(aP); vCol = aC; gl_Position = clip(p.xy, p.z); gl_PointSize = uSize / (1.0 - p.z / 7.0); }`;
// uSoft 1: mehek oblaček (heatmap), 0: pika z ostrim robom
const POINT_FS = `
precision mediump float;
varying vec4 vCol; uniform float uA; uniform float uSoft;
void main() {
  float r = 2.0 * length(gl_PointCoord - 0.5);
  if (r > 1.0) discard;
  float a = uSoft > 0.5 ? (exp(-3.5 * r * r) - 0.03) : 1.0 - smoothstep(0.7, 1.0, r);
  a = max(a, 0.0) * vCol.a * uA;
  gl_FragColor = vec4(vCol.rgb * a, a);
}`;
// oznake osi: poteze črk v pikah zaslona ob koncu osi; izginejo, ko os kaže proti gledalcu
const GLYPH_VS = `${COMMON}
attribute vec3 aP; attribute vec2 aO; attribute vec3 aC;
varying vec4 vCol;
void main() {
  vec3 p = proj(aP);
  float a = smoothstep(0.18, 0.28, length(p.xy) / uR);
  vCol = vec4(aC * a, a);
  gl_Position = clip(p.xy + aO * uPx, 1.9);
}`;
const GLYPH_FS = `
precision mediump float;
varying vec4 vCol;
void main() { if (vCol.a < 0.01) discard; gl_FragColor = vCol; }`;

interface Prog { p: WebGLProgram; a: Record<string, number>; u: Record<string, WebGLUniformLocation | null> }
interface Mesh { buf: WebGLBuffer; n: number }
interface Batch { from: number; n: number; col: RGB; w: number; alpha: number }

const LINE_STRIDE = 7;
function pushLine(out: number[], a: V3, b: V3) {
  // trikotnika (a+, a−, b−) in (a+, b−, b+); na koncu b je smer obrnjena, zato tudi stran
  const v = (p: V3, q: V3, s: number) => out.push(p[0], p[1], p[2], q[0], q[1], q[2], s);
  v(a, b, 1); v(a, b, -1); v(b, a, 1);
  v(a, b, 1); v(b, a, 1); v(b, a, -1);
}

export class FieldRenderer {
  private gl: ExpoWebGLRenderingContext;
  private line: Prog;
  private tri: Prog;
  private point: Prog;
  private glyph: Prog;
  private lines: Mesh; // osi in obrisi telefona
  private lineBatches: Batch[] = [];
  private tris: Mesh; // telefon
  private glyphs: Mesh;
  private curve: Mesh;
  private bg: Mesh;
  private fill: Mesh;
  private cones: Mesh;
  private dots: Mesh;
  private cloud: Mesh;
  private order: WebGLBuffer;
  private orderArr = new Uint16Array(0);
  private scene: Scene | null = null;
  private pal: Palette | null = null;

  constructor(gl: ExpoWebGLRenderingContext) {
    this.gl = gl;
    this.line = this.program(LINE_VS, FLAT_FS, ['aA', 'aB', 'aSide'], ['uW', 'uCap', 'uCol']);
    this.tri = this.program(TRI_VS, TRI_FS, ['aP', 'aC'], ['uA']);
    this.point = this.program(POINT_VS, POINT_FS, ['aP', 'aC'], ['uSize', 'uSoft', 'uA']);
    this.glyph = this.program(GLYPH_VS, GLYPH_FS, ['aP', 'aO', 'aC'], []);
    const mesh = (): Mesh => ({ buf: this.buffer(), n: 0 });
    this.lines = mesh(); this.tris = mesh(); this.glyphs = mesh(); this.curve = mesh(); this.bg = mesh();
    this.fill = mesh(); this.cones = mesh(); this.dots = mesh(); this.cloud = mesh();
    this.order = this.buffer();
  }

  private buffer(): WebGLBuffer {
    const b = this.gl.createBuffer();
    if (!b) throw new Error('GL: buffer');
    return b;
  }

  private program(vs: string, fs: string, attrs: string[], unis: string[]): Prog {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type);
      if (!s) throw new Error('GL: shader');
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`GL: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram();
    if (!p) throw new Error('GL: program');
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`GL: ${gl.getProgramInfoLog(p)}`);
    const a: Prog['a'] = {}, u: Prog['u'] = {};
    for (const k of attrs) a[k] = gl.getAttribLocation(p, k);
    for (const k of ['uRot', 'uHalf', 'uR', 'uPx', ...unis]) u[k] = gl.getUniformLocation(p, k);
    return { p, a, u };
  }

  private upload(m: Mesh, data: number[], stride: number) {
    const gl = this.gl;
    m.n = data.length / stride;
    if (!m.n) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, m.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
  }

  /** telefon, osi in oznake: odvisni le od teme */
  private buildStatic(C: Palette) {
    const lines: number[] = [];
    this.lineBatches = [];
    const batch = (segs: [V3, V3][], col: RGB, w: number, alpha: number) => {
      const from = lines.length / LINE_STRIDE;
      for (const [a, b] of segs) pushLine(lines, a, b);
      this.lineBatches.push({ from, n: lines.length / LINE_STRIDE - from, col, w, alpha });
    };
    const O: V3 = [0, 0, 0];
    ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).forEach((v, i) => {
      const col = rgb([C.x, C.y, C.z][i]);
      batch([[O, v]], col, 1.8, 1);
      const neg: [V3, V3][] = [];
      for (let k = 0; k < 22; k++) {
        const s = -k / 22, e = -(k + 0.5) / 22;
        neg.push([[v[0] * s, v[1] * s, v[2] * s], [v[0] * e, v[1] * e, v[2] * e]]);
      }
      batch(neg, col, 1, 0.45);
    });
    const ring = (pts: V3[], dz: number): [V3, V3][] => pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length];
      return [[p[0], p[1], p[2] + dz], [q[0], q[1], q[2] + dz]];
    });
    batch(ring(PHONE.front, 0.002), rgb(C.dim), 1.3, 1);
    batch(ring(PHONE.back, -0.002), rgb(C.dim), 1.3, 1);
    batch(ring(PHONE.screen, 0.004), rgb(C.faded), 0.9, 1);
    batch(ring(PHONE.camera, -0.004), rgb(C.dim), 1, 1);
    this.upload(this.lines, lines, LINE_STRIDE);

    const tris: number[] = [];
    const t3 = (a: V3, b: V3, c: V3, col: RGB) => { for (const p of [a, b, c]) tris.push(p[0], p[1], p[2], col[0], col[1], col[2]); };
    const face = (pts: V3[], dz: number, col: RGB) => {
      const q = pts.map((p): V3 => [p[0], p[1], p[2] + dz]);
      for (let i = 1; i < q.length - 1; i++) t3(q[0], q[i], q[i + 1], col);
    };
    const body = rgb(C.btnBg), scr = rgb(C.segBg), dim = rgb(C.dim);
    face(PHONE.front, 0, body); face(PHONE.back, 0, body);
    face(PHONE.screen, 0.002, scr); face(PHONE.notch, 0.004, dim); face(PHONE.camera, -0.002, scr);
    const side = body.map((v) => v * 0.8) as RGB;
    PHONE.front.forEach((p, i) => {
      const q = PHONE.front[(i + 1) % PHONE.front.length];
      const p2: V3 = [p[0], p[1], -PD], q2: V3 = [q[0], q[1], -PD];
      t3(p, p2, q2, side); t3(p, q2, q, side);
    });
    this.upload(this.tris, tris, 6);

    // črke X, Y, Z iz potez (točke zaslona, 9 × 11)
    const g: number[] = [];
    const X = 4, Y = 5.5, T = 0.95;
    const glyphs: [V3, string, [number, number, number, number][]][] = [
      [[1.13, 0, 0], C.x, [[-X, -Y, X, Y], [-X, Y, X, -Y]]],
      [[0, 1.13, 0], C.y, [[-X, Y, 0, 0], [X, Y, 0, 0], [0, 0, 0, -Y]]],
      [[0, 0, 1.13], C.z, [[-X, Y, X, Y], [X, Y, -X, -Y], [-X, -Y, X, -Y]]],
    ];
    for (const [p, hex, strokes] of glyphs) {
      const c = rgb(hex);
      for (const [x1, y1, x2, y2] of strokes) {
        const l = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / l * T, uy = (y2 - y1) / l * T;
        const A = [x1 - ux - uy, y1 - uy + ux], B = [x1 - ux + uy, y1 - uy - ux], D = [x2 + ux - uy, y2 + uy + ux], E = [x2 + ux + uy, y2 + uy - ux];
        for (const q of [A, B, E, A, E, D]) g.push(p[0], p[1], p[2], q[0], q[1], c[0], c[1], c[2]);
      }
    }
    this.upload(this.glyphs, g, 8);
  }

  setScene(s: Scene) {
    const { palette: C, loop } = s;
    if (this.pal !== C) { this.buildStatic(C); this.pal = C; }
    this.scene = s;
    const acc = rgb(C.accentText);

    const bg: number[] = [];
    if (s.bg) for (const [a, b] of dashedLoop(s.bg)) pushLine(bg, a, b);
    this.upload(this.bg, bg, LINE_STRIDE);

    if (s.heat) {
      const h = s.heat, d: number[] = [];
      for (let i = 0; i < h.n; i++) {
        const v = h.val[i], c = heatColor(s.heatRamp, v);
        d.push(h.pos[3 * i], h.pos[3 * i + 1], h.pos[3 * i + 2], c[0] / 255, c[1] / 255, c[2] / 255, 0.05 + 0.5 * v * v);
      }
      this.upload(this.cloud, d, 7);
      this.orderArr = new Uint16Array(h.n);
      return;
    }

    const cl: number[] = [];
    loop.forEach((p, i) => pushLine(cl, p, loop[(i + 1) % loop.length]));
    this.upload(this.curve, cl, LINE_STRIDE);

    const f: number[] = [];
    loop.forEach((p, i) => { for (const q of [[0, 0, 0], p, loop[(i + 1) % loop.length]]) f.push(q[0], q[1], q[2], ...acc); });
    this.upload(this.fill, f, 6);

    const dim = rgb(C.dim), dt: number[] = [];
    for (const p of s.dots) dt.push(p[0], p[1], p[2], dim[0], dim[1], dim[2], 1);
    this.upload(this.dots, dt, 7);

    // puščici (stožca) na skrajnih točkah v smeri največjega polja
    const cones: number[] = [];
    const along = (p: V3) => p[0] * s.axis[0] + p[1] * s.axis[1] + p[2] * s.axis[2];
    let hi = 0, lo = 0;
    loop.forEach((p, i) => { if (along(p) > along(loop[hi])) hi = i; if (along(p) < along(loop[lo])) lo = i; });
    for (const i of [lo, hi]) {
      const p = loop[i], len = p ? Math.hypot(...p) : 0;
      if (len < 0.1) continue;
      const u: V3 = [p[0] / len, p[1] / len, p[2] / len];
      const h: V3 = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const e1 = norm(cross(u, h)), e2 = cross(u, e1);
      const K = 20, r = 0.05, back = 0.075, tip = 0.05;
      const at = (a: number): V3 => [0, 1, 2].map((k) => p[k] - u[k] * back + r * (Math.cos(a) * e1[k] + Math.sin(a) * e2[k])) as V3;
      const T: V3 = [p[0] + u[0] * tip, p[1] + u[1] * tip, p[2] + u[2] * tip];
      const B: V3 = [p[0] - u[0] * back, p[1] - u[1] * back, p[2] - u[2] * back];
      for (let k = 0; k < K; k++) {
        const a0 = (2 * Math.PI * k) / K, a1 = (2 * Math.PI * (k + 1)) / K, am = (a0 + a1) / 2;
        // rahlo senčenje, da je stožec videti kot telo
        const n = norm([0, 1, 2].map((q) => Math.cos(am) * e1[q] + Math.sin(am) * e2[q] + u[q] * 0.4) as V3);
        const sh = 0.82 + 0.18 * (n[0] * 0.3 + n[1] * 0.55 + n[2] * 0.78);
        const p0 = at(a0), p1 = at(a1);
        for (const q of [p0, p1, T]) cones.push(q[0], q[1], q[2], acc[0] * sh, acc[1] * sh, acc[2] * sh);
        for (const q of [p1, p0, B]) cones.push(q[0], q[1], q[2], acc[0] * 0.65, acc[1] * 0.65, acc[2] * 0.65);
      }
    }
    this.upload(this.cones, cones, 6);
  }

  /** width, height: točke zaslona; bufW, bufH: pike */
  draw(view: View3, width: number, height: number, bufW: number, bufH: number) {
    const gl = this.gl, s = this.scene;
    if (!s || !(bufW > 0) || !(bufH > 0)) return;
    const px = bufW / width;
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    // stolpci matrike iz rotateToView
    const rot = new Float32Array([cy, sy * sp, -sy * cp, 0, cp, sp, sy, -cy * sp, cy * cp]);
    const R = (Math.min(width, height) / 2 / 1.3) * px;
    const bind = (P: Prog) => {
      gl.useProgram(P.p);
      gl.uniformMatrix3fv(P.u.uRot, false, rot);
      gl.uniform2f(P.u.uHalf, bufW / 2, bufH / 2);
      gl.uniform1f(P.u.uR, R);
      gl.uniform1f(P.u.uPx, px);
    };
    const attr = (P: Prog, m: Mesh, stride: number, list: [string, number][]) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, m.buf);
      let off = 0, used = 0;
      for (const [name, n] of list) {
        const loc = P.a[name];
        used |= 1 << loc;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride * 4, off * 4);
        off += n;
      }
      for (let i = 0; i < 3; i++) if (!(used & (1 << i))) gl.disableVertexAttribArray(i);
    };
    const LINE_ATTR: [string, number][] = [['aA', 3], ['aB', 3], ['aSide', 1]];
    const lineDraw = (m: Mesh, from: number, n: number, col: RGB, w: number, alpha: number, cap: number) => {
      if (!n) return;
      attr(this.line, m, LINE_STRIDE, LINE_ATTR);
      gl.uniform4f(this.line.u.uCol, col[0], col[1], col[2], alpha);
      gl.uniform1f(this.line.u.uW, w);
      gl.uniform1f(this.line.u.uCap, cap);
      gl.drawArrays(gl.TRIANGLES, from, n);
    };

    const C = s.palette, card = rgb(C.card), acc = rgb(C.accentText), text = rgb(C.text);
    gl.viewport(0, 0, bufW, bufH);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // barve so že pomnožene s prosojnostjo
    gl.depthMask(true);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(card[0], card[1], card[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // 1) neprosojno: telefon, osi
    bind(this.tri);
    attr(this.tri, this.tris, 6, [['aP', 3], ['aC', 3]]);
    gl.uniform1f(this.tri.u.uA, 1);
    gl.drawArrays(gl.TRIANGLES, 0, this.tris.n);
    bind(this.line);
    for (const b of this.lineBatches) lineDraw(this.lines, b.from, b.n, b.col, b.w, b.alpha, 0);
    gl.depthMask(false);

    // 2) polje: pred telefonom izrazito, za njim (globina večja) bledo
    const passes: [number, number][] = [[gl.GREATER, 0.4], [gl.LEQUAL, 1]];
    if (s.heat) {
      if (s.heat.n) {
        backToFront(s.heat, [-sy * cp, sp, cy * cp], this.orderArr);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.order);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.orderArr, gl.DYNAMIC_DRAW);
        bind(this.point);
        attr(this.point, this.cloud, 7, [['aP', 3], ['aC', 4]]);
        gl.uniform1f(this.point.u.uSize, s.heat.cell * R * 3.2);
        gl.uniform1f(this.point.u.uSoft, 1);
        for (const [func, k] of passes) {
          gl.depthFunc(func);
          gl.uniform1f(this.point.u.uA, k);
          gl.drawElements(gl.POINTS, s.heat.n, gl.UNSIGNED_SHORT, 0);
        }
      }
    } else {
      gl.depthFunc(gl.LEQUAL);
      bind(this.tri);
      attr(this.tri, this.fill, 6, [['aP', 3], ['aC', 3]]);
      gl.uniform1f(this.tri.u.uA, 0.1);
      gl.drawArrays(gl.TRIANGLES, 0, this.fill.n);
      for (const [func, k] of passes) {
        gl.depthFunc(func);
        if (this.dots.n) {
          bind(this.point);
          attr(this.point, this.dots, 7, [['aP', 3], ['aC', 4]]);
          gl.uniform1f(this.point.u.uSize, 3.4 * px);
          gl.uniform1f(this.point.u.uSoft, 0);
          gl.uniform1f(this.point.u.uA, k);
          gl.drawArrays(gl.POINTS, 0, this.dots.n);
        }
        bind(this.line);
        lineDraw(this.curve, 0, this.curve.n, acc, k < 1 ? 2.2 : 2.8, k, k < 1 ? 0 : 0.4);
        if (this.cones.n) {
          bind(this.tri);
          attr(this.tri, this.cones, 6, [['aP', 3], ['aC', 3]]);
          gl.uniform1f(this.tri.u.uA, k);
          gl.enable(gl.CULL_FACE);
          gl.cullFace(gl.BACK);
          gl.drawArrays(gl.TRIANGLES, 0, this.cones.n);
          gl.disable(gl.CULL_FACE);
        }
      }
    }
    // 3) ozadje: črtkana krivulja, vedno nad poljem
    if (this.bg.n) {
      bind(this.line);
      for (const [func, k] of passes) { gl.depthFunc(func); lineDraw(this.bg, 0, this.bg.n, text, 2, k < 1 ? 0.6 : 1, 0); }
    }
    // 4) oznake osi
    gl.depthFunc(gl.ALWAYS);
    bind(this.glyph);
    attr(this.glyph, this.glyphs, 8, [['aP', 3], ['aO', 2], ['aC', 3]]);
    gl.drawArrays(gl.TRIANGLES, 0, this.glyphs.n);

    gl.flush();
    gl.endFrameEXP();
  }
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v: V3): V3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
