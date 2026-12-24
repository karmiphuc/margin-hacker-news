// JSONL uses LF as its record separator, not every Unicode line separator.
// Work with decompressed bytes so chunk boundaries cannot split UTF-8 decoding.
const DEFAULT_MAX_RECORD_BYTES = 256 * 1024 * 1024;

export async function* lfRecords(input, maxRecordBytes = DEFAULT_MAX_RECORD_BYTES) {
  if (!Number.isSafeInteger(maxRecordBytes) || maxRecordBytes < 1) {
    throw new RangeError('Invalid archive record size limit');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let parts = [];
  let size = 0;

  function append(bytes) {
    if (!bytes.length) return;
    if (bytes.length > maxRecordBytes - size) {
      throw Error('Archive record exceeds validation memory limit');
    }
    size += bytes.length;
    parts.push(bytes);
  }

  function finish(crlf) {
    const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts, size);
    parts = [];
    size = 0;
    const end = crlf && bytes.at(-1) === 0x0d ? bytes.length - 1 : bytes.length;
    return decoder.decode(bytes.subarray(0, end));
  }

  for await (const chunk of input) {
    if (!(chunk instanceof Uint8Array)) throw TypeError('Archive input must be bytes');
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    let lf;
    while ((lf = bytes.indexOf(0x0a, start)) !== -1) {
      append(bytes.subarray(start, lf));
      yield finish(true);
      start = lf + 1;
    }
    append(bytes.subarray(start));
  }

  if (size) yield finish(false);
}
