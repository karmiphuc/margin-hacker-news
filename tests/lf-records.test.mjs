import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { lfRecords } from '../scripts/lib/lf-records.mjs';

async function collect(chunks, limit) {
  const lines = [];
  for await (const line of lfRecords(Readable.from(chunks), limit)) lines.push(line);
  return lines;
}

test('record reader separates LF only, including UTF-8 and CRLF split across chunks', async () => {
  const line = '{"text":"café\u2028between\u2029after 🌱"}';
  const bytes = Buffer.from(line + '\r\n\n{}\n{"final":true}');
  const chunks = Array.from(bytes, byte => Buffer.from([byte]));
  assert.deepEqual(await collect(chunks), [line, '', '{}', '{"final":true}']);
});

test('record limit is per decompressed record, measured in bytes including CR', async () => {
  assert.deepEqual(await collect([Buffer.from('é\nabc\nxyz')], 3), ['é', 'abc', 'xyz']);
  assert.deepEqual(await collect([Buffer.from('a\r\n')], 2), ['a']);
  await assert.rejects(() => collect([Buffer.from('éé')], 3), /Archive record exceeds validation memory limit/);
  await assert.rejects(() => collect([Buffer.from('ab'), Buffer.from('cd\n')], 3),
    /Archive record exceeds validation memory limit/);
  await assert.rejects(() => collect([Buffer.from('abcd\n{}\n')], 3),
    /Archive record exceeds validation memory limit/);
});

test('record reader rejects malformed UTF-8 and preserves non-initial BOM for JSON validation', async () => {
  await assert.rejects(() => collect([Buffer.from([0xf0, 0x9f]), Buffer.from([0x0a])]), /utf-8/i);
  assert.deepEqual(await collect([Buffer.from('{}\n\uFEFF{}')]), ['{}', '\uFEFF{}']);
  assert.deepEqual(await collect([]), []);
});
