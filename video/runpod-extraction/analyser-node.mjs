import { open } from "node:fs/promises";
import { chromium } from "playwright-core";

// FFmpeg writes RIFF PCM16 with optional metadata chunks before the samples.
async function pcmData(wav) {
  const header = Buffer.alloc(12);
  await wav.read(header, 0, 12, 0);
  if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Expected a PCM WAV");
  }
  const { size } = await wav.stat();
  for (let offset = 12; offset + 8 <= size;) {
    await wav.read(header, 0, 8, offset);
    const length = header.readUInt32LE(4);
    if (offset + 8 + length > size) throw new Error("Incomplete WAV chunk");
    if (header.toString("ascii", 0, 4) === "data") return { offset: offset + 8, samples: length / 2 };
    offset += 8 + length + length % 2;
  }
  throw new Error("WAV has no samples");
}

const [, , input, output, options] = process.argv;
const { hop, fftSize, bandEdgesHz, sampleRate } = JSON.parse(options);
const wav = await open(input, "r");
const rows = await open(output, "w");
let browser;
try {
  const { offset, samples } = await pcmData(wav);
  const frames = Math.ceil(samples / hop);
  browser = await chromium.launch({ executablePath: process.env.REMOTION_BROWSER_EXECUTABLE, args: ["--no-sandbox"] });
  const page = await browser.newPage();
  for (let begin = 0; begin < frames; begin += 512) {
    const count = Math.min(512, frames - begin);
    const overlap = fftSize - hop;
    const left = begin * hop - overlap;
    const start = Math.max(0, left);
    const bytes = Buffer.alloc((overlap + count * hop) * 2);
    const length = Math.min(samples - start, (begin + count) * hop - start) * 2;
    const { bytesRead } = await wav.read(bytes, (start - left) * 2, length, offset + start * 2);
    if (length !== bytesRead) throw new Error("Incomplete WAV samples");
    const spectra = await page.evaluate(async ({ pcm, count, overlap, hop, fftSize, bandEdgesHz, sampleRate }) => {
      const bytes = Uint8Array.from(atob(pcm), (character) => character.charCodeAt(0));
      const samples = new Int16Array(bytes.buffer);
      const context = new OfflineAudioContext(1, samples.length + 128, sampleRate);
      const source = context.createBufferSource();
      source.buffer = context.createBuffer(1, samples.length, sampleRate);
      source.buffer.copyToChannel(Float32Array.from(samples, (sample) => sample / 32768), 0);
      const analyser = context.createAnalyser();
      analyser.fftSize = fftSize;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser).connect(context.destination);
      source.start();
      const bins = new Float32Array(analyser.frequencyBinCount);
      const edges = bandEdgesHz.map((frequency) => Math.ceil(frequency * fftSize / sampleRate));
      const result = [];
      let suspended = context.suspend((overlap + hop) / sampleRate);
      const rendered = context.startRendering();
      for (let index = 0; index < count; index++) {
        await suspended;
        analyser.getFloatFrequencyData(bins);
        result.push(edges.slice(0, -1).map((first, band) => {
          const end = edges[band + 1];
          let power = 0;
          for (let bin = first; bin < end; bin++) power += 10 ** (bins[bin] / 10);
          return 10 * Math.log10(Math.max(1e-12, power / (end - first)));
        }));
        if (index + 1 < count) suspended = context.suspend((overlap + (index + 2) * hop) / sampleRate);
        await context.resume();
      }
      await rendered;
      return result;
    }, { pcm: bytes.toString("base64"), count, overlap, hop, fftSize, bandEdgesHz, sampleRate });
    await rows.writeFile(spectra.map((values) => JSON.stringify(values)).join("\n") + "\n");
  }
  console.log(browser.version());
} finally {
  await browser?.close();
  await wav.close();
  await rows.close();
}
