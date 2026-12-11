// lesson-transfer.js: a lesson file sent inside a link by the lesson builder ("Send to iPREP").
//
// The builder opens  items.html?import=1&policy=interaction&id=<slug>#prep-tutor=gz1.<data>
// where <data> is the whole lesson file (the bytes of the downloaded .prep-tutor.json), gzipped, then base64url with no "="
// padding. It rides in the #fragment, which a browser never sends to a server, so the file does not pass through GitHub Pages
// or its logs. It does stay in the browser's own history, because the browser records the address it opened.
//
// The page takes the fragment off the address at once (so a reload or a copied link does not carry it) and keeps it in
// sessionStorage, this tab only, so it survives a sign-in. It is kept with the address's query and the time, and given back
// only to the same query within MAX_AGE_MS: a lesson left behind is never offered on a later, different visit. It is read
// exactly as a dropped file is (tutor-setup-file.js), and put down once it is in a form. Nothing is saved until Save.

import { MAX_FILE_BYTES } from './tutor-setup-file.js';

export const FRAGMENT_KEY = 'prep-tutor';
export const STORE_KEY = 'prep.lessonTransfer';
export const FORMAT = 'gz1';
export const MAX_LINK_CHARS = 1500000;          // the builder makes no longer link; it falls back to the Download button
export const MAX_AGE_MS = 30 * 60 * 1000;       // long enough for a sign-in, short enough that a forgotten one is not offered
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const isImport = (search) => new URLSearchParams(String(search || '')).get('import') === '1';

/**
 * Take a "Send to iPREP" fragment off the address and keep it for this tab, with the query it came with.
 * A visit that is not an import link puts down anything kept before.
 * @returns {'none'|'kept'|'ignored'|'too-large'|'not-kept'}  'ignored': a fragment on an address without import=1;
 *          'not-kept': the browser would not store it (private mode, storage full)
 */
export function takeFragment(loc = globalThis.location, storage = globalThis.sessionStorage, hist = globalThis.history, now = Date.now()) {
  const hash = String(loc?.hash || '');
  const prefix = `#${FRAGMENT_KEY}=`;
  if (!hash.startsWith(prefix)) {
    if (!isImport(loc?.search)) dropTransfer(storage);
    return 'none';
  }
  hist.replaceState(null, '', loc.pathname + loc.search);
  dropTransfer(storage);                        // an older one never stands in for this one, kept or not
  if (!isImport(loc.search)) return 'ignored';
  const value = hash.slice(prefix.length);
  if (value.length > MAX_LINK_CHARS) return 'too-large';
  try { storage.setItem(STORE_KEY, JSON.stringify({ search: loc.search, at: now, value })); return 'kept'; } catch { return 'not-kept'; }
}

/** The kept value for this query, or '' (none, another query's, or too old). */
export function pendingTransfer(search, storage = globalThis.sessionStorage, now = Date.now()) {
  let kept;
  try { kept = JSON.parse(storage.getItem(STORE_KEY) || 'null'); } catch { return ''; }
  if (!kept || typeof kept.value !== 'string' || kept.search !== search) return '';
  return now - kept.at >= 0 && now - kept.at < MAX_AGE_MS ? kept.value : '';
}

export function dropTransfer(storage = globalThis.sessionStorage) {
  try { storage.removeItem(STORE_KEY); } catch { /* nothing kept */ }
}

const BROKEN = 'The lesson in this link could not be read. In the lesson builder, download the lesson file and drop it here instead.';

/**
 * Turn a kept value back into the lesson file's text.
 * @returns {Promise<{ ok: true, text: string } | { ok: false, problem: string }>}
 */
export async function unpackTransfer(value) {
  const dot = String(value || '').indexOf('.');
  const format = dot > 0 ? value.slice(0, dot) : '';
  if (format !== FORMAT) {
    return { ok: false, problem: 'This link was made by a lesson builder this page does not know. Download the lesson file in the builder and drop it here instead.' };
  }
  const data = value.slice(dot + 1);
  if (!data || !B64URL_RE.test(data)) return { ok: false, problem: BROKEN };
  if (typeof globalThis.DecompressionStream !== 'function') {
    return { ok: false, problem: 'This browser cannot open a lesson sent in a link. Download the lesson file in the builder and drop it here instead.' };
  }
  let bytes;
  try { bytes = fromBase64Url(data); } catch { return { ok: false, problem: BROKEN }; }
  // Unpacked a piece at a time, and stopped past the file limit, so a small link cannot fill the browser's memory.
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > MAX_FILE_BYTES) { reader.cancel().catch(() => {}); return { ok: false, problem: 'The lesson in this link is too large to be a lesson file.' }; }
      parts.push(chunk);
    }
  } catch { return { ok: false, problem: BROKEN }; }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(all) }; } catch { return { ok: false, problem: BROKEN }; }
}

function fromBase64Url(s) {
  if (s.length % 4 === 1) throw new Error('not base64url');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
