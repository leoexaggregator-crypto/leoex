import { describe, expect, it } from 'vitest';
import { assertSafePattern } from './admin-network.controller.js';

/**
 * Carrier status-mapping patterns are compiled and run against webhook text on
 * the API's single event loop. A pattern that backtracks exponentially does not
 * slow ingestion down — it stops the whole process. The old guard tried to spot
 * dangerous *shapes* syntactically and only caught nested quantifiers; these
 * are the shapes it missed.
 */
describe('assertSafePattern', () => {
  const rejects = (p: string) => expect(() => assertSafePattern(p)).toThrow(/backtracks catastrophically|PATTERN/);
  const accepts = (p: string) => expect(() => assertSafePattern(p)).not.toThrow();

  it('rejects the classic nested quantifier', () => rejects('/^(a+)+$/'));
  it('rejects alternation overlap the old guard missed', () => rejects('/^(a|a)+$/'));
  it('rejects prefix-overlapping alternation', () => rejects('/^(a|ab)*$/'));
  it('rejects optional-overlap alternation', () => rejects('/^(a|a?)+$/'));

  it('accepts the patterns operators actually write', () => {
    accepts('/delivered/i');
    accepts('/^OUT[_ ]FOR[_ ]DELIVERY$/i');
    accepts('/^(delivered|returned|cancelled)$/i');
    accepts('/attempt(ed)? \\d+/i');
    accepts('plain text is not a regex at all');
  });

  it('still rejects an uncompilable pattern with a clear code', () => {
    expect(() => assertSafePattern('/([a-z/')).toThrow(/does not compile/);
  });

  it('still enforces the length cap', () => {
    expect(() => assertSafePattern('/' + 'a'.repeat(250) + '/')).toThrow(/limited to/);
  });
});
