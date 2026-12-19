import type { CareerFine } from '../../gameplay/career/CareerSystem';
import { FINE_IGNORE_GRACE_MS } from '../../gameplay/career/CareerSystem';
import { usd } from '../../gameplay/career/money';
import { WarningIcon } from './Icons';

export interface FineTicketProps {
  fine: CareerFine;
  onPay: (id: string) => void;
  onIgnore: (id: string) => void;
}

const days = (ms: number) => Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));

/** A paper safety ticket, deliberately handwritten rather than another HUD readout. */
export function FineTicket({ fine, onPay, onIgnore }: FineTicketProps) {
  const graceDays = days(FINE_IGNORE_GRACE_MS);
  return (
    <div className="fine-ticket-wrap" role="dialog" aria-modal="true" aria-label={`Fine ticket: ${fine.reason}`}>
      <article className="fine-ticket">
        <div className="fine-ticket-head">
          <WarningIcon />
          <div>
            <span>PORT AUTHORITY · SAFETY NOTICE</span>
            <h2>FINE</h2>
          </div>
          <b>{usd(fine.amount)}</b>
        </div>
        <p className="fine-ticket-number">NOTICE #{String(fine.violationId).padStart(4, '0')}</p>
        <p className="fine-handwriting">Reason for this fine:</p>
        <p className="fine-reason">{fine.reason || fine.kind.replace(/_/g, ' ').toLowerCase()}</p>
        <p className="fine-handwriting">You must either pay this ticket now, or ignore it.</p>
        <p className="fine-warning">
          If ignored, after {graceDays} days the fine <strong>triples to {usd(fine.baseAmount * 3)}</strong> and is permanently marked on your career record.
        </p>
        <div className="fine-ticket-actions">
          <button className="fine-pay" onClick={() => onPay(fine.id)}>Pay Fine</button>
          <button className="fine-ignore" onClick={() => onIgnore(fine.id)}>Ignore It</button>
        </div>
        <small>Career record marks reduce future pay. Paid tickets do not leave a permanent mark.</small>
      </article>
    </div>
  );
}
