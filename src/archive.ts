import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import type { AxisChoice, FreqRange, Sample } from './analysis';
import type { MotionSample } from './motion';

/**
 * Arhiv meritev: trajno shranjene meritve z datumom, ločeno od trenutne primerjave.
 *
 * - kazalo (seznam z osnovnimi podatki) je v AsyncStorage,
 * - surovi vzorci vsake meritve so v svoji datoteki (Dokumenti/archive/<id>.json),
 *   zato tudi več sto meritev ne upočasni aplikacije.
 * Na spletu (samo za razvoj) so vzorci v AsyncStorage.
 */
export interface ArchiveEntry {
  id: number;
  ts: number; // čas meritve (ms od 1970)
  label: string; // vodnik / mesto: L1 … 4
  name?: string;
  axis: AxisChoice;
  nominal: number | number[] | FreqRange;
  // povzetek za seznam (brez nalaganja vzorcev)
  thd?: number;
  f?: number;
  rms?: number;
  n: number; // število vzorcev
}

const INDEX_KEY = 'archive.index.v1';
const WEB = Platform.OS === 'web';
const BACKUP_FORMAT = 'magnetni-tok-archive';

function archiveDir(): Directory {
  const d = new Directory(Paths.document, 'archive');
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
}
const fileOf = (id: number) => new File(archiveDir(), `${id}.json`);

// vzorci kompaktno: [t, x, y, z], zaokroženi (čas 0,1 ms, polje 0,01 µT)
type Packed = [number, number, number, number][];
const r2 = (v: number) => Math.round(v * 100) / 100;
const pack = (s: Sample[]): Packed => s.map((d) => [Math.round(d.t * 1e4) / 1e4, r2(d.x), r2(d.y), r2(d.z)]);
const unpack = (p: Packed): Sample[] => p.map(([t, x, y, z]) => ({ t, x, y, z }));
// gibanje telefona (ločena datoteka <id>.m.json): [t, wx, wy, wz, a]
type PackedMotion = [number, number, number, number, number][];
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const packM = (m: MotionSample[]): PackedMotion => m.map((d) => [Math.round(d.t * 1e4) / 1e4, r5(d.wx), r5(d.wy), r5(d.wz), Math.round(d.a * 1000) / 1000]);
const unpackM = (p: PackedMotion): MotionSample[] => p.map(([t, wx, wy, wz, a]) => ({ t, wx, wy, wz, a }));
const motionFileOf = (id: number) => new File(archiveDir(), `${id}.m.json`);

export async function loadIndex(): Promise<ArchiveEntry[]> {
  try {
    const v = await AsyncStorage.getItem(INDEX_KEY);
    const arr = v ? (JSON.parse(v) as ArchiveEntry[]) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveIndex(list: ArchiveEntry[]) {
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(list));
}

async function writeSamples(id: number, samples: Sample[] | Packed) {
  const packed = samples.length && Array.isArray(samples[0]) ? (samples as Packed) : pack(samples as Sample[]);
  const json = JSON.stringify(packed);
  if (WEB) await AsyncStorage.setItem(`archive.s.${id}`, json);
  else await fileOf(id).write(json);
}

async function writeMotion(id: number, motion: MotionSample[] | PackedMotion) {
  if (!motion.length) return;
  const packed = Array.isArray(motion[0]) ? (motion as PackedMotion) : packM(motion as MotionSample[]);
  const json = JSON.stringify(packed);
  if (WEB) await AsyncStorage.setItem(`archive.m.${id}`, json);
  else await motionFileOf(id).write(json);
}

/** Doda meritev v arhiv; vrne novo kazalo. */
export async function archiveAdd(entry: Omit<ArchiveEntry, 'id' | 'n'>, samples: Sample[], motion?: MotionSample[]): Promise<ArchiveEntry[]> {
  const list = await loadIndex();
  let id = Date.now();
  while (list.some((e) => e.id === id)) id++;
  await writeSamples(id, samples);
  if (motion?.length) await writeMotion(id, motion).catch(() => {});
  const next = [...list, { ...entry, id, n: samples.length }];
  await saveIndex(next);
  return next;
}

export async function archiveSamples(id: number): Promise<Sample[] | null> {
  try {
    const json = WEB ? await AsyncStorage.getItem(`archive.s.${id}`) : await fileOf(id).text();
    return json ? unpack(JSON.parse(json) as Packed) : null;
  } catch {
    return null;
  }
}

/** gibanje telefona za meritev iz arhiva (starejše meritve ga nimajo) */
export async function archiveMotion(id: number): Promise<MotionSample[] | undefined> {
  try {
    let json: string | null;
    if (WEB) json = await AsyncStorage.getItem(`archive.m.${id}`);
    else { const f = motionFileOf(id); json = f.exists ? await f.text() : null; }
    return json ? unpackM(JSON.parse(json) as PackedMotion) : undefined;
  } catch {
    return undefined;
  }
}

export async function archiveDelete(id: number): Promise<ArchiveEntry[]> {
  try {
    if (WEB) { await AsyncStorage.removeItem(`archive.s.${id}`); await AsyncStorage.removeItem(`archive.m.${id}`); }
    else {
      const f = fileOf(id); if (f.exists) f.delete();
      const fm = motionFileOf(id); if (fm.exists) fm.delete();
    }
  } catch { /* datoteke morda ni več */ }
  const next = (await loadIndex()).filter((e) => e.id !== id);
  await saveIndex(next);
  return next;
}

/** Zapiše besedilo v začasno datoteko za deljenje; vrne njen naslov (le na telefonu). */
export async function writeShareFile(name: string, text: string): Promise<string | null> {
  if (WEB) return null;
  const f = new File(Paths.cache, name);
  if (f.exists) f.delete();
  await f.write(text);
  return f.uri;
}

/** Kopira datoteko (npr. PDF iz predpomnilnika) pod lepšim imenom; ob napaki vrne izvirni naslov. */
export async function renameForShare(uri: string, name: string): Promise<string> {
  try {
    const dest = new File(Paths.cache, name);
    if (dest.exists) dest.delete();
    await new File(uri).copy(dest);
    return dest.uri;
  } catch {
    return uri;
  }
}

/** Varnostna kopija celotnega arhiva (JSON z vzorci) za izvoz. */
export async function buildBackup(): Promise<{ text: string; count: number }> {
  const list = await loadIndex();
  const entries: (ArchiveEntry & { samples: Packed; motion?: PackedMotion })[] = [];
  for (const e of list) {
    const s = await archiveSamples(e.id);
    const m = await archiveMotion(e.id);
    if (s) entries.push({ ...e, samples: pack(s), ...(m?.length ? { motion: packM(m) } : {}) });
  }
  return { text: JSON.stringify({ format: BACKUP_FORMAT, version: 1, created: Date.now(), entries }), count: entries.length };
}

/**
 * Uvoz varnostne kopije: izbira datoteke, dodajo se meritve, ki jih v arhivu še ni.
 * Vrne null ob preklicu, sicer število dodanih in novo kazalo.
 */
export async function importBackup(): Promise<{ added: number; list: ArchiveEntry[] } | null> {
  if (WEB) throw new Error('web');
  const pick = await File.pickFileAsync({ mimeTypes: ['application/json', 'public.json', '*/*'] });
  if (pick.canceled) return null;
  const data = JSON.parse(await pick.result.text()) as { format?: string; entries?: (ArchiveEntry & { samples: Packed; motion?: PackedMotion })[] };
  if (data.format !== BACKUP_FORMAT || !Array.isArray(data.entries)) throw new Error('format');
  const list = await loadIndex();
  const have = new Set(list.map((e) => e.id));
  let added = 0;
  for (const { samples, motion, ...e } of data.entries) {
    if (have.has(e.id) || !Array.isArray(samples) || !samples.length) continue;
    await writeSamples(e.id, samples);
    if (Array.isArray(motion) && motion.length) await writeMotion(e.id, motion).catch(() => {});
    list.push({ ...e, n: samples.length });
    have.add(e.id);
    added++;
  }
  list.sort((a, b) => a.ts - b.ts);
  await saveIndex(list);
  return { added, list };
}
