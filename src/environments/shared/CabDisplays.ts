import * as THREE from 'three/webgpu';
import type { CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import { REFUSAL_TEXT } from '../../gameplay/spreader/SpreaderSystem';
import type { AlignmentReadout } from '../../gameplay/spreader/AlignmentSensor';

/** Everything the cab instruments show (spec §4.3). All values come from simulation state. */
export interface InstrumentData {
  sim: CraneSimulationState;
  /** Crane operating mode shown to the operator. */
  mode: string;
  /** Elapsed shift time, s. */
  shiftTime: number;
  /** Shift earnings (net, cr), or null outside a career shift. */
  earnings: number | null;
  cargoAssignment: string | null;
  /** Ground crew clearance; null until the crew system exists (Stage 4). */
  crewClearance: boolean | null;
  containersHandled: number;
  /** Time of day and weather from the environment, e.g. "19:42 RAIN". */
  conditions?: string;
  /** Alignment sensor readout (drawn as a modern scope on CMS screens). */
  alignment?: AlignmentReadout;
}

const W = 512;
const H = 320;
const GREEN = '#5cff9d';
const AMBER = '#ffb020';
const RED = '#ff4b3a';
const BLUE = '#5cc8ff';
const DIM = '#5f7a6c';
const FONT = 'ui-monospace, Menlo, Consolas, monospace';

const makeCanvas = () => {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  return c;
};

const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const compass = (deg: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/**
 * Two canvas-backed instrument faces in the cab. What they can show depends
 * on the crane's instrumentation (spec §19.2 OPERATOR CAB):
 * 0 analogue dials and lamps (the old crane), 1 digital readouts,
 * 2 the crane management terminal, 3 the terminal with a live sway trace.
 */
export class CabDisplays {
  private readonly mainCanvas = makeCanvas();
  private readonly spreaderCanvas = makeCanvas();
  readonly textures: { main: THREE.CanvasTexture; spreader: THREE.CanvasTexture };
  private readonly swayTrace: Array<{ x: number; z: number }> = [];
  private lastTraceTime = -Infinity;

  constructor(readonly level: 0 | 1 | 2 | 3 = 2) {
    const tex = (c: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    };
    this.textures = { main: tex(this.mainCanvas), spreader: tex(this.spreaderCanvas) };
  }

  draw(d: InstrumentData): void {
    if (d.sim.time - this.lastTraceTime >= 0.1 || d.sim.time < this.lastTraceTime) {
      this.lastTraceTime = d.sim.time;
      this.swayTrace.push({ x: d.sim.load.swingAngleX, z: d.sim.load.swingAngleZ });
      if (this.swayTrace.length > 150) this.swayTrace.shift();
    }
    if (this.level === 0) {
      this.drawDials(d);
      this.drawLampPanel(d);
    } else if (this.level === 1) {
      this.drawReadouts(d);
      this.drawSpreader(d);
    } else {
      this.drawMain(d);
      this.drawSpreader(d);
    }
    this.textures.main.needsUpdate = true;
    this.textures.spreader.needsUpdate = true;
  }

  private frame(g: CanvasRenderingContext2D, title: string, right: string) {
    g.fillStyle = '#05090b';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#0f1a1e';
    g.fillRect(0, 0, W, 34);
    g.font = `bold 18px ${FONT}`;
    g.fillStyle = AMBER;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillText(title, 12, 17);
    g.textAlign = 'right';
    g.fillStyle = GREEN;
    g.fillText(right, W - 12, 17);
    g.textAlign = 'left';
  }

  private field(g: CanvasRenderingContext2D, x: number, y: number, label: string, value: string, color = GREEN) {
    g.font = `13px ${FONT}`;
    g.fillStyle = DIM;
    g.fillText(label, x, y);
    g.font = `bold 24px ${FONT}`;
    g.fillStyle = color;
    g.fillText(value, x, y + 24);
  }

  private drawMain(d: InstrumentData) {
    const g = this.mainCanvas.getContext('2d')!;
    const s = d.sim;
    this.frame(g, 'CMS  CRANE MANAGEMENT', d.conditions ?? clock(d.shiftTime));
    const col = [14, 186, 352];
    const e = s.emergencyStop;
    this.field(g, col[0], 56, 'HOIST HEIGHT', `${s.loadClearance.toFixed(1)} m`);
    this.field(g, col[1], 56, 'TROLLEY', `${s.trolley.position.toFixed(1)} m`);
    this.field(g, col[2], 56, 'GANTRY', `${s.gantry.position.toFixed(1)} m`);
    const payload = s.hoist.measuredPayload / 1000;
    this.field(g, col[0], 118, 'LOAD CELL', `${payload.toFixed(1)} t`, s.hoist.overload ? RED : GREEN);
    this.field(g, col[1], 118, 'WIND', `${s.wind.speed.toFixed(1)} m/s`, s.wind.speed > 15 ? RED : s.wind.speed > 10 ? AMBER : GREEN);
    this.field(g, col[2], 118, 'ANTI-SWAY', s.antiSway.active ? `L${s.antiSway.level} ON` : 'MANUAL', s.antiSway.active ? GREEN : AMBER);
    this.field(g, col[0], 180, 'MODE', e ? 'E-STOP' : d.mode, e ? RED : GREEN);
    this.field(g, col[1], 180, 'EARNINGS', d.earnings === null ? '— —' : `${Math.round(d.earnings).toLocaleString('en-GB')} cr`, d.earnings === null ? DIM : d.earnings < 0 ? RED : GREEN);
    this.field(g, col[2], 180, 'HANDLED', String(d.containersHandled));

    // Wind direction rose.
    const cx = 450;
    const cy = 270;
    g.strokeStyle = DIM;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, 34, 0, Math.PI * 2);
    g.stroke();
    const from = (s.wind.directionDeg * Math.PI) / 180;
    g.strokeStyle = AMBER;
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(cx - Math.sin(from) * 30, cy - Math.cos(from) * 30);
    g.lineTo(cx + Math.sin(from) * 24, cy + Math.cos(from) * 24);
    g.stroke();
    g.font = `12px ${FONT}`;
    g.fillStyle = DIM;
    g.fillText(`FROM ${compass(s.wind.directionDeg)}`, cx - 30, cy + 48 > H ? H - 4 : cy + 48);

    // Trolley / hoist position diagram (narrower when the sway trace is fitted).
    const x0 = 14;
    const y0 = 238;
    const width = this.level >= 3 ? 200 : 380;
    if (this.level >= 3) this.drawSwayTrace(g, 226, y0, 168, 70);
    g.strokeStyle = DIM;
    g.lineWidth = 2;
    g.strokeRect(x0, y0, width, 70);
    const tx = x0 + ((s.trolley.position + 20) / 75) * width;
    const hy = y0 + 8 + (1 - Math.min(Math.max(s.loadClearance / 40, 0), 1)) * 54;
    g.fillStyle = BLUE;
    g.fillRect(tx - 10, y0 + 2, 20, 6);
    g.strokeStyle = BLUE;
    g.beginPath();
    g.moveTo(tx, y0 + 8);
    g.lineTo(tx, hy);
    g.stroke();
    g.fillStyle = s.container.attached ? AMBER : BLUE;
    g.fillRect(tx - 14, hy, 28, s.container.attached ? 10 : 4);
    g.fillStyle = DIM;
    g.fillText('DOCK', x0 + 4, y0 + 64);
    g.fillText('SHIP', x0 + width - 36, y0 + 64);
  }

  private drawSpreader(d: InstrumentData) {
    const g = this.spreaderCanvas.getContext('2d')!;
    const s = d.sim;
    const sp = s.spreader;
    const rec = s.container.record;
    this.frame(g, 'SPREADER', `${(sp.length / 0.3048).toFixed(0)} FT`);

    // Twistlock corner indicators around a spreader outline.
    const ox = 20;
    const oy = 50;
    const ow = 150;
    const oh = 200;
    const lockColor = sp.twistlockState === 'LOCKED' ? GREEN : sp.twistlockState === 'UNLOCKED' ? RED : AMBER;
    g.strokeStyle = '#2b3b40';
    g.lineWidth = 3;
    g.strokeRect(ox + 20, oy + 20, ow - 40, oh - 40);
    for (const [cx, cy] of [
      [ox + 20, oy + 20],
      [ox + ow - 20, oy + 20],
      [ox + 20, oy + oh - 20],
      [ox + ow - 20, oy + oh - 20],
    ]) {
      g.save();
      g.translate(cx, cy);
      g.rotate(sp.twistlockProgress * (Math.PI / 2));
      g.fillStyle = lockColor;
      g.fillRect(-12, -5, 24, 10);
      g.restore();
    }
    if (this.level >= 2 && d.alignment) this.drawScope(g, d.alignment);
    // Alignment target: spreader offset over the corner castings, magnified.
    const a = this.level >= 2 && d.alignment ? null : sp.alignment;
    const tcx = ox + ow / 2;
    const tcy = oy + oh / 2;
    if (!(this.level >= 2 && d.alignment)) {
    g.strokeStyle = DIM;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(tcx, tcy, 30, 0, Math.PI * 2);
    g.moveTo(tcx - 40, tcy);
    g.lineTo(tcx + 40, tcy);
    g.moveTo(tcx, tcy - 40);
    g.lineTo(tcx, tcy + 40);
    g.stroke();
    }
    if (a && a.overContainer) {
      const k = 30 / 0.3; // 0.3 m to the ring
      const px = Math.max(-45, Math.min(45, a.offsetX * k));
      const pz = Math.max(-45, Math.min(45, a.offsetZ * k));
      g.fillStyle = a.withinTolerance ? GREEN : a.inCapture ? AMBER : RED;
      g.beginPath();
      g.arc(tcx + px, tcy - pz, 7, 0, Math.PI * 2);
      g.fill();
    }

    const lamp = (x: number, y: number, label: string, on: boolean, color: string) => {
      g.fillStyle = on ? color : '#1b2427';
      g.beginPath();
      g.arc(x + 9, y, 9, 0, Math.PI * 2);
      g.fill();
      g.font = `bold 15px ${FONT}`;
      g.fillStyle = on ? color : DIM;
      g.fillText(label, x + 26, y + 1);
    };
    const x = 200;
    lamp(x, 58, 'LANDED', sp.landed, AMBER);
    lamp(x, 84, 'ALIGNED', !!a?.withinTolerance || s.container.attached, BLUE);
    lamp(x, 110, 'LOCKED', sp.twistlockState === 'LOCKED', GREEN);
    lamp(x, 136, 'UNLOCKED', sp.twistlockState === 'UNLOCKED', RED);
    lamp(x + 150, 58, 'HOIST INH', sp.hoistInhibited, AMBER);
    lamp(x + 150, 84, 'CREW CLR', d.crewClearance !== false, GREEN);
    // Brakes: holding brakes set (hoist / travel), and the hoist emergency brake or a slipping brake.
    const sim = d.sim;
    lamp(x + 150, 110, 'HOIST BRK', sim.hoist.brakeEngaged, GREEN);
    lamp(x + 150, 136, 'TRAV BRK', sim.trolley.brakeEngaged && sim.gantry.brakeEngaged, GREEN);
    const slip = sim.hoist.brakeSlipping || sim.trolley.brakeSlipping || sim.gantry.brakeSlipping;
    if (sim.hoist.emergencyBrake !== 'OPEN' || slip) lamp(x + 150, 32, slip ? 'BRK SLIP' : 'E-BRAKE', true, RED);

    g.font = `13px ${FONT}`;
    g.fillStyle = DIM;
    g.fillText('CONTAINER', x, 170);
    g.fillText('GROSS', x + 170, 170);
    g.font = `bold 20px ${FONT}`;
    g.fillStyle = GREEN;
    g.fillText(s.container.id, x, 192);
    g.fillText(s.container.attached ? `${(s.hoist.measuredPayload / 1000).toFixed(1)} t` : '—', x + 170, 192);
    g.font = `13px ${FONT}`;
    g.fillStyle = DIM;
    g.fillText('STATE', x, 220);
    g.fillText('ASSIGNMENT', x + 170, 220);
    g.font = `bold 18px ${FONT}`;
    g.fillStyle = rec.state === 'SECURED' ? RED : AMBER;
    g.fillText(rec.state, x, 240);
    g.fillStyle = d.cargoAssignment ? GREEN : DIM;
    g.fillText(d.cargoAssignment ?? 'SANDBOX', x + 170, 240);
    if (sp.lastRefusal) {
      g.fillStyle = RED;
      g.font = `bold 14px ${FONT}`;
      g.fillText(REFUSAL_TEXT[sp.lastRefusal].toUpperCase(), 14, 290);
    } else if (rec.damage.damaged) {
      g.fillStyle = RED;
      g.font = `bold 14px ${FONT}`;
      g.fillText(`HARD LANDING ${rec.damage.worstImpactSpeed.toFixed(2)} m/s`, 14, 290);
    }
  }

  /**
   * CMS alignment scope: target outline and the spreader / hoisted box
   * against it, magnified, with the drive moves and the height to touchdown
   * (same readout as the HUD sensor; the long axis runs up the screen here).
   */
  private drawScope(g: CanvasRenderingContext2D, r: AlignmentReadout) {
    const cx = 95;
    const cy = 150;
    const tw = 64;
    const th = 132;
    const color = r.status === 'ALIGNED' ? GREEN : r.status === 'CAPTURE' ? AMBER : r.status === 'ADJUST' ? RED : DIM;
    const mag = (m: number) => Math.sign(m) * 30 * Math.min(1, Math.sqrt(Math.abs(m) / 1.2));
    g.save();
    g.fillStyle = '#071216';
    g.fillRect(22, 52, 146, 196);
    g.strokeStyle = 'rgba(92,200,255,0.12)';
    g.lineWidth = 1;
    for (let x = 22; x <= 168; x += 14.6) {
      g.beginPath();
      g.moveTo(x, 52);
      g.lineTo(x, 248);
      g.stroke();
    }
    for (let y = 52; y <= 248; y += 19.6) {
      g.beginPath();
      g.moveTo(22, y);
      g.lineTo(168, y);
      g.stroke();
    }
    if (r.status !== 'NONE') {
      g.setLineDash([6, 4]);
      g.strokeStyle = BLUE;
      g.strokeRect(cx - tw / 2, cy - th / 2, tw, th);
      g.setLineDash([]);
      // The cab view turned a quarter left: gantry (+z) up the panel, the sea to the left.
      g.translate(cx + mag(r.moveTrolley), cy - mag(-r.moveGantry));
      g.rotate(-Math.max(-0.2, Math.min(0.2, r.yawError * 4)));
      g.strokeStyle = color;
      g.lineWidth = 3;
      g.strokeRect(-tw / 2, -th / 2, tw, th);
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(0, -th / 2 - 8);
      g.lineTo(0, th / 2 + 8);
      g.moveTo(-tw / 2 - 8, 0);
      g.lineTo(tw / 2 + 8, 0);
      g.stroke();
    }
    g.restore();
    g.font = `bold 13px ${FONT}`;
    g.fillStyle = color;
    g.fillText(r.status === 'NONE' ? 'NO TARGET' : r.status === 'CAPTURE' ? 'IN GUIDES' : r.status, 26, 268);
    g.fillStyle = GREEN;
    g.fillText(`H ${r.height.toFixed(1)} m`, 112, 268);
    if (r.status !== 'NONE') {
      g.font = `12px ${FONT}`;
      g.fillStyle = DIM;
      const cm = (m: number) => {
        const v = Math.round(m * 100);
        return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
      };
      g.fillText(`TRL ${cm(r.moveTrolley)}  GTY ${cm(r.moveGantry)} cm`, 26, 284);
    }
  }

  /** Live sway angle trace (load monitoring, instrumentation level 3). */
  private drawSwayTrace(g: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number) {
    g.strokeStyle = DIM;
    g.lineWidth = 2;
    g.strokeRect(x0, y0, w, h);
    g.beginPath();
    g.moveTo(x0, y0 + h / 2);
    g.lineTo(x0 + w, y0 + h / 2);
    g.lineWidth = 1;
    g.stroke();
    const scale = (h / 2 - 4) / (3 * (Math.PI / 180)); // ±3° full scale
    const n = this.swayTrace.length;
    for (const [key, color] of [
      ['x', AMBER],
      ['z', BLUE],
    ] as const) {
      g.strokeStyle = color;
      g.lineWidth = 2;
      g.beginPath();
      this.swayTrace.forEach((p, i) => {
        const px = x0 + (i / 149) * w;
        const py = y0 + h / 2 - Math.max(-h / 2 + 2, Math.min(h / 2 - 2, p[key] * scale));
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      });
      g.stroke();
    }
    const last = n ? this.swayTrace[n - 1] : { x: 0, z: 0 };
    g.font = `11px ${FONT}`;
    g.fillStyle = DIM;
    g.fillText(`SWAY ${((Math.hypot(last.x, last.z) * 180) / Math.PI).toFixed(1)}°  ±3°`, x0 + 4, y0 + 11);
  }

  /** Instrumentation level 1: plain digital readouts, no CMS functions. */
  private drawReadouts(d: InstrumentData) {
    const g = this.mainCanvas.getContext('2d')!;
    const s = d.sim;
    this.frame(g, 'DIGITAL READOUT', clock(d.shiftTime));
    const big = (x: number, y: number, label: string, value: string, color = GREEN) => {
      g.font = `13px ${FONT}`;
      g.fillStyle = DIM;
      g.fillText(label, x, y);
      g.fillStyle = '#0a1310';
      g.fillRect(x - 4, y + 10, 230, 56);
      g.font = `bold 40px ${FONT}`;
      g.fillStyle = color;
      g.fillText(value, x + 4, y + 40);
    };
    big(16, 58, 'HOIST HEIGHT  m', s.loadClearance.toFixed(1));
    big(268, 58, 'TROLLEY  m', s.trolley.position.toFixed(1));
    big(16, 150, 'LOAD CELL  t', (s.hoist.measuredPayload / 1000).toFixed(1), s.hoist.overload ? RED : GREEN);
    big(268, 150, 'GANTRY  m', s.gantry.position.toFixed(1));
    g.font = `bold 16px ${FONT}`;
    g.fillStyle = s.emergencyStop || s.hoist.overload ? RED : DIM;
    g.fillText(s.emergencyStop ? 'E-STOP' : s.hoist.overload ? 'OVERLOAD TRIP' : s.antiSway.active ? `SWAY ASSIST L${s.antiSway.level}` : 'NO SWAY CONTROL', 16, 266);
    g.fillStyle = d.earnings === null ? DIM : d.earnings < 0 ? RED : GREEN;
    g.fillText(d.earnings === null ? '' : `SHIFT ${Math.round(d.earnings).toLocaleString('en-GB')} cr`, 268, 266);
    g.fillStyle = DIM;
    g.fillText(`HANDLED ${d.containersHandled}`, 268, 294);
  }

  /** Instrumentation level 0: analogue dials on a painted steel panel. */
  private drawDials(d: InstrumentData) {
    const g = this.mainCanvas.getContext('2d')!;
    const s = d.sim;
    g.fillStyle = '#4b4f47';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#3e423b';
    for (let y = 0; y < H; y += 6) g.fillRect(0, y, W, 1);
    const dial = (cx: number, cy: number, r: number, label: string, value: number, max: number, redFrom: number | null, unit: string) => {
      g.fillStyle = '#ece6d4';
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#1d1d1b';
      g.lineWidth = 5;
      g.stroke();
      const a0 = Math.PI * 0.75;
      const span = Math.PI * 1.5;
      if (redFrom !== null) {
        g.strokeStyle = '#c0392b';
        g.lineWidth = 6;
        g.beginPath();
        g.arc(cx, cy, r - 10, a0 + span * (redFrom / max), a0 + span);
        g.stroke();
      }
      g.strokeStyle = '#1d1d1b';
      g.lineWidth = 2;
      for (let i = 0; i <= 10; i++) {
        const a = a0 + (span * i) / 10;
        const inner = r - (i % 5 === 0 ? 18 : 12);
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
        g.lineTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
        g.stroke();
      }
      g.font = `bold 12px Georgia, serif`;
      g.fillStyle = '#1d1d1b';
      g.textAlign = 'center';
      g.fillText(label, cx, cy + r * 0.42);
      g.font = `10px Georgia, serif`;
      g.fillText(`0 – ${max} ${unit}`, cx, cy + r * 0.62);
      const a = a0 + span * Math.max(0, Math.min(1, value / max));
      g.strokeStyle = '#a3241a';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * (r - 14), cy + Math.sin(a) * (r - 14));
      g.stroke();
      g.fillStyle = '#1d1d1b';
      g.beginPath();
      g.arc(cx, cy, 5, 0, Math.PI * 2);
      g.fill();
      g.textAlign = 'left';
    };
    dial(90, 120, 76, 'ROPE OUT', s.hoist.cableLength, 60, null, 'm');
    dial(256, 120, 76, 'TROLLEY', s.trolley.position + 20, 80, null, 'm');
    dial(422, 120, 76, 'LOAD', s.hoist.measuredPayload / 1000, 40, 30, 't');
    // Maker's plate.
    g.fillStyle = '#b89a52';
    g.fillRect(150, 236, 212, 34);
    g.fillStyle = '#2a2414';
    g.font = `bold 13px Georgia, serif`;
    g.textAlign = 'center';
    g.fillText('ARDEN ENGINEERING · 1974', 256, 258);
    g.textAlign = 'left';
    g.fillStyle = '#d9d2bd';
    g.font = `12px Georgia, serif`;
    g.fillText(s.emergencyStop ? 'EMERGENCY STOP SET' : s.hoist.overload ? 'OVERLOAD TRIPPED' : s.antiSway.active ? `SWAY ASSIST L${s.antiSway.level}` : 'NO SWAY CONTROL FITTED', 18, 300);
  }

  /** Instrumentation level 0: the spreader is three lamps on a panel. */
  private drawLampPanel(d: InstrumentData) {
    const g = this.spreaderCanvas.getContext('2d')!;
    const sp = d.sim.spreader;
    g.fillStyle = '#4b4f47';
    g.fillRect(0, 0, W, H);
    const lamp = (cx: number, label: string, on: boolean, color: string) => {
      g.fillStyle = '#20221f';
      g.beginPath();
      g.arc(cx, 120, 50, 0, Math.PI * 2);
      g.fill();
      const grad = g.createRadialGradient(cx - 12, 108, 4, cx, 120, 42);
      grad.addColorStop(0, on ? '#ffffff' : '#4a4a44');
      grad.addColorStop(0.35, on ? color : '#33332f');
      grad.addColorStop(1, on ? color : '#262622');
      g.fillStyle = grad;
      g.beginPath();
      g.arc(cx, 120, 40, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#b89a52';
      g.fillRect(cx - 62, 186, 124, 28);
      g.fillStyle = '#2a2414';
      g.font = `bold 14px Georgia, serif`;
      g.textAlign = 'center';
      g.fillText(label, cx, 205);
      g.textAlign = 'left';
    };
    lamp(90, 'LANDED', sp.landed, '#ffb020');
    lamp(256, 'LOCKED', sp.twistlockState === 'LOCKED', '#2ee86b');
    lamp(422, 'UNLOCKED', sp.twistlockState === 'UNLOCKED', '#ff3b2a');
    g.fillStyle = '#d9d2bd';
    g.font = `12px Georgia, serif`;
    g.fillText(`SPREADER ${(sp.length / 0.3048).toFixed(0)} FT · CREW ${d.crewClearance === false ? 'NOT CLEAR' : 'CLEAR'}`, 18, 262);
    const b = d.sim;
    const set = (on: boolean) => (on ? 'SET' : 'OFF');
    g.fillText(`BRAKES  HOIST ${set(b.hoist.brakeEngaged)} · TROLLEY ${set(b.trolley.brakeEngaged)} · GANTRY ${set(b.gantry.brakeEngaged)}`, 18, 240);
    if (b.hoist.emergencyBrake !== 'OPEN') {
      g.fillStyle = '#ff8a7a';
      g.fillText('EMERGENCY BRAKE SET', 330, 262);
      g.fillStyle = '#d9d2bd';
    }
    if (sp.lastRefusal) {
      g.fillStyle = '#ffb3a8';
      g.fillText(REFUSAL_TEXT[sp.lastRefusal].toUpperCase(), 18, 290);
    }
  }
}
