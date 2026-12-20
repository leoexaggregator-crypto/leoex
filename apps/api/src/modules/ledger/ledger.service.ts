import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ACCOUNT_TYPES, type AccountRef, type LedgerTransaction } from './ledger.js';

/**
 * Persists a pure LedgerTransaction into ledger_accounts / ledger_entries.
 *
 * Runs inside the caller's database transaction, so a COD posting and the
 * status change that caused it either both exist or neither does. Accounts
 * are created on first use per owner (seller 14, carrier 7) — the chart of
 * accounts grows with the business rather than being pre-declared.
 */
@Injectable()
export class LedgerService {
  private async account(tx: Prisma.TransactionClient, ref: AccountRef, currency: string): Promise<bigint> {
    const ownerType = ref.ownerType ?? null;
    const ownerId = ref.ownerId != null ? BigInt(ref.ownerId) : null;
    // Platform-wide accounts have NULL owner columns, which the unique index
    // treats as distinct — so first-use creation is serialised on an advisory
    // lock instead of relying on the index.
    const key = `${ref.code}:${ownerType ?? ''}:${ownerId ?? ''}:${currency}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`.catch(() => undefined);
    const found = await tx.ledgerAccount.findFirst({
      where: { companyId: 1, code: ref.code, ownerType, ownerId, currency },
      select: { id: true },
    });
    if (found) return found.id;
    const created = await tx.ledgerAccount.create({
      data: { companyId: 1, code: ref.code, type: ACCOUNT_TYPES[ref.code], ownerType, ownerId, currency },
      select: { id: true },
    });
    return created.id;
  }

  /**
   * Idempotent on transaction id: replaying a delivery webhook must not
   * double-post the seller's payable.
   *
   * The count check below is only the fast path. Two replays arriving in the
   * same instant both see zero rows, so the real guarantee is the unique
   * index on (transactionId, legIndex): the legs are written with
   * `ON CONFLICT DO NOTHING`, which lets the second writer fall through
   * without raising — an error here would abort the caller's transaction, and
   * with it the status change that triggered the posting.
   *
   * Returns the number of legs actually written (0 when already posted).
   */
  async persist(tx: Prisma.TransactionClient, txn: LedgerTransaction, actorUserId?: bigint): Promise<number> {
    const existing = await tx.ledgerEntry.count({ where: { transactionId: txn.transactionId } });
    if (existing > 0) return 0;

    const rows: Prisma.LedgerEntryCreateManyInput[] = [];
    for (const [legIndex, leg] of txn.legs.entries()) {
      const [debitAccountId, creditAccountId] = await Promise.all([
        this.account(tx, leg.debit, leg.amount.currency),
        this.account(tx, leg.credit, leg.amount.currency),
      ]);
      rows.push({
        companyId: 1, transactionId: txn.transactionId, legIndex,
        debitAccountId, creditAccountId,
        amountMinor: leg.amount.minor, currency: leg.amount.currency,
        sourceType: txn.sourceType, sourceId: BigInt(txn.sourceId),
        memo: leg.memo, postedAt: txn.postedAt, createdBy: actorUserId ?? null,
      });
    }
    const written = await tx.ledgerEntry.createMany({ data: rows, skipDuplicates: true });
    return written.count;
  }

  /**
   * Posts the mirror image of an existing transaction (every leg swapped)
   * under `reverse-<id>`. Used when a forced status change undoes a delivery
   * that was already posted. A no-op when the original was never posted or
   * the reversal already exists.
   */
  async reverseById(tx: Prisma.TransactionClient, transactionId: string, reason: string, actorUserId?: bigint): Promise<number> {
    const entries = await tx.ledgerEntry.findMany({ where: { transactionId }, orderBy: { legIndex: 'asc' } });
    if (entries.length === 0) return 0;
    const reverseId = `reverse-${transactionId}`;
    if (await tx.ledgerEntry.count({ where: { transactionId: reverseId } })) return 0;
    const rows: Prisma.LedgerEntryCreateManyInput[] = entries.map((e, legIndex) => ({
      companyId: 1, transactionId: reverseId, legIndex,
      debitAccountId: e.creditAccountId, creditAccountId: e.debitAccountId,
      amountMinor: e.amountMinor, currency: e.currency,
      sourceType: e.sourceType, sourceId: e.sourceId,
      memo: `Reversal: ${e.memo ?? ''} (${reason})`, postedAt: new Date(), createdBy: actorUserId ?? null,
    }));
    const written = await tx.ledgerEntry.createMany({ data: rows, skipDuplicates: true });
    return written.count;
  }

  /**
   * Generation-aware posting.
   *
   * Natural ids (`delivery-42`) make a posting idempotent, which is right
   * until the event genuinely happens twice: a parcel delivered, forced back
   * to "out for delivery" (its posting reversed) and then delivered again. The
   * second delivery must post, and `persist` would silently skip it because
   * the first id exists. Generations solve it: `delivery-42`, `delivery-42#2`,
   * `delivery-42#3`… A new one is written only when the latest is reversed,
   * so a plain repeat is still a no-op.
   */
  async latestGeneration(tx: Prisma.TransactionClient, baseId: string): Promise<{ id: string; generation: number; reversed: boolean } | null> {
    const rows = await tx.ledgerEntry.findMany({
      where: { legIndex: 0, OR: [{ transactionId: baseId }, { transactionId: { startsWith: `${baseId}#` } }] },
      select: { transactionId: true },
    });
    if (rows.length === 0) return null;
    const gen = (id: string) => (id === baseId ? 1 : Number(id.slice(baseId.length + 1)) || 1);
    const latest = rows.map((r) => r.transactionId).sort((a, b) => gen(b) - gen(a))[0]!;
    const reversed = (await tx.ledgerEntry.count({ where: { transactionId: `reverse-${latest}` } })) > 0;
    return { id: latest, generation: gen(latest), reversed };
  }

  /** Posts `txn` unless its latest generation already stands; a reversed one is followed by the next generation. */
  async persistFresh(tx: Prisma.TransactionClient, txn: LedgerTransaction, actorUserId?: bigint): Promise<number> {
    const latest = await this.latestGeneration(tx, txn.transactionId);
    if (latest && !latest.reversed) return 0;
    const transactionId = latest ? `${txn.transactionId}#${latest.generation + 1}` : txn.transactionId;
    return this.persist(tx, { ...txn, transactionId }, actorUserId);
  }

  /** Reverses the latest standing generation of `baseId`; a no-op when nothing stands. */
  async reverseLatest(tx: Prisma.TransactionClient, baseId: string, reason: string, actorUserId?: bigint): Promise<number> {
    const latest = await this.latestGeneration(tx, baseId);
    if (!latest || latest.reversed) return 0;
    return this.reverseById(tx, latest.id, reason, actorUserId);
  }
}
