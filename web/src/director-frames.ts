const readLimit = 4 * 1024 ** 2;
const microsecond = 0.000001;

export function createDirectorFrameIndex(fileId: number) {
  const controller = new AbortController();
  let disposeInput: (() => void) | undefined;
  const url = `/api/files/${fileId}/preview?delivery=frame-index`;

  async function readRange(start: number, end: number) {
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${end - 1}` },
      signal: controller.signal,
    });
    if (response.status !== 206) throw new Error("Could not read video frame timing.");
    return response;
  }

  const load = async () => {
    const { CustomSource, EncodedPacketSink, Input, MP4 } = await import("mediabunny");
    controller.signal.throwIfAborted();
    const input = new Input({
      formats: [MP4],
      source: new CustomSource({
        getSize: async () => {
          const response = await readRange(0, 1);
          const size = Number(response.headers.get("Content-Range")?.split("/").at(-1));
          await response.arrayBuffer();
          if (!Number.isSafeInteger(size) || size < 1) throw new Error("Could not read video size.");
          return size;
        },
        read: async (start, end) => {
          const bytes = new Uint8Array(end - start);
          for (let offset = start; offset < end; offset += readLimit) {
            const stop = Math.min(end, offset + readLimit);
            const response = await readRange(offset, stop);
            const part = await response.arrayBuffer();
            if (part.byteLength !== stop - offset) throw new Error("The video range was incomplete.");
            bytes.set(new Uint8Array(part), offset - start);
          }
          return bytes;
        },
      }),
    });
    disposeInput = () => input.dispose();
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("No video track found.");
    return new EncodedPacketSink(track);
  };
  const sinkReady = load();

  return {
    async step(time: number, count: number, duration: number) {
      const sink = await sinkReady;
      const at = (timestamp: number) => sink.getPacket(timestamp, { metadataOnly: true });
      let frame = await at(time);
      let remaining = Math.abs(count);
      if (!frame && count > 0) {
        frame = await sink.getFirstPacket({ metadataOnly: true });
        remaining -= 1;
      }
      while (frame && remaining-- > 0) {
        const start = frame.timestamp;
        if (count < 0) {
          const previous = await at(start - microsecond);
          if (!previous) break;
          frame = previous;
          continue;
        }

        // Packet lookup follows presentation order. Find the next timestamp
        // even when frames have uneven durations or are decoded out of order.
        let span = Math.max(frame.duration, 0.001);
        let high = Math.min(duration, start + span + microsecond);
        let next = high > start ? await at(high) : null;
        while (next?.timestamp === start && high < duration) {
          span *= 2;
          high = Math.min(duration, start + span);
          next = await at(high);
        }
        if (!next || next.timestamp <= start) break;
        let low = start;
        high = next.timestamp;
        while (high - low > microsecond) {
          const middle = (low + high) / 2;
          const candidate = await at(middle);
          if (candidate && candidate.timestamp > start) {
            next = candidate;
            high = candidate.timestamp;
          } else low = middle;
        }
        frame = next;
      }
      return frame ? Math.max(0, Math.ceil(frame.timestamp / microsecond) + 1) : null;
    },
    dispose() {
      controller.abort();
      disposeInput?.();
    },
  };
}
