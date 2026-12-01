import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the voice worker keeps faster-whisper 1.2.1 on a compatible PyAV major version", async () => {
  const requirements = await readFile(new URL("../voice/requirements.txt", import.meta.url), "utf8");

  assert.match(requirements, /^av>=11,<19$/mu);
  assert.match(requirements, /^faster-whisper==1\.2\.1$/mu);
});
