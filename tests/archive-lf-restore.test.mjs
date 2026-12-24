import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const first = {
  id: '2020-01-01_08',
  capturedAt: '2020-01-01T08:00:00Z',
  complete: true,
  stories: [{
    id: 1,
    title: 'Synthetic café \u2028title',
    url: 'https://example.org/first',
    article: { status: 'saved', text: 'Before\u2028between\u2029after 🌱' },
    comments: [{ id: 10, text: 'One\u2029two\nthree' }],
    commentsStatus: 'saved'
  }]
};
const second = {
  id: '2020-01-01_20',
  capturedAt: '2020-01-01T20:00:00Z',
  complete: false,
  stories: [{
    id: 2,
    title: 'Synthetic second story',
    url: 'https://example.org/second',
    article: { status: 'saved', text: 'Second\r\nrecord' },
    comments: [],
    commentsStatus: 'saved'
  }]
};

async function fixture(t, source, { editions = 2, stories = 2, manifestOverrides = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'margin-lf-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = join(root, 'archive.gz');
  const manifest = join(root, 'manifest.json');
  const output = join(root, 'restored');
  const packed = gzipSync(source);
  await writeFile(archive, packed);
  await writeFile(manifest, JSON.stringify({
    format: 'margin-archive-jsonl-gzip-v1',
    includesAuthentication: false,
    sha256: createHash('sha256').update(packed).digest('hex'),
    editions,
    stories,
    ...manifestOverrides
  }));
  return { output, result: spawnSync(process.execPath, [
    'scripts/unpack-archive.mjs', archive, manifest, output
  ], { encoding: 'utf8' }) };
}

test('unpacker preserves literal Unicode line separators, CRLF, and a final record without LF', async t => {
  // JSON.stringify emits U+2028 and U+2029 literally, as valid JSON string values.
  const source = JSON.stringify(first) + '\r\n' + JSON.stringify(second);
  assert(source.includes(String.fromCodePoint(0x2028)));
  assert(source.includes(String.fromCodePoint(0x2029)));
  const { output, result } = await fixture(t, source);
  assert.equal(result.status, 0, result.stderr);
  for (const edition of [first, second]) {
    assert.deepEqual(JSON.parse(await readFile(join(output, 'snapshots', edition.id + '.json'))), edition);
    const story = edition.stories[0];
    const hash = createHash('sha256').update(story.url).digest('hex');
    const article = JSON.parse(await readFile(join(output, 'cache/articles', hash + '.json')));
    assert.deepEqual(article.article, story.article);
    const comments = JSON.parse(await readFile(join(output, 'cache/comments', story.id + '.json')));
    assert.deepEqual(comments.comments, story.comments);
  }
  assert.deepEqual(JSON.parse(await readFile(join(output, 'backups', first.id + '.json'))), first);
  await assert.rejects(readFile(join(output, 'backups', second.id + '.json')), { code: 'ENOENT' });
  const summary = JSON.parse(await readFile(join(output, 'restore-manifest.json')));
  assert.equal(summary.editions, 2);
  assert.equal(summary.stories, 2);
  assert.equal(summary.articleCacheEntries, 2);
  assert.equal(summary.commentCacheEntries, 2);
  assert.equal(summary.authenticationRestored, false);
});

test('unpacker rejects duplicate, malformed, and authentication-bearing records', async t => {
  const duplicate = JSON.stringify(second) + '\n' + JSON.stringify(second);
  assert.match((await fixture(t, duplicate)).result.stderr, /Duplicate edition/);
  const malformed = JSON.stringify(second) + '\n{"truncated":';
  assert.notEqual((await fixture(t, malformed)).result.status, 0);
  const withAuth = JSON.stringify({ ...second, token: 'synthetic-value' });
  assert.match((await fixture(t, withAuth, { editions: 1, stories: 1 })).result.stderr,
    /Authentication material is not allowed in an archive/);
});

test('unpacker rejects manifests that authorize authentication or do not match totals', async t => {
  const valid = JSON.stringify(second);
  const auth = await fixture(t, valid, { manifestOverrides: { includesAuthentication: true } });
  assert.notEqual(auth.result.status, 0);
  assert.match(auth.result.stderr, /Unsupported manifest/);
  const totals = await fixture(t, valid);
  assert.notEqual(totals.result.status, 0);
  assert.match(totals.result.stderr, /Archive totals do not match manifest/);
});

test('unpacker preserves a large record spanning gunzip chunks', async t => {
  const text = 'x'.repeat(16 * 1024 - 1) + '🌱\u2028' + 'café'.repeat(300000) + '\u2029end';
  const long = {
    ...first,
    stories: [{ ...first.stories[0], article: { status: 'saved', text } }]
  };
  const { output, result } = await fixture(t, JSON.stringify(long) + '\n' + JSON.stringify(second) + '\n');
  assert.equal(result.status, 0, result.stderr);
  const restored = JSON.parse(await readFile(join(output, 'snapshots', long.id + '.json')));
  assert.equal(restored.stories[0].article.text, text);
  assert.equal(createHash('sha256').update(restored.stories[0].article.text).digest('hex'),
    createHash('sha256').update(text).digest('hex'));
});
