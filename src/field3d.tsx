// Vrtljiv 3D prikaz izmeničnega polja: pot konice vektorja v eni periodi, v oseh telefona.
import React, { useMemo } from 'react';
import Svg, { Line, Path, Text as SvgText } from 'react-native-svg';
import type { SpaceField } from './analysis';
import { C, niceMax } from './charts';
import { hull, rotateToView, seesFront, type V3, type View3 } from './view3d';

// telefon (v enotah dolžine osi): polovična širina, višina, debelina
const PW = 0.31, PH = 0.63, PD = 0.035;

/** zaobljen pravokotnik v ravnini z */
function roundRect(cx: number, cy: number, hw: number, hh: number, r: number, z: number): V3[] {
  const out: V3[] = [];
  const corners: [number, number, number][] = [[cx + hw - r, cy + hh - r, 0], [cx - hw + r, cy + hh - r, 1], [cx - hw + r, cy - hh + r, 2], [cx + hw - r, cy - hh + r, 3]];
  for (const [x, y, q] of corners) for (let k = 0; k <= 5; k++) {
    const a = ((q + k / 5) * Math.PI) / 2;
    out.push([x + r * Math.cos(a), y + r * Math.sin(a), z]);
  }
  return out;
}
const FRONT = roundRect(0, 0, PW, PH, 0.09, PD);
const BACK = roundRect(0, 0, PW, PH, 0.09, -PD);
const SCREEN = roundRect(0, 0, PW - 0.025, PH - 0.025, 0.07, PD);
const NOTCH = roundRect(0, PH - 0.075, 0.08, 0.02, 0.0199, PD);
const CAMERA = roundRect(PW - 0.14, PH - 0.14, 0.1, 0.1, 0.04, -PD);
const AXES: { k: 'x' | 'y' | 'z'; v: V3 }[] = [{ k: 'x', v: [1, 0, 0] }, { k: 'y', v: [0, 1, 0] }, { k: 'z', v: [0, 0, 1] }];

/** vrednost na koncu osi (µT) */
export const spaceScale = (s: SpaceField) => niceMax(s.peak);

export function Field3DPlot({ space, view, width, height }: { space: SpaceField; view: View3; width: number; height: number }) {
  const max = spaceScale(space);
  // polje v enotah dolžine osi (neodvisno od pogleda)
  const loop = useMemo(() => space.loop.map((p): V3 => [p[0] / max, p[1] / max, p[2] / max]), [space, max]);
  const dots = useMemo(() => space.points.map((p): V3 => [p[0] / max, p[1] / max, p[2] / max]), [space, max]);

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
    </Svg>
  );
}
