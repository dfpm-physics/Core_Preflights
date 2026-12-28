// test-log-redact.mjs — log-tutor-error removes key-shaped text before it stores a row. Offline: it loads
// supabase/functions/log-tutor-error/redact.js directly and the function source as text.
//
// The test keys are built here at run time, so no key-shaped string sits in this file for a secret scan to find.

import { readFileSync } from 'node:fs';
import { check, section, summary } from './harness.mjs';
import { redactKeys, KEY_REMOVED } from '../../supabase/functions/log-tutor-error/redact.js';

const fill = (n) => 'x7Q_-'.repeat(20).slice(0, n);
const OLD = 'AIza' + fill(35);          // 39 characters, the older form
const NEW = 'AQ.' + fill(25) + '.' + fill(24);   // 53 characters, the newer form, with a dot inside

section('the three key shapes');
const google = (k) => `API key not valid. Please pass a valid API key. [reason: API_KEY_INVALID, api_key:${k}] Key ${k} is suspended.`;
for (const [name, k] of [['older AIza key', OLD], ['newer AQ. key', NEW]]) {
  const out = redactKeys(google(k));
  check(`${name}: no part of it is left`, !out.includes(k) && !out.includes(k.slice(0, 14)), out);
  check(`${name}: the rest of Google's message is kept`, out.startsWith('API key not valid.') && out.includes(KEY_REMOVED));
}
check('a bare AQ. key alone is removed whole, dot and tail included', !redactKeys('Key ' + NEW + ' is suspended.').includes(NEW.slice(29)));
check('a key cut short by the 300-character cap is removed', !redactKeys('... ' + NEW.slice(0, 20)).includes(NEW.slice(0, 20)));
check('a bare api_key: label is removed', !redactKeys('api_key:' + fill(8)).includes(fill(8)));

section('what it leaves alone');
const plain = 'Resource has been exhausted (e.g. check quota). model gemini-3.5-flash 429';
check('a message with no key comes back unchanged', redactKeys(plain) === plain);
check('a short AIza or AQ. fragment is left (too little of a key to matter)', redactKeys('AIzaShort AQ.abc') === 'AIzaShort AQ.abc');
check('non-strings pass through', redactKeys(null) === null && redactKeys(7) === 7 && redactKeys('') === '');

section('the function uses it on every text field');
const src = readFileSync(new URL('../../supabase/functions/log-tutor-error/index.ts', import.meta.url), 'utf8');
check('index.ts imports redact.js', /import \{ redactKeys \} from "\.\/redact\.js";/.test(src));
check('str() redacts before it caps', /const s = redactKeys\(v\)\.trim\(\);/.test(src));
check('the kinds and quota_ids names are redacted', (src.match(/redactKeys\(String\(name\)\)/g) || []).length === 2);
check('every stored text field goes through str()',
  ['cadet_ref', 'kind', 'finish_reason', 'detail', 'model', 'mode', 'phase', 'client']
    .every((f) => new RegExp(`\\n\\s+${f}: str\\(p\\.`).test(src.replace(/\r\n/g, '\n'))));

summary();
