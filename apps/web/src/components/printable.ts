/**
 * Opens a server-rendered document (a receipt, a label) in a tab and prints it.
 *
 * These documents cannot be plain links: they need an Authorization header, so
 * a fresh tab would arrive without a token and the token must not go in a URL.
 * They are fetched here and written into a blank tab instead.
 *
 * A blank tab opened this way inherits the opener's origin **and its
 * Content-Security-Policy**. The site is served `script-src 'self'` with no
 * 'unsafe-inline', so nothing inside the written document can run — an
 * `onclick="window.print()"` on its Print button is dropped without an error
 * anyone sees, and the button just sits there. That is what this exists to fix:
 * the opener's own script context is trusted, so the handlers are attached from
 * out here.
 */
export function openPrintable(
  tab: Window | null,
  html: string,
  { autoPrint = true }: { autoPrint?: boolean } = {},
): boolean {
  if (!tab) return false;
  tab.document.open();
  tab.document.write(html);
  tab.document.close();

  const wire = () => {
    for (const el of Array.from(tab.document.querySelectorAll<HTMLElement>('[data-act]'))) {
      const act = el.dataset.act;
      el.onclick = () => {
        if (act === 'print') tab.print();
        else if (act === 'close') tab.close();
      };
    }
    // The action bar is screen-only in the document's own stylesheet, so it
    // never reaches the paper.
    if (autoPrint) tab.setTimeout(() => tab.print(), 150);
  };

  // document.close() usually leaves the tab already parsed, but a slow image
  // (a logo, a barcode) can still be pending — printing then yields a blank
  // page, so wait for load when the tab has not finished.
  if (tab.document.readyState === 'complete') wire();
  else tab.addEventListener('load', wire, { once: true });
  return true;
}
