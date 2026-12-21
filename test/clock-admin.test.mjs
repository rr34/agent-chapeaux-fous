import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { callClockAdmin, clockAdminRoute, publishClockImage } from "../src/clock-admin.mjs";
import { awimAdminAccess } from "../src/awim-capture.mjs";

const token = "a".repeat(64);

test("AWIM and clock administration share a person ID and use independent credentials", () => {
  const awimToken = "Ab7".repeat(16);
  const environment = { AWIM_ADMIN_PERSON_ID: "42", AWIM_ADMIN_TOKEN: awimToken, CLOCK_API_ADMIN_TOKEN: token };
  const person = { personId: 42, experience: "full" };
  assert.deepEqual(awimAdminAccess(person, "clock", environment), { status: 200, token });
  assert.deepEqual(awimAdminAccess(person, "awim", environment), { status: 200, token: awimToken });
  for (const service of ["awim", "clock"]) {
    const name = service === "clock" ? "CLOCK_API_ADMIN_TOKEN" : "AWIM_ADMIN_TOKEN";
    const longest = "Ab7D".repeat(32);
    assert.deepEqual(awimAdminAccess(person, service, { ...environment, [name]: longest }), { status: 200, token: longest });
    for (const invalid of ["Ab7".repeat(15), `${longest}x`, `${awimToken}\n`, `${awimToken}é`]) {
      assert.equal(awimAdminAccess(person, service, { ...environment, [name]: invalid }).status, 503);
    }
    assert.equal(awimAdminAccess(null, service, environment).status, 401);
    assert.equal(awimAdminAccess({ ...person, personId: 7 }, service, environment).status, 403);
    assert.equal(awimAdminAccess({ ...person, personId: "42" }, service, environment).status, 403);
    assert.equal(awimAdminAccess({ ...person, experience: "light" }, service, environment).status, 403);
    for (const invalid of ["", "0", "-42", "4.2e1", "9007199254740992"]) {
      assert.equal(awimAdminAccess(person, service, { ...environment, AWIM_ADMIN_PERSON_ID: invalid }).status, 503);
    }
  }
  const awimOnly = { ...environment, CLOCK_API_ADMIN_TOKEN: "" };
  assert.equal(awimAdminAccess(person, "awim", awimOnly).status, 200);
  assert.equal(awimAdminAccess(person, "clock", awimOnly).status, 503);
  const clockOnly = { ...environment, AWIM_ADMIN_TOKEN: "" };
  assert.equal(awimAdminAccess(person, "clock", clockOnly).status, 200);
  assert.equal(awimAdminAccess(person, "awim", clockOnly).status, 503);
});

test("the clock adapter relays supported reads to loopback and preserves pagination", async () => {
  assert.equal(clockAdminRoute("/groups", "GET"), "list");
  assert.equal(clockAdminRoute("/photos", "GET"), "list");
  assert.equal(clockAdminRoute("/photos/13", "GET"), "photo");
  assert.equal(clockAdminRoute("/groups/3/photos/13", "PUT"), "publish");
  assert.equal(clockAdminRoute("/groups/3/photos/13", "DELETE"), null);
  assert.equal(clockAdminRoute("/photos/../groups", "GET"), null);
  const body = { items: [{ photoId: 13, hasAwimTag: true }], nextAfterId: 13 };
  const result = await callClockAdmin({
    path: "/photos", method: "GET", token,
    query: new URLSearchParams("afterId=12&limit=1&groupId=3&accountId=7"),
    fetchImpl: async (url, request) => {
      assert.equal(url.href, "http://127.0.0.1:5001/v1/clock-admin/photos?afterId=12&limit=1&groupId=3");
      assert.equal(request.headers.Authorization, `Bearer ${token}`);
      assert.equal(request.redirect, "error");
      return Response.json(body);
    },
  });
  assert.deepEqual(result, { status: 200, body, retryAfter: null });
});

test("clock publication resolves a catalog PNG and relays the raw bytes and retry information", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "agent-clock-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "object-bytes");
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(filename, bytes);
  const stored = { original_filename: "sky-mask.PNG", media_kind: "image", byte_size: bytes.length };
  const ledger = { file: (id) => id === 7 ? stored : null };
  const fileStorage = {
    stat: async () => ({ size: bytes.length }),
    withFile: (file, use) => { assert.equal(file, stored); return use(filename); },
  };
  await assert.rejects(publishClockImage({ fileId: 9, ledger, fileStorage }), { statusCode: 404 });
  await assert.rejects(publishClockImage({ fileId: "7", ledger, fileStorage }), { statusCode: 400 });
  const result = await publishClockImage({ fileId: 7, ledger, fileStorage, call: (png) => callClockAdmin({
    path: "/groups/3/photos/13", method: "PUT", token, png,
    fetchImpl: async (url, request) => {
      assert.equal(url.href, "http://127.0.0.1:5001/v1/clock-admin/groups/3/photos/13");
      assert.equal(request.headers["Content-Type"], "image/png");
      assert.deepEqual(Buffer.from(await request.body.arrayBuffer()), bytes);
      return Response.json({ error: "Another upload is in progress." }, { status: 503, headers: { "Retry-After": "3" } });
    },
  }) });
  assert.deepEqual(result, { status: 503, body: { error: "Another upload is in progress." }, retryAfter: "3" });
  stored.byte_size = 100_000_001;
  await assert.rejects(publishClockImage({ fileId: 7, ledger, fileStorage }), { statusCode: 413 });
});
