// test-grounding-skill.mjs — the tutor-grounding skill a director downloads from Help.
//
// WHAT THIS DEFENDS
//   site/help/files/tutor-grounding.zip is what a director downloads; _builder/skills/tutor-grounding/SKILL.md is the source
//   that is edited. The zip must hold that source, byte for byte, at tutor-grounding/SKILL.md (the folder name claude.ai and
//   Claude Code both expect), stored without compression so this check can read it with no library. And the help page must
//   link the zip by a path that resolves from site/faculty/help.html.
//
// WHAT THIS CANNOT PROVE
//   That claude.ai accepts the upload, or that the skill writes a good file. Rebuild the zip after any edit to the source
//   (see the CHANGELOG entry of 2026-12-29 for the three-line Python that makes it).

import { check, eq, section, summary, REPO } from './harness.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { resolve } from 'node:path';

const src = readFileSync(resolve(REPO, '_builder/skills/tutor-grounding/SKILL.md'));
const zip = readFileSync(resolve(REPO, 'site/help/files/tutor-grounding.zip'));
const help = readFileSync(resolve(REPO, 'site/help/director-assignment-setup.md'), 'utf8');

section('the zip holds the source');
{
  const name = 'tutor-grounding/SKILL.md';
  check('the first entry is a local file header', zip.readUInt32LE(0) === 0x04034b50);
  const method = zip.readUInt16LE(8), size = zip.readUInt32LE(22), nlen = zip.readUInt16LE(26), xlen = zip.readUInt16LE(28);
  eq('the entry is stored, not compressed', method, 0);
  eq('the entry is the skill folder and its SKILL.md', zip.subarray(30, 30 + nlen).toString('utf8'), name);
  const body = zip.subarray(30 + nlen + xlen, 30 + nlen + xlen + size);
  check('the entry is the source, byte for byte', body.equals(src), `zip ${body.length} bytes, source ${src.length} bytes`);
  check('the source starts with its front matter', src.subarray(0, 4).toString() === '---\n' || src.subarray(0, 5).toString() === '---\r\n');
  check('the skill is named tutor-grounding', /^name: tutor-grounding$/m.test(src.toString('utf8')));
  eq('the stored checksum matches the source', zip.readUInt32LE(14) >>> 0, crc32(src) >>> 0);
  // The end-of-central-directory record: exactly one entry, and its central directory points back at offset 0.
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  check('the zip ends with a central directory record', eocd > 0);
  eq('the zip holds exactly one file', zip.readUInt16LE(eocd + 10), 1);
  const cd = zip.readUInt32LE(eocd + 16);
  check('the central directory entry names the same file at offset 0',
    zip.readUInt32LE(cd) === 0x02014b50 && zip.subarray(cd + 46, cd + 46 + zip.readUInt16LE(cd + 28)).toString('utf8') === name
    && zip.readUInt32LE(cd + 42) === 0 && zip.readUInt32LE(cd + 16) >>> 0 === crc32(src) >>> 0);
  // claude.ai's skill checker refuses angle brackets in the description.
  const front = src.toString('utf8').split(/\r?\n---\r?\n/)[0];
  // The `>` after `description:` is YAML's folded-text marker, not part of the text.
  check('the description has no angle brackets', !/[<>]/.test(front.replace(/^description:\s*>-?\s*$/m, '')));
}

section('the help page links it');
{
  const m = help.match(/\]\(([^)]*tutor-grounding\.zip)\)/);
  check('the help page links the zip', !!m);
  if (m) check('the link resolves from site/faculty/help.html', existsSync(resolve(REPO, 'site/faculty', m[1])), m[1]);
  check('the help page shows the command', help.includes('/tutor-grounding '));
}

summary();
