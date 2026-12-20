import { BadRequestException } from '@nestjs/common';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { colomboRange } from './dates.js';

/**
 * Offset pagination for admin tables that need page numbers, with a hard
 * ceiling on page size so one request cannot pull the whole shipment table
 * into memory.
 */
export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200)
  per_page?: number;

  @IsOptional() @IsString() @MaxLength(120)
  q?: string;

  /**
   * "1" leaves test shops (`sellers.isTest`) out of the rows. Every CSV export
   * sends it — the owner does not want test accounts in exported files — while
   * the on-screen lists still show them, because that is where testing
   * happens. Endpoints with no seller behind their rows simply ignore it.
   */
  @IsOptional() @IsIn(['0', '1'])
  real_only?: string;

  /**
   * A range of Colombo calendar days, both ends inclusive (YYYY-MM-DD). The
   * Export button's "which days" picker sends it; each endpoint decides which
   * date column it means (booking date, pickup date, …). Either end may be
   * left off.
   */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a date like 2026-11-25' })
  from?: string;

  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a date like 2026-11-25' })
  to?: string;
}

const realDay = (d: string) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/**
 * `from`/`to` as a Prisma DateTime filter on Colombo day boundaries, or null
 * when neither was sent. A shop's day ends at midnight in Colombo, not UTC
 * (see colomboRange), so "25 November" means what the counter means by it.
 */
export function dayRange(query: PageQuery): { gte?: Date; lt?: Date } | null {
  const { from, to } = query;
  if (!from && !to) return null;
  for (const d of [from, to]) {
    if (d && !realDay(d)) throw new BadRequestException({ code: 'BAD_DATE', message: `${d} is not a real date` });
  }
  if (from && to && from > to) {
    throw new BadRequestException({ code: 'BAD_RANGE', message: 'The "from" date is after the "to" date' });
  }
  const r = colomboRange(from ?? to!, to ?? from!);
  return { ...(from ? { gte: r.gte } : {}), ...(to ? { lt: r.lt } : {}) };
}

/** True when the caller asked for test shops to be left out (see `real_only`). */
export function realOnly(query: PageQuery): boolean {
  return query.real_only === '1';
}

/**
 * Filters shared by the admin list endpoints.
 *
 * This class exists for a security reason, not a tidiness one. These handlers
 * used to be typed `@Query() query: PageQuery & { status?: string }`. TypeScript
 * erases an intersection to `Object`, and Nest's ValidationPipe skips `Object`
 * metatypes — so `whitelist`, `forbidNonWhitelisted`, the `per_page` ceiling and
 * the `q` length cap were all silently inert on every one of those routes. A
 * real class restores them. Fields are the union used across admin tables; an
 * endpoint simply ignores the ones it does not read.
 */
export class AdminListQuery extends PageQuery {
  @IsOptional() @IsString() @MaxLength(60) status?: string;
  @IsOptional() @IsString() @MaxLength(60) category?: string;
  @IsOptional() @IsString() @MaxLength(60) priority?: string;
  @IsOptional() @IsString() @MaxLength(60) channel?: string;
  @IsOptional() @IsString() @MaxLength(60) type?: string;
  @IsOptional() @IsString() @MaxLength(60) source?: string;
  @IsOptional() @IsString() @MaxLength(60) entity?: string;
  @IsOptional() @IsString() @MaxLength(60) operation?: string;
  @IsOptional() @IsString() @MaxLength(60) sensitive?: string;
  @IsOptional() @IsString() @MaxLength(60) success?: string;
  @IsOptional() @IsString() @MaxLength(60) courier_id?: string;
  @IsOptional() @IsString() @MaxLength(60) zone_id?: string;
  @IsOptional() @IsString() @MaxLength(60) country_id?: string;
  @IsOptional() @IsString() @MaxLength(60) seller_id?: string;
}

export interface Paged<T> {
  readonly data: readonly T[];
  readonly meta: {
    readonly page: number;
    readonly per_page: number;
    readonly total: number;
    readonly total_pages: number;
  };
}

export function pageParams(query: PageQuery): { skip: number; take: number; page: number; perPage: number } {
  const page = Math.max(1, query.page ?? 1);
  const perPage = Math.min(200, Math.max(1, query.per_page ?? 25));
  return { skip: (page - 1) * perPage, take: perPage, page, perPage };
}

export function paged<T>(data: readonly T[], total: number, page: number, perPage: number): Paged<T> {
  return {
    data,
    meta: { page, per_page: perPage, total, total_pages: Math.max(1, Math.ceil(total / perPage)) },
  };
}
