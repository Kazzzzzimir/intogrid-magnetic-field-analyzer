// Vrtljiv 3D prikaz izmeničnega polja: pot konice vektorja v eni periodi, v oseh telefona.
// Riše ga grafični procesor (field3dgl); če ta ni na voljo, ostane počasnejša SVG različica.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, PixelRatio, Platform, View } from 'react-native';
import type { ExpoWebGLRenderingContext, GLViewProps } from 'expo-gl';
import Svg, { Line, Path, Text as SvgText } from 'react-native-svg';
import type { SpaceField } from './analysis';
import { C, DARK, LIGHT, niceMax } from './charts';
import { FieldRenderer, type Scene } from './field3dgl';
import { HEAT_DARK, HEAT_LIGHT, heatVoxels } from './heat3d';
import { dashedLoop, hull, PD, PHONE, rotateToView, seesFront, VIEWS, type V3, type View3 } from './view3d';

// če v aplikaciji ni GL modula, uvoz ne sme ustaviti programa
let GLView: React.ComponentType<GLViewProps> | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  GLView = require('expo-gl').GLView;
} catch { /* ostane SVG */ }
let glFailed = false;

const { front: FRONT, back: BACK, screen: SCREEN, notch: NOTCH, camera: CAMERA } = PHONE;
const AXES: { k: 'x' | 'y' | 'z'; v: V3 }[] = [{ k: 'x', v: [1, 0, 0] }, { k: 'y', v: [0, 1, 0] }, { k: 'z', v: [0, 0, 1] }];

/**
 * Vrednost na koncu osi (µT); upošteva tudi posneto ozadje, če je večje od polja. prev: dosedanja
 * vrednost; zmanjša se šele, ko je polje jasno pod mejo, da merilo ob meji ne utripa.
 */
export const spaceScale = (s: SpaceField, bg?: SpaceBg | null, prev?: number) => {
  const need = Math.max(s.peak, bg?.peak ?? 0), max = niceMax(need);
  return prev !== undefined && max < prev && need > 0.93 * max ? prev : max;
};
/** posneto ozadje: pot konice vektorja v eni periodi (µT) */
export interface SpaceBg { loop: V3[]; peak: number }

/** največ `n` enakomerno izbranih točk */
const thin = <T,>(a: T[], n: number): T[] => { const k = Math.max(1, Math.ceil(a.length / n)); return k === 1 ? a : a.filter((_, i) => i % k === 0); };
const scaled = (a: V3[], max: number) => a.map((p): V3 => [p[0] / max, p[1] / max, p[2] / max]);

interface Field3DProps {
  space: SpaceField;
  /** vrednost na koncu osi, µT */
  max: number;
  bg?: SpaceBg | null;
  heat: boolean;
  dark: boolean;
  /** trenutni pogled; ob spremembi pokliči redrawRef.current() */
  viewRef: { current: View3 };
  redrawRef: { current: () => void };
  width: number;
  height: number;
  /** GL ni na voljo: heatmapa ni */
  onNoGL: () => void;
}

/** 3D prikaz: pogled se spreminja mimo Reacta, zato vrtenje ne izriše ničesar drugega. */
export function Field3D(p: Field3DProps) {
  const [svg, setSvg] = useState(glFailed || !GLView);
  const { onNoGL } = p;
  useEffect(() => { if (svg) onNoGL(); }, [svg, onNoGL]);
  if (svg) return <Field3DSvg {...p} />;
  const fail = () => { glFailed = true; setSvg(true); };
  return <Catch onError={fail}><Field3DGL {...p} onFail={fail} /></Catch>;
}

class Catch extends React.Component<{ onError: () => void; children: React.ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.bad ? null : this.props.children; }
}

function Field3DGL({ space, max, bg, heat, dark, viewRef, redrawRef, width, height, onFail }: Field3DProps & { onFail: () => void }) {
  const gl = useRef<ExpoWebGLRenderingContext | null>(null);
  const renderer = useRef<FieldRenderer | null>(null);
  const latest = useRef<Scene | null>(null);
  const size = useRef({ width, height });
  const frame = useRef(0);
  const scene = useMemo((): Scene => ({
    palette: dark ? DARK : LIGHT,
    loop: scaled(space.loop, max),
    dots: scaled(thin(space.points, 400), max),
    axis: space.axis,
    bg: bg ? scaled(bg.loop, max) : null,
    heat: heat ? heatVoxels(thin(space.points, 1500), max) : null,
    heatRamp: dark ? HEAT_DARK : HEAT_LIGHT,
  }), [space, bg, heat, dark, max]);

  const drawNow = () => {
    frame.current = 0;
    const r = renderer.current, g = gl.current;
    if (!r || !g) return;
    const { width: w, height: h } = size.current;
    // na telefonu je drawingBufferWidth velikost ob nastanku, zato računamo iz velikosti pogleda
    const web = Platform.OS === 'web', k = PixelRatio.get();
    try {
      r.draw(viewRef.current, w, h, web ? g.drawingBufferWidth : Math.round(w * k), web ? g.drawingBufferHeight : Math.round(h * k));
    } catch { onFail(); }
  };
  // več premikov prsta v eni sličici = en izris
  const request = () => { if (!frame.current) frame.current = requestAnimationFrame(drawNow); };
  const create = (g: ExpoWebGLRenderingContext) => {
    try {
      gl.current = g;
      renderer.current = new FieldRenderer(g);
      if (latest.current) renderer.current.setScene(latest.current);
      request();
    } catch (e) {
      console.warn(String(e));
      onFail();
    }
  };

  useEffect(() => {
    latest.current = scene;
    size.current = { width, height };
    try { renderer.current?.setScene(scene); } catch { onFail(); }
    request();
    // po spremembi velikosti telefon medpomnilnike zamenja z zamikom
    const id = setTimeout(request, 120);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, width, height]);
  useEffect(() => {
    redrawRef.current = request;
    const wait = setTimeout(() => { if (!renderer.current) onFail(); }, 5000);
    // po vrnitvi v aplikacijo je slika lahko prazna, dokler je ne narišemo znova
    const app = AppState.addEventListener('change', (s) => { if (s === 'active') request(); });
    return () => {
      clearTimeout(wait);
      app.remove();
      if (frame.current) cancelAnimationFrame(frame.current);
      renderer.current = null;
      gl.current = null;
      redrawRef.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const GL = GLView!;
  return <GL style={{ width, height }} msaaSamples={4} onContextCreate={create} />;
}

function Field3DSvg({ space, max, bg, viewRef, redrawRef, width, height }: Field3DProps) {
  const [view, setView] = useState<View3>(VIEWS.iso);
  useEffect(() => {
    let id = 0;
    redrawRef.current = () => { if (!id) id = requestAnimationFrame(() => { id = 0; setView(viewRef.current); }); };
    redrawRef.current();
    return () => { if (id) cancelAnimationFrame(id); redrawRef.current = () => {}; };
  }, [redrawRef, viewRef]);
  return <View style={{ width, height }}><Field3DPlot space={space} max={max} bg={bg} view={view} width={width} height={height} /></View>;
}

export function Field3DPlot({ space, max, bg, view, width, height }: { space: SpaceField; max: number; bg?: SpaceBg | null; view: View3; width: number; height: number }) {
  // polje v enotah dolžine osi (neodvisno od pogleda)
  const loop = useMemo(() => scaled(space.loop, max), [space, max]);
  const dots = useMemo(() => scaled(thin(space.points, 250), max), [space, max]);
  const bgDash = useMemo(() => (bg ? dashedLoop(scaled(bg.loop, max)) : []), [bg, max]);

  const R = Math.min(width, height) / 2 / 1.3;
  const front = seesFront(view);
  // rahla perspektiva, da je vidno, kaj je bliže
  const P = (p: V3): [number, number] => {
    const q = rotateToView(p, view);
    const k = R / (1 - q[2] / 7);
    return [width / 2 + q[0] * k, height / 2 - q[1] * k];
  };
  const xy = (q: [number, number]) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`;
  const poly = (pts: [number, number][]) => pts.map((q, i) => (i ? 'L' : 'M') + xy(q)).join('') + 'Z';

  // del pred telefonom je izrazit, del za njim bled (ravnina telefona loči oba dela)
  const near = (z: number) => (front ? z : -z) > -PD;
  const L = loop.map(P);
  let dNear = '', dFar = '';
  let prev: boolean | null = null;
  for (let i = 0; i < loop.length; i++) {
    const j = (i + 1) % loop.length;
    const n = near((loop[i][2] + loop[j][2]) / 2);
    const seg = (n === prev ? '' : `M${xy(L[i])}`) + `L${xy(L[j])}`;
    if (n) dNear += seg; else dFar += seg;
    prev = n;
  }
  let pNear = '', pFar = '';
  for (const p of dots) { const s = `M${xy(P(p))}h0.01`; if (near(p[2])) pNear += s; else pFar += s; }

  // puščici na skrajnih točkah v smeri največjega polja
  let hi = 0, lo = 0;
  const along = (p: V3) => p[0] * space.axis[0] + p[1] * space.axis[1] + p[2] * space.axis[2];
  loop.forEach((p, i) => { if (along(p) > along(loop[hi])) hi = i; if (along(p) < along(loop[lo])) lo = i; });
  const O = P([0, 0, 0]);
  const arrow = (i: number) => {
    const [x, y] = L[i];
    const len = Math.hypot(x - O[0], y - O[1]);
    if (len < 16) return null; // kaže proti gledalcu
    const ux = (x - O[0]) / len, uy = (y - O[1]) / len;
    const tip: [number, number] = [x + ux * 5, y + uy * 5];
    const b: [number, number] = [x - ux * 7, y - uy * 7];
    return <Path key={`a${i}`} d={poly([tip, [b[0] - uy * 6, b[1] + ux * 6], [b[0] + uy * 6, b[1] - ux * 6]])} fill={C.accentText} fillOpacity={near(loop[i][2]) ? 1 : 0.5} />;
  };

  const body = hull([...FRONT, ...BACK].map(P));
  return (
    <Svg width={width} height={height}>
      {AXES.map(({ k, v }) => {
        const a = P([-v[0], -v[1], -v[2]]), b = P(v);
        const t = P([v[0] * 1.13, v[1] * 1.13, v[2] * 1.13]);
        const short = Math.hypot(b[0] - O[0], b[1] - O[1]) < 0.2 * R; // os kaže proti gledalcu
        return (
          <React.Fragment key={k}>
            <Line x1={a[0]} y1={a[1]} x2={O[0]} y2={O[1]} stroke={C[k]} strokeOpacity={0.35} strokeWidth={1} strokeDasharray="3 3" />
            <Line x1={O[0]} y1={O[1]} x2={b[0]} y2={b[1]} stroke={C[k]} strokeWidth={1.6} />
            {!short && <SvgText x={t[0]} y={t[1] + 4.5} fill={C[k]} fontSize={13} fontWeight="700" textAnchor="middle">{k.toUpperCase()}</SvgText>}
          </React.Fragment>
        );
      })}
      <Path d={poly(body)} fill={C.btnBg} fillOpacity={0.9} stroke={C.dim} strokeWidth={1.2} strokeLinejoin="round" />
      {front
        ? <><Path d={poly(SCREEN.map(P))} fill={C.segBg} stroke={C.faded} strokeWidth={0.8} /><Path d={poly(NOTCH.map(P))} fill={C.dim} /></>
        : <><Path d={poly(BACK.map(P))} fill={C.btnBg} stroke={C.faded} strokeWidth={0.8} /><Path d={poly(CAMERA.map(P))} fill={C.segBg} stroke={C.dim} strokeWidth={1} /></>}
      {/* os z gre skozi ploskev telefona: bližnja polovica je pred njo */}
      {(() => {
        const b = P([0, 0, front ? 1 : -1]);
        return <Line x1={O[0]} y1={O[1]} x2={b[0]} y2={b[1]} stroke={C.z} strokeWidth={front ? 1.6 : 1} strokeOpacity={front ? 1 : 0.35} strokeDasharray={front ? undefined : '3 3'} />;
      })()}
      <Path d={pFar} stroke={C.faded} strokeOpacity={0.45} strokeWidth={2.4} strokeLinecap="round" />
      <Path d={poly(L)} fill={C.accentText} fillOpacity={0.12} />
      <Path d={dFar} stroke={C.accentText} strokeOpacity={0.45} strokeWidth={2} strokeLinejoin="round" fill="none" />
      <Path d={pNear} stroke={C.dim} strokeWidth={2.6} strokeLinecap="round" />
      <Path d={dNear} stroke={C.accentText} strokeWidth={2.8} strokeLinejoin="round" fill="none" />
      {arrow(lo)}
      {arrow(hi)}
      {bgDash.length > 0 && <Path d={bgDash.map(([a, b]) => `M${xy(P(a))}L${xy(P(b))}`).join('')} stroke={C.text} strokeWidth={2} fill="none" />}
    </Svg>
  );
}
