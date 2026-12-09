import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { createR2Storage } from "../src/r2-storage.mjs";
import { writeStoredFile } from "../src/stored-file-http.mjs";

const signedUrl = "https://test.r2.cloudflarestorage.com/bucket/key?signature=fixture";
const file = { file_id: 7, original_filename: "track name.mp3", mime_type: "audio/mpeg" };

function fixture({ headers = {}, query = "", remote = true } = {}) {
  let signed;
  let range;
  const chunks = [];
  const response = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  response.writeHead = (status, responseHeaders) => Object.assign(response, { status, responseHeaders });
  const serve = (options) => writeStoredFile({
    request: { url: `/api/files/7/download${query}`, headers },
    response, file, publicUrl: "https://agent.test",
    fileStorage: {
      async stat() { return { size: 5 }; },
      async directDownload(_file, options) { signed = options; return remote ? signedUrl : null; },
      async open(_file, requestedRange) { range = requestedRange; return Readable.from([Buffer.from("abc")]); },
    },
    sendJson(res, status, data) { res.status = status; res.json = data; res.end(); },
  }, options);
  return { serve, response, state: () => ({ signed, range, bytes: Buffer.concat(chunks).toString() }) };
}

test("stored browser files redirect directly to R2 without proxying the bytes", async () => {
  const { serve, response, state } = fixture({ headers: { range: "bytes=1-3" } });
  await serve();
  assert.equal(response.status, 307);
  assert.equal(response.responseHeaders.Location, signedUrl);
  assert.equal(response.responseHeaders["Cache-Control"], "private, no-store");
  assert.equal(response.responseHeaders["Referrer-Policy"], "no-referrer");
  assert.deepEqual(state(), {
    signed: { expiresInSeconds: 900, contentType: "audio/mpeg", contentDisposition: 'attachment; filename="track-name.mp3"' },
    range: undefined, bytes: "",
  });
});

test("frame timing reads proxy only a bounded byte range", async () => {
  const valid = fixture({ headers: { range: "bytes=1-3" } });
  await valid.serve({ maxProxyRangeBytes: 3 });
  assert.equal(valid.response.status, 206);
  assert.deepEqual(valid.state(), { signed: undefined, range: { start: 1, end: 3 }, bytes: "abc" });
  for (const headers of [{}, { range: "bytes=1-4" }]) {
    const invalid = fixture({ headers });
    await invalid.serve({ maxProxyRangeBytes: 3 });
    assert.equal(invalid.response.status, 416);
    assert.equal(invalid.state().range, undefined);
    assert.equal(invalid.state().signed, undefined);
  }
});

test("bearer clients opt in via URL resolution so their credentials never reach R2", async () => {
  const headers = { authorization: "Bearer private-device-key", range: "bytes=1-3" };
  const legacy = fixture({ headers });
  await legacy.serve({ disposition: "inline" });
  assert.equal(legacy.response.status, 206);
  assert.deepEqual(legacy.state(), { signed: undefined, range: { start: 1, end: 3 }, bytes: "abc" });
  const direct = fixture({ headers, query: "?delivery=url" });
  await direct.serve({ disposition: "inline", remainingSeconds: 35 });
  assert.deepEqual(direct.response.json, { url: signedUrl, direct: true });
  assert.equal(direct.state().signed.expiresInSeconds, 35);
  assert.equal(direct.state().bytes, "");
  const local = fixture({ headers, query: "?delivery=url", remote: false });
  await local.serve();
  assert.deepEqual(local.response.json, { url: "/api/files/7/download", direct: false });
});

test("R2 GET signature carries content disposition, MIME type, and private caching", async () => {
  const r2 = createR2Storage({
    accountId: "0".repeat(32), accessKeyId: "fixture", secretAccessKey: "fixture", bucket: "test-bucket",
  });
  const query = new URL(await r2.signDownload("files/7/key", {
    contentType: "audio/mpeg", contentDisposition: 'inline; filename="track.mp3"',
  })).searchParams;
  assert.equal(query.get("response-content-disposition"), 'inline; filename="track.mp3"');
  assert.equal(query.get("response-content-type"), "audio/mpeg");
  assert.equal(query.get("response-cache-control"), "private, no-store");
  assert.equal(query.get("X-Amz-SignedHeaders"), "host");
});
