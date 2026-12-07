import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the voice worker keeps faster-whisper 1.2.1 on a compatible PyAV major version", async () => {
  const requirements = await readFile(new URL("../voice/requirements.txt", import.meta.url), "utf8");

  assert.match(requirements, /^av>=11,<19$/mu);
  assert.match(requirements, /^faster-whisper==1\.2\.1$/mu);
});

test("only the RunPod GPU image includes the shared Whisper requirements", async () => {
  const gpuDockerfile = new URL("../video/RunpodTranscription.Dockerfile", import.meta.url);
  const cpuDockerfile = new URL("../video/RunpodExtraction.Dockerfile", import.meta.url);
  const [gpu, gpuIgnore, cpu, cpuIgnore] = await Promise.all([
    readFile(gpuDockerfile, "utf8"),
    readFile(new URL(`${gpuDockerfile.href}.dockerignore`), "utf8"),
    readFile(cpuDockerfile, "utf8"),
    readFile(new URL(`${cpuDockerfile.href}.dockerignore`), "utf8"),
  ]);
  assert.match(gpu, /^COPY voice\/requirements\.txt /mu);
  assert.match(gpuIgnore, /^!voice\/\r?\n!voice\/requirements\.txt$/mu);
  assert.match(gpuIgnore, /^!video\/runpod-extraction\/gpu_worker\.py$/mu);
  assert.doesNotMatch(cpu, /whisper|voice\/requirements|gpu_worker/iu);
  assert.doesNotMatch(cpuIgnore, /!voice\/|gpu_worker/iu);
});
