import { day } from '../api';

/**
 * Visual shipment lifecycle.
 *
 * Six stages a person recognises, with the fifteen internal statuses folded
 * onto them. Exception states do not get their own stage — a failed attempt
 * shows *where* in the journey it happened, which is what the reader needs.
 */
const STAGES = [
  { key: 'created', label: 'Created', statuses: ['CREATED'] },
  { key: 'confirmed', label: 'Confirmed', statuses: ['CONFIRMED', 'PICKUP_REQUESTED'] },
  { key: 'picked', label: 'Picked up', statuses: ['PICKED_UP', 'PROCESSING'] },
  { key: 'transit', label: 'In transit', statuses: ['IN_TRANSIT', 'AT_HUB'] },
  { key: 'ofd', label: 'Out for delivery', statuses: ['OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED'] },
  { key: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
] as const;

const RETURN = [
  { key: 'rr', label: 'Return requested', statuses: ['RETURN_REQUESTED', 'FAILED'] },
  { key: 'ret', label: 'Returning', statuses: ['RETURNING'] },
  { key: 'rd', label: 'Returned', statuses: ['RETURNED'] },
] as const;

export interface StepEvent { status: string; at: string }

export function Stepper({ status, events = [] }: { status: string; events?: StepEvent[] }) {
  const isReturn = ['RETURN_REQUESTED', 'RETURNING', 'RETURNED', 'FAILED'].includes(status);
  const track = isReturn ? RETURN : STAGES;
  const idx = track.findIndex((s) => (s.statuses as readonly string[]).includes(status));
  const cancelled = status === 'CANCELLED';
  const firstAt = (statuses: readonly string[]) =>
    events.filter((e) => statuses.includes(e.status)).sort((a, b) => a.at.localeCompare(b.at))[0]?.at;

  return (
    <div>
      {isReturn ? (
        <div className="note warn" style={{ marginBottom: 12 }}>
          <strong>This parcel is on its way back.</strong>
          <div className="hint">Delivery was not completed. The return leg is tracked below on the same number.</div>
        </div>
      ) : null}
      <div className="stepper" role="list" aria-label="Delivery progress">
        {track.map((s, i) => {
          let cls = '';
          if (cancelled) cls = i === 0 ? 'bad' : '';
          else if (i < idx) cls = 'done';
          else if (i === idx) cls = status === 'DELIVERY_ATTEMPTED' ? 'warn' : status === 'FAILED' ? 'bad' : (status === 'DELIVERED' || status === 'RETURNED') ? 'done' : 'now';
          const at = firstAt(s.statuses);
          return (
            <div key={s.key} className={`step ${cls}`} role="listitem" aria-current={i === idx ? 'step' : undefined}>
              <div className="pt" />
              <div className="lb">{cancelled && i === 0 ? 'Cancelled' : s.label}</div>
              {at ? <div className="ts">{day(at)}</div> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
