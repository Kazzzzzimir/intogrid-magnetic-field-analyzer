// Search for a cable on the phone: takes the samples of the sensors, starts the calculation at every stop and spreads
// it over short turns, so that the screen and the sensors keep running. Keeps what the map shows.

import { CableFinder, nearby, type CableFix, type MagSample } from './cable.ts';
import type { ImuSample } from './deadreckon.ts';

/** one stroke on the map: x, y (m) and the strength of the field (µT RMS) */
export interface CableTrace { p: Float32Array; amp: Float32Array }

/** the found line with the errors that hold in about 19 of 20 cases, and the point where the last stroke crossed it */
export interface CableLine extends CableFix { margin: number; depthMargin: number; x: number; y: number; aside: boolean }

/** still: waiting for the first stop; ready: waiting for a stroke; none: no field; aside: the cable lies beside the strokes */
export type CableState = 'still' | 'ready' | 'moving' | 'busy' | 'none' | 'aside' | 'more' | 'sure' | 'lost';

/** the stop is used only after the hand has settled (ms) */
const SETTLED = 380;
/** one turn of the calculation (ms) */
const TURN = 24;

export class CableSearch {
  readonly finder: CableFinder;
  traces: CableTrace[] = [];
  line: CableLine | null = null;
  /** places where the cable was crossed, in the order of the strokes */
  route: { x: number; y: number; depth: number }[] = [];
  /** changes whenever the map changes */
  version = 0;
  /** running calculation, and whether another stroke has ended meanwhile */
  private job: { steps: Generator<void, CableFix | null>; p: Float32Array } | null = null;
  private more = false;
  private empty = false;
  private broken = false;
  private epoch = 0;
  private settle: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(freq: number) { this.finder = new CableFinder(freq); }

  push(s: MagSample) { this.finder.push(s); }

  motion(s: ImuSample) {
    const done = this.finder.motion(s), T = this.finder.tracker;
    if (T.epoch !== this.epoch) {
      // the path starts anew, the earlier map no longer fits
      this.broken = this.epoch > 0;
      this.epoch = T.epoch;
      this.clear();
    }
    if (!done) return;
    this.broken = false;
    if (this.settle) clearTimeout(this.settle);
    this.settle = setTimeout(() => { this.settle = null; this.take(); }, SETTLED);
  }

  stop() {
    if (this.settle) clearTimeout(this.settle);
    if (this.timer) clearTimeout(this.timer);
    this.settle = this.timer = this.job = null;
    this.more = false;
  }

  get state(): CableState {
    const T = this.finder.tracker;
    if (T.lost) return 'lost';
    if (!T.started) return 'still';
    if (!T.resting) return 'moving';
    if (this.settle || this.job) return 'busy';
    if (this.broken) return 'lost';
    if (this.empty) return 'none';
    const l = this.line;
    if (!l) return 'ready';
    return l.aside ? 'aside' : l.sure ? 'sure' : 'more';
  }

  /** from the sensor to the nearest point of the cable, in the axes of the surface (m) */
  toLine(): [number, number] | null {
    const l = this.line;
    if (!l) return null;
    const p = this.finder.tracker.pose.p, c = Math.cos(l.theta), s = Math.sin(l.theta), d = p[1] * c - p[0] * s - l.rho;
    return [d * s, -d * c];
  }

  private clear() { this.stop(); this.traces = []; this.line = null; this.route = []; this.empty = false; this.version++; }

  /** the stroke that has just ended goes onto the map and into the calculation */
  private take() {
    const st = this.finder.collect() ? this.finder.last : null;
    if (!st) return;
    const P = nearby(st), p = new Float32Array(2 * st.n), amp = new Float32Array(st.n);
    for (let b = 0; b < st.n; b++) {
      p[2 * b] = st.p[3 * b]; p[2 * b + 1] = st.p[3 * b + 1];
      let q = 0;
      for (let j = 0; j < 6; j++) q += P[6 * b + j] ** 2;
      amp[b] = Math.sqrt(q / 2);
    }
    this.traces.push({ p, amp });
    if (this.traces.length > 40) this.traces.shift();
    this.version++;
    // with quick strokes the running calculation is finished first, so that there is always a result
    if (this.job) { this.more = true; return; }
    this.start(p);
  }

  private start(p: Float32Array) {
    const job = { steps: this.finder.solving(), p };
    this.job = job;
    const turn = () => {
      if (this.job !== job) return;
      const t0 = Date.now();
      let r = job.steps.next();
      while (!r.done && Date.now() - t0 < TURN) r = job.steps.next();
      if (!r.done) { this.timer = setTimeout(turn, 0); return; }
      this.job = null;
      this.finish(r.value, p);
      if (this.more) { this.more = false; this.start(this.traces[this.traces.length - 1].p); }
    };
    this.timer = setTimeout(turn, 0);
  }

  private finish(fix: CableFix | null, p: Float32Array) {
    // the noise alone looks like a field of up to 0.18 µT
    this.empty = !fix || (!fix.clear && fix.peak < 0.18);
    this.version++;
    if (!fix || this.empty) { this.line = null; return; }
    const c = Math.cos(fix.theta), s = Math.sin(fix.theta);
    // the point of the last stroke nearest to the cable, moved onto it
    let best = Infinity, x = 0, y = 0;
    for (let k = 0; k < p.length; k += 2) {
      const d = p[k + 1] * c - p[k] * s - fix.rho;
      if (Math.abs(d) < best) { best = Math.abs(d); x = p[k] + d * s; y = p[k + 1] - d * c; }
    }
    const way = this.finder.wayError;
    this.line = {
      ...fix, x, y, aside: best > 0.02 + 0.5 * fix.depth,
      margin: 2 * Math.hypot(fix.sRho, way), depthMargin: 2 * Math.hypot(fix.sDepth, 0.004, 0.04 * fix.depth),
    };
    if (fix.clear && !this.line.aside) {
      const last = this.route[this.route.length - 1];
      if (last && Math.hypot(last.x - x, last.y - y) < 0.4 * fix.depth + 0.02) this.route.pop();
      this.route.push({ x, y, depth: fix.depth });
    }
  }
}
