import { useState } from 'react';
import { api } from '../api';
import { useToast } from './Toast';
import { Spinner } from './ui';
import { openPrintable } from './printable';

/**
 * Print and text the counter receipt for a parcel that is already booked.
 *
 * Shared by the seller portal and the admin shipment page so a reprint is the
 * same document wherever it is asked for. Every reprint is stamped as one —
 * two copies of a receipt must not be presentable as two parcels.
 */
export function ReceiptActions({ base, trackingNumber, onError }: {
  /** The shipments collection this surface reads, e.g. `/v1/seller/shipments`. */
  base: string;
  trackingNumber: string;
  onError: (error: unknown) => void;
}) {
  const toast = useToast();
  const [sending, setSending] = useState(false);

  const print = async () => {
    onError(null);
    const tab = window.open('', '_blank');
    try {
      const html = await api<string>(`${base}/${encodeURIComponent(trackingNumber)}/receipt?reprint=1`, { raw: true });
      if (!openPrintable(tab, html)) toast.err('Allow pop-ups', 'The browser blocked the receipt tab.');
    } catch (err) { tab?.close(); onError(err); }
  };

  const text = async () => {
    setSending(true); onError(null);
    try {
      const r = await api<{ sent: boolean; to: string | null; error: string | null }>(
        `${base}/${encodeURIComponent(trackingNumber)}/receipt/sms`, { method: 'POST', body: {} },
      );
      if (r.sent) toast.ok('Receipt texted', r.to ?? '');
      else onError({ code: 'SMS_FAILED', message: r.error ?? 'The SMS gateway did not accept the message' });
    } catch (err) { onError(err); } finally { setSending(false); }
  };

  return (
    <>
      <button className="btn" onClick={print}>Print bill</button>
      <button className="btn" onClick={text} disabled={sending}>{sending ? <Spinner /> : 'Text bill'}</button>
    </>
  );
}
