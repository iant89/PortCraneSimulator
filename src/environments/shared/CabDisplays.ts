import * as THREE from 'three/webgpu';
import type { CraneSimulationState } from '../../gameplay/simulation/CraneSimulation';
import { REFUSAL_TEXT } from '../../gameplay/spreader/SpreaderSystem';

/** Everything the cab instruments show (spec §4.3). All values come from simulation state. */
export interface InstrumentData {
  sim: CraneSimulationState;
  /** Crane operating mode shown to the operator. */
  mode: string;
  /** Elapsed shift time, s. */
  shiftTime: number;
  /** Earnings so far, or null before the career system exists (Stage 8). */
  earnings: number | null;
  cargoAssignment: string | null;
  /** Ground crew clearance; null until the crew system exists (Stage 4). */
  crewClearance: boolean | null;
  containersHandled: number;
  /** Time of day and weather from the environment, e.g. "19:42 RAIN". */
  conditions?: string;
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

/** Two canvas-backed screens in the cab: crane management and spreader status. */
export class CabDisplays {
  private readonly mainCanvas = makeCanvas();
  private readonly spreaderCanvas = makeCanvas();
  readonly textures: { main: THREE.CanvasTexture; spreader: THREE.CanvasTexture };

  constructor() {
    const tex = (c: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    };
    this.textures = { main: tex(this.mainCanvas), spreader: tex(this.spreaderCanvas) };
  }

  draw(d: InstrumentData): void {
    this.drawMain(d);
    this.drawSpreader(d);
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
    this.field(g, col[1], 180, 'EARNINGS', d.earnings === null ? '— —' : `$${d.earnings.toFixed(0)}`, d.earnings === null ? DIM : GREEN);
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

    // Trolley / hoist position diagram.
    const x0 = 14;
    const y0 = 238;
    const width = 380;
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
    // Alignment target: spreader offset over the corner castings, magnified.
    const a = sp.alignment;
    const tcx = ox + ow / 2;
    const tcy = oy + oh / 2;
    g.strokeStyle = DIM;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(tcx, tcy, 30, 0, Math.PI * 2);
    g.moveTo(tcx - 40, tcy);
    g.lineTo(tcx + 40, tcy);
    g.moveTo(tcx, tcy - 40);
    g.lineTo(tcx, tcy + 40);
    g.stroke();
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
}
