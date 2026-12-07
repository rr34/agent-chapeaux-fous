import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the voice worker keeps faster-whisper 1.2.1 on a compatible PyAV major version", async () => {
  const requirements = await readFile(new URL("../voice/requirements.txt", import.meta.url), "utf8");

  assert.match(requirements, /^av>=11,<19$/mu);
  assert.match(requirements, /^faster-whisper==1\.2\.1$/mu);
});

test("the RunPod build context includes the shared Whisper requirements", async () => {
  const dockerfile = new URL("../video/RunpodExtraction.Dockerfile", import.meta.url);
  const [source, ignore] = await Promise.all([
    readFile(dockerfile, "utf8"),
    readFile(new URL(`${dockerfile.href}.dockerignore`), "utf8"),
  ]);
  assert.match(source, /^COPY voice\/requirements\.txt /mu);
  assert.match(ignore, /^!voice\/\r?\n!voice\/requirements\.txt$/mu);
});
