// Forward only a single open range. Multi-part responses are not media files.
function resumeHeaders(request, limit) {
  const headers = { 'accept-encoding': 'identity' };
  const range = request.range;
  if (range == null) return headers;
  const match = /^bytes=(\d{1,12})-$/.exec(range);
  if (!match || Number(match[1]) >= limit) return null;
  headers.range = range;
  const tag = request['if-range'];
  if (tag && /^(?:"[\x21\x23-\x7e]{1,256}"|[A-Za-z]{3}, \d\d [A-Za-z]{3} \d{4} \d\d:\d\d:\d\d GMT)$/.test(tag)) headers['if-range'] = tag;
  return headers;
}

function rangeResponse(request, upstream, limit) {
  const headers = {};
  const length = upstream.headers['content-length'];
  if (length != null && (!/^\d+$/.test(length) || Number(length) > limit)) return { error: 413 };
  if (upstream.headers['content-encoding'] && upstream.headers['content-encoding'] !== 'identity') return { error: 502 };
  if (upstream.status === 206) {
    const part = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(upstream.headers['content-range']);
    if (!request.range || !part) return { error: 502 };
    const [start, end, total] = part.slice(1).map(Number);
    if (total > limit) return { error: 413 };
    if (start !== Number(request.range.slice(6, -1)) || end !== total - 1 || start > end ||
        (length != null && Number(length) !== total - start)) return { error: 502 };
    headers['content-range'] = part[0];
    headers['content-length'] = String(total - start);
  } else if (length != null) headers['content-length'] = length;
  for (const key of ['etag', 'last-modified', 'accept-ranges']) {
    if (upstream.headers[key]) headers[key] = upstream.headers[key];
  }
  return { headers, maxBytes: Number(headers['content-length'] ?? limit) };
}

module.exports = { resumeHeaders, rangeResponse };
