import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export interface VirtualJoystickProps {
  label: string;
  /** 'vertical' locks the stick to one axis (hoist). */
  axes: 'vertical' | 'both';
  onChange: (x: number, y: number) => void;
  /** Labels shown at the ends of each axis. */
  hints?: { up?: string; down?: string; left?: string; right?: string };
  /** The horizontal crane interlock constrains this stick to one axis. */
  axisLock?: 'horizontal' | 'vertical' | null;
  size?: number;
}

/**
 * Large touch-friendly joystick (spec §5.4). Uses pointer capture so each
 * stick tracks its own finger independently, blocks browser scrolling, and
 * springs back to neutral on release.
 */
export function VirtualJoystick({ label, axes, onChange, hints, axisLock = null, size = 150 }: VirtualJoystickProps) {
  const base = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const radius = size / 2 - 28;

  const update = useCallback(
    (clientX: number, clientY: number) => {
      const rect = base.current!.getBoundingClientRect();
      let dx = (clientX - (rect.left + rect.width / 2)) / radius;
      let dy = (clientY - (rect.top + rect.height / 2)) / radius;
      if (axes === 'vertical' || axisLock === 'vertical') dx = 0;
      if (axisLock === 'horizontal') dy = 0;
      const mag = Math.hypot(dx, dy);
      if (mag > 1) {
        dx /= mag;
        dy /= mag;
      }
      setKnob({ x: dx, y: dy });
      onChange(dx, -dy);
    },
    [axes, axisLock, onChange, radius],
  );

  const release = useCallback(() => {
    pointer.current = null;
    setKnob({ x: 0, y: 0 });
    onChange(0, 0);
  }, [onChange]);

  // iOS Safari can still start scrolling/zooming/callouts from a touch even
  // with `touch-action: none`, which cancels the pointer stream. Non-passive
  // native touch listeners (React's are passive) let us block that outright.
  useEffect(() => {
    const el = base.current;
    if (!el) return;
    const block = (e: TouchEvent) => e.preventDefault();
    el.addEventListener('touchstart', block, { passive: false });
    el.addEventListener('touchmove', block, { passive: false });
    return () => {
      el.removeEventListener('touchstart', block);
      el.removeEventListener('touchmove', block);
    };
  }, []);

  // Safety nets: a missed pointerup/cancel (iOS system gestures, app switch,
  // lost capture) must never leave the stick latched or ignoring new touches.
  useEffect(() => {
    const endIfActive = (e: PointerEvent) => {
      if (e.pointerId === pointer.current) release();
    };
    const endAny = () => {
      if (pointer.current !== null) release();
    };
    const el = base.current;
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0 || !el || !Array.from(e.touches).some((t) => el.contains(t.target as Node))) endAny();
    };
    window.addEventListener('pointerup', endIfActive);
    window.addEventListener('pointercancel', endIfActive);
    window.addEventListener('touchend', onTouchEnd);
    window.addEventListener('touchcancel', endAny);
    window.addEventListener('blur', endAny);
    document.addEventListener('visibilitychange', endAny);
    return () => {
      window.removeEventListener('pointerup', endIfActive);
      window.removeEventListener('pointercancel', endIfActive);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', endAny);
      window.removeEventListener('blur', endAny);
      document.removeEventListener('visibilitychange', endAny);
      if (pointer.current !== null) onChange(0, 0);
    };
  }, [release, onChange]);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // A new touch always takes over; a stale pointer id must not lock the stick out.
    pointer.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is best-effort; the move/up handlers still fire on the base */
    }
    e.preventDefault();
    update(e.clientX, e.clientY);
  };
  const onMove = (e: ReactPointerEvent) => {
    if (e.pointerId !== pointer.current) return;
    e.preventDefault();
    update(e.clientX, e.clientY);
  };
  const onUp = (e: ReactPointerEvent) => {
    if (e.pointerId === pointer.current) release();
  };

  return (
    <div className="joystick">
      <div
        ref={base}
        className={`joystick-base ${axes}${axisLock ? ` axis-locked ${axisLock}` : ''}`}
        style={{ width: size, height: size }}
        data-axis-lock={axisLock ?? undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onLostPointerCapture={onUp}
        onContextMenu={(e) => e.preventDefault()}
        role="slider"
        aria-label={label}
        aria-valuenow={Math.round(-knob.y * 100)}
      >
        {hints?.up && <span className="hint up">{hints.up}</span>}
        {hints?.down && <span className="hint down">{hints.down}</span>}
        {hints?.left && <span className="hint left">{hints.left}</span>}
        {hints?.right && <span className="hint right">{hints.right}</span>}
        <div className="joystick-knob" style={{ transform: `translate(${(axisLock === 'vertical' ? 0 : knob.x) * radius}px, ${(axisLock === 'horizontal' ? 0 : knob.y) * radius}px)` }} />
      </div>
      <div className="joystick-label">{label}</div>
    </div>
  );
}
