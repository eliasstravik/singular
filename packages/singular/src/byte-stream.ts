import { Readable } from "node:stream"

/** Size the queue in bytes, independent of Node's defaults and the incoming chunk sizes. */
export function webBytes(stream: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(stream, { strategy: new ByteLengthQueuingStrategy({ highWaterMark: 64 * 1024 }) }) as ReadableStream<Uint8Array>
}
