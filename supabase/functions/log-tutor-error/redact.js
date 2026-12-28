// redact.js — remove anything shaped like a Google AI Studio key before log-tutor-error stores it.
//
// WHY. When Google suspends a key, its 401/403 message repeats the key in full. The Gemini lesson pages put up
// to 300 characters of that message in `detail` and post it here, so until this file existed the error log
// stored whole cadet keys (76 rows by a count of 2026-12-28, every one from 26 August to 2 November 2026),
// readable by every staff member. A suspended key is dead, but a key is a secret whatever its state, and
// most of those rows also carry the last name the cadet typed.
//
// WHAT IT MATCHES. The same three shapes site/gemini/key-check.html scrubs, kept in step with it:
//   AIza…            the older key form (AIza + 35 characters)
//   AQ.…             the newer form (AQ. + 50); the dot inside the class matters, see key-check.html
//   api_key:…        Google's own label in front of an echoed key
// Ten characters after the prefix is enough to count: Google sometimes echoes only a prefix, and a cut at
// 300 characters can leave part of a key. Shorter fragments carry too little of a key to matter.
//
// Plain JavaScript with no imports, so index.ts (Deno) and tests/app-schema/test-log-redact.mjs (Node) load the
// same code. Applied to every string field before its length cap, so no field can carry a key into the table.

export const KEY_REMOVED = "[key removed]";

export function redactKeys(s) {
  if (typeof s !== "string" || !s) return s;
  return s
    .replace(/api_key:\s*[0-9A-Za-z_\-.]{4,}/g, `api_key:${KEY_REMOVED}`)
    .replace(/AIza[0-9A-Za-z_\-]{10,}/g, KEY_REMOVED)
    .replace(/AQ\.[0-9A-Za-z_\-.]{10,}/g, KEY_REMOVED);
}
