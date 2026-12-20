import { Controller, Get, HttpException, Logger, Param, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/decorators.js';
import { objectStream } from '../../common/file-store.js';
import { EBILL_CSP } from '../labels/ebill.js';
import { SellerService } from '../seller/seller.service.js';

/**
 * The e-bill, for whoever holds the link that was texted to them.
 *
 * No session: the person opening it is a shop's customer with a phone and a
 * text message, not a user of ours. The signature in the link is the whole
 * of the access control (see `ebill.ts`), the route is rate limited, and the
 * page is told not to be indexed, cached by anyone in between, or framed.
 *
 * Answers are pages, not JSON — somebody is looking at this in a browser.
 */
@Controller('v1/public/bill')
export class PublicBillController {
  private readonly logger = new Logger(PublicBillController.name);

  constructor(private readonly seller: SellerService) {}

  private headers(res: Response): void {
    // Replaces the API's own policy, which allows a JSON API nothing at all
    // and would strip the page of its styles.
    res.setHeader('Content-Security-Policy', EBILL_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'private, no-store');
  }

  private refuse(res: Response, e: unknown): void {
    const status = e instanceof HttpException ? e.getStatus() : 500;
    if (status >= 500) this.logger.error(`e-bill failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    const gone = status === 404 || status === 403 || status === 400;
    this.headers(res);
    res.status(gone ? 404 : status === 429 ? 429 : 500).type('html').send(page(
      gone ? 'This bill link is not valid' : 'The bill could not be opened',
      gone ? 'Check that the whole link from the message was opened. If it still does not work, ask the shop to send the bill again.' : 'Please try again in a minute.',
    ));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':trackingNumber/:token')
  async bill(@Param('trackingNumber') trackingNumber: string, @Param('token') token: string, @Res() res: Response) {
    try {
      const html = await this.seller.ebillHtml(trackingNumber, token);
      this.headers(res);
      res.status(200).type('html').send(html);
    } catch (e) {
      this.refuse(res, e);
    }
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get(':trackingNumber/:token/photo/:id')
  async photo(@Param('trackingNumber') trackingNumber: string, @Param('token') token: string, @Param('id') id: string, @Res() res: Response) {
    try {
      const f = await this.seller.ebillPhoto(trackingNumber, token, id);
      const stream = await objectStream(f.objectKey);
      if (!stream) { this.refuse(res, new HttpException('gone', 404)); return; }
      res.setHeader('Content-Type', f.mime);
      res.setHeader('Content-Length', String(f.sizeBytes));
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      // The photo never changes once taken, and the page shows it every time
      // it is opened — the phone may keep its own copy for a day.
      res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch (e) {
      this.refuse(res, e);
    }
  }
}

function page(title: string, message: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>LEOEX</title>
<style>
  body { margin: 0; padding: 48px 24px; background: #f4f4f5; color: #111; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; text-align: center; }
  h1 { font-size: 19px; margin: 0 0 8px; }
  p { margin: 0 auto; max-width: 34ch; color: #444; }
</style></head>
<body><h1>${title}</h1><p>${message}</p></body></html>`;
}
