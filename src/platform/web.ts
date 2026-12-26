/**
 * Plain-web fallbacks for the things the app does natively: saving a picture and copying a link.
 * Both are best effort — the page may be in a sandbox that forbids them — so each reports what
 * happened instead of throwing.
 */

/** Offers `blob` for download under `name`. True if the click could be dispatched at all. */
export function downloadBlob(doc: Document, blob: Blob, name: string): boolean {
  try {
    const url = URL.createObjectURL(blob);
    const anchor = doc.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    (doc.body ?? doc.documentElement).appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

/** Puts `text` on the clipboard. False whenever the page is not allowed to. */
export async function copyText(nav: Navigator, text: string): Promise<boolean> {
  try {
    if (!nav.clipboard) return false;
    await nav.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
