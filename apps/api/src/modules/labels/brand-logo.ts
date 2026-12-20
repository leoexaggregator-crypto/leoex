/**
 * The LEOEX wordmark as it goes on a printed label: black on white, one bit.
 *
 * The brand artwork (2026-09-24 gold "LeoEx" lockup) is gold on maroon, so on a
 * white label it would print as a grey smudge. This is the same artwork reduced to its silhouette and thresholded,
 * which is all a 203 dpi thermal head can lay down anyway. The tagline line is
 * cropped off: at the height a label header gives the logo it would come out as
 * a smudge, and a smudge under the brand looks worse than no tagline.
 *
 * Inlined as a data URI, not fetched, because a label has to render with no
 * network — the printer is often on a hub PC that cannot reach us, and a logo
 * that fails to load is a reprint.
 */
export const LEOEX_LABEL_LOGO = [
  'data:image/png;base64,',
  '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',
].join('');
