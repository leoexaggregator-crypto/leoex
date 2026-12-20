import { Controller, Get, HttpException, Logger, NotFoundException, Param, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { EBILL_CSP } from '../labels/ebill.js';
import { ReceivablesService } from '../settlement/receivables.service.js';
import { noticeCsv, noticeHtml, noticeLinkValid } from '../settlement/receivables.js';
import { WeeklyDueService } from '../settlement/weekly-due.service.js';

/**
 * The payment notice, for the shop that was texted the link.
 *
 * No session, like the e-bill: the owner opens it from a message on whatever
 * phone is in their hand. The signature and the expiry day in the link are
 * the whole of the access control; a wrong link and a shop that does not
 * exist get the same page. The figures are today's, not the day the text was
 * sent, so a shop that has paid sees that it has.
 */
@Controller('v1/public/due')
export class PublicDueController {
  private readonly logger = new Logger(PublicDueController.name);

  constructor(private readonly prisma: PrismaService, private readonly receivables: ReceivablesService, private readonly weekly: WeeklyDueService) {}

  /** The same bill as a file: one row per parcel. Same link, same signature. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get(':sellerId/:expires/:token/orders.csv')
  async csv(@Param('sellerId') sellerId: string, @Param('expires') expires: string, @Param('token') token: string, @Res() res: Response) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, no-store');
    const id = /^\d{1,9}$/.test(sellerId) ? Number(sellerId) : NaN;
    const exp = /^\d{1,7}$/.test(expires) ? Number(expires) : NaN;
    try {
      if (!noticeLinkValid(id, exp, token) || !(await this.prisma.seller.count({ where: { id, deletedAt: null } }))) throw new NotFoundException();
      const now = new Date();
      const body = noticeCsv(await this.receivables.forSeller(id, now), now);
      res.setHeader('Content-Disposition', `attachment; filename="leoex-bill-${now.toISOString().slice(0, 10)}.csv"`);
      res.status(200).type('text/csv; charset=utf-8').send(body);
    } catch (e) {
      const status = e instanceof HttpException ? e.getStatus() : 500;
      if (status >= 500) this.logger.error(`payment notice csv failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      res.status(status === 429 ? 429 : status >= 500 ? 500 : 404).type('text/plain').send(status >= 500 ? 'Please try again in a minute.' : 'This link is not valid any more.');
    }
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':sellerId/:expires/:token')
  async notice(@Param('sellerId') sellerId: string, @Param('expires') expires: string, @Param('token') token: string, @Res() res: Response) {
    res.setHeader('Content-Security-Policy', EBILL_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const id = /^\d{1,9}$/.test(sellerId) ? Number(sellerId) : NaN;
      const exp = /^\d{1,7}$/.test(expires) ? Number(expires) : NaN;
      if (!noticeLinkValid(id, exp, token)) throw new NotFoundException();
      const exists = await this.prisma.seller.count({ where: { id, deletedAt: null } });
      if (!exists) throw new NotFoundException();
      const now = new Date();
      const rows = await this.prisma.systemSetting.findMany({ where: { companyId: 1, key: { in: ['topup.payTo', 'site.phone', 'site.whatsapp'] } } });
      const get = (k: string) => { const r = rows.find((x) => x.key === k); return r?.value == null ? '' : String(r.value); };
      const html = noticeHtml(await this.receivables.forSeller(id, now), { payTo: get('topup.payTo'), hotline: get('site.phone'), whatsapp: get('site.whatsapp'), now, enforced: (await this.weekly.state()).enforce });
      res.status(200).type('html').send(html);
    } catch (e) {
      const status = e instanceof HttpException ? e.getStatus() : 500;
      if (status >= 500) this.logger.error(`payment notice failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
      const gone = status < 500 && status !== 429;
      res.status(gone ? 404 : status).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>LEOEX</title>
<style>body{margin:0;padding:48px 24px;background:#f4f4f5;color:#111;font:15px/1.5 system-ui,sans-serif;text-align:center}h1{font-size:19px;margin:0 0 8px}p{margin:0 auto;max-width:36ch;color:#444}</style></head>
<body><h1>${gone ? 'This link is not valid any more' : 'The page could not be opened'}</h1><p>${gone ? 'Open the LEOEX app → Money to see your balance, or call the hotline for a new link.' : 'Please try again in a minute.'}</p></body></html>`);
    }
  }
}
