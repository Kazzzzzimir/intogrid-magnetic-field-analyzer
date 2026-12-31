// Map of the cable search: strokes of the phone coloured by the strength of the field, the found cable with the band of
// its error, and the phone. Below it the view at real size, which shows the cable through the phone.

import React, { useEffect, useMemo, useState } from 'react';
import { PixelRatio, Platform, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { C } from './charts';
import type { CableSearch } from './cablesearch';
import { HEAT_DARK, HEAT_LIGHT, heatColor } from './heat3d';

/** place of the magnetometer: from the top and the left edge of the screen (m) */
export interface SensorSpot { top: number; left: number }

/** points of the screen in a metre; iPhones have only a few densities, Android gives the nominal one */
export function pointsPerMetre(shortSide: number): number {
  const inch = Platform.OS !== 'ios' ? 160 : PixelRatio.get() >= 3 ? 153.3 : shortSide >= 768 ? 132 : 163;
  return inch / 0.0254;
}

const LEVELS = 10;
const nice = (v: number) => { const e = 10 ** Math.floor(Math.log10(v)); return [1, 2, 5, 10].map((k) => k * e).find((k) => k >= v * 0.999)!; };

/** part of the surface on the map: centre and points per metre; changes only in steps, so the map does not swim */
interface Frame { cx: number; cy: number; k: number; grid: number }

function frameOf(s: CableSearch, ground: boolean, w: number, h: number): Frame {
  const p = s.finder.tracker.pose.p, step = ground ? 0.25 : 0.1;
  let x0 = p[0], x1 = p[0], y0 = p[1], y1 = p[1];
  const add = (x: number, y: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  for (const t of s.traces) for (let i = 0; i < t.p.length; i += 2) add(t.p[i], t.p[i + 1]);
  if (s.line) add(s.line.x, s.line.y);
  x0 = Math.floor(x0 / step - 0.7) * step; x1 = Math.ceil(x1 / step + 0.7) * step;
  y0 = Math.floor(y0 / step - 0.7) * step; y1 = Math.ceil(y1 / step + 0.7) * step;
  const least = ground ? 1.5 : 0.5, sx = Math.max(least, x1 - x0), sy = Math.max((least * h) / w, y1 - y0);
  const k = Math.min(w / sx, h / sy);
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, k, grid: nice(55 / k) };
}

const length = (m: number) => (m < 1 ? `${Math.round(m * 100)} cm` : `${m} m`);

/** the part that changes only after a stroke */
const Ground = React.memo(function Ground({ search, version, frame, dark, width, height }: { search: CableSearch; version: number; frame: Frame; dark: boolean; width: number; height: number }) {
  const { cx, cy, k, grid } = frame;
  const X = (x: number) => width / 2 + (x - cx) * k, Y = (y: number) => height / 2 - (y - cy) * k;
  const paths = useMemo(() => {
    const out = Array.from({ length: LEVELS }, () => '');
    // from the weakest to the strongest place; noise alone must not look like a pattern
    const low = Math.min(...search.traces.map((t) => Math.min(...t.amp))), high = Math.max(low + 0.4, ...search.traces.map((t) => Math.max(...t.amp)));
    for (const t of search.traces) for (let i = 1; i < t.amp.length; i++) {
      const u = ((t.amp[i] + t.amp[i - 1]) / 2 - low) / (high - low), l = Math.min(LEVELS - 1, Math.floor(Math.sqrt(u) * LEVELS));
      out[l] += `M${(width / 2 + (t.p[2 * i - 2] - cx) * k).toFixed(1)},${(height / 2 - (t.p[2 * i - 1] - cy) * k).toFixed(1)}L${(width / 2 + (t.p[2 * i] - cx) * k).toFixed(1)},${(height / 2 - (t.p[2 * i + 1] - cy) * k).toFixed(1)}`;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, version, cx, cy, k, width, height]);
  const lines: React.ReactNode[] = [];
  for (let x = Math.ceil((cx - width / 2 / k) / grid) * grid; X(x) < width; x += grid) lines.push(<Line key={`x${x.toFixed(3)}`} x1={X(x)} x2={X(x)} y1={0} y2={height} stroke={C.grid} strokeWidth={1} />);
  for (let y = Math.ceil((cy - height / 2 / k) / grid) * grid; Y(y) > 0; y += grid) lines.push(<Line key={`y${y.toFixed(3)}`} y1={Y(y)} y2={Y(y)} x1={0} x2={width} stroke={C.grid} strokeWidth={1} />);
  const ramp = dark ? HEAT_DARK : HEAT_LIGHT, l = search.line, far = (width + height) / k;
  const c = l ? Math.cos(l.theta) : 1, s = l ? Math.sin(l.theta) : 0;
  const route = search.route;
  return (
    <>
      {lines}
      {l && (
        <Line x1={X(l.x - c * far)} y1={Y(l.y - s * far)} x2={X(l.x + c * far)} y2={Y(l.y + s * far)} stroke={C.z} strokeOpacity={0.18} strokeWidth={Math.max(6, 2 * l.margin * k)} />
      )}
      {route.length > 1 && <Path d={route.map((q, i) => `${i ? 'L' : 'M'}${X(q.x).toFixed(1)},${Y(q.y).toFixed(1)}`).join('')} stroke={C.z} strokeOpacity={0.5} strokeWidth={3} fill="none" />}
      {paths.map((d, i) => d && <Path key={i} d={d} stroke={`rgb(${heatColor(ramp, (i + 1) / LEVELS).map(Math.round).join(',')})`} strokeWidth={6} strokeLinecap="round" fill="none" />)}
      {l && (
        <Line x1={X(l.x - c * far)} y1={Y(l.y - s * far)} x2={X(l.x + c * far)} y2={Y(l.y + s * far)} stroke={C.z} strokeWidth={3} strokeDasharray={l.sure ? undefined : '9,6'} />
      )}
      {route.map((q, i) => <Circle key={i} cx={X(q.x)} cy={Y(q.y)} r={4.5} fill={C.z} stroke={C.card} strokeWidth={1.5} />)}
      <Line x1={10} x2={10 + grid * k} y1={height - 10} y2={height - 10} stroke={C.text} strokeWidth={2} />
      <SvgText x={14 + grid * k} y={height - 6} fill={C.text} fontSize={12}>{length(grid)}</SvgText>
    </>
  );
});

/** version: from search.version; the phone is drawn where it is at the moment of drawing */
export function CableMap({ search, version, spot, screen, ground, live, dark, width, height }: {
  search: CableSearch; version: number; spot: SensorSpot; screen: { w: number; h: number };
  ground: boolean; live: boolean; dark: boolean; width: number; height: number;
}) {
  const now = frameOf(search, ground, width, height);
  const [frame, setFrame] = useState(now);
  if (now.cx !== frame.cx || now.cy !== frame.cy || now.k !== frame.k) setFrame(now);
  const { p, R } = search.finder.tracker.pose, { cx, cy, k } = frame;
  const x = width / 2 + (p[0] - cx) * k, y = height / 2 - (p[1] - cy) * k;
  const m = pointsPerMetre(Math.min(screen.w, screen.h));
  const w = (Math.min(screen.w, screen.h) / m) * k, h = (Math.max(screen.w, screen.h) / m) * k, e = 0.004 * k;
  const to = search.toLine();
  return (
    <View style={{ borderRadius: 10, overflow: 'hidden', backgroundColor: C.segBg }} accessible accessibilityRole="image">
      <Svg width={width} height={height}>
        <Ground search={search} version={version} frame={frame} dark={dark} width={width} height={height} />
        {live && search.finder.tracker.started && (
          <>
            {to && <Line x1={x} y1={y} x2={x + to[0] * k} y2={y - to[1] * k} stroke={C.text} strokeWidth={1.5} strokeDasharray="3,3" />}
            <G transform={`translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${((-Math.atan2(R[3], R[0]) * 180) / Math.PI).toFixed(1)})`}>
              <Rect x={-spot.left * k - e} y={-spot.top * k - e} width={w + 2 * e} height={h + 2 * e} rx={0.011 * k} fill={C.card} fillOpacity={0.35} stroke={C.text} strokeWidth={1.5} />
              <Circle r={4} fill={C.text} />
            </G>
          </>
        )}
      </Svg>
    </View>
  );
}

/** the cable at real size where it runs behind the phone; redrawn on its own, about 25 times a second */
export function CableLens({ search, spot, width, height }: { search: CableSearch; spot: SensorSpot; width: number; height: number }) {
  const [, redraw] = useState(0);
  useEffect(() => { const id = setInterval(() => redraw((n) => n + 1), 40); return () => clearInterval(id); }, []);
  const m = pointsPerMetre(Math.min(width, height)), x = spot.left * m, y = spot.top * m;
  const l = search.line, to = search.toLine(), R = search.finder.tracker.pose.R;
  let art: React.ReactNode = null;
  if (l && to) {
    // from the axes of the surface to those of the phone; on the screen y runs down
    const turn = (a: number, b: number): [number, number] => [R[0] * a + R[3] * b, -(R[1] * a + R[4] * b)];
    const [dx, dy] = turn(to[0], to[1]), [cx, cy] = turn(Math.cos(l.theta), Math.sin(l.theta)), far = 2 * (width + height);
    const px = x + dx * m, py = y + dy * m, n = Math.hypot(cx, cy) || 1;
    const line = { x1: px - (cx / n) * far, y1: py - (cy / n) * far, x2: px + (cx / n) * far, y2: py + (cy / n) * far };
    const d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d, off = d * m > 60;
    art = (
      <>
        <Line {...line} stroke={C.z} strokeOpacity={0.18} strokeWidth={Math.max(8, 2 * l.margin * m)} />
        <Line {...line} stroke={C.z} strokeWidth={5} strokeDasharray={l.sure ? undefined : '16,10'} />
        {off && (
          // the way to the cable
          <G stroke={C.text} strokeWidth={4} fill="none" strokeLinecap="round" strokeLinejoin="round">
            <Line x1={x + ux * 16} y1={y + uy * 16} x2={x + ux * 52} y2={y + uy * 52} />
            <Path d={`M${x + ux * 40 - uy * 11},${y + uy * 40 + ux * 11}L${x + ux * 53},${y + uy * 53}L${x + ux * 40 + uy * 11},${y + uy * 40 - ux * 11}`} />
          </G>
        )}
      </>
    );
  }
  return (
    <Svg width={width} height={height} style={{ position: 'absolute', left: 0, top: 0 }}>
      {art}
      <Circle cx={x} cy={y} r={9} fill="none" stroke={C.text} strokeWidth={2} />
      <Line x1={x - 15} x2={x + 15} y1={y} y2={y} stroke={C.text} strokeWidth={1.5} />
      <Line y1={y - 15} y2={y + 15} x1={x} x2={x} stroke={C.text} strokeWidth={1.5} />
    </Svg>
  );
}

/** how to move the phone: strokes across the cable, each a little further along it */
export function CableHowTo({ width, cable, phone, stop }: { width: number; cable: string; phone: string; stop: string }) {
  const h = 150, cx = Math.round(width / 2), a = Math.round(width * 0.2), b = Math.round(width * 0.8), ys = [122, 84, 46];
  return (
    <Svg width={width} height={h}>
      <Line x1={cx - 14} y1={h} x2={cx + 14} y2={0} stroke={C.z} strokeWidth={5} strokeOpacity={0.9} />
      <SvgText x={cx + 22} y={14} fill={C.z} fontSize={12}>{cable}</SvgText>
      {ys.map((y, i) => {
        const [from, to] = i % 2 ? [b, a] : [a, b], u = Math.sign(to - from);
        return (
          <G key={y}>
            <Path d={`M${from},${y}L${to},${y}${i < 2 ? `L${to},${ys[i + 1]}` : ''}`} stroke={C.text} strokeWidth={2} fill="none" strokeDasharray="6,4" />
            <Path d={`M${cx + u * 34 - u * 8},${y - 6}L${cx + u * 34},${y}L${cx + u * 34 - u * 8},${y + 6}`} stroke={C.text} strokeWidth={2} fill="none" />
            <Circle cx={to} cy={y} r={6} fill={C.card} stroke={C.text} strokeWidth={2} />
          </G>
        );
      })}
      <Rect x={a - 11} y={ys[0] - 8} width={22} height={34} rx={4} fill={C.segBg} stroke={C.dim} strokeWidth={1.5} />
      <Circle cx={a} cy={ys[0]} r={2.5} fill={C.text} />
      <SvgText x={a - 16} y={ys[0] + 14} fill={C.dim} fontSize={11} textAnchor="end">{phone}</SvgText>
      <SvgText x={b + 11} y={ys[0] + 4} fill={C.dim} fontSize={11}>{stop}</SvgText>
    </Svg>
  );
}
