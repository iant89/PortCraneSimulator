import { useEffect, useState } from 'react';
import type { PaySnapshot } from '../../environments/ship-berth/BerthRuntime';

const signed = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(Math.round(n)).toLocaleString('en-GB')} cr`;

/** How long a pay line stays up, ms. */
const SHOW_MS = 7000;

/**
 * Pay ticker: each move's pay (with how it was made up) and each charge
 * slides in under the HUD for a few seconds as the CMS books it.
 */
export function PayTicker({ pay }: { pay: PaySnapshot }) {
  const [seen, setSeen] = useState<Map<number, number>>(() => new Map(pay.recent.map((e) => [e.id, 0])));
  const [now, setNow] = useState(() => performance.now());

  useEffect(() => {
    const fresh = pay.recent.filter((e) => !seen.has(e.id));
    if (!fresh.length) return;
    const t = performance.now();
    setSeen((m) => {
      const next = new Map(m);
      for (const e of fresh) next.set(e.id, t);
      return next;
    });
  }, [pay.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = pay.recent.filter((e) => now - (seen.get(e.id) ?? 0) < SHOW_MS).slice(0, 3);
  useEffect(() => {
    if (!visible.length) return;
    const id = window.setInterval(() => setNow(performance.now()), 500);
    return () => window.clearInterval(id);
  }, [visible.length]);

  if (!visible.length) return null;
  return (
    <div className="pay-ticker" aria-live="polite">
      {visible.map((e) => (
        <div key={e.id} className={`pay-line ${e.amount >= 0 ? 'credit' : 'debit'}`}>
          <b>{signed(e.amount)}</b>
          <span>{e.label}</span>
          {e.detail.length > 1 && <small>{e.detail.slice(1).join(' · ')}</small>}
        </div>
      ))}
    </div>
  );
}
