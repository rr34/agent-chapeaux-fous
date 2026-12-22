import assert from "node:assert/strict";
import test from "node:test";
import { callClockAdmin, clockAdminRoute } from "../src/clock-admin.mjs";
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
  assert.equal(clockAdminRoute("/groups", "GET"), "read");
  assert.equal(clockAdminRoute("/photos", "GET"), "read");
  assert.equal(clockAdminRoute("/photos/13", "GET"), "read");
  assert.equal(clockAdminRoute("/locations", "GET"), "read");
  assert.equal(clockAdminRoute("/locations", "POST"), "write");
  assert.equal(clockAdminRoute("/groups", "POST"), "write");
  assert.equal(clockAdminRoute("/groups/3/photos", "POST"), "write");
  assert.equal(clockAdminRoute("/groups/0/photos", "POST"), null);
  assert.equal(clockAdminRoute("/photos/13", "PATCH"), "write");
  assert.equal(clockAdminRoute("/groups/3/photos/13", "PUT"), null);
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

test("clock edits forward exact membership and location changes as JSON over loopback", async () => {
  const input = { locationId: null, addGroupIds: [13], removeGroupIds: [9] };
  const body = { photoId: 7, locationId: null, groups: [{ groupId: 13, type: "clock" }] };
  const result = await callClockAdmin({
    path: "/photos/7", method: "PATCH", token, input,
    fetchImpl: async (url, request) => {
      assert.equal(url.href, "http://127.0.0.1:5001/v1/clock-admin/photos/7");
      assert.equal(request.headers["Content-Type"], "application/json");
      assert.equal(request.headers.Authorization, `Bearer ${token}`);
      assert.equal(request.redirect, "error");
      assert.deepEqual(JSON.parse(request.body), input);
      return Response.json(body);
    },
  });
  assert.deepEqual(result, { status: 200, body, retryAfter: null });
});

test("clock batch additions forward the selected photo IDs and one group target", async () => {
  const body = { group: { groupId: 3, type: "clock" }, photoIds: [5, 13], addedCount: 1 };
  const result = await callClockAdmin({
    path: "/groups/3/photos", method: "POST", token, input: { photoIds: [5, 13] },
    fetchImpl: async (url, request) => {
      assert.equal(url.href, "http://127.0.0.1:5001/v1/clock-admin/groups/3/photos");
      assert.equal(request.method, "POST");
      assert.deepEqual(JSON.parse(request.body), { photoIds: [5, 13] });
      return Response.json(body);
    },
  });
  assert.deepEqual(result, { status: 200, body, retryAfter: null });
});
