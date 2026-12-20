import { describe, expect, it } from 'vitest';
import { describeDexError, explainDexError } from './dex-errors.js';

describe('DEX errors — every answer app 505866 has had, matched to an owner', () => {
  it('ISV InsufficientPermission → Daraz grants the Logistics group', () => {
    expect(explainDexError({ type: 'ISV', code: 'InsufficientPermission', message: 'x' }, 'TRACK'))
      .toMatchObject({ key: 'ISV InsufficientPermission', owner: 'DEX' });
  });

  it('ISP PARTNER_NOT_FOUND → DEX creates the partner record', () => {
    expect(explainDexError({ type: 'ISP', code: 'PARTNER_NOT_FOUND', message: 'Partner with code 505866 not found' }))
      .toMatchObject({ key: 'ISP PARTNER_NOT_FOUND', owner: 'DEX', action: expect.stringContaining('partner record') });
  });

  it('ISP UNAUTHORIZED_ACCESS on history → DEX authorises that path for the partner', () => {
    const e = explainDexError({ type: 'ISP', code: 'UNAUTHORIZED_ACCESS', message: "You don't have permission to execute this request" }, 'TRACK');
    expect(e).toMatchObject({ owner: 'DEX' });
    expect(e!.action).toContain('/logistics/epis/packages/history');
    expect(e!.action).toContain('LEOEX001');
  });

  it('a bad signature is ours to fix', () => {
    expect(explainDexError({ type: 'ISV', code: 'IncompleteSignature' })).toMatchObject({ owner: 'LEOEX' });
  });

  it('a refused consign with errorCode is matched on errorCode', () => {
    expect(explainDexError({ success: false, code: '0', errorCode: 'BAD_REQUEST' })).toMatchObject({ owner: 'LEOEX' });
  });

  it('a success is not a refusal', () => {
    expect(explainDexError({ success: true, code: '0', data: {} })).toBeNull();
  });

  it('an unknown ISP code still names an owner', () => {
    expect(explainDexError({ type: 'ISP', code: 'SOMETHING_NEW' })).toMatchObject({ owner: 'DEX' });
  });

  it('quotes the request_id DEX support asks for', () => {
    expect(describeDexError({ type: 'ISP', code: 'UNAUTHORIZED_ACCESS', request_id: '0baf027617908412710285449' }, 'TRACK'))
      .toMatch(/^\[ISP UNAUTHORIZED_ACCESS\].*Who acts: DEX.*request_id 0baf027617908412710285449/);
  });
});
