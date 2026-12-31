import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Appearance, Image, Linking, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DeviceMotion, MagnetometerUncalibrated } from 'expo-sensors';
import { useKeepAwake } from 'expo-keep-awake';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { analyzeWithMotion, type MotionSample } from './src/motion';
import { analyze, AUTO_FREQS, backgroundLevel, dominantDirection, icnirpRef, SMOOTH_MID, SMOOTH_OFF, SMOOTH_ON, VFD_RANGE, type AnalysisOutput, type FreqRange, type AxisChoice, type Msg, type Sample, type SpaceField } from './src/analysis';
import { buildCsv, buildCsvMulti } from './src/csv';
import { computeSpectrum, resampleSpectrum } from './src/spectrum';
import { archiveAdd, archiveDelete, archiveMotion, archiveSamples, buildBackup, importBackup, loadIndex, renameForShare, writeShareFile, type ArchiveEntry } from './src/archive';
import * as Print from 'expo-print';
import { buildReportHtml, type ReportItem } from './src/report';
import { demoSamples } from './src/demo';
import { Field3D, spaceScale, type SpaceBg } from './src/field3d';
import { heatColor, HEAT_DARK, HEAT_LIGHT } from './src/heat3d';
import { backgroundCov, backgroundField, backgroundIn, covRms, type Cov } from './src/background';
import { quickSpace, QuickTracker } from './src/quickfield';
import { railCurrents, RailRecorder, railResolution, type RailPass, type RailPoint, type RailZero, type Vec } from './src/railway';
import { acResolution, acView, RAIL_FREQS, type RailSystem } from './src/railwayac';
import { CableSearch } from './src/cablesearch';
import { CableHowTo, CableLens, CableMap, pointsPerMetre, type SensorSpot } from './src/cablemap';
import { conductors, LINE_PRESETS, lineField, lineFrequencyField, type LineGeometry, type LineLayout, type LinePreset } from './src/threephase';
import { dragView, VIEWS, type View3, type ViewName } from './src/view3d';
import { type YScale, applyPalette, C, DARK, HarmonicBars, LIGHT, SpectrumPlot, TrendPlot, waveformRange, type TrendPoint, LIVE_AXES, LivePlot, liveColor, LineSketch, RailPlacement, RailPlacementIcon, RailPlot, type RailPlotPoint, WaveformPlot, type LiveAxis } from './src/charts';
import { I18nContext, makeI18n, useI18n, type Lang } from './src/i18n';

type FreqMode = 'auto' | 50 | 60 | 'vfd' | 'p';
type Nom = number | number[] | FreqRange;
type PhaseLabel = 'L1' | 'L2' | 'L3' | 'N' | '1' | '2' | '3' | '4';

interface Measurement {
  id: number;
  label: string;
  samples: Sample[];
  axis: AxisChoice;
  nominal: Nom;
  result: AnalysisOutput;
  demo: boolean;
  /** ime ali mesto meritve, ki ga vpiše uporabnik (neobvezno) */
  name?: string;
  /** čas meritve (ms) */
  ts?: number;
  /** id v arhivu, če je meritev odprta iz arhiva */
  fromArchive?: number;
  /** gibanje telefona med meritvijo (giroskop, pospeškometer) */
  motion?: MotionSample[];
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const fmtDay = (ts: number) => { const d = new Date(ts); return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}`; };
const fmtDateTime = (ts: number) => { const d = new Date(ts); return `${fmtDay(ts)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

/** ime meritve za prikaz: vodnik · ime · DEMO */
const measLabel = (m: Measurement) => [m.label, m.name, m.fromArchive && m.ts ? fmtDay(m.ts) : '', m.demo ? 'DEMO' : ''].filter(Boolean).join(' · ');
/** ista meritev = isti vodnik in isto ime (taka se prepiše) */
const sameSlot = (a: Measurement, label: string, name: string) => !a.fromArchive && a.label === label && (a.name ?? '') === name;

/** okno prikaza na kartici Senzor (s); daljše pokaže upočasnjeno obliko (stroboskopski učinek) */
const SENSOR_WINDOWS = [3, 10, 30];
const SENSOR_WIN_KEY = 'sensorWin';
/** povečava navpične skale grafa senzorja; pod 1 je skala širša od samodejne */
const ZOOMS = [0.01, 0.1, 0.5, 1, 2, 5, 10, 20, 50, 100];
const ZOOM_1 = ZOOMS.indexOf(1);
const DURATIONS = [5, 10, 15, 30, 60];
const LANG_KEY = 'lang';
const SAVED_KEY = 'savedMeasurements.v1';
const ADV_KEY = 'advanced';
const SCALE_KEY = 'yScale.v1';
const STREAM_KEY = 'streamDots.v2';
const ROTCOMP_KEY = 'rotComp';
const RAIL_KEY = 'railGeometry.v1';
const RAIL_SYSTEM_KEY = 'railSystem.v1';
const LINE_KEY = 'lineGeometry.v1';
const CABLE_KEY = 'cable.v1';
const TAB_KEY = 'tab.v1';
/** side margin of the page; the whole top part has the same sizes as in Vibration analyzer (style.css) */
const PAGE_PAD = 12;
/** tabs of the main screen: measurement, field and current, 3D field with spectrum, railway current, three-phase line,
 * cable locator */
const TABS = ['measure', 'field', 'space', 'rail', 'lines', 'cable'] as const;
/** three in a row, so that they can be hit with a wet or gloved finger */
const TAB_ROWS = [TABS.slice(0, 3), TABS.slice(3)];
type Tab = (typeof TABS)[number];
const TAB_LABEL = { measure: 'tabMeasure', field: 'tabField', space: 'tabSpace', rail: 'tabRail', lines: 'tabLines', cable: 'tabCable' } as const;
/** senzor gibanja: interval (ms); ~30 Hz zadošča za gibe roke in malo obremeni telefon */
const MOTION_MS = 33;
/** the path of the phone in the cable locator needs all the samples */
const MOTION_FAST_MS = 10;
/** gibanje v časovnem oknu vzorcev (z malo roba) */
const motionFor = (motion: MotionSample[], samples: Sample[]): MotionSample[] | undefined => {
  if (!samples.length || !motion.length) return undefined;
  const a = samples[0].t - 0.5, b = samples[samples.length - 1].t + 0.5;
  const out = motion.filter((m) => m.t >= a && m.t <= b);
  return out.length >= 10 ? out : undefined;
};
/** koliko sekund novih vzorcev kaže tekoči izris */
const STREAM_SECONDS = 2;
/** ozadje se snema enako dolgo kot meritev, a največ toliko sekund */
const BG_MAX_SECONDS = 10;
type ScaleSet = { trend: YScale; harm: YScale; spec: YScale };
const SCALE_DEF: ScaleSet = { trend: 'lin', harm: 'lin', spec: 'log' };

/** majhno stikalo Lin / Log za navpično os grafa */
function LinLog({ value, onChange, label }: { value: YScale; onChange: (v: YScale) => void; label: string }) {
  return (
    <View style={st.linLogRow}>
      <Text style={st.dim}>{label}</Text>
      <View style={[st.seg, { padding: 2 }]}>
        {(['lin', 'log'] as YScale[]).map((o) => (
          <Pressable key={o} onPress={() => onChange(o)} style={[st.linLogItem, o === value && st.segOn]}>
            <Text style={[st.segText, { fontSize: 13 }, o === value && st.segTextOn]}>{o === 'lin' ? 'Lin' : 'Log'}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
const THEME_KEY = 'theme';
const APP_VERSION = '1.0.0';
// oznaka objave (EAS Update): po vsaki objavi se poveča, da se na telefonu vidi, ali je naložena zadnja
const BUILD = 'b81';
const ICNIRP_URL = 'https://www.icnirp.org/cms/upload/publications/ICNIRPLFgdl.pdf';
const ALIAS_URL = 'https://en.wikipedia.org/wiki/Aliasing';
const EU_URL = 'https://eur-lex.europa.eu/eli/dir/2013/35/oj';
type Theme = 'dark' | 'light';
const LOGO = {
  dark: require('./assets/intogrid-logo-white.png'),
  light: require('./assets/intogrid-logo-dark.png'),
};
const LIVE_ID = -1;

function Seg<T extends string | number>({ options, value, onChange, labels }: {
  options: T[]; value: T; onChange: (v: T) => void; labels?: (v: T) => string;
}) {
  return (
    <View style={st.seg}>
      {options.map((o) => (
        <Pressable key={String(o)} onPress={() => onChange(o)} style={[st.segItem, o === value && st.segOn]}>
          <Text style={[st.segText, o === value && st.segTextOn]}>{labels ? labels(o) : String(o)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** row of tabs under the title; dot marks a tab that keeps recording in the background */
function TabBar({ tab, onChange, dot }: { tab: Tab; onChange: (t: Tab) => void; dot: Tab | null }) {
  const { t } = useI18n();
  return (
    <View style={[st.seg, { borderRadius: 10, marginBottom: 14, flexDirection: 'column', gap: 2 }]} accessibilityRole="tablist">
      {TAB_ROWS.map((row) => (
        <View key={row[0]} style={{ flexDirection: 'row', gap: 2 }}>
          {row.map((k) => (
            <Pressable key={k} onPress={() => onChange(k)} accessibilityRole="tab" aria-selected={k === tab} style={[st.tabItem, k === tab && st.segOn]}>
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[st.segText, st.tabText, k === tab && st.segTextOn]}>{t(TAB_LABEL[k])}</Text>
              {k === dot && <View style={st.tabDot} />}
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

function Card({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={st.card}>
      <View style={st.cardHead}>
        <Text style={st.cardTitle}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}

function Metric({ label, value, unit, big }: { label: string; value: string; unit?: string; big?: boolean }) {
  return (
    <View style={[st.metric, big && st.metricBig]}>
      <Text style={st.metricLabel}>{label}</Text>
      <Text style={[st.metricValue, big && st.metricValueBig]}>
        {value}
        {unit ? <Text style={st.metricUnit}> {unit}</Text> : null}
      </Text>
    </View>
  );
}

function Btn({ title, onPress, kind = 'primary', disabled }: { title: string; onPress: () => void; kind?: 'primary' | 'ghost' | 'danger'; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [st.btn, kind === 'ghost' && st.btnGhost, kind === 'danger' && st.btnDanger, (pressed || disabled) && { opacity: 0.55 }]}
    >
      <Text style={[st.btnText, kind !== 'primary' && { color: kind === 'danger' ? C.danger : C.text }]}>{title}</Text>
    </Pressable>
  );
}

/** zaklep drsenja strani, dokler prst vrti 3D prikaz (sicer iOS dotik prevzame za drsenje) */
const ScrollLock = createContext<(locked: boolean) => void>(() => {});

/** Glavni drsni pogled. Zaklep je stanje tukaj, zato se ob njem vsebina ne izriše znova. */
function MainScroll({ children }: { children: React.ReactNode }) {
  const [locked, setLocked] = useState(false);
  return (
    <ScrollLock.Provider value={setLocked}>
      <ScrollView contentContainerStyle={st.scroll} scrollEnabled={!locked}>{children}</ScrollView>
    </ScrollLock.Provider>
  );
}

// med vrtenjem 3D prikaza sprotni izračun in graf senzorja počakata (vzorci se zbirajo naprej)
let rotating3d = false;
// zadnji pogled ostane tudi, če kartica vmes izgine (npr. ob neuspelem izračunu)
let lastView: View3 = VIEWS.iso;
let lastHeat = false;
const viewName = (v: View3) => (Object.keys(VIEWS) as ViewName[]).find((k) => VIEWS[k].yaw === v.yaw && VIEWS[k].pitch === v.pitch) ?? null;

/** colours of the heat scale from low to high */
function HeatLegend({ low, high, theme }: { low: string; high: string; theme: Theme }) {
  const ramp = theme === 'dark' ? HEAT_DARK : HEAT_LIGHT;
  return (
    <View style={[st.row, { gap: 8 }]}>
      <Text style={st.dim}>{low}</Text>
      <View style={{ flex: 1, height: 8, borderRadius: 4, overflow: 'hidden', flexDirection: 'row' }}>
        {Array.from({ length: 32 }, (_, i) => <View key={i} style={{ flex: 1, backgroundColor: `rgb(${heatColor(ramp, i / 31).map(Math.round).join(',')})` }} />)}
      </View>
      <Text style={st.dim}>{high}</Text>
    </View>
  );
}

/**
 * Vrtljiv 3D prikaz polja: poteg prsta ali gumbi za stalne poglede. memo: v živo se zaslon osvežuje
 * večkrat na sekundo, ta kartica pa le ob novem izračunu. Med vrtenjem se ne izriše znova nič od
 * Reacta: prst spreminja le pogled, ki ga nariše grafični procesor.
 */
const SpaceCard = React.memo(function SpaceCard({ space, bg, width, theme }: { space: SpaceField; bg: SpaceBg | null; width: number; theme: Theme }) {
  const { t, fmt } = useI18n();
  const lockScroll = useContext(ScrollLock);
  const view = useRef<View3>(lastView);
  const redraw = useRef<() => void>(() => {});
  const [preset, setPreset] = useState<ViewName | null>(() => viewName(lastView));
  const [heatOn, setHeatOn] = useState(lastHeat);
  const [noGL, setNoGL] = useState(false);
  const onNoGL = useCallback(() => setNoGL(true), []);
  const heat = heatOn && !noGL;
  const last = useRef<{ id: string; x: number; y: number } | null>(null);
  useEffect(() => () => { rotating3d = false; lockScroll(false); }, [lockScroll]);
  const show = (v: View3) => { lastView = v; view.current = v; setPreset(viewName(v)); redraw.current(); };
  const end = () => { last.current = null; rotating3d = false; lockScroll(false); };
  const names: Record<ViewName, string> = { iso: t('viewIso'), front: t('viewFront'), side: t('viewSide'), top: t('viewTop') };
  const [max, setMax] = useState(() => spaceScale(space, bg));
  const nextMax = spaceScale(space, bg, max);
  if (nextMax !== max) setMax(nextMax);
  return (
    <Card title={t('spaceCard')} right={<Text style={st.dim}>{t('spaceScale', { v: fmt(max, max < 10 && max % 1 ? 1 : 0) })}</Text>}>
      <View
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => {
          rotating3d = true;
          lockScroll(true);
          last.current = { id: String(e.nativeEvent.identifier), x: e.nativeEvent.pageX, y: e.nativeEvent.pageY };
        }}
        onResponderMove={(e) => {
          const { identifier, pageX: x, pageY: y } = e.nativeEvent;
          const id = String(identifier);
          // drug prst: nadaljuj od njegove lege, brez skoka
          if (last.current?.id === id) show(dragView(view.current, x - last.current.x, y - last.current.y));
          last.current = { id, x, y };
        }}
        onResponderRelease={end}
        onResponderTerminate={end}
      >
        <View style={{ pointerEvents: 'none' }}>
          <Field3D space={space} max={max} bg={bg} heat={heat} dark={theme === 'dark'} viewRef={view} redrawRef={redraw} width={width} height={Math.min(320, Math.round(width * 0.86))} onNoGL={onNoGL} />
        </View>
      </View>
      {heat && <View style={{ marginBottom: 8 }}><HeatLegend low={t('heatLow')} high={t('heatHigh')} theme={theme} /></View>}
      {!noGL && (
        <View style={{ marginBottom: 6 }}>
          <Seg options={['curve', 'heat'] as ('curve' | 'heat')[]} value={heat ? 'heat' : 'curve'} onChange={(k) => { lastHeat = k === 'heat'; setHeatOn(lastHeat); }} labels={(k) => t(k === 'heat' ? 'spaceHeat' : 'spaceCurve')} />
        </View>
      )}
      <Seg options={Object.keys(VIEWS) as ViewName[]} value={preset ?? ('' as ViewName)} onChange={(k) => show(VIEWS[k])} labels={(k) => names[k]} />
      <View style={[st.metrics, { marginTop: 8 }]}>
        <Metric label={t('spacePeak')} value={fmt(space.peak, 1)} unit="µT" />
        <Metric label={t('spaceRatio')} value={fmt(space.ratio * 100, 0)} unit="%" />
      </View>
      {bg && <Text style={[st.dim, { marginTop: 4, color: C.text }]}>{t('bgCurve', { v: fmt(bg.peak, bg.peak < 10 ? 2 : 1) })}</Text>}
      <Text style={[st.dim, { marginTop: 4 }]}>{t(heat ? 'heatHint' : 'spaceHint')}</Text>
    </Card>
  );
});

/** kako pogosto hitra ocena preveri polje, ms */
const QUICK_EVERY = 120;

/**
 * 3D prikaz za izbrano meritev. Med sprotnim merjenjem (active) polje spremlja še hitra ocena iz zadnjih
 * ~0,4 s: krivulja se pojavi skoraj takoj in sledi premiku telefona, celotni izračun jo nadomesti, ko
 * njegovo okno ne vsebuje več stare lege. Stanje je tukaj, da se ob oceni izriše znova samo ta kartica.
 */
const LiveSpace = React.memo(function LiveSpace({ active, source, nominal, known, full, fullFrom, bg, width, theme }: {
  active: boolean; source: { current: Sample[] }; nominal: number | number[] | null; known: number | null;
  full: SpaceField | null; fullFrom: number; bg: SpaceBg | null; width: number; theme: Theme;
}) {
  const { t } = useI18n();
  const [tracker] = useState(() => new QuickTracker());
  const [quick, setQuick] = useState<SpaceField | null>(null);
  const on = active && nominal !== null;
  useEffect(() => {
    if (!on || nominal === null) return;
    let id: ReturnType<typeof setTimeout>;
    const run = () => {
      const t0 = Date.now();
      if (!rotating3d) {
        const q = tracker.step(source.current, nominal, known, full, fullFrom);
        setQuick(q && quickSpace(q));
      }
      // na počasnem telefonu redkeje, da ostane čas za dotike
      id = setTimeout(run, Math.max(QUICK_EVERY, (Date.now() - t0) * 4));
    };
    id = setTimeout(run, QUICK_EVERY);
    return () => clearTimeout(id);
  }, [on, tracker, source, nominal, known, full, fullFrom]);
  const space = (on && quick) || full;
  if (space) return <SpaceCard space={space} bg={bg} width={width} theme={theme} />;
  return <Card title={t('spaceCard')}><Text style={st.dim}>{t(active ? 'spaceNone' : 'tabNone')}</Text></Card>;
});

/** history shown on the railway graph (minutes) */
const RAIL_WINDOWS = [2, 5, 15];
/** a train beside the phone for longer than this (s) may also be a phone with the wrong edge towards the track */
const RAIL_LONG = 60;
interface RailView {
  points: RailPoint[]; passes: RailPass[]; invalid: [number, number][]; zero: RailZero | null; now: Vec | null;
  passing: boolean; passingFor: number; moved: boolean; waiting: boolean; turned: boolean; position: { tilt: number; yaw: number | null } | null;
  system: RailSystem | null; /** clock time minus sensor time (s) */ wallShift: number;
}

/** recorder of the railway current; it stays here after Stop, so the graph can still be read */
interface Rail { rec: RailRecorder; on: boolean }
const railView = (rec: RailRecorder): RailView => ({
  points: rec.points.slice(), passes: rec.passes.map((p) => ({ ...p })), invalid: rec.invalid.map(([a, b]) => [a, b]),
  zero: rec.zero, now: rec.now(), passing: rec.passing, passingFor: rec.passingFor, moved: rec.moved, waiting: rec.waiting, turned: rec.turned, position: rec.position(),
  system: rec.finder.system(), wallShift: rec.wallShift,
});
/** choice of the current in the contact wire: found automatically, or set by hand */
const RAIL_MODES = ['auto', 'dc', '16.7', '50', '60'] as const;
type RailMode = (typeof RAIL_MODES)[number];
let lastRailWin = 5;

/** big − / + buttons around a value */
function Stepper({ label, value, onMinus, onPlus }: { label: string; value: string; onMinus?: () => void; onPlus?: () => void }) {
  const btn = (sign: string, f?: () => void) => (
    <Pressable onPress={f} disabled={!f} hitSlop={6} style={[st.zoomBtn, { width: 52, height: 42 }, !f && { opacity: 0.4 }]}><Text style={st.zoomBtnText}>{sign}</Text></Pressable>
  );
  return (
    <View style={[st.row, { gap: 8, marginTop: 10 }]}>
      <Text style={[st.text, { flex: 1 }]}>{label}</Text>
      {btn('−', onMinus)}
      <Text style={[st.zoomText, { minWidth: 56, fontWeight: '600' }]}>{value}</Text>
      {btn('+', onPlus)}
    </View>
  );
}

/**
 * Current beside a railway line, direct or alternating. The recorder gets every sample from the sensor listener in the
 * main screen; the card reads it twice a second and keeps that state here, so only the card redraws.
 */
const RailCard = React.memo(function RailCard({ rail, onStart, onStop, width }: {
  rail: Rail | null; onStart: () => void; onStop: () => void; width: number; theme: Theme;
}) {
  const { t, fmt, lang } = useI18n();
  const rec = rail?.on ? rail.rec : null;
  const [view, setView] = useState<RailView | null>(() => rail && railView(rail.rec));
  const [win, setWin] = useState(lastRailWin);
  const [geom, setGeom] = useState({ distance: 10, height: 0 });
  useEffect(() => {
    AsyncStorage.getItem(RAIL_KEY).then((v) => {
      const g = v ? JSON.parse(v) : null;
      if (g && g.distance >= 3 && g.distance <= 60 && Math.abs(g.height) <= 5) setGeom({ distance: g.distance, height: g.height });
    }).catch(() => {});
  }, []);
  const change = (g: { distance: number; height: number }) => { setGeom(g); AsyncStorage.setItem(RAIL_KEY, JSON.stringify(g)).catch(() => {}); };
  const [mode, setMode] = useState<RailMode>('auto');
  useEffect(() => { AsyncStorage.getItem(RAIL_SYSTEM_KEY).then((v) => { const m = RAIL_MODES.find((q) => q === v); if (m) setMode(m); }).catch(() => {}); }, []);
  const changeMode = (m: RailMode) => { setMode(m); AsyncStorage.setItem(RAIL_SYSTEM_KEY, m).catch(() => {}); };
  useEffect(() => {
    if (!rec) return;
    const id = setInterval(() => setView(railView(rec)), 500);
    return () => clearInterval(id);
  }, [rec]);
  // drawing of how to place the phone: shown before the first start, later on request
  const [help, setHelp] = useState(false);
  const start = () => { setView(null); setHelp(false); onStart(); };
  const zero = view?.zero ?? null;
  // everything is recorded all the time, so the choice also applies to what was already measured
  const system: RailSystem | null = mode === 'auto' ? view?.system ?? null : mode === 'dc' ? 'dc' : (RAIL_FREQS.indexOf(Number(mode) as (typeof RAIL_FREQS)[number]) as 0 | 1 | 2);
  const fi = system === 'dc' ? null : system;
  const ac = useMemo(() => (view && fi !== null ? acView(view.points, fi, geom) : null), [view, fi, geom]);
  const plot = useMemo(() => {
    if (ac) return ac.points;
    const out: RailPlotPoint[] = [];
    let prev: RailPoint | null = null;
    for (const p of view?.points ?? []) {
      if (!p.zero) { prev = null; continue; }
      out.push({ t: p.t, gap: p.gap || prev?.zero !== p.zero, faint: view!.invalid.some(([a, b]) => p.t >= a && p.t <= b), ...railCurrents(p, p.zero, geom) });
      prev = p;
    }
    return out;
  }, [view, geom, ac]);
  const res = fi !== null ? acResolution(geom) : railResolution(geom);
  const step = fi !== null ? (res <= 5 ? 1 : res <= 20 ? 5 : 10) : res <= 50 ? 10 : res <= 200 ? 50 : 100;
  const amps = (v: number, arrow = true) => {
    if (fi !== null) return v < res ? `< ${res}` : String(Math.round(v / step) * step);
    const a = Math.round(Math.abs(v) / step) * step;
    return a === 0 || !arrow ? String(a) : v > 0 ? `← ${a}` : `${a} →`;
  };
  const lastAc = ac?.points[ac.points.length - 1];
  const now = ac ? (lastAc && !lastAc.faint && !ac.turned ? lastAc : null) : zero && view?.now && !view.moved && !view.turned ? railCurrents(view.now, zero, geom) : null;
  const passing = ac ? ac.passingFor !== null : !!view?.passing;
  const note = !rec ? null : ac ? (!lastAc || lastAc.faint ? t('railWaitAc') : ac.turned ? t('railTurnedAc') : passing ? t(ac.passingFor! > RAIL_LONG ? 'railLong' : 'railPassing') : null)
    : !view || view.waiting ? t('railWait') : view.moved ? t('railMoved') : view.turned ? t('railTurned')
    : view.passing ? t(view.passingFor > RAIL_LONG ? 'railLong' : 'railPassing') : null;
  // what was corrected because of the way the phone lies
  const tilt = Math.round(view?.position?.tilt ?? 0), yaw = Math.round((ac ? ac.yaw : view?.position?.yaw) ?? 0);
  const fit = [tilt >= 3 && t('railTilt', { a: tilt }), yaw >= 3 && t('railYaw', { a: yaw })].filter(Boolean).join(', ');
  const bands = ac ? ac.bands : [...(view?.passes ?? []).map((p): [number, number] => [p.t0, p.t1]), ...(view?.invalid ?? [])];
  // passages with the current in the contact wire before and after, and the current of the train
  const passages = ac ? ac.passes.map((p) => ({ ...p, wall: 1000 * (p.t0 + (view?.wallShift ?? 0)) })) : (view?.passes ?? []).map((p) => {
    const a = railCurrents(p.before, p.zero, geom).wire, b = railCurrents(p.after, p.zero, geom).wire;
    return { t0: p.t0, wall: p.wall, before: a, after: b, train: b - a };
  });
  const metric = (label: string, color: string, v: number | undefined) => (
    <View style={st.metric}>
      <Text style={st.metricLabel}><Text style={{ color }}>● </Text>{label}</Text>
      <Text style={[st.metricValue, { fontSize: 24 }, passing && { opacity: 0.4 }]}>{v === undefined ? '–' : amps(v)}<Text style={st.metricUnit}> A</Text></Text>
    </View>
  );
  const { distance: d, height: h } = geom;
  return (
    <Card
      title={t('railCard')}
      right={(view || rec) && (
        <Pressable onPress={() => setHelp((v) => !v)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('railPlace')} aria-expanded={help} style={[st.themeBtn, { width: 44, height: 34 }, help && st.segOn]}>
          <RailPlacementIcon color={C.text} />
        </Pressable>
      )}
    >
      {(help || (!view && !rec)) && (
        <View style={{ marginBottom: view || rec ? 14 : 0 }}>
          <Text style={[st.text, { marginBottom: 10 }]}>{t('railIntro')}</Text>
          <RailPlacement width={width} phone={t('railPhone')} track={t('railTrack')} distance={t('railDistShort')} />
        </View>
      )}
      <Text style={[st.label, { marginTop: 0 }]}>{t('railSystem')}</Text>
      <Seg options={[...RAIL_MODES]} value={mode} onChange={changeMode} labels={(m) => (m === 'auto' ? t('railAuto') : m === 'dc' ? t('railDc') : `${fmt(Number(m), m === '16.7' ? 1 : 0)} Hz`)} />
      {mode === 'auto' && view && (
        <Text style={[st.dim, { marginTop: 6 }]}>{system === null ? t('railSearch') : t('railFound', { a: system === 'dc' ? t('railFoundDc') : `${fmt(RAIL_FREQS[system], system === 0 ? 1 : 0)} Hz` })}</Text>
      )}
      {(view || rec) && (
        <>
          <View style={[st.metrics, { marginTop: 12, marginBottom: 6 }]}>
            {metric(t('railWire'), C.accentText, now?.wire)}
            {metric(t('railRails'), C.z, now?.rail)}
          </View>
          {note && <Text style={[st.warn, { marginTop: 0, marginBottom: 8 }]}>{note}</Text>}
          <RailPlot data={plot} end={view?.points[view.points.length - 1]?.t ?? 0} bands={bands} seconds={win * 60} minHalf={2 * res} rms={fi !== null} width={width} height={190} decimalComma={lang === 'sl'} />
          <Text style={[st.dim, { marginTop: 4, marginBottom: 8 }]}>{t(fi !== null ? 'railRms' : 'railDir')}{bands.length ? ` ${t('railGrey')}` : ''}{fit ? ` ${t('railFit', { a: fit })}` : ''}</Text>
          <Seg options={RAIL_WINDOWS} value={win} onChange={(v) => { lastRailWin = v; setWin(v); }} labels={(v) => `${v} min`} />
          {!!passages.length && (
            <>
              <Text style={st.label}>{t('railPasses')}</Text>
              <View style={[st.tableHead, { marginTop: 0 }]}>
                {(['railTime', 'railBefore', 'railAfter', 'railTrain'] as const).map((k) => <Text key={k} style={st.th}>{t(k)}</Text>)}
              </View>
              {passages.slice(-5).reverse().map((p) => {
                const w = new Date(p.wall);
                return (
                  <View key={p.t0} style={st.tr}>
                    <Text style={st.td}>{`${pad2(w.getHours())}:${pad2(w.getMinutes())}:${pad2(w.getSeconds())}`}</Text>
                    <Text style={st.td}>{amps(p.before)}</Text>
                    <Text style={st.td}>{amps(p.after)}</Text>
                    <Text style={[st.td, { fontWeight: '700' }]}>{amps(p.train, false)}</Text>
                  </View>
                );
              })}
            </>
          )}
        </>
      )}
      <Stepper label={t('railDist')} value={`${d} m`} onMinus={d > 3 ? () => change({ distance: d - 1, height: h }) : undefined} onPlus={d < 60 ? () => change({ distance: d + 1, height: h }) : undefined} />
      <Stepper label={t('railHeight')} value={`${fmt(h, 1)} m`} onMinus={h > -5 ? () => change({ distance: d, height: h - 0.5 }) : undefined} onPlus={h < 5 ? () => change({ distance: d, height: h + 0.5 }) : undefined} />
      <Text style={[st.dim, { marginTop: 8, marginBottom: 10 }]}>{t('railMin', { a: res })}{fi === 1 || fi === 2 ? ` ${t('railQuiet')}` : ''}{view ? ` ${t(fi !== null ? 'railNoteAc' : 'railNote')}` : ''}</Text>
      {rec ? (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {fi === null && <View style={{ flex: 1 }}><Btn title={t('railZero')} onPress={() => rec.setZero()} disabled={!zero} /></View>}
          <View style={{ flex: 1 }}><Btn title={t('stop')} kind="danger" onPress={onStop} /></View>
        </View>
      ) : <Btn title={t(view ? 'railAgain' : 'railStart')} onPress={start} />}
    </Card>
  );
});

/** search for a cable; it stays here after Stop, so the map can still be read */
interface Cable { search: CableSearch; on: boolean }
interface CableSettings { freq: 50 | 60; /** place of the sensor on the screen (cm) */ top: number; left: number | null; /** phone above the ground (cm) */ height: number }
const CABLE_DEF: CableSettings = { freq: 50, top: 1.5, left: null, height: 0 };

/**
 * Cable locator. The search gets every sample from the sensor listeners in the main screen; the card reads it several
 * times a second and keeps that state here, so only the card redraws.
 */
const CableCard = React.memo(function CableCard({ cable, onStart, onStop, width, theme }: {
  cable: Cable | null; onStart: (freq: 50 | 60) => void; onStop: () => void; width: number; theme: Theme;
}) {
  const { t, fmt } = useI18n();
  const screen = useWindowDimensions();
  const search = cable?.search ?? null, on = !!cable?.on;
  const [set, setSet] = useState(CABLE_DEF);
  useEffect(() => {
    AsyncStorage.getItem(CABLE_KEY).then((v) => {
      const s = v ? (JSON.parse(v) as CableSettings) : null;
      if (s && (s.freq === 50 || s.freq === 60) && Number.isFinite(s.top) && (s.left === null || Number.isFinite(s.left)) && Number.isFinite(s.height)) setSet({ freq: s.freq, top: s.top, left: s.left, height: s.height });
    }).catch(() => {});
  }, []);
  const change = (q: Partial<CableSettings>) => { const s = { ...set, ...q }; setSet(s); AsyncStorage.setItem(CABLE_KEY, JSON.stringify(s)).catch(() => {}); };
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => redraw((n) => n + 1), 120);
    return () => clearInterval(id);
  }, [on]);
  // the path of the phone cannot be followed while another tab is used
  useEffect(() => onStop, [onStop]);
  const [help, setHelp] = useState(false);
  const [lens, setLens] = useState(false);
  const start = () => { setHelp(false); onStart(set.freq); };
  const stop = () => { setLens(false); onStop(); };

  const shortCm = (100 * Math.min(screen.width, screen.height)) / pointsPerMetre(Math.min(screen.width, screen.height));
  const left = set.left ?? Math.round(shortCm) / 2;
  const spot: SensorSpot = { top: set.top / 100, left: left / 100 };
  const state = search && on ? search.state : null, line = search?.line ?? null;
  const T = search?.finder.tracker, ground = T?.surface === 'ground';
  const to = search?.toLine() ?? null;
  const cm = (m: number, d = 0) => fmt(100 * m, d);
  const depth = line && T ? line.depth + (ground ? T.pose.p[2] - set.height / 100 : 0) : null;
  const say = state === null ? null : t(({ still: 'cableStill', ready: 'cableReady', moving: 'cableMoving', busy: 'cableBusy', none: 'cableNone', aside: 'cableAside', more: 'cableMore', sure: 'cableSure', lost: 'cableLost' } as const)[state]);
  const sayStyle = [st.cableSay, state === 'sure' && { color: C.y }, (state === 'none' || state === 'lost') && { color: C.warn }];
  const numbers = (
    <View style={st.metrics}>
      <Metric big label={t('cableDist')} value={to ? cm(Math.hypot(to[0], to[1])) : '–'} unit={line ? `cm ± ${cm(Math.max(0.01, line.margin))}` : 'cm'} />
      <Metric big label={t(ground && set.height > 0 ? 'cableDepthGround' : 'cableDepth')} value={depth === null ? '–' : cm(Math.max(0, depth))} unit={line ? `cm ± ${cm(Math.max(0.01, line.depthMargin))}` : 'cm'} />
    </View>
  );
  return (
    <Card
      title={t('cableCard')}
      right={search && (
        <Pressable onPress={() => setHelp((v) => !v)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('cableHow')} aria-expanded={help} style={[st.themeBtn, { width: 44, height: 34 }, help && st.segOn]}>
          <Text style={[st.headIcon, { fontWeight: '700' }]}>?</Text>
        </Pressable>
      )}
    >
      {(help || !search) && (
        <View style={{ marginBottom: 14 }}>
          <Text style={[st.text, { marginBottom: 10 }]}>{t('cableIntro')}</Text>
          <CableHowTo width={width} cable={t('cableWord')} phone={t('cablePhone')} stop={t('cableStop')} />
        </View>
      )}
      {search && (
        <>
          {say && <Text style={sayStyle} accessibilityLiveRegion="polite">{say}</Text>}
          {numbers}
          {line && (
            <Text style={[st.text, { marginBottom: 8 }]}>
              {line.current !== null ? t('cableNet', { a: fmt(line.current, line.current < 10 ? 1 : 0) }) : t('cableBalanced')}
              {line.sure ? '.' : `. ${t('cableUnsure')}.`}
            </Text>
          )}
          <CableMap search={search} version={search.version} spot={spot} screen={{ w: screen.width, h: screen.height }} ground={ground} live={on} dark={theme === 'dark'} width={width} height={Math.round(width * 0.85)} />
          {search.traces.length > 0 && <View style={{ marginTop: 8 }}><HeatLegend low={t('cableWeak')} high={t('cableStrong')} theme={theme} /></View>}
          {on && <View style={{ marginTop: 12 }}><Btn title={t('cableLens')} kind="ghost" disabled={!line} onPress={() => setLens(true)} /></View>}
        </>
      )}
      <View style={{ marginTop: 12 }}>
        {on ? (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><Btn title={t('railAgain')} kind="ghost" onPress={start} /></View>
            <View style={{ flex: 1 }}><Btn title={t('stop')} kind="danger" onPress={stop} /></View>
          </View>
        ) : <Btn title={t(search ? 'railAgain' : 'railStart')} onPress={start} />}
      </View>
      {!on && (
        <>
          <Text style={st.label}>{t('frequency')}</Text>
          <Seg options={[50, 60] as (50 | 60)[]} value={set.freq} onChange={(freq) => change({ freq })} labels={(v) => `${v} Hz`} />
        </>
      )}
      {ground && <Stepper label={t('cableGroundHeight')} value={`${set.height} cm`} onMinus={set.height > 0 ? () => change({ height: set.height - 5 }) : undefined} onPlus={set.height < 150 ? () => change({ height: set.height + 5 }) : undefined} />}
      <Text style={st.label}>{t('cableSpot')}</Text>
      <Stepper label={t('cableSpotTop')} value={`${fmt(set.top, 1)} cm`} onMinus={set.top > -1 ? () => change({ top: set.top - 0.5 }) : undefined} onPlus={set.top < 15 ? () => change({ top: set.top + 0.5 }) : undefined} />
      <Stepper label={t('cableSpotLeft')} value={`${fmt(left, 1)} cm`} onMinus={left > 0 ? () => change({ left: left - 0.5 }) : undefined} onPlus={left < shortCm ? () => change({ left: left + 0.5 }) : undefined} />
      <Text style={[st.dim, { marginTop: 8 }]}>{t('cableSpotNote')}</Text>
      <Text style={[st.dim, { marginTop: 8 }]}>{t('cableNote')}</Text>
      {/* only upright: the picture is tied to the place of the sensor in the phone */}
      <Modal visible={lens && on} animationType="none" onRequestClose={() => setLens(false)} supportedOrientations={['portrait']} statusBarTranslucent>
        <View style={{ flex: 1, backgroundColor: C.bg }}>
          {search && <CableLens search={search} spot={spot} width={screen.width} height={screen.height} />}
          <View style={{ flex: 1, pointerEvents: 'none' }} />
          <View style={st.lensPanel}>
            {say && <Text style={sayStyle}>{state === 'moving' && line ? t('cableFollow') : say}</Text>}
            {numbers}
            <Btn title={t('close')} onPress={() => setLens(false)} />
          </View>
        </View>
      </Modal>
    </Card>
  );
});

/** current of a three-phase line from the field at its frequency (µT RMS, all axes) in the shown measurement */
function LineCard({ field, freq, ratio, width }: { field: number | null; freq: number; /** measured shape of the field, only in advanced mode */ ratio: number | null; width: number }) {
  const { t, fmt } = useI18n();
  const [saved, setSaved] = useState<{ type: LinePreset; own: Partial<Record<LinePreset, LineGeometry>> }>({ type: '20', own: {} });
  useEffect(() => {
    AsyncStorage.getItem(LINE_KEY).then((v) => {
      const s = v ? JSON.parse(v) : null;
      if (s && s.type in LINE_PRESETS && Object.values(s.own ?? {}).every((g) => lineField(g as LineGeometry).perAmp > 0)) setSaved({ type: s.type, own: s.own ?? {} });
    }).catch(() => {});
  }, []);
  const save = (s: typeof saved) => { setSaved(s); AsyncStorage.setItem(LINE_KEY, JSON.stringify(s)).catch(() => {}); };
  const { type, own } = saved;
  const g = own[type] ?? LINE_PRESETS[type];
  const cable = g.layout === 'cable';
  const change = (q: Partial<LineGeometry>) => save({ type, own: { ...own, [type]: { ...g, ...q } } });
  const { perAmp, ratio: expected } = lineField(g);
  const amps = field === null ? null : field / perAmp;
  /** stepper of one dimension: big steps for big values, always on a round number */
  const size = (label: string, k: 'distance' | 'height' | 'spacing', min: number, max: number) => {
    const v = g[k], cm = cable && k === 'spacing';
    const grid = (x: number) => (cm ? 0.005 : cable ? 0.1 : k === 'spacing' ? (x < 2 ? 0.1 : 0.5) : x < 10 ? 0.5 : 1);
    const to = (x: number) => () => change({ [k]: Math.min(max, Math.max(min, Math.round(x * 1000) / 1000)) });
    const up = grid(v + 1e-6), down = grid(v - 1e-6);
    return (
      <Stepper label={label} value={cm ? `${fmt(100 * v, 1)} cm` : `${fmt(v, 1)} m`}
        onMinus={v > min + 1e-6 ? to((Math.ceil(v / down - 1e-6) - 1) * down) : undefined}
        onPlus={v < max - 1e-6 ? to((Math.floor(v / up + 1e-6) + 1) * up) : undefined} />
    );
  };
  return (
    <Card title={t('lineCard')}>
      <View style={st.metrics}>
        <Metric big label={t('lineCurrent')} value={amps === null ? '–' : fmt(amps, amps < 10 ? 1 : 0)} unit="A" />
        <Metric big label={t('lineField', { f: fmt(freq, freq % 1 > 0.2 && freq % 1 < 0.8 ? 1 : 0) })} value={field === null ? '–' : fmt(field, field < 10 ? 2 : 1)} unit="µT" />
      </View>
      {ratio !== null && (
        <View style={st.metrics}>
          <Metric label={t('lineShape')} value={fmt(100 * ratio, 0)} unit="%" />
          <Metric label={t('lineExpected')} value={fmt(100 * expected, 0)} unit="%" />
        </View>
      )}
      <Text style={st.label}>{t('lineType')}</Text>
      <Seg options={['0.4', '20', '110', '400', 'cable'] as LinePreset[]} value={type} onChange={(k) => save({ type: k, own })} labels={(k) => (k === 'cable' ? t('lineCable') : `${fmt(Number(k), k === '0.4' ? 1 : 0)} kV`)} />
      <View style={{ marginTop: 12 }}>
        <LineSketch points={conductors(g)} distance={`${fmt(g.distance, 1)} m`} height={`${fmt(g.height, 1)} m`} phone={t('railPhone')} width={width} />
      </View>
      {!cable && (
        <>
          <Text style={st.label}>{t('lineLayout')}</Text>
          <Seg options={['flat', 'delta', 'vertical'] as LineLayout[]} value={g.layout} onChange={(layout) => change({ layout })} labels={(k) => t(k === 'flat' ? 'lineFlat' : k === 'delta' ? 'lineDelta' : 'lineVertical')} />
        </>
      )}
      {size(t('lineDistance'), 'distance', 0, 100)}
      {size(t(cable ? 'lineDepth' : 'lineHeight'), 'height', cable ? 0.1 : 0.5, cable ? 5 : 60)}
      {size(t('lineSpacing'), 'spacing', cable ? 0.01 : 0.1, cable ? 0.3 : 15)}
      {own[type] && (
        <Pressable onPress={() => { const { [type]: _, ...rest } = own; save({ type, own: rest }); }} hitSlop={10} style={{ marginTop: 12 }}><Text style={st.link}>{t('lineTypical')}</Text></Pressable>
      )}
      <Text style={[st.dim, { marginTop: 10 }]}>{t('lineNote')}</Text>
    </Card>
  );
}

function MainScreen({ lang, setLang, theme, setTheme }: { lang: Lang; setLang: (l: Lang) => void; theme: Theme; setTheme: (t: Theme) => void }) {
  useKeepAwake();
  const { t, fmt } = useI18n();
  const { width } = useWindowDimensions();
  const chartW = Math.min(width, 700) - 2 * PAGE_PAD - 28;
  const GAP = 8;
  const colW = Math.floor((chartW - 2 * GAP) / 3);

  // prevod sporočila iz izračuna (števila v pravem zapisu)
  const msgText = (m: Msg) => {
    const p: Record<string, string> = {};
    for (const [k, v] of Object.entries(m.p ?? {})) p[k] = Number.isInteger(v) ? String(v) : fmt(v, 1);
    return t(m.key, p);
  };

  const [available, setAvailable] = useState<boolean | null>(null);
  // način senzorja iz sprotne analize: dušen = senzor gladi vzorce (iPhone med predvajanjem zvoka),
  // 50 Hz je oslabljen. Zato aplikacija med merjenjem ne predvaja nobenega zvoka.
  const [sensorMode, setSensorMode] = useState<{ attenuated: boolean; hurts: boolean; fs: number } | null>(null);
  const attRef = useRef<boolean | null>(null);
  const [live, setLive] = useState<Sample[]>([]);
  const [phase, setPhase] = useState<PhaseLabel>('L1');
  const [duration, setDuration] = useState(5);
  // sprotni izračun nad zadnjimi `duration` sekundami
  const [liveMode, setLiveMode] = useState(false);
  const [viewLive, setViewLive] = useState(true);
  const [liveMeas, setLiveMeas] = useState<Measurement | null>(null);
  const [liveAxis, setLiveAxis] = useState<AxisChoice>('auto');
  const [liveFill, setLiveFill] = useState(0);
  // frekvenca zadnjega dobrega sprotnega izračuna pri tej izbiri frekvence (za hitro oceno polja)
  const [liveF, setLiveF] = useState<{ arg: Nom; f: number; nominal: number } | null>(null);
  const [freqMode, setFreqMode] = useState<FreqMode>('auto');
  const [customFreq, setCustomFreq] = useState('');
  const customHz = parseFloat(customFreq.replace(',', '.'));
  const customOk = Number.isFinite(customHz) && customHz >= 1 && customHz <= 2000;
  const nominal = freqMode === 'p' ? (customOk ? customHz : 50) : freqMode === 'auto' || freqMode === 'vfd' ? 50 : freqMode;
  // pri "Samodejno" analiza sama izbere med znanimi frekvencami
  const nomArg: Nom = freqMode === 'auto' ? AUTO_FREQS : freqMode === 'vfd' ? VFD_RANGE : nominal;
  const [recProgress, setRecProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [measName, setMeasName] = useState('');
  const [scales, setScales] = useState<ScaleSet>(SCALE_DEF);
  const [sensorWin, setSensorWinState] = useState(3);
  const sensorWinRef = useRef(3);
  const setSensorWin = (v: number) => { sensorWinRef.current = v; setSensorWinState(v); AsyncStorage.setItem(SENSOR_WIN_KEY, String(v)).catch(() => {}); };
  const [streamOn, setStreamOnState] = useState(false);
  // kompenzacija vrtenja telefona (napredno)
  const [rotComp, setRotCompState] = useState(false);
  const rotCompRef = useRef(false);
  const setRotComp = (on: boolean) => { rotCompRef.current = on; setRotCompState(on); AsyncStorage.setItem(ROTCOMP_KEY, on ? '1' : '0').catch(() => {}); };
  const setStreamOn = (on: boolean) => { setStreamOnState(on); AsyncStorage.setItem(STREAM_KEY, on ? '1' : '0').catch(() => {}); };
  const setScale = (k: keyof ScaleSet, v: YScale) => setScales((prev) => {
    const next = { ...prev, [k]: v };
    AsyncStorage.setItem(SCALE_KEY, JSON.stringify(next)).catch(() => {});
    return next;
  });
  const [archive, setArchive] = useState<ArchiveEntry[]>([]);
  const [archOpen, setArchOpen] = useState(false);
  const [archQuery, setArchQuery] = useState('');
  const [archBusy, setArchBusy] = useState(false);
  useEffect(() => { loadIndex().then(setArchive).catch(() => {}); }, []);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [harmCount, setHarmCount] = useState(10);
  const [lockedY, setLockedY] = useState<number | null>(null);
  // povprečna oblika žive meritve (ostane na grafu, živi podatki čez)
  const [avgOn, setAvgOn] = useState(false);
  const [avg, setAvg] = useState<{ w: number[]; n: number } | null>(null);
  // shranjena krivulja (referenca), ostane na grafu, dokler je ne izbrišeš
  const [refTrace, setRefTrace] = useState<number[] | null>(null);
  const [refAvg, setRefAvg] = useState<number[] | null>(null);
  // trend sprotne meritve (zadnjih 10 min)
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  // razdalja do vodnika za oceno toka (cm, besedilo iz polja)
  const [distText, setDistText] = useState('');
  const [adv, setAdvState] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(ROTCOMP_KEY).then((v) => { if (v === '1') { rotCompRef.current = true; setRotCompState(true); } }).catch(() => {});
    AsyncStorage.getItem(SCALE_KEY).then((v) => { if (v) setScales({ ...SCALE_DEF, ...(JSON.parse(v) as Partial<ScaleSet>) }); }).catch(() => {});
    AsyncStorage.getItem(ADV_KEY).then((v) => {
      if (v !== '1') return;
      setAdvState(true);
      AsyncStorage.getItem(STREAM_KEY).then((x) => { setStreamOnState(x === '1'); }).catch(() => {});
      AsyncStorage.getItem(SENSOR_WIN_KEY).then((w) => { const n = Number(w); if (SENSOR_WINDOWS.includes(n)) { sensorWinRef.current = n; setSensorWinState(n); } }).catch(() => {});
    }).catch(() => {});
  }, []);
  // obvestilo, kaj se je ponastavilo ob prehodu v osnovni način (izgine samo)
  const [resetNote, setResetNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setAdv = (on: boolean) => {
    setAdvState(on);
    AsyncStorage.setItem(ADV_KEY, on ? '1' : '0').catch(() => {});
    if (noteTimer.current) clearTimeout(noteTimer.current);
    setResetNote(null);
    if (!on) {
      const items: string[] = [];
      if (lockedY != null) items.push(t('rsAxis'));
      if (freqMode === 'vfd' || freqMode === 'p') items.push(t('rsFreq'));
      if (['1', '2', '3', '4'].includes(phase)) items.push(t('rsPlace'));
      if (randomSampling) items.push(t('rsSampling'));
      if (zoomIdx !== ZOOM_1 || liveOffset != null) items.push(t('rsZoom'));
      if (avgOn || refTrace || refAvg) items.push(t('rsTraces'));
      if (rotComp) items.push(t('rsRotComp'));
      if (streamOn) items.push(t('rsStream'));
      if (sensorWin !== 3) items.push(t('rsSensorView'));
      if (items.length) {
        setResetNote(t('rsNote', { list: items.join('; ') }));
        noteTimer.current = setTimeout(() => setResetNote(null), 8000);
      }
      // naprednih izbir v osnovnem načinu ni: vrni privzete
      if (freqMode === 'vfd' || freqMode === 'p') setFreqMode('auto');
      if (['1', '2', '3', '4'].includes(phase)) setPhase('L1');
      setRandomSampling(false);
      setZoomIdx(ZOOM_1); setLiveOffset(null);
      setAvgOn(false); setAvg(null); setRefTrace(null); setRefAvg(null); setLockedY(null);
      if (rotComp) setRotComp(false);
      if (streamOn) setStreamOn(false);
      if (sensorWin !== 3) setSensorWin(3);
    }
  };
  const [tab, setTabState] = useState<Tab>('measure');
  const tabRef = useRef<Tab>('measure');
  const setTab = (k: Tab) => { tabRef.current = k; setTabState(k); AsyncStorage.setItem(TAB_KEY, k).catch(() => {}); };
  useEffect(() => {
    AsyncStorage.getItem(TAB_KEY).then((v) => {
      // the spectrum had its own tab before b80
      const k = TABS.find((q) => q === (v === 'spec' ? 'space' : v));
      if (k) { tabRef.current = k; setTabState(k); }
    }).catch(() => {});
  }, []);
  // direct current beside a railway line: the recorder gets every sample while it is on, on any tab
  const [rail, setRail] = useState<Rail | null>(null);
  const railRef = useRef<RailRecorder | null>(null);
  const startRail = useCallback(() => { const rec = new RailRecorder(); railRef.current = rec; setRail({ rec, on: true }); }, []);
  const stopRail = useCallback(() => { railRef.current = null; setRail((r) => r && { ...r, on: false }); }, []);
  // cable locator: both sensors at full speed while it is on
  const [cable, setCable] = useState<Cable | null>(null);
  const cableRef = useRef<CableSearch | null>(null);
  const startCable = useCallback((freq: 50 | 60) => {
    cableRef.current?.stop();
    const search = new CableSearch(freq);
    cableRef.current = search;
    if (Platform.OS !== 'web') DeviceMotion.setUpdateInterval(MOTION_FAST_MS);
    setCable({ search, on: true });
  }, []);
  const stopCable = useCallback(() => {
    if (!cableRef.current) return;
    cableRef.current.stop();
    cableRef.current = null;
    if (Platform.OS !== 'web') DeviceMotion.setUpdateInterval(MOTION_MS);
    setCable((c) => c && { ...c, on: false });
  }, []);
  const [infoOpen, setInfoOpen] = useState(false);
  const [expOpen, setExpOpen] = useState(false);
  const [aliasOpen, setAliasOpen] = useState(false);
  // ozadje: meritev brez merjenega vodnika (lastni šum telefona + polje okolice)
  const [bg, setBg] = useState<{ samples: Sample[]; level: number; cov: Cov; ts: number } | null>(null);
  const bgRecRef = useRef<{ samples: Sample[]; start: number | null; duration: number; done: boolean } | null>(null);
  const [bgProgress, setBgProgress] = useState<number | null>(null);
  const bgSeconds = Math.min(duration, BG_MAX_SECONDS);
  const startBg = () => { bgRecRef.current = { samples: [], start: null, duration: bgSeconds, done: false }; setBgProgress(0); };
  const cancelBg = () => { bgRecRef.current = null; setBgProgress(null); };
  const finishBg = useCallback(() => {
    const r = bgRecRef.current;
    bgRecRef.current = null;
    setBgProgress(null);
    if (!r || r.samples.length < 100) return;
    setBg({ samples: r.samples, level: backgroundLevel(r.samples), cov: backgroundCov(r.samples), ts: Date.now() });
    // sprotno okno začne na novo, da se ozadje ne pomeša v meritev
    anaRef.current = [];
    setLiveFill(0);
    setAvg(null);
  }, []);
  const [barCount, setBarCount] = useState(20);
  // prikaz senzorja v živo
  const [showAxes, setShowAxes] = useState<Record<LiveAxis, boolean>>({ a: true, x: false, y: false, z: false });
  const [zoomIdx, setZoomIdx] = useState(ZOOM_1);
  const [liveOffset, setLiveOffset] = useState<number | null>(null);
  const onlyAxis = LIVE_AXES.filter((a) => showAxes[a]);
  const singleAxis = onlyAxis.length === 1 ? onlyAxis[0] : null;
  const zoom = ZOOMS[zoomIdx];
  // klik na os prikaže samo to os; relativna ničla ostane le, če je bila ta os že edina prikazana
  const toggleAxis = (a: LiveAxis) => {
    if (singleAxis !== a) setLiveOffset(null);
    setShowAxes({ a: false, x: false, y: false, z: false, [a]: true });
  };
  const showAllAxes = () => {
    setLiveOffset(null);
    setShowAxes({ a: false, x: true, y: true, z: true });
  };
  const allShown = showAxes.x && showAxes.y && showAxes.z;
  const centerAxis = () => {
    if (liveOffset != null) { setLiveOffset(null); return; }
    if (!singleAxis || !live.length) return;
    let s = 0;
    for (let i = 0; i < live.length; i++) s += liveValue(singleAxis, i);
    setLiveOffset(s / live.length);
  };

  const liveRef = useRef<Sample[]>([]);
  const anaRef = useRef<Sample[]>([]);
  const motionRef = useRef<MotionSample[]>([]);
  const liveModeRef = useRef(false);
  const recRef = useRef<{ samples: Sample[]; start: number | null; duration: number; label: string; name: string; nominal: Nom; done: boolean } | null>(null);
  const idRef = useRef(1);

  // shranjene meritve ostanejo v telefonu tudi po zaprtju aplikacije;
  // shrani se surove vzorce, analiza se ob nalaganju ponovi
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(SAVED_KEY)
      .then((v) => {
        if (!v) return;
        const arr = JSON.parse(v) as Omit<Measurement, 'result'>[];
        if (!Array.isArray(arr)) return;
        const ms: Measurement[] = arr
          .filter((m) => m && Array.isArray(m.samples) && m.samples.length)
          .map((m) => ({ ...m, result: analyzeWithMotion(m.samples, m.motion, m.axis, m.nominal, rotCompRef.current) }));
        idRef.current = Math.max(idRef.current, ...ms.map((m) => m.id + 1));
        setMeasurements((prev) => (prev.length ? prev : ms));
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);
  useEffect(() => {
    if (!loaded) return;
    const data = measurements.map(({ result: _r, ...m }) => m);
    AsyncStorage.setItem(SAVED_KEY, JSON.stringify(data)).catch(() => {});
  }, [measurements, loaded]);

  const rcFirst = useRef(true);
  useEffect(() => {
    if (rcFirst.current) { rcFirst.current = false; return; }
    setMeasurements((prev) => prev.map((m) => (m.motion ? { ...m, result: analyzeWithMotion(m.samples, m.motion, m.axis, m.nominal, rotComp) } : m)));
  }, [rotComp]);

  const addMeasurement = useCallback((samples: Sample[], label: string, nom: Nom, demo: boolean, name: string, motion?: MotionSample[]) => {
    setBusy(true);
    setTimeout(() => {
      const result = analyzeWithMotion(samples, motion, 'auto', nom, rotCompRef.current);
      const ts = Date.now();
      const m: Measurement = { id: idRef.current++, label, samples, axis: 'auto', nominal: nom, result, demo, ts, ...(name ? { name } : {}), ...(motion ? { motion } : {}) };
      if (!demo) {
        archiveAdd({ ts, label, ...(name ? { name } : {}), axis: 'auto', nominal: nom, ...(result.ok ? { thd: result.thdF, f: result.frequency, rms: result.rms } : {}) }, samples, motion)
          .then(setArchive).catch(() => {});
      }
      setMeasurements((prev) => [...prev.filter((p) => !sameSlot(p, label, name)), m]);
      setSelectedId(m.id);
      setViewLive(false);
      setBusy(false);
    }, 30);
  }, []);

  const finishRecording = useCallback(() => {
    const r = recRef.current;
    recRef.current = null;
    setRecProgress(null);
    if (!r || r.samples.length < 10) return;
    addMeasurement(r.samples, r.label, r.nominal, false, r.name, motionFor(motionRef.current, r.samples));
  }, [addMeasurement]);

  // naključno vzorčenje: interval senzorja se stalno naključno spreminja (eksperimentalno, le Android).
  // iPhone vzorči na stalni mreži senzorja (~102 Hz): drug interval le izpušča vzorce, časi ostanejo
  // na mreži (izmerjeno 19. 12. 2026), zato na iOS izbire ni.
  const [randomSampling, setRandomSampling] = useState(false);
  useEffect(() => {
    if (!available) return;
    const ios = Platform.OS === 'ios';
    if (!randomSampling || ios) {
      MagnetometerUncalibrated.setUpdateInterval(ios ? 0.001 : 5);
      return;
    }
    const tick = () => {
      const ms = 8 + Math.random() * 8; // 8–16 ms
      MagnetometerUncalibrated.setUpdateInterval(ios ? ms / 1000 : ms);
    };
    tick();
    const id = setInterval(tick, 37);
    return () => clearInterval(id);
  }, [randomSampling, available]);

  // senzor
  useEffect(() => {
    let sub: { remove: () => void } | null = null;
    let msub: { remove: () => void } | null = null;
    let cancelled = false;
    // gibanje telefona (giroskop + pospeškometer) za opozorila in kompenzacijo vrtenja
    if (Platform.OS !== 'web') {
      DeviceMotion.isAvailableAsync()
        .then((okM) => {
          if (!okM || cancelled) return;
          DeviceMotion.setUpdateInterval(MOTION_MS);
          const ios = Platform.OS === 'ios';
          const k = Math.PI / 180;
          msub = DeviceMotion.addListener((d) => {
            const r = d.rotationRate;
            if (!r) return;
            const acc = d.acceleration;
            const mb = motionRef.current;
            // iOS: alpha = z, beta = y, gamma = x (°/s); Android: alpha = x, beta = y, gamma = z
            mb.push({
              t: r.timestamp,
              wx: (ios ? r.gamma : r.alpha) * k,
              wy: r.beta * k,
              wz: (ios ? r.alpha : r.gamma) * k,
              a: acc ? Math.hypot(acc.x, acc.y, acc.z) : 0,
            });
            if (mb.length > 5000) mb.splice(0, mb.length - 4000);
            const g = d.accelerationIncludingGravity;
            if (cableRef.current && g) {
              // specific force: at rest it points up; iOS gives the opposite sign
              const k2 = ios ? -1 : 1, m = mb[mb.length - 1];
              cableRef.current.motion({ t: m.t, fx: k2 * g.x, fy: k2 * g.y, fz: k2 * g.z, wx: m.wx, wy: m.wy, wz: m.wz });
            }
            if (railRef.current && g) {
              // gravity without the shaking of the phone; iOS gives it pointing down, Android up
              const k1 = ios ? -1 : 1, m = mb[mb.length - 1];
              railRef.current.motion({ t: m.t, up: { x: k1 * (g.x - (acc?.x ?? 0)), y: k1 * (g.y - (acc?.y ?? 0)), z: k1 * (g.z - (acc?.z ?? 0)) }, w: { x: m.wx, y: m.wy, z: m.wz } });
            }
          });
        })
        .catch(() => {});
    }
    MagnetometerUncalibrated.isAvailableAsync()
      .then((ok) => {
        if (cancelled) return;
        setAvailable(ok);
        if (!ok) return;
        // ob zagonu takoj začni sprotno merjenje
        anaRef.current = [];
        liveModeRef.current = true;
        setLiveMode(true);
        setViewLive(true);
        // Expo na iOS ta interval podaja neposredno v sekundah: 0.001 = "čim hitreje".
        MagnetometerUncalibrated.setUpdateInterval(Platform.OS === 'ios' ? 0.001 : 5);
        sub = MagnetometerUncalibrated.addListener((m) => {
          const s: Sample = { t: m.timestamp, x: m.x, y: m.y, z: m.z };
          const buf = liveRef.current;
          buf.push(s);
          if (buf.length > 7000) buf.splice(0, buf.length - 6000);
          railRef.current?.push(s);
          cableRef.current?.push(s);
          if (liveModeRef.current) {
            const a = anaRef.current;
            a.push(s);
            if (a.length > 12000) a.splice(0, a.length - 9000);
          }
          const r = recRef.current;
          if (r && !r.done) {
            if (r.start === null) r.start = s.t;
            r.samples.push(s);
            if (s.t - r.start >= r.duration) {
              r.done = true;
              setTimeout(finishRecording, 0);
            }
          }
          const b = bgRecRef.current;
          if (b && !b.done) {
            if (b.start === null) b.start = s.t;
            b.samples.push(s);
            if (s.t - b.start >= b.duration) {
              b.done = true;
              setTimeout(finishBg, 0);
            }
          }
        });
      })
      .catch(() => setAvailable(false));
    let lastLive = 0;
    const timer = setInterval(() => {
      const buf = liveRef.current;
      const win = sensorWinRef.current;
      // daljše okno: več točk, zato redkeje osvežimo
      const every = win <= 3 ? 0 : win <= 10 ? 230 : 470;
      const now = Date.now();
      if (buf.length && now - lastLive >= every && !rotating3d && tabRef.current === 'measure') {
        lastLive = now;
        const tEnd = buf[buf.length - 1].t;
        let i = buf.length - 1;
        while (i > 0 && tEnd - buf[i - 1].t <= win) i--;
        setLive(buf.slice(i));
      }
      const r = recRef.current;
      if (r && r.start !== null && r.samples.length) setRecProgress((r.samples[r.samples.length - 1].t - r.start) / r.duration);
      const b = bgRecRef.current;
      if (b && b.start !== null && b.samples.length) setBgProgress((b.samples[b.samples.length - 1].t - b.start) / b.duration);
    }, 120);
    return () => {
      cancelled = true;
      sub?.remove();
      msub?.remove();
      clearInterval(timer);
    };
  }, [finishRecording, finishBg]);

  // sprotni izračun: ponavlja se, dokler je vklopljen; interval se prilagodi trajanju izračuna
  useEffect(() => {
    if (!liveMode) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (stopped) return;
      // izračun za nekaj časa zasede JavaScript, zato med vrtenjem 3D prikaza in iskanjem kabla počaka
      if (rotating3d || cableRef.current) { timer = setTimeout(tick, 150); return; }
      const t0 = Date.now();
      const a = anaRef.current;
      if (a.length > 1) {
        const tEnd = a[a.length - 1].t;
        let i = a.length - 1;
        while (i > 0 && tEnd - a[i - 1].t <= duration) i--;
        const samples = a.slice(i);
        const span = tEnd - samples[0].t;
        setLiveFill(Math.min(1, span / duration));
        // prvi izračun takoj, ko je vzorcev dovolj, in ne šele ob naslednjem rednem koraku
        if (span < 3 || samples.length < 200) { timer = setTimeout(tick, 200); return; }
        const motion = motionFor(motionRef.current, samples);
        const result = analyzeWithMotion(samples, motion, liveAxis, nomArg, rotCompRef.current);
        setLiveMeas({ id: LIVE_ID, label: '', samples, axis: liveAxis, nominal: nomArg, result, demo: false, ...(motion ? { motion } : {}) });
        // način senzorja po zadnjih ~3 s (s histerezo)
        const sm = result.ok ? result.quality.smoothing : undefined;
        if (result.ok && sm) {
          const prev = attRef.current;
          const att = prev === null ? sm.recent > SMOOTH_MID : prev ? sm.recent > SMOOTH_OFF : sm.recent > SMOOTH_ON;
          attRef.current = att;
          setSensorMode({ attenuated: att, hurts: sm.hurts, fs: result.sampleRate });
        }
        if (result.ok) {
          const { frequency: f, nominal: nom, quality } = result;
          if (quality.snrDb > 6) setLiveF((p) => (p && p.arg === nomArg && Math.abs(p.f - f) < 0.002 ? p : { arg: nomArg, f, nominal: nom }));
          const now = Date.now() / 1000;
          setTrend((prev) => [...prev.filter((q) => now - q.t <= 600), { t: now, thd: result.thdF, rms: result.rms }]);
        }
      }
      timer = setTimeout(tick, Math.max(1500, (Date.now() - t0) * 2));
    };
    timer = setTimeout(tick, 300);
    return () => { stopped = true; clearTimeout(timer); };
  }, [liveMode, duration, nomArg, liveAxis, rotComp]);

  const toggleLive = () => {
    if (liveMode) {
      liveModeRef.current = false;
      setLiveMode(false);
      return;
    }
    anaRef.current = [];
    setLiveMeas(null);
    setLiveFill(0);
    liveModeRef.current = true;
    setLiveMode(true);
    setViewLive(true);
  };
  const clearLive = () => { anaRef.current = []; setLiveMeas(null); setLiveFill(0); setAvg(null); setTrend([]); };

  useEffect(() => {
    const r = liveMeas?.result;
    if (!avgOn || !r || !r.ok) return;
    const w = r.waveform;
    setAvg((a) => (!a || a.w.length !== w.length
      ? { w: [...w], n: 1 }
      : { w: a.w.map((v, i) => (v * a.n + w[i]) / (a.n + 1)), n: a.n + 1 }));
  }, [liveMeas, avgOn]);
  const saveLive = () => {
    if (!liveMeas) return;
    const name = measName.trim();
    const ts = Date.now();
    const m: Measurement = { ...liveMeas, id: idRef.current++, label: phase, ts, ...(name ? { name } : {}) };
    const r = liveMeas.result;
    archiveAdd({ ts, label: phase, ...(name ? { name } : {}), axis: liveMeas.axis, nominal: liveMeas.nominal, ...(r.ok ? { thd: r.thdF, f: r.frequency, rms: r.rms } : {}) }, liveMeas.samples, liveMeas.motion)
      .then(setArchive).catch(() => {});
    setMeasurements((prev) => [...prev.filter((p) => !sameSlot(p, phase, name)), m]);
    // naslednji vodnik začne s praznim oknom; izbira se pomakne na naslednji vodnik/mesto
    clearLive();
    const order: PhaseLabel[][] = [['L1', 'L2', 'L3', 'N'], ['1', '2', '3', '4']];
    const grp = order.find((g) => g.includes(phase));
    if (grp) { const i = grp.indexOf(phase); if (i < grp.length - 1) setPhase(grp[i + 1]); }
  };

  // samodejna smer: projekcija na smer največjega izmeničnega polja (predznak ostane stabilen)
  const prevDirRef = useRef<[number, number, number] | null>(null);
  const liveAuto = useMemo(() => {
    if (live.length < 20) return [] as number[];
    let d = dominantDirection(live);
    const pd = prevDirRef.current;
    if (pd && d[0] * pd[0] + d[1] * pd[1] + d[2] * pd[2] < 0) d = [-d[0], -d[1], -d[2]];
    prevDirRef.current = d;
    return live.map((q) => d[0] * q.x + d[1] * q.y + d[2] * q.z);
  }, [live]);
  function liveValue(a: LiveAxis, i: number) { return a === 'a' ? liveAuto[i] ?? NaN : live[i][a]; }

  // prevladujoča os samodejne smeri (za izpis)
  const pd = prevDirRef.current;
  const autoAxisName = pd && liveAuto.length
    ? (['X', 'Y', 'Z'] as const)[[0, 1, 2].reduce((bi, i) => (Math.abs(pd[i]) > Math.abs(pd[bi]) ? i : bi), 0)]
    : '';
  const axisChip = (a: LiveAxis) => {
    const last = live.length ? liveValue(a, live.length - 1) : NaN;
    const rel = liveOffset != null && singleAxis === a;
    const val = rel ? last - (liveOffset as number) : last;
    return (
      <Pressable
        key={a}
        onPress={() => toggleAxis(a)}
        style={[st.axisChip, { width: a === 'a' ? 2 * colW + GAP : colW }, showAxes[a] ? { borderColor: liveColor(a) } : [st.axisChipOff, { borderColor: liveColor(a) + '55' }]]}
      >
        <Text numberOfLines={1} style={[st.axisChipText, { color: showAxes[a] ? liveColor(a) : C.dim }]}>
          {a === 'a' ? `${t('auto')}${autoAxisName ? ` (${autoAxisName})` : ''}` : a.toUpperCase()} {live.length ? `${rel && val > 0 ? '+' : ''}${fmt(val, rel ? 1 : 0)}` : ''}
        </Text>
      </Pressable>
    );
  };

  const liveRate = useMemo(() => {
    if (live.length < 10) return 0;
    return (live.length - 1) / (live[live.length - 1].t - live[0].t);
  }, [live]);

  const start = () => {
    recRef.current = { samples: [], start: null, duration, label: phase, name: measName.trim(), nominal: nomArg, done: false };
    setRecProgress(0);
  };
  const cancel = () => { recRef.current = null; setRecProgress(null); };
  const demo = () => {
    const idx = phase === 'L2' ? 1 : phase === 'L3' ? 2 : 0;
    if (liveMode) { liveModeRef.current = false; setLiveMode(false); }
    const variants = [
      { fundamental: 250, seed: 11 },
      { fundamental: 180, seed: 22, harmonics: [{ n: 3, pct: 35, phaseDeg: 175 }, { n: 5, pct: 18, phaseDeg: -10 }, { n: 7, pct: 7, phaseDeg: 165 }, { n: 9, pct: 3, phaseDeg: -20 }] },
      { fundamental: 320, seed: 33, harmonics: [{ n: 5, pct: 9, phaseDeg: 20 }, { n: 7, pct: 5, phaseDeg: -40 }, { n: 11, pct: 2.5, phaseDeg: 10 }, { n: 13, pct: 1.8, phaseDeg: -60 }] },
    ];
    addMeasurement(demoSamples({ duration, mains: nominal * 1.00024, ...variants[idx] }), phase, nomArg, true, measName.trim());
  };

  const saved = measurements.find((m) => m.id === selectedId);
  const showingLive = !!liveMeas && (viewLive || !saved);
  // live measurement just (re)started: wait for it instead of showing the saved one selected earlier
  const selected = showingLive ? liveMeas : liveMode && viewLive && !liveMeas ? undefined : saved;
  const labelOf = (m: Measurement) => (m.id === LIVE_ID ? t('live') : measLabel(m));

  const setAxis = (axis: AxisChoice) => {
    if (!selected) return;
    if (showingLive) {
      setLiveAxis(axis);
      setLiveMeas((m) => (m ? { ...m, axis } : m));
      return;
    }
    setBusy(true);
    setTimeout(() => {
      const result = analyzeWithMotion(selected.samples, selected.motion, axis, selected.nominal, rotComp);
      setMeasurements((prev) => prev.map((m) => (m.id === selected.id ? { ...m, axis, result } : m)));
      setBusy(false);
    }, 30);
  };

  const remove = (id: number) => setMeasurements((prev) => prev.filter((m) => m.id !== id));

  // če obstajajo shranjene meritve, se pošljejo vse; sicer trenutna (živa) meritev
  const shareCsv = async (m: Measurement | null): Promise<boolean> => {
    try {
      if (measurements.length) {
        const items = measurements.map((x) => ({ label: labelOf(x), samples: x.samples, result: x.result }));
        const r = await Share.share({ title: `Magnetometer ${items.map((x) => x.label).join(', ')}`, message: buildCsvMulti(items) });
        return r.action === Share.sharedAction;
      }
      if (!m) return false;
      const r = await Share.share({ title: `Magnetometer ${labelOf(m)}`, message: buildCsv(labelOf(m), m.samples, m.result) });
      return r.action === Share.sharedAction;
    } catch {
      return false;
    }
  };

  // --- PDF poročilo
  const [pdfBusy, setPdfBusy] = useState(false);
  const makePdf = async (items: ReportItem[]) => {
    if (!items.length) return;
    setPdfBusy(true);
    try {
      const html = buildReportHtml(items, lang, msgText, `v${APP_VERSION} · ${BUILD}`);
      if (Platform.OS === 'web') {
        // samo za razvoj: poročilo v novem zavihku
        const w = (globalThis as unknown as { open: (u: string) => { document: { write: (h: string) => void; close: () => void } } | null }).open('');
        if (w) { w.document.write(html); w.document.close(); }
      } else {
        const { uri } = await Print.printToFileAsync({ html, width: 595, height: 842, margins: { top: 34, bottom: 34, left: 30, right: 30 } });
        const nice = await renameForShare(uri, `magnetni-tok-porocilo-${new Date().toISOString().slice(0, 10)}.pdf`);
        await Share.share({ url: nice, title: t('pdfTitle') });
      }
    } catch { Alert.alert(t('pdfError')); }
    setPdfBusy(false);
  };
  // poročilo samo iz shranjenih meritev (vse; pri dveh ali več tudi primerjava)
  const sharePdf = () => {
    if (!measurements.length) return;
    makePdf(measurements.map((x) => ({ label: labelOf(x), conductor: x.label, ts: x.ts, demo: x.demo, result: x.result })));
  };

  // --- arhiv
  const archOpenEntry = async (e: ArchiveEntry) => {
    const samples = await archiveSamples(e.id);
    if (!samples) { Alert.alert(t('archMissing')); return; }
    const motion = await archiveMotion(e.id);
    const m: Measurement = {
      id: idRef.current++, label: e.label, samples, axis: e.axis, nominal: e.nominal,
      result: analyzeWithMotion(samples, motion, e.axis, e.nominal, rotComp), demo: false, ts: e.ts, fromArchive: e.id, ...(e.name ? { name: e.name } : {}),
      ...(motion ? { motion } : {}),
    };
    setMeasurements((prev) => [...prev.filter((x) => x.fromArchive !== e.id), m]);
    setSelectedId(m.id);
    setViewLive(false);
    setArchOpen(false);
  };
  const archEntryLabel = (e: ArchiveEntry) => [e.label, e.name].filter(Boolean).join(' · ');
  const archShareCsv = async (list: ArchiveEntry[]) => {
    if (!list.length) return;
    setArchBusy(true);
    try {
      const items: { label: string; samples: Sample[]; result: AnalysisOutput }[] = [];
      for (const e of list) {
        const smp = await archiveSamples(e.id);
        if (smp) items.push({ label: `${archEntryLabel(e)} · ${fmtDateTime(e.ts)}`, samples: smp, result: analyzeWithMotion(smp, await archiveMotion(e.id), e.axis, e.nominal, rotComp) });
      }
      const text = items.length === 1 ? buildCsv(items[0].label, items[0].samples, items[0].result) : buildCsvMulti(items);
      const uri = await writeShareFile(`magnetni-tok-${new Date().toISOString().slice(0, 10)}.csv`, text);
      await Share.share(uri ? { url: uri, title: 'Magnetni tok CSV' } : { message: text });
    } catch { Alert.alert(t('archError')); }
    setArchBusy(false);
  };
  const archPdf = async (list: ArchiveEntry[]) => {
    if (!list.length) return;
    setArchBusy(true);
    const items: ReportItem[] = [];
    for (const e of list) {
      const smp = await archiveSamples(e.id);
      if (smp) items.push({ label: archEntryLabel(e), conductor: e.label, ts: e.ts, demo: false, result: analyzeWithMotion(smp, await archiveMotion(e.id), e.axis, e.nominal, rotComp) });
    }
    setArchBusy(false);
    await makePdf(items);
  };
  const archBackup = async () => {
    setArchBusy(true);
    try {
      const b = await buildBackup();
      const uri = await writeShareFile(`magnetni-tok-arhiv-${new Date().toISOString().slice(0, 10)}.json`, b.text);
      if (uri) await Share.share({ url: uri, title: t('archBackup') });
      else Alert.alert(t('archPhoneOnly'));
    } catch { Alert.alert(t('archError')); }
    setArchBusy(false);
  };
  const archImport = async () => {
    try {
      const r = await importBackup();
      if (!r) return;
      setArchive(r.list);
      Alert.alert(t('archImported', { n: r.added }));
    } catch (err) {
      Alert.alert(err instanceof Error && err.message === 'web' ? t('archPhoneOnly') : t('archBadFile'));
    }
  };
  const archDelete = (e: ArchiveEntry) => {
    const go = () => { archiveDelete(e.id).then(setArchive).catch(() => {}); };
    const msg = t('archDeleteAsk', { m: `${archEntryLabel(e)} (${fmtDateTime(e.ts)})` });
    if (Platform.OS === 'web') { if (typeof window !== 'undefined' && window.confirm(msg)) go(); return; }
    Alert.alert(t('archDeleteTitle'), msg, [
      { text: t('cancel'), style: 'cancel' },
      { text: t('archDeleteBtn'), style: 'destructive', onPress: go },
    ]);
  };
  const archShown = useMemo(() => {
    const q = archQuery.trim().toLowerCase();
    return [...archive]
      .sort((a, b) => b.ts - a.ts)
      .filter((e) => !q || `${e.label} ${e.name ?? ''} ${fmtDateTime(e.ts)}`.toLowerCase().includes(q));
  }, [archive, archQuery]);

  // pred čiščenjem vpraša: izvozi CSV in počisti / počisti brez izvoza / prekliči
  const askClearSaved = () => {
    const doClear = () => { setMeasurements([]); setViewLive(true); };
    const list = measurements.map(labelOf).join(', ');
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(t('clearAsk', { list }))) doClear();
      return;
    }
    Alert.alert(t('clearTitle'), t('clearAsk', { list }), [
      { text: t('exportThenClear'), onPress: () => { shareCsv(null).then((sent) => { if (sent) doClear(); }); } },
      { text: t('clearNoExport'), style: 'destructive', onPress: doClear },
      { text: t('cancel'), style: 'cancel' },
    ]);
  };

  const ok = measurements.filter((m) => m.result.ok);
  const spec = useMemo(() => {
    const r = selected?.result;
    if (tab !== 'space' || !selected || !r || !r.ok) return null;
    return computeSpectrum(selected.samples, r.direction, r.frequency, r.maxHarmonic);
  }, [selected, tab]);
  const lineB = useMemo(() => {
    const r = selected?.result;
    return tab === 'lines' && selected && r?.ok ? lineFrequencyField(selected.samples, r.frequency) : null;
  }, [selected, tab]);
  // spekter ozadja v isti smeri, prenesen na mrežo spektra meritve
  const bgAmp = useMemo(() => {
    const r = selected?.result;
    if (!spec || !adv || !bg || !r || !r.ok) return undefined;
    const b = computeSpectrum(bg.samples, r.direction, r.frequency, 0);
    return b ? resampleSpectrum(b.freq, b.amp, spec.freq) : undefined;
  }, [spec, adv, bg, selected]);
  const res = selected?.result;
  // --- ozadje kot črta na grafih (samo v naprednem načinu, kjer se tudi posname)
  const bgOn = adv ? bg : null;
  // periodični del ozadja pri isti frekvenci kot meritev
  // (pred prvim izračunom, npr. po »Počisti«, velja frekvenca prejšnjega)
  const bgNominal = !res?.ok || !selected ? (liveF?.arg === nomArg && (typeof nomArg === 'number' || Array.isArray(nomArg)) ? liveF.nominal : null)
    : typeof selected.nominal === 'object' && !Array.isArray(selected.nominal) ? Math.round(res.frequency * 4) / 4 : res.nominal;
  const bgField = useMemo(() => {
    if (!bgOn || bgNominal == null) return null;
    const r = analyze(bgOn.samples, 'auto', bgNominal);
    return r.ok ? backgroundField(r) : null;
  }, [bgOn, bgNominal]);
  const bgLines = useMemo(() => {
    if (!bgField || !res?.ok) return null;
    const b = backgroundIn(bgField, res.direction);
    const a1 = res.harmonics[0].amp;
    return { ...b, pct: new Map([...b.amp].map(([n, a]) => [n, (100 * a) / a1])) };
  }, [bgField, res]);
  // senzor: nihanje ozadja na posamezni osi (vrh sinusa z enako RMS)
  const bgBand = bgOn ? {
    a: Math.SQRT2 * covRms(bgOn.cov, pd ?? [1, 0, 0]),
    x: Math.sqrt(2 * bgOn.cov[0]), y: Math.sqrt(2 * bgOn.cov[1]), z: Math.sqrt(2 * bgOn.cov[2]),
  } : null;
  const span = Math.max(0.25, nominal * 0.005);

  // strip with the live values and chips of the saved measurements: shown on several tabs
  const liveBar = liveMeas && (
    // trak čez celo širino; stolpci stalne širine, da besedilo ne skače
    <Pressable onPress={() => setViewLive(true)} style={[st.liveBar, showingLive && st.liveBarOn]}>
      {(() => {
        const r = liveMeas.result;
        const col = showingLive ? C.onAccent : C.text;
        const cells = [
          r.ok ? `${fmt(r.frequency, 2)} Hz` : '–',
          r.ok ? `THD ${fmt(r.thdF, 1)} %` : 'THD –',
          r.ok ? `CF ${fmt(r.crest, 2)}` : 'CF –',
        ];
        return (
          <>
            <Text numberOfLines={1} style={[st.liveBarText, st.liveBarHead, { color: col }]}>{liveMode ? '● ' : '❚❚ '}{t('live')}</Text>
            {cells.map((c, i) => (
              <Text key={i} numberOfLines={1} style={[st.liveBarText, st.liveBarCell, i === 1 && { flex: 1.25 }, { color: col }]}>{c}</Text>
            ))}
          </>
        );
      })()}
    </Pressable>
  );
  const chips = (
    <View style={[st.chips, { marginBottom: 0 }]}>
      {liveMeas && (
        <Pressable onPress={() => setViewLive(true)} style={[st.chip, showingLive && st.chipOn]}>
          <Text style={[st.chipText, showingLive && { color: C.onAccent, fontWeight: '600' }]}>{t('live')}</Text>
        </Pressable>
      )}
      {measurements.map((m) => {
        const on = !showingLive && selected?.id === m.id;
        return (
          <Pressable
            key={m.id}
            onPress={() => { setSelectedId(on ? null : m.id); setViewLive(false); }}
            style={[st.chip, on && st.chipOn]}
          >
            <Text style={[st.chipText, on && { color: C.onAccent, fontWeight: '600' }]}>{labelOf(m)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <SafeAreaView style={st.safe} edges={['top', 'left', 'right']}>
      <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
      <MainScroll>
        <View style={st.headRow}>
          <Image source={LOGO[theme]} style={[st.logo, width < 340 && { width: 130, height: 130 / 8.68 }]} resizeMode="contain" accessibilityLabel="Intogrid" />
          <View style={st.headBtns}>
          <Pressable onPress={() => setInfoOpen(true)} style={st.themeBtn} accessibilityLabel="Info">
            <Text style={[st.headIcon, { fontWeight: '700', fontStyle: 'italic' }]}>i</Text>
          </Pressable>
          <Pressable onPress={() => setTheme(theme === 'dark' ? 'light' : 'dark')} style={st.themeBtn} accessibilityLabel="Tema">
            {/* U+FE0E: iPhone draws a plain character in the text colour, not a colour emoji */}
            <Text style={st.headIcon}>{(theme === 'dark' ? '☀' : '☾') + '\uFE0E'}</Text>
          </Pressable>
          <View style={st.langSeg}>
            {(['sl', 'en'] as Lang[]).map((l) => (
              <Pressable key={l} onPress={() => setLang(l)} style={[st.langItem, lang === l && st.segOn]}>
                <Text style={[st.segText, st.langText, lang === l && st.segTextOn]}>{l.toUpperCase()}</Text>
              </Pressable>
            ))}
          </View>
          </View>
        </View>
        <Text style={st.h2}>{t('title')}</Text>
        <Text style={st.sub}>{t('subtitle')}</Text>
        <TabBar tab={tab} onChange={setTab} dot={rail?.on ? 'rail' : null} />
        {tab === 'measure' && (
          <View style={{ marginBottom: 14 }}>
            <Seg options={['basic', 'adv'] as ('basic' | 'adv')[]} value={adv ? 'adv' : 'basic'} onChange={(v) => setAdv(v === 'adv')} labels={(v) => (v === 'adv' ? t('modeAdv') : t('modeBasic'))} />
            {resetNote && (
              <Pressable onPress={() => setResetNote(null)} style={st.noteBox}>
                <Text style={st.noteText}>ⓘ {resetNote}</Text>
              </Pressable>
            )}
          </View>
        )}

        <Modal visible={infoOpen} transparent animationType="fade" onRequestClose={() => setInfoOpen(false)} supportedOrientations={['portrait', 'landscape']}>
          <View style={st.modalBack}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setInfoOpen(false)} />
            <View style={st.modalCard}>
              <ScrollView showsVerticalScrollIndicator>
                <Image source={LOGO[theme]} style={[st.logo, { marginBottom: 6 }]} resizeMode="contain" />
                <Text style={st.cardTitle}>{t('title')}</Text>
                <Text style={[st.dim, { marginTop: 2 }]}>{t('infoVersion', { v: APP_VERSION })}</Text>
                {(['infoAuthor', 'infoPurpose', 'infoMethod', 'infoLimits', 'infoSafety', 'infoPrivacy'] as const).map((k) => (
                  <View key={k} style={{ marginTop: 14 }}>
                    <Text style={st.label}>{t(`${k}H`)}</Text>
                    <Text style={[st.text, { lineHeight: 20 }]}>{t(k)}</Text>
                  </View>
                ))}
                <View style={{ marginTop: 14 }}>
                  <Text style={st.label}>{t('sourcesH')}</Text>
                  <Pressable onPress={() => Linking.openURL(ICNIRP_URL)} hitSlop={6}><Text style={st.link}>ICNIRP 2010 – Guidelines for limiting exposure to time-varying electric and magnetic fields (1 Hz – 100 kHz) ↗</Text></Pressable>
                  <Pressable onPress={() => Linking.openURL(EU_URL)} hitSlop={6} style={{ marginTop: 6 }}><Text style={st.link}>{t('euDirective')} ↗</Text></Pressable>
                </View>
                <View style={{ height: 16 }} />
                <Btn title={t('close')} kind="ghost" onPress={() => setInfoOpen(false)} />
              </ScrollView>
            </View>
          </View>
        </Modal>

        <Modal visible={archOpen} transparent animationType="fade" onRequestClose={() => setArchOpen(false)} supportedOrientations={['portrait', 'landscape']}>
          <View style={st.modalBack}>
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setArchOpen(false)} />
            <View style={[st.modalCard, { height: '88%' }]}>
              <View style={[st.row, { justifyContent: 'space-between' }]}>
                <Text style={st.cardTitle}>{t('archTitle')}</Text>
                <Pressable onPress={() => setArchOpen(false)} hitSlop={10}><Text style={[st.text, { fontSize: 20 }]}>✕</Text></Pressable>
              </View>
              <Text style={[st.dim, { marginTop: 2 }]}>{t('archCount', { n: archive.length })}</Text>
              <TextInput
                value={archQuery}
                onChangeText={setArchQuery}
                placeholder={t('archSearch')}
                placeholderTextColor={C.dim}
                style={[st.nameInput, { marginTop: 10 }]}
                autoCorrect={false}
              />
              <ScrollView style={{ flex: 1, marginTop: 10 }} showsVerticalScrollIndicator keyboardShouldPersistTaps="handled">
                {archShown.length === 0 && <Text style={st.dim}>{archive.length ? t('archNoMatch') : t('archEmpty')}</Text>}
                {archShown.map((e) => (
                  <View key={e.id} style={st.archRow}>
                    <Text style={st.dim}>{fmtDateTime(e.ts)}</Text>
                    <Text style={[st.text, { fontWeight: '600', fontSize: 15, marginTop: 2 }]}>{archEntryLabel(e)}</Text>
                    <Text style={[st.dim, { marginTop: 2 }]}>
                      {e.f != null ? `${fmt(e.f, 2)} Hz · THD ${fmt(e.thd ?? 0, 1)} % · RMS ${fmt(e.rms ?? 0, 1)} µT` : '–'}
                    </Text>
                    <View style={[st.row, { gap: 18, marginTop: 8 }]}>
                      <Pressable onPress={() => archOpenEntry(e)} hitSlop={6}><Text style={st.archAct}>{t('archOpenBtn')}</Text></Pressable>
                      <Pressable onPress={() => archShareCsv([e])} hitSlop={6} disabled={archBusy}><Text style={st.archAct}>CSV</Text></Pressable>
                      <Pressable onPress={() => archPdf([e])} hitSlop={6} disabled={archBusy || pdfBusy}><Text style={st.archAct}>PDF</Text></Pressable>
                      <View style={{ flex: 1 }} />
                      <Pressable onPress={() => archDelete(e)} hitSlop={6}><Text style={[st.archAct, { color: C.danger }]}>{t('archDeleteBtn')}</Text></Pressable>
                    </View>
                  </View>
                ))}
              </ScrollView>
              <View style={{ marginTop: 10, gap: 8 }}>
                <Btn
                  title={archQuery.trim() ? t('archCsvShown', { n: archShown.length }) : t('archCsvAll', { n: archShown.length })}
                  kind="ghost"
                  disabled={archBusy || !archShown.length}
                  onPress={() => archShareCsv(archShown)}
                />
                <Btn
                  title={archQuery.trim() ? t('archPdfShown', { n: archShown.length }) : t('archPdfAll', { n: archShown.length })}
                  kind="ghost"
                  disabled={archBusy || pdfBusy || !archShown.length}
                  onPress={() => archPdf(archShown)}
                />
                <View style={[st.row, { gap: 8 }]}>
                  <View style={{ flex: 1 }}><Btn title={t('archBackup')} kind="ghost" disabled={archBusy || !archive.length} onPress={archBackup} /></View>
                  <View style={{ flex: 1 }}><Btn title={t('archImport')} kind="ghost" disabled={archBusy} onPress={archImport} /></View>
                </View>
                {(archBusy || pdfBusy) && <Text style={[st.dim, { textAlign: 'center' }]}>{t('archWorking')}</Text>}
              </View>
            </View>
          </View>
        </Modal>

        {tab === 'measure' && (
          <>
            <Card title={t('sensor')} right={<Text style={st.dim}>{liveRate ? `µT · ${fmt(liveRate, 1)} Hz` : 'µT'}</Text>}>
              {available === false ? (
                <Text style={st.dim}>{t('noSensor')}</Text>
              ) : (
                <>
                  <LivePlot samples={live} auto={liveAuto} width={chartW} height={150} show={showAxes} zoom={zoom} offset={liveOffset} decimalComma={lang === 'sl'} bg={bgBand} />
                  <View style={[st.liveRow, { flexWrap: 'nowrap', gap: GAP, marginTop: 16 }]}>
                    {(['x', 'y', 'z'] as LiveAxis[]).map(axisChip)}
                  </View>
                  <View style={[st.liveRow, { flexWrap: 'nowrap', gap: GAP }]}>
                    {axisChip('a')}
                    <Pressable onPress={showAllAxes} style={[st.axisChip, { width: colW, alignItems: 'center' }, allShown ? { borderColor: C.text } : [st.axisChipOff, { borderColor: C.text + '55' }]]}>
                      <Text style={[st.axisChipText, { color: allShown ? C.text : C.dim }]}>{t('showAll')}</Text>
                    </Pressable>
                  </View>
                  {showAxes.a && (
                    <Text style={[st.dim, { marginTop: 4 }]}>{t('autoHint')}{autoAxisName ? ` (${t('mostly', { a: autoAxisName })})` : ''}.</Text>
                  )}
                  {liveMode && sensorMode && (
                    <Text style={[st.dim, { marginTop: 4 }, sensorMode.attenuated && sensorMode.hurts && { color: C.warn }]}>
                      {t('sensorMode')}: <Text style={{ fontWeight: '700', color: sensorMode.attenuated && sensorMode.hurts ? C.warn : C.text }}>{sensorMode.attenuated ? t('modeAttenuated') : t('modeNormal')}</Text>
                      {` (${fmt(sensorMode.fs, 1)} Hz${liveMeas?.result.ok ? ` · ${t('noiseShort')} ${fmt(liveMeas.result.quality.noise, 3)} µT` : ''})`}
                      {/* pri ~50 Hz vzorčenju se 50 Hz preslika blizu 0 Hz: glajenje ga ne oslabi */}
                      {sensorMode.attenuated && sensorMode.hurts ? `. ${t('attenuatedHint')}` : ''}
                    </Text>
                  )}
                  {adv && (<>
                  <Text style={st.label}>{t('sensorWin')}</Text>
                  <Seg options={SENSOR_WINDOWS} value={sensorWin} onChange={setSensorWin} labels={(v) => `${v} s`} />
                  {sensorWin > 3 && <Text style={[st.dim, { marginTop: 4 }]}>{t('sensorWinHint')}</Text>}
                  </>)}
                  {adv && (<>
                  <View style={[st.liveRow, { flexWrap: 'nowrap', gap: GAP }]}>
                    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Pressable onPress={() => setZoomIdx((i) => Math.max(0, i - 1))} style={[st.zoomBtn, zoomIdx === 0 && { opacity: 0.4 }]}>
                      <Text style={st.zoomBtnText}>−</Text>
                    </Pressable>
                    <Text style={st.zoomText}>×{lang === 'sl' ? String(zoom).replace('.', ',') : zoom}</Text>
                    <Pressable onPress={() => setZoomIdx((i) => Math.min(ZOOMS.length - 1, i + 1))} style={[st.zoomBtn, zoomIdx === ZOOMS.length - 1 && { opacity: 0.4 }]}>
                      <Text style={st.zoomBtnText}>+</Text>
                    </Pressable>
                    </View>
                    <Pressable
                      onPress={centerAxis}
                      disabled={!singleAxis}
                      style={[st.centerBtn, liveOffset != null && st.centerBtnOn, !singleAxis && { opacity: 0.35 }]}
                    >
                      <Text style={[st.zoomBtnText, { fontSize: 14 }, liveOffset != null && { color: C.onAccent }]}>
                        {liveOffset != null ? t('zero', { v: fmt(liveOffset, 1) }) : t('center')}
                      </Text>
                    </Pressable>
                  </View>
                  <Text style={st.label}>{t('sampling')}</Text>
                  {Platform.OS === 'ios' ? (
                    <Text style={[st.dim, { marginTop: 4 }]}>{t('samplingIos')}</Text>
                  ) : (<>
                    <Seg
                      options={['uniform', 'random'] as ('uniform' | 'random')[]}
                      value={randomSampling ? 'random' : 'uniform'}
                      onChange={(v) => setRandomSampling(v === 'random')}
                      labels={(v) => (v === 'uniform' ? t('samplingUniform') : t('samplingRandom'))}
                    />
                    <Text style={[st.dim, { marginTop: 4 }]}>{t('samplingNote')}</Text>
                  </>)}
                  {!singleAxis && (
                    <Text style={[st.dim, { marginTop: 4 }]}>{t('centerHint')}</Text>
                  )}
                  </>)}
                </>
              )}
            </Card>

            <Card title={t('measurement')}>
              <Text style={st.label}>{t('conductor')}</Text>
              <Seg options={['L1', 'L2', 'L3', 'N'] as PhaseLabel[]} value={phase} onChange={setPhase} />
              {/* poljubna merilna mesta, npr. na površini ohišja */}
              {adv && (<>
              <View style={{ height: 6 }} />
              <Seg options={['1', '2', '3', '4'] as PhaseLabel[]} value={phase} onChange={setPhase} />
              </>)}
              <Text style={st.label}>{liveMode ? t('window') : t('duration')}</Text>
              <Seg options={DURATIONS} value={duration} onChange={setDuration} labels={(v) => `${v} s`} />
              <Text style={st.label}>{t('mainsFreq')}</Text>
              {/* izbrani gumb »Poljubno« postane vnosno polje */}
              <View style={st.seg}>
                {((adv ? ['auto', 50, 60, 'vfd', 'p'] : ['auto', 50, 60]) as FreqMode[]).map((o) => {
                  const on = o === freqMode;
                  if (o === 'p' && on) {
                    return (
                      <View key="p" style={[st.segItem, st.segOn, st.segInputItem, customFreq !== '' && !customOk && { borderColor: C.danger }]}>
                        <TextInput
                          value={customFreq}
                          onChangeText={setCustomFreq}
                          keyboardType="decimal-pad"
                          selectTextOnFocus
                          autoFocus
                          style={st.segInput}
                        />
                        <Text style={[st.segText, { fontSize: 11 }]}>Hz</Text>
                      </View>
                    );
                  }
                  return (
                    <Pressable key={String(o)} onPress={() => setFreqMode(o)} style={[st.segItem, on && st.segOn]}>
                      <Text style={[st.segText, on && st.segTextOn]}>
                        {o === 'p' ? t('customShort') : o === 'auto' ? (adv ? t('autoShort') : t('auto')) : o === 'vfd' ? t('vfdShort') : `${o}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {freqMode === 'auto' && (
                <Text style={[st.dim, { marginTop: 4 }]}>
                  {res && res.ok && res.autoDetected
                    ? t('detected', { f: fmt(res.frequency, 2), n: fmt(res.nominal, res.nominal % 1 ? 1 : 0) })
                    : t('choiceAmong', { list: AUTO_FREQS.map((f) => fmt(f, f % 1 ? 1 : 0)).join(', ') })}
                </Text>
              )}
              {freqMode === 'vfd' && (
                <Text style={[st.dim, { marginTop: 4 }]}>
                  {res && res.ok && res.altFrequency
                    ? t('vfdAlt', { f: fmt(Math.min(res.frequency, res.altFrequency), 2), g: fmt(Math.max(res.frequency, res.altFrequency), 2) })
                    : res && res.ok && res.bandMax
                    ? t('vfdDetected', { f: fmt(res.frequency, 2), a: fmt(VFD_RANGE.lo, 0), b: fmt(res.bandMax, 0) })
                    : t('vfdInfo', { a: fmt(VFD_RANGE.lo, 0) })}
                </Text>
              )}
              {freqMode === 'p' && (
                <Text style={[st.dim, { marginTop: 4 }]}>
                  {customOk ? t('searching', { a: fmt(nominal - span, 2), b: fmt(nominal + span, 2) }) : t('enterFreq')}
                </Text>
              )}
              <Text style={st.label}>{t('nameLabel')}</Text>
              <TextInput
                value={measName}
                onChangeText={setMeasName}
                placeholder={t('namePh')}
                placeholderTextColor={C.dim}
                style={st.nameInput}
                maxLength={40}
                returnKeyType="done"
              />
              <View style={{ height: 14 }} />
              {liveMode ? (
                <>
                  <View style={st.progress}><View style={[st.progressBar, { width: `${Math.min(100, liveFill * 100)}%` }]} /></View>
                  <Text style={st.dim}>
                    {liveFill < 0.97
                      ? t('liveFilling', { a: fmt(liveFill * duration, 0), b: duration })
                      : t('liveFull', { b: duration })}
                    {' '}{t('afterMove')}
                  </Text>
                  <View style={{ height: 8 }} />
                  <View style={st.row}>
                    <View style={{ flex: 1 }}><Btn title={t('clear')} kind="ghost" onPress={clearLive} /></View>
                    <View style={{ width: 8 }} />
                    <View style={{ flex: 1 }}><Btn title={t('stop')} kind="danger" onPress={toggleLive} /></View>
                  </View>
                </>
              ) : recProgress !== null ? (
                <>
                  <View style={st.progress}><View style={[st.progressBar, { width: `${Math.min(100, recProgress * 100)}%` }]} /></View>
                  <Text style={st.dim}>{t('measuring', { a: fmt(recProgress * duration, 0), b: duration })}</Text>
                  <View style={{ height: 8 }} />
                  <Btn title={t('cancel')} kind="ghost" onPress={cancel} />
                </>
              ) : (
                <View style={st.row}>
                  <View style={{ flex: 1.2 }}><Btn title={t('live')} onPress={toggleLive} disabled={!available || busy || (freqMode === 'p' && !customOk)} /></View>
                  <View style={{ width: 8 }} />
                  <View style={{ flex: 1.2 }}><Btn title={busy ? t('computing') : t('measureN', { d: duration })} kind="ghost" onPress={start} disabled={!available || busy || (freqMode === 'p' && !customOk)} /></View>
                  <View style={{ width: 8 }} />
                  <View style={{ flex: 1 }}><Btn title={t('demo')} kind="ghost" onPress={demo} disabled={busy} /></View>
                </View>
              )}
              {/* ozadje: posname se posebej, potem ostane kot črta na grafih */}
              {adv && available && recProgress === null && (
                <>
                  <Text style={[st.label, { marginTop: 18 }]}>{t('bgLevel')}</Text>
                  {bgProgress !== null ? (
                    <>
                      <View style={st.progress}><View style={[st.progressBar, { width: `${Math.min(100, bgProgress * 100)}%` }]} /></View>
                      <Text style={[st.dim, { marginBottom: 8 }]}>{t('bgRecording', { a: fmt(Math.min(1, bgProgress) * bgSeconds, 0), b: bgSeconds })}</Text>
                      <Btn title={t('cancel')} kind="ghost" onPress={cancelBg} />
                    </>
                  ) : bg ? (
                    <View style={st.row}>
                      <View style={{ flex: 1 }}><Btn title={t('bgAgain')} kind="ghost" onPress={startBg} /></View>
                      <View style={{ width: 8 }} />
                      <View style={{ flex: 1 }}><Btn title={t('bgDelete')} kind="danger" onPress={() => setBg(null)} /></View>
                    </View>
                  ) : (
                    <Btn title={t('bgRecord', { d: bgSeconds })} kind="ghost" onPress={startBg} />
                  )}
                  {bgProgress === null && (
                    <Text style={[st.dim, { marginTop: 6 }]}>
                      {bg ? t('bgActive', { t: `${pad2(new Date(bg.ts).getHours())}:${pad2(new Date(bg.ts).getMinutes())}`, v: fmt(bg.level, 2) }) : t('bgHint')}
                    </Text>
                  )}
                </>
              )}
            </Card>
          </>
        )}

        {tab !== 'rail' && tab !== 'cable' && liveBar}
        {/* other tabs: which measurement is shown, and Start when live measurement is off */}
        {(tab === 'field' || tab === 'space' || tab === 'lines') && measurements.length > 0 && <View style={{ marginBottom: 14 }}>{chips}</View>}
        {(tab === 'field' || tab === 'space' || tab === 'lines') && !liveMode && recProgress === null && available && (
          <View style={{ marginBottom: 14 }}><Btn title={t('live')} onPress={toggleLive} disabled={busy || (freqMode === 'p' && !customOk)} /></View>
        )}

        {tab === 'measure' && (available !== false || measurements.length > 0 || archive.length > 0) && (
          <Card
            title={t('savedTitle')}
            right={
              <Pressable onPress={() => setArchOpen(true)} hitSlop={8} style={st.archBtn}>
                <Text style={st.archBtnText}>{t('archBtn', { n: archive.length })}</Text>
              </Pressable>
            }
          >
            {chips}
            <Text style={[st.dim, { marginTop: measurements.length ? 8 : 0 }]}>{measurements.length ? t('savedHint') : t('savedEmpty')}</Text>
          </Card>
        )}

        {tab !== 'rail' && tab !== 'cable' && selected && res && !res.ok && (
          <Card title={`${t('result')} · ${labelOf(selected)}`}>
            <Text style={st.warn}>{msgText(res.error)}</Text>
            {!showingLive && (
              <>
                <View style={{ height: 10 }} />
                <Btn title={t('remove')} kind="danger" onPress={() => remove(selected.id)} />
              </>
            )}
          </Card>
        )}

        {tab !== 'rail' && tab !== 'cable' && selected?.demo && res?.ok && (
          <View style={st.demoBanner}>
            <Text style={st.demoTitle}>DEMO</Text>
            <Text style={st.demoText}>{t('demoBanner')}</Text>
          </View>
        )}

        {tab === 'measure' && selected && res && res.ok && (
          <>
            <Card title={`${t('waveform')} · ${labelOf(selected)}`} right={<Text style={st.dim}>{`${res.nSamples} ${t('samplesShort')} · ${fmt(res.duration, 0)} s`}</Text>}>
              <WaveformPlot
                series={[
                  ...(bgLines ? [{ waveform: bgLines.waveform, color: C.text, width: 1.6, dash: '5,4' }] : []),
                  ...(avgOn && avg && showingLive ? [{ waveform: avg.w, color: C.text, width: 1.4 }] : []),
                  ...(refAvg ? [{ waveform: refAvg, color: C.phases[5], width: 1.6 }] : []),
                  ...(refTrace ? [{ waveform: refTrace, color: C.even, width: 1.6 }] : []),
                  { waveform: res.waveform, color: C.accentText },
                ]}
                shiftFrom={(bgLines ? 1 : 0) + (avgOn && avg && showingLive ? 1 : 0) + (refAvg ? 1 : 0) + (refTrace ? 1 : 0)}
                points={res.points} width={chartW} height={215} frequency={res.frequency} decimalComma={lang === 'sl'} yMax={lockedY ?? undefined}
                stream={adv && showingLive && liveMode && streamOn && live.length ? (() => {
                  // vsak nov vzorec postavimo na njegovo mesto v periodi (faza iz zadnjega izračuna)
                  const pr = res.phaseRef;
                  const tLast = live[live.length - 1].t;
                  const out: { phase: number; value: number; age: number }[] = [];
                  for (const q of live) {
                    const age = (tLast - q.t) / STREAM_SECONDS;
                    if (age > 1) continue;
                    const dt = q.t - pr.tEnd;
                    const c = pr.cycles + pr.freq * dt;
                    out.push({
                      phase: c - Math.floor(c),
                      value: pr.dir[0] * q.x + pr.dir[1] * q.y + pr.dir[2] * q.z - (pr.base + pr.baseSlope * dt),
                      age,
                    });
                  }
                  return out;
                })() : undefined}
              />
              {bgOn && (
                <Text style={[st.dim, { marginTop: 4, color: C.text }]}>
                  {bgLines ? t('bgCurve', { v: fmt(bgLines.peak, bgLines.peak < 10 ? 2 : 1) }) : t('bgNone', { f: fmt(res.nominal, res.nominal % 1 ? 1 : 0) })}
                </Text>
              )}
              {adv && (
                <View style={st.toggleRow}>
                  {showingLive && liveMode && (
                    <View style={st.toggleCol}>
                      <Text style={st.dim} numberOfLines={1}>{t('streamLabel')}</Text>
                      <View style={[st.seg, { padding: 2, marginTop: 4 }]}>
                        {[true, false].map((o) => (
                          <Pressable key={String(o)} onPress={() => setStreamOn(o)} style={[st.linLogItem, o === streamOn && st.segOn]}>
                            <Text style={[st.segText, { fontSize: 13 }, o === streamOn && st.segTextOn]}>{o ? t('on') : t('off')}</Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  )}
                  {adv && (
                    <View style={st.toggleCol}>
                      <Text style={st.dim} numberOfLines={1}>{t('rotCompShort')}</Text>
                      <View style={[st.seg, { padding: 2, marginTop: 4 }]}>
                        {[true, false].map((o) => (
                          <Pressable key={String(o)} onPress={() => setRotComp(o)} style={[st.linLogItem, o === rotComp && st.segOn]}>
                            <Text style={[st.segText, { fontSize: 13 }, o === rotComp && st.segTextOn]}>{o ? t('on') : t('off')}</Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  )}
                </View>
              )}
              {adv && showingLive && liveMode && streamOn && <Text style={[st.dim, { marginTop: 4 }]}>{t('streamHint', { s: STREAM_SECONDS })}</Text>}
              {adv && (!selected.motion || rotComp) && <Text style={[st.dim, { marginTop: 4 }]}>{t(selected.motion ? 'rotCompHint' : 'rotCompNoData')}</Text>}
              <Text style={[st.dim, { marginTop: 4 }]}>{t('waveHint')}</Text>
              {showingLive && liveMode && (
                <>
                <View style={{ height: 8 }} />
                <Btn title={t('save', { p: measName.trim() ? `${phase} · ${measName.trim()}` : phase })} onPress={saveLive} disabled={!liveMeas?.result.ok} />
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 6, gap: 10 }}>
                  <Text style={[st.dim, { flex: 1 }]}>
                    {measurements.length
                      ? `${t('savedList', { list: measurements.map(labelOf).join(', ') })} ${measurements.length < 2 ? t('compareHint') : ''}`
                      : t('compareHint')}
                  </Text>
                  {measurements.length > 0 && (
                    <Pressable onPress={askClearSaved} hitSlop={8}>
                      <Text style={{ color: C.danger, fontWeight: '600' }}>{t('clearSaved')}</Text>
                    </Pressable>
                  )}
                </View>
                </>
              )}
              {/* v osnovnem načinu je navpična os vedno samodejna */}
              {adv && <Text style={st.label}>{t('vAxis')}</Text>}
              {/* 1. vrstica: os (preklop samodejno/zaklenjeno) + shrani krivuljo; 2. vrstica: povprečje + shrani povprečje */}
              {adv && <View style={st.btnRow}>
                <Pressable
                  onPress={() => setLockedY(lockedY != null ? null : waveformRange(res.waveform, res.points))}
                  style={[st.avgBtn, lockedY != null && { borderColor: C.text }]}
                >
                  <Text numberOfLines={1} style={[st.segText, lockedY != null && st.segTextOn]}>
                    {lockedY != null ? `${t('locked')} ±${fmt(lockedY, 0)} µT` : t('autoAxis')}
                  </Text>
                </Pressable>
                {adv && <Pressable
                  onPress={() => setRefTrace(refTrace ? null : [...res.waveform])}
                  style={[st.avgBtn, refTrace && { borderColor: C.even }]}
                >
                  <Text numberOfLines={1} style={[st.segText, refTrace && { color: C.even, fontWeight: '600' }]}>
                    {refTrace ? t('clearTrace') : t('saveTrace')}
                  </Text>
                </Pressable>}
              </View>}
              {adv && <View style={st.btnRow}>
                <Pressable
                  onPress={() => { setAvg(null); setAvgOn((v) => !v); }}
                  style={[st.avgBtn, avgOn && { borderColor: C.text }]}
                >
                  <Text numberOfLines={1} style={[st.segText, avgOn && st.segTextOn]}>
                    {avgOn && avg ? `${t('avgTrace')} (${avg.n})` : t('avgTrace')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setRefAvg(refAvg ? null : avg ? [...avg.w] : null)}
                  disabled={!refAvg && !(avgOn && avg)}
                  style={[st.avgBtn, refAvg && { borderColor: C.phases[5] }, !refAvg && !(avgOn && avg) && { opacity: 0.4 }]}
                >
                  <Text numberOfLines={1} style={[st.segText, refAvg && { color: C.phases[5], fontWeight: '600' }]}>
                    {refAvg ? t('clearAvgTrace') : t('saveAvgTrace')}
                  </Text>
                </Pressable>
              </View>}
              {(refTrace || refAvg) && <Text style={[st.dim, { marginTop: 4 }]}>{t('traceHint')}</Text>}
              {avgOn && <Text style={[st.dim, { marginTop: 4 }]}>{showingLive ? t('avgHint') : t('avgLiveOnly')}</Text>}
              {adv && (<>
              <Text style={st.label}>{t('axis')}</Text>
              <Seg options={['auto', 'x', 'y', 'z'] as AxisChoice[]} value={selected.axis} onChange={setAxis} labels={(v) => (v === 'auto' ? t('auto') : v.toUpperCase())} />
              </>)}
            </Card>

            <Card title={t('params')}>
              <View style={st.metrics}>
                <Metric big label="THD" value={fmt(res.thdF, 1)} unit="%" />
                <Metric big label={t('frequency')} value={fmt(res.frequency, 3)} unit="Hz" />
                <Metric big label={t('crest')} value={fmt(res.crest, 2)} />
                <Metric big label="RMS" value={fmt(res.rms, 1)} unit="µT" />
                {adv && (<>
                <Metric label={t('peak')} value={fmt(res.peak, 1)} unit="µT" />
                <Metric label={t('formFactor')} value={fmt(res.formFactor, 3)} />
                <Metric label={t('thdR')} value={fmt(res.thdR, 1)} unit="%" />
                <Metric label={t('kFactor')} value={fmt(res.kFactor, 2)} />
                <Metric label={t('thdOdd')} value={fmt(res.thdOdd, 1)} unit="%" />
                <Metric label={t('thdEven')} value={fmt(res.thdEven, 2)} unit="%" />
                <Metric label={t('p2p')} value={fmt(res.peakToPeak, 1)} unit="µT" />
                <Metric label={t('nHarm')} value={String(res.maxHarmonic)} />
                </>)}
              </View>
            </Card>

            {adv && showingLive && trend.length > 1 && (
              <Card title={t('trend')} right={<Text style={st.dim}><Text style={{ color: C.accentText, fontWeight: '600' }}>━ RMS µT</Text>{'   '}<Text style={{ color: C.z, fontWeight: '600' }}>━ THD %</Text></Text>}>
                <TrendPlot data={trend} width={chartW} height={140} decimalComma={lang === 'sl'} scale={scales.trend} bgRms={bgOn ? covRms(bgOn.cov, res.direction) : undefined} />
                <LinLog label={t('yScale')} value={scales.trend} onChange={(v) => setScale('trend', v)} />
              </Card>
            )}

            <Card title={t('harmonics')} right={<Text style={st.dim}>{t('pctFund')}</Text>}>
              <HarmonicBars harmonics={res.harmonics} count={barCount} width={chartW} height={150} scale={scales.harm} decimalComma={lang === 'sl'} bg={bgLines?.pct} />
              <LinLog label={t('yScale')} value={scales.harm} onChange={(v) => setScale('harm', v)} />
              <View style={st.legendRow}>
              <View style={[st.legend, { flex: 1 }]}>
                <Text style={{ color: C.odd }}>{t('odd')}</Text>
                <Text style={{ color: C.even }}>{t('even')}</Text>
                <Text style={{ color: C.text }}>{t('triplen')}</Text>
                <Text style={{ color: C.faded }}>{t('faded')}</Text>
                {bgLines && <Text style={{ color: C.text }}>{t('bgBars')}</Text>}
              </View>
                {/* rdeča zvezdica: izračunanih je manj harmonikov, kot jih prikazuje graf; vedno izrisana, da nič ne skače */}
                <Text style={{ color: C.danger, fontWeight: '700', fontSize: 18, width: 12, textAlign: 'right', marginTop: 4, opacity: res.maxHarmonic < barCount ? 1 : 0 }}>*</Text>
              </View>
              <Text style={st.label}>{t('barsUpTo')}</Text>
              <Seg options={[10, 20, 40]} value={barCount} onChange={setBarCount} />
              {adv && (<>
              <View style={st.tableHead}>
                <Text style={[st.th, { flex: 0.6 }]}>n</Text>
                <Text style={st.th}>Hz</Text>
                <Text style={st.th}>%</Text>
                <Text style={st.th}>µT</Text>
                <Text style={st.th}>{t('phaseCol')}</Text>
              </View>
              {res.harmonics
                .filter((h) => h.n <= harmCount)
                .map((h) => (
                  <View key={h.n} style={[st.tr, !h.significant && { opacity: 0.45 }]}>
                    <Text style={[st.td, { flex: 0.6 }]}>{h.n}</Text>
                    <Text style={st.td}>{fmt(h.n * res.frequency, 0)}</Text>
                    <Text style={st.td}>{fmt(h.pct, h.pct < 10 ? 2 : 1)}</Text>
                    <Text style={st.td}>{fmt(h.amp / Math.SQRT2, 2)}</Text>
                    <Text style={st.td}>{h.n === 1 ? '0°' : `${fmt(h.phaseDeg, 0)}°`}</Text>
                  </View>
                ))}
              <Text style={st.label}>{t('showUpTo')}</Text>
              <Seg options={[10, 20, 40]} value={harmCount} onChange={setHarmCount} />
              </>)}
              <Text style={[st.dim, { marginTop: 6 }]}>{t('harmNote')}</Text>
            </Card>

            <Card title={adv ? t('quality') : t('warnings')}>
              {adv && (<>
              <View style={st.metrics}>
                <Metric label={t('sampleRate')} value={fmt(res.sampleRate, 2)} unit="Hz" />
                <Metric label={t('coverage')} value={fmt(res.quality.coverage * 100, 0)} unit="%" />
                <Metric label={t('r2')} value={fmt(res.quality.r2, 4)} />
                <Metric label={t('noise')} value={fmt(res.quality.noise, 2)} unit="µT" />
                <Metric label={t('drift')} value={res.quality.tracked ? fmt(res.quality.driftCycles * 360, 1) : '–'} unit={res.quality.tracked ? '°' : ''} />
                <Metric label={t('staticField')} value={fmt(res.staticField, 0)} unit="µT" />
              </View>
              <Text style={[st.dim, { marginTop: 6 }]}>
                {t('direction')}: [{res.direction.map((v) => fmt(v, 2)).join('; ')}]
              </Text>
              {res.motion && (
                <Text style={[st.dim, { marginTop: 4 }]}>
                  {t('motionInfo', { deg: fmt(res.motion.maxDeg, 1), ut: fmt(res.motion.rotField, 2), a: fmt(res.motion.accRms, 2) })}
                </Text>
              )}
              </>)}
              {/* stalna višina, da kartica ne skače, ko se opozorila spreminjajo */}
              <ScrollView style={st.warnBox} nestedScrollEnabled>
                {adv && bg && res.resultant / bg.level < 3 && (
                  <Text style={st.warn}>⚠ {t('bgWarn', { r: fmt(res.resultant / bg.level, 1) })}</Text>
                )}
                {res.quality.warnings.length ? (
                  res.quality.warnings.map((w, i) => (
                    <Text key={i} style={st.warn}>⚠ {msgText(w)}</Text>
                  ))
                ) : (
                  <Text style={[st.dim, { marginTop: 8 }]}>{t('noWarnings')}</Text>
                )}
              </ScrollView>
              <View style={{ height: 10 }} />
              <View style={[st.row, { gap: 10 }]}>
                <View style={{ flex: 1 }}><Btn title={measurements.length ? t('shareCsvN', { n: measurements.length }) : t('shareCsv')} kind="ghost" onPress={() => shareCsv(selected)} /></View>
                <View style={{ flex: 1 }}><Btn title={pdfBusy ? t('archWorking') : measurements.length ? t('pdfN', { n: measurements.length }) : t('pdf')} kind="ghost" disabled={pdfBusy || !measurements.length} onPress={sharePdf} /></View>
              </View>
              {!measurements.length && <Text style={[st.dim, { marginTop: 4, textAlign: 'right' }]}>{t('pdfNeedSaved')}</Text>}
              {!showingLive && (
                <View style={{ marginTop: 10 }}><Btn title={t('remove')} kind="danger" onPress={() => remove(selected.id)} /></View>
              )}
            </Card>
          </>
        )}

        {tab === 'field' && selected && res && res.ok && (
          <Card title={t('fieldCard')}>
            {(() => {
              const r = parseFloat(distText.replace(',', '.'));
              const rOk = Number.isFinite(r) && r > 0 && r < 1000;
              const amps = rOk ? 0.05 * r * res.resultant : null; // I = 2π·r·B/µ0
              const pctTxt = (x: number) => (x < 0.001 ? '< 0,1' : fmt(x * 100, x < 0.1 ? 1 : 0));
              return (
                <>
                  <View style={st.metrics}>
                    <Metric big label={t('resultant')} value={fmt(res.resultant, 1)} unit="µT" />
                    <Metric big label={t('currentEst')} value={amps == null ? '–' : fmt(amps, amps < 10 ? 2 : amps < 100 ? 1 : 0)} unit="A" />
                  </View>
                  {adv && bg && (
                    <View style={st.metrics}>
                      <Metric label={t('bgLevel')} value={fmt(bg.level, 2)} unit="µT" />
                      <Metric label={t('bgRatio')} value={fmt(res.resultant / bg.level, 1)} unit="×" />
                    </View>
                  )}
                  <Text style={st.label}>{t('distance')}</Text>
                  <View style={[st.freqBox, { alignSelf: 'flex-start', marginLeft: 0 }]}>
                    <TextInput
                      value={distText}
                      onChangeText={setDistText}
                      keyboardType="decimal-pad"
                      style={st.freqInput}
                    />
                    <Text style={st.dim}>cm</Text>
                  </View>
                  <Text style={[st.dim, { marginTop: 6 }]}>{t('currentNote')}</Text>
                  {/* izpostavljenost: privzeto skrito, razpre se s tapom */}
                  <Pressable onPress={() => setExpOpen((v) => !v)} hitSlop={6}>
                    <Text style={[st.label, { fontWeight: '600' }]}>{expOpen ? '▾ ' : '▸ '}{t('exposure')}</Text>
                  </Pressable>
                  {expOpen && (<>
                  <View style={st.metrics}>
                    <Metric label={t('expPublic', { b: fmt(icnirpRef(res.frequency, false), 0) })} value={pctTxt(res.exposure.public)} unit="%" />
                    <Metric label={t('expOcc', { b: fmt(icnirpRef(res.frequency, true), 0) })} value={pctTxt(res.exposure.occupational)} unit="%" />
                  </View>
                  <Text style={[st.dim, { marginTop: 4 }]}>{t('exposureNote')}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginTop: 6 }}>
                    <Pressable onPress={() => Linking.openURL(ICNIRP_URL)} hitSlop={6}><Text style={st.link}>ICNIRP 2010 (PDF) ↗</Text></Pressable>
                    <Pressable onPress={() => Linking.openURL(EU_URL)} hitSlop={6}><Text style={st.link}>{t('euDirective')} ↗</Text></Pressable>
                  </View>
                  </>)}
                </>
              );
            })()}
          </Card>
        )}

        {tab === 'space' && (
          <LiveSpace
            active={liveMode && (showingLive || !selected)}
            source={anaRef}
            nominal={typeof nomArg === 'object' && !Array.isArray(nomArg) ? null : nomArg}
            known={liveF?.arg === nomArg ? liveF.f : null}
            full={(res?.ok && res.space) || null}
            fullFrom={selected?.samples[0]?.t ?? 0}
            bg={bgField}
            width={chartW}
            theme={theme}
          />
        )}

        {tab === 'space' && res?.ok && spec && (
          <Card title={t('spectrum')} right={<Text style={st.dim}>µT RMS</Text>}>
            <SpectrumPlot {...spec} width={chartW} height={190} decimalComma={lang === 'sl'} bgAmp={bgAmp} scale={scales.spec} />
            <LinLog label={t('yScale')} value={scales.spec} onChange={(v) => setScale('spec', v)} />
            <View style={st.legend}>
              <Text style={{ color: C.odd }}>{t('specOdd')}</Text>
              <Text style={{ color: C.even }}>{t('specEven')}</Text>
              {bgAmp && <Text style={{ color: C.text }}>{t('specBg')}</Text>}
            </View>
            <Text style={[st.dim, { marginTop: 6 }]}>{t('specNote', { f: fmt(spec.fsHalf, 1) })}</Text>
            {/* razlaga preslikave z dejanskimi številkami te meritve */}
            <Pressable onPress={() => setAliasOpen((v) => !v)} hitSlop={6} style={{ marginTop: 8 }}>
              <Text style={st.link}>{aliasOpen ? '▾ ' : '▸ '}{t('aliasH', { h: fmt(spec.fsHalf, 0) })}</Text>
            </Pressable>
            {aliasOpen && (() => {
              const fs2 = spec.fsHalf * 2;
              const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => {
                const real = n * res.frequency;
                const k = Math.round(real / fs2);
                return { n, real, k, seen: Math.abs(real - k * fs2) };
              });
              return (
                <View style={{ marginTop: 6 }}>
                  <Text style={[st.text, { lineHeight: 20 }]}>{t('aliasText', { fs: fmt(fs2, 1), h: fmt(spec.fsHalf, 1) })}</Text>
                  <View style={[st.tableHead, { marginTop: 8 }]}>
                    <Text style={[st.th, { flex: 0.5 }]}>n</Text>
                    <Text style={[st.th, { flex: 1 }]}>{t('aliasReal')}</Text>
                    <Text style={[st.th, { flex: 1.6 }]}>{t('aliasCalc')}</Text>
                    <Text style={[st.th, { flex: 1 }]}>{t('aliasSeen')}</Text>
                  </View>
                  {rows.map((r) => (
                    <View key={r.n} style={st.tr}>
                      <Text style={[st.td, { flex: 0.5, color: r.n % 2 ? C.odd : C.even }]}>{r.n}</Text>
                      <Text style={[st.td, { flex: 1 }]}>{fmt(r.real, 1)} Hz</Text>
                      <Text style={[st.td, { flex: 1.6 }]}>{r.k === 0 ? '–' : `|${fmt(r.real, 1)} − ${r.k}·${fmt(fs2, 1)}|`}</Text>
                      <Text style={[st.td, { flex: 1 }]}>{fmt(r.seen, 1)} Hz</Text>
                    </View>
                  ))}
                  <Text style={[st.dim, { marginTop: 8 }]}>{t('aliasMore')}</Text>
                  <Pressable onPress={() => Linking.openURL(ALIAS_URL)} hitSlop={6}><Text style={st.link}>Wikipedia: Aliasing ↗</Text></Pressable>
                </View>
              );
            })()}
          </Card>
        )}

        {(tab === 'field' || tab === 'lines') && !selected && (
          <Card title={t(tab === 'field' ? 'fieldCard' : 'lineCard')}><Text style={st.dim}>{t(available === false ? 'noSensor' : liveMode ? 'tabWait' : 'tabNone')}</Text></Card>
        )}

        {tab === 'lines' && (() => {
          const damped = res?.ok ? res.quality.warnings.find((w) => w.key === 'w.attenuated') : undefined;
          return (
            <>
              {damped && <Card title={t('sensorMode')}><Text style={st.warn}>{msgText(damped)}</Text></Card>}
              <LineCard field={lineB} freq={res?.ok ? res.frequency : 50} ratio={(adv && res?.ok && res.space?.ratio) || null} width={chartW} />
            </>
          );
        })()}

        {tab === 'rail' && (available === false
          ? <Card title={t('railCard')}><Text style={st.dim}>{t('noSensor')}</Text></Card>
          : <RailCard rail={rail} onStart={startRail} onStop={stopRail} width={chartW} theme={theme} />)}
        {tab === 'cable' && (available === false
          ? <Card title={t('cableCard')}><Text style={st.dim}>{t('noSensor')}</Text></Card>
          : <CableCard cable={cable} onStart={startCable} onStop={stopCable} width={chartW} theme={theme} />)}

        {tab === 'measure' && ok.length >= 2 && <Compare items={ok} chartW={chartW} onClear={askClearSaved} />}

        <Text style={[st.dim, { textAlign: 'center', marginTop: 8 }]}>{t('footer')}</Text>
        <Text style={[st.dim, { textAlign: 'center', marginTop: 4, fontSize: 11 }]}>{`v${APP_VERSION} · ${BUILD}`}</Text>
      </MainScroll>
    </SafeAreaView>
  );
}

function Compare({ items, chartW, onClear }: { items: Measurement[]; chartW: number; onClear: () => void }) {
  const { t, fmt, lang } = useI18n();
  const [mode, setMode] = useState<'real' | 'norm'>('real');
  const norm = mode === 'norm';
  // skrite krivulje (id meritve); nove meritve so privzeto vidne
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const toggle = (id: number) => setHidden((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // barva po vodniku: L1 rdeča, L2 zelena, L3 oranžna, N modra
  const colorOf = (label: string, i: number) => { const k = ['L1', 'L2', 'L3', 'N', '1', '2', '3', '4'].indexOf(label); return C.phases[k >= 0 ? k : i % C.phases.length]; };
  const rows = items.map((m, i) => ({ m, r: m.result as Extract<AnalysisOutput, { ok: true }>, color: colorOf(m.label, i) }));
  const phases = rows.filter((x) => ['L1', 'L2', 'L3'].includes(x.m.label));
  let imbalance: number | null = null;
  if (phases.length === 3) {
    const v = phases.map((x) => x.r.rms);
    const avg = (v[0] + v[1] + v[2]) / 3;
    imbalance = (100 * Math.max(...v.map((q) => Math.abs(q - avg)))) / avg;
  }
  const shown = rows.filter((x) => !hidden.has(x.m.id));
  const allOn = shown.length === rows.length;
  return (
    <Card title={t('compare')}>
      <Text style={[st.label, { marginTop: 0 }]}>{t('cmpShow')}</Text>
      <View style={[st.chips, { marginBottom: 10 }]}>
        <Pressable onPress={() => setHidden(new Set())} style={[st.chip, allOn && st.chipOn]}>
          <Text style={[st.chipText, allOn && { color: C.onAccent, fontWeight: '600' }]}>{t('cmpAll')}</Text>
        </Pressable>
        {rows.map((x) => {
          const on = !hidden.has(x.m.id);
          return (
            <Pressable key={x.m.id} onPress={() => toggle(x.m.id)} style={[st.chip, { borderColor: on ? x.color : C.border, borderWidth: 1.5 }, !on && { opacity: 0.5 }]}>
              <Text style={[st.chipText, { color: on ? x.color : C.dim, fontWeight: on ? '600' : '400' }]}>{on ? '● ' : '○ '}{measLabel(x.m)}</Text>
            </Pressable>
          );
        })}
      </View>
      {shown.length ? (
        <WaveformPlot
          series={shown.map((x) => {
            // normalizirano: vsaka oblika raztegnjena na RMS najmočnejše prikazane meritve
            const k = norm && x.r.rms > 0 ? Math.max(...shown.map((y) => y.r.rms)) / x.r.rms : 1;
            return { waveform: k === 1 ? x.r.waveform : x.r.waveform.map((v) => v * k), color: x.color };
          })} width={chartW} height={185} frequency={shown[0].r.frequency} decimalComma={lang === 'sl'} />
      ) : (
        <View style={{ height: 185, alignItems: 'center', justifyContent: 'center' }}><Text style={st.dim}>{t('cmpNone')}</Text></View>
      )}
      <Seg options={['real', 'norm'] as ('real' | 'norm')[]} labels={(o) => (o === 'real' ? t('ampReal') : t('ampNorm'))} value={mode} onChange={setMode} />
      {norm && <Text style={[st.dim, { marginTop: 4 }]}>{t('normHint')}</Text>}
      <View style={st.tableHead}>
        <Text style={st.th}>{t('colMeas')}</Text>
        <Text style={st.th}>RMS µT</Text>
        <Text style={st.th}>THD %</Text>
        <Text style={st.th}>{t('colCrest')}</Text>
        <Text style={st.th}>K</Text>
      </View>
      {rows.map((x) => (
        <Pressable key={x.m.id} onPress={() => toggle(x.m.id)} style={[st.tr, hidden.has(x.m.id) && { opacity: 0.4 }]}>
          <Text style={[st.td, { color: x.color }]}>{measLabel(x.m)}</Text>
          <Text style={st.td}>{fmt(x.r.rms, 1)}</Text>
          <Text style={st.td}>{fmt(x.r.thdF, 1)}</Text>
          <Text style={st.td}>{fmt(x.r.crest, 2)}</Text>
          <Text style={st.td}>{fmt(x.r.kFactor, 2)}</Text>
        </Pressable>
      ))}
      {imbalance !== null && (
        <Text style={[st.text, { marginTop: 10 }]}>
          {t('imbalance')}<Text style={{ color: C.accentText }}>{fmt(imbalance, 1)} %</Text>
        </Text>
      )}
      <Text style={[st.dim, { marginTop: 6 }]}>{t('compareNote')}</Text>
      <View style={{ height: 10 }} />
      <Btn title={t('clearCompare')} kind="danger" onPress={onClear} />
    </Card>
  );
}

export default function App() {
  const [lang, setLangState] = useState<Lang>('en');
  const [theme, setThemeState] = useState<Theme>(Appearance.getColorScheme() === 'light' ? 'light' : 'dark');
  // paleta in slogi se zamenjajo pred izrisom
  useMemo(() => {
    applyPalette(theme === 'light' ? LIGHT : DARK);
    st = makeStyles();
  }, [theme]);
  useEffect(() => {
    AsyncStorage.getItem(THEME_KEY)
      .then((v) => { if (v === 'dark' || v === 'light') setThemeState(v); })
      .catch(() => {});
  }, []);
  const setTheme = (th: Theme) => {
    setThemeState(th);
    AsyncStorage.setItem(THEME_KEY, th).catch(() => {});
  };
  // shranjena izbira jezika
  useEffect(() => {
    AsyncStorage.getItem(LANG_KEY)
      .then((v) => { if (v === 'sl' || v === 'en') setLangState(v); })
      .catch(() => {});
  }, []);
  const setLang = (l: Lang) => {
    setLangState(l);
    AsyncStorage.setItem(LANG_KEY, l).catch(() => {});
  };
  const i18n = useMemo(() => makeI18n(lang), [lang]);
  return (
    <SafeAreaProvider>
      <I18nContext.Provider value={i18n}>
        <MainScreen lang={lang} setLang={setLang} theme={theme} setTheme={setTheme} />
      </I18nContext.Provider>
    </SafeAreaProvider>
  );
}

const makeStyles = () => StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  scroll: { paddingTop: 16, paddingHorizontal: PAGE_PAD, paddingBottom: 48, maxWidth: 700, width: '100%', alignSelf: 'center' },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 8 },
  logo: { width: 170, height: 170 / 8.68 },
  headBtns: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  modalBack: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 20 },
  modalCard: { backgroundColor: C.card, borderRadius: 16, borderWidth: 1, borderColor: C.border, padding: 20, maxHeight: '88%', maxWidth: 560, width: '100%', alignSelf: 'center' },
  themeBtn: { width: 32, height: 30, borderRadius: 8, backgroundColor: C.segBg, alignItems: 'center', justifyContent: 'center' },
  langSeg: { flexDirection: 'row', backgroundColor: C.segBg, borderRadius: 8, padding: 2 },
  headIcon: { color: C.text, fontSize: 15, lineHeight: 18, fontWeight: '600' },
  langItem: { paddingVertical: 5, paddingHorizontal: 9, borderRadius: 6 },
  langText: { fontSize: 13, lineHeight: 15.6, fontWeight: '600' },
  h2: { color: C.text, fontSize: 24, fontWeight: '700' },
  sub: { color: C.dim, fontSize: 14, marginTop: 2, marginBottom: 10 },
  card: { backgroundColor: C.card, borderRadius: 14, borderWidth: 1, borderColor: C.border, padding: 14, marginBottom: 14 },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  cardTitle: { color: C.text, fontSize: 17, fontWeight: '600' },
  text: { color: C.text, fontSize: 14 },
  dim: { color: C.dim, fontSize: 12 },
  label: { color: C.dim, fontSize: 12, marginTop: 12, marginBottom: 6 },
  warn: { color: C.warn, fontSize: 13, marginTop: 8, lineHeight: 18 },
  demoBanner: { borderWidth: 2, borderColor: C.warn, borderRadius: 12, padding: 12, marginBottom: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  demoTitle: { color: C.warn, fontSize: 20, fontWeight: '800', letterSpacing: 1 },
  demoText: { color: C.warn, fontSize: 13, lineHeight: 18, flex: 1 },
  warnBox: { height: 150, marginTop: 6, borderTopWidth: 1, borderTopColor: C.border },
  link: { color: C.z, fontSize: 13, marginTop: 8 },
  legendRow: { flexDirection: 'row', alignItems: 'flex-start' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 4, marginTop: 6 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' },
  axisChip: { borderWidth: 1.5, borderRadius: 8, paddingVertical: 6, paddingHorizontal: 8 },
  axisChipOff: { borderColor: C.border, backgroundColor: C.segBg },
  axisChipText: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  zoomBtn: { width: 40, height: 34, borderRadius: 8, backgroundColor: C.btnBg, alignItems: 'center', justifyContent: 'center' },
  zoomBtnText: { color: C.text, fontSize: 20, fontWeight: '600' },
  zoomText: { color: C.text, fontSize: 14, minWidth: 42, textAlign: 'center' },
  centerBtn: { flex: 1, height: 34, borderRadius: 8, paddingHorizontal: 12, backgroundColor: C.btnBg, justifyContent: 'center', alignItems: 'center' },
  centerBtnOn: { backgroundColor: C.accent },
  freqBox: { flexDirection: 'row', alignItems: 'center', marginLeft: 8, borderWidth: 1.5, borderColor: C.accent, borderRadius: 9, paddingHorizontal: 8, height: 38 },
  freqInput: { color: C.text, fontSize: 16, fontWeight: '600', width: 64, paddingVertical: 0, textAlign: 'right', marginRight: 4 },
  row: { flexDirection: 'row', alignItems: 'center' },
  seg: { flexDirection: 'row', backgroundColor: C.segBg, borderRadius: 9, padding: 3 },
  linLogRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 6 },
  toggleRow: { flexDirection: 'row', gap: 12, marginTop: 8 },
  toggleCol: { flex: 1, alignItems: 'flex-start' },
  linLogItem: { paddingVertical: 4, paddingHorizontal: 12, borderRadius: 7, alignItems: 'center' },
  segItem: { flex: 1, paddingVertical: 8, borderRadius: 7, alignItems: 'center' },
  segOn: { backgroundColor: C.segOn },
  // width follows the length of the name, so five names fit on a phone
  tabText: { fontSize: 12.5, lineHeight: 15, fontWeight: '600' },
  cableSay: { color: C.text, fontSize: 17, fontWeight: '600', lineHeight: 23, minHeight: 46, marginBottom: 8 },
  lensPanel: { backgroundColor: C.card, borderTopWidth: 1, borderColor: C.border, padding: 16, paddingBottom: 34 },
  tabItem: { flex: 1, paddingVertical: 10, paddingHorizontal: 4, borderRadius: 7, alignItems: 'center' },
  tabDot: { position: 'absolute', top: 4, right: 4, width: 6, height: 6, borderRadius: 3, backgroundColor: C.accent },
  segText: { color: C.dim, fontSize: 14 },
  segTextOn: { color: C.text, fontWeight: '600' },
  segInputItem: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', overflow: 'hidden', paddingVertical: 6.5, borderWidth: 1.5, borderColor: C.accent },
  segInput: { color: C.text, fontSize: 13, fontWeight: '600', padding: 0, width: 32, textAlign: 'right', marginRight: 2 },
  btn: { backgroundColor: C.accent, borderRadius: 10, paddingVertical: 13, alignItems: 'center' },
  btnGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: C.border },
  btnDanger: { backgroundColor: 'transparent', borderWidth: 1, borderColor: C.dangerBorder },
  btnText: { color: C.onAccent, fontWeight: '700', fontSize: 15 },
  progress: { height: 8, backgroundColor: C.segBg, borderRadius: 4, overflow: 'hidden', marginBottom: 8 },
  progressBar: { height: 8, backgroundColor: C.accent },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 8, height: 38 },
  avgBtn: { flex: 1, borderWidth: 1.5, borderColor: C.border, borderRadius: 8, backgroundColor: C.segBg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  liveBar: { flexDirection: 'row', alignItems: 'center', borderRadius: 18, borderWidth: 1, borderColor: C.border, paddingVertical: 8, paddingHorizontal: 12, marginBottom: 14 },
  liveBarOn: { backgroundColor: C.accent, borderColor: C.accent },
  liveBarHead: { flexShrink: 0, marginRight: 10, fontWeight: '700' },
  liveBarCell: { flex: 1, textAlign: 'right' },
  liveBarText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  archBtn: { borderWidth: 1, borderColor: C.accent, borderRadius: 14, paddingVertical: 4, paddingHorizontal: 10 },
  archBtnText: { color: C.accentText, fontSize: 13, fontWeight: '600' },
  archRow: { borderTopWidth: 1, borderTopColor: C.border, paddingVertical: 10 },
  archAct: { color: C.accentText, fontSize: 14, fontWeight: '600' },
  noteBox: { marginTop: 8, borderWidth: 1, borderColor: C.warn, borderRadius: 10, padding: 10 },
  noteText: { color: C.warn, fontSize: 13, lineHeight: 18 },
  nameInput: { borderWidth: 1, borderColor: C.border, borderRadius: 9, paddingHorizontal: 10, height: 40, color: C.text, fontSize: 15 },
  chip: { borderRadius: 16, borderWidth: 1, borderColor: C.border, paddingVertical: 6, paddingHorizontal: 12 },
  chipOn: { backgroundColor: C.accent, borderColor: C.accent },
  chipText: { color: C.text, fontSize: 13 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  metric: { width: '50%', padding: 4 },
  metricBig: {},
  metricLabel: { color: C.dim, fontSize: 12 },
  metricValue: { color: C.text, fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  metricValueBig: { color: C.accentText, fontSize: 26 },
  metricUnit: { color: C.dim, fontSize: 13, fontWeight: '400' },
  tableHead: { flexDirection: 'row', borderBottomWidth: 1, borderColor: C.border, paddingVertical: 6, marginTop: 10 },
  th: { flex: 1, color: C.dim, fontSize: 12 },
  tr: { flexDirection: 'row', paddingVertical: 4 },
  td: { flex: 1, color: C.text, fontSize: 13, fontVariant: ['tabular-nums'] },
});

let st = makeStyles();
