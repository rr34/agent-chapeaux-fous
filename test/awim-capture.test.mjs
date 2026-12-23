import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { awimRoute, callAwim } from "../src/awim-capture.mjs";

test("the AWIM proxy allows the capture contract and attaches the server identity and credential", async () => {
  assert.equal(awimRoute("/shoots/winter/photos/13", "PATCH"), "write");
  assert.equal(awimRoute("/shoots/winter/photos/13/reference-offset", "PATCH"), "write");
  assert.equal(awimRoute("/shoots/winter/photos/0/reference-offset", "PATCH"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/reference-offset", "POST"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/finalize", "POST"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/preview-angles", "POST"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/image", "PUT"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/image", "DELETE"), "clear-image");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-upload", "PUT"), "upload-transparency");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-transfer", "POST"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-finalize", "POST"), "review-transparency");
  assert.equal(awimRoute("/calibrations/42/image-transfer", "POST"), null);
  assert.equal(awimRoute("/calibrations/fit-upload", "POST"), "upload-calibration");
  assert.equal(awimRoute("/calibrations/42/image", "GET"), "download-calibration");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency", "GET"), "download-transparency");
  assert.equal(awimRoute("/shoots/winter/photos/13/transparency-scan", "POST"), "review-transparency");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-image-upload", "PUT"), "upload-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-image", "PUT"), null);
  assert.equal(awimRoute("/shoots/winter/photos/13/original-images/3", "GET"), "download-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-images/3", "DELETE"), "clear-image");
  assert.equal(awimRoute("/shoots/winter/photos/13/original-images/3/metadata-scan", "POST"), "scan-original");
  assert.equal(awimRoute("/shoots/winter/photos/13/metadata-scan", "POST"), null);
  assert.equal(awimRoute("/calibrations", "GET"), "read");
  assert.equal(awimRoute("/calibrations/42", "GET"), "read");
  assert.equal(awimRoute("/calibrations/0", "GET"), null);
  assert.equal(awimRoute("/calibrations/fit", "GET"), null);
  assert.equal(awimRoute("/calibrations/fit", "POST"), null);
  assert.equal(awimRoute("/calibrations/4bf34cbd-5598-4bf9-ae95-f9a095067fb0", "PUT"), null);
  assert.equal(awimRoute("/calibrations/invalid", "PUT"), null);
  assert.equal(awimRoute("/shoots/../locations", "GET"), null);
  assert.equal(awimRoute("/shoots/winter", "DELETE"), null);
  const result = await callAwim({
    path: "/shoots/winter/photos", method: "POST", owner: 42, token: "test-only",
    body: { requestId: "same-on-retry", lastFrameId: "00385" },
    fetchImpl: async (url, request) => {
      assert.equal(url, "http://127.0.0.1:5011/v1/shoots/winter/photos");
      assert.equal(request.headers["X-AWIM-Owner"], "42");
      assert.equal(request.headers.Authorization, "Bearer test-only");
      assert.equal(request.redirect, "error");
      assert.deepEqual(JSON.parse(request.body), { requestId: "same-on-retry", lastFrameId: "00385" });
      return Response.json({ photoId: 13 });
    },
  });
  assert.deepEqual(result, { photoId: 13 });
});

test("original JPEG upload streams directly to AWIM with the multipart headers and authenticated owner", async () => {
  const body = Buffer.from("--sample\r\nContent-Disposition: form-data; name=\"image\"; filename=\"original.jpg\"\r\n\r\nabc\r\n--sample--\r\n");
  const uploadRequest = Object.assign(Readable.from([body]), { headers: {
    "content-type": "multipart/form-data; boundary=sample",
    "content-length": String(body.length),
  } });
  const result = await callAwim({
    path: "/shoots/winter/photos/13/original-image", method: "PUT", owner: 42, token: "test-only", uploadRequest,
    fetchImpl: async (url, options) => {
      assert.equal(options.headers["X-AWIM-Owner"], "42");
      assert.equal(options.headers["Content-Length"], String(body.length));
      const forwarded = new Request(url, options);
      const multipart = await forwarded.formData();
      assert.equal(multipart.get("image").name, "original.jpg");
      assert.equal(await multipart.get("image").text(), "abc");
      return Response.json({ photoId: 13 });
    },
  });
  assert.deepEqual(result, { photoId: 13 });
});
