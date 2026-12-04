import type { Readable, Writable } from "node:stream"

export const MAX_FRAME = 8 * 1024 * 1024

/** JSON messages with a four-byte length. Only one bounded, incomplete frame is kept. */
export function readFrames(stream: Readable, received: (message: unknown) => void, bad: (why: string) => void, limit = MAX_FRAME) {
  const header = Buffer.alloc(4)
  let head = 0
  let frame: Buffer | undefined
  let filled = 0
  let failed = false
  const fail = (why: string) => {
    if (failed) return
    failed = true
    frame = undefined
    stream.off("data", data)
    stream.pause()
    bad(why)
  }
  const data = (chunk: Buffer) => {
    for (let at = 0; at < chunk.length;) {
      if (!frame) {
        const n = Math.min(header.length - head, chunk.length - at)
        chunk.copy(header, head, at, at + n)
        at += n
        head += n
        if (head < header.length) return
        const size = header.readUInt32BE()
        if (size === 0 || size > limit) return fail("an invalid message length")
        frame = Buffer.allocUnsafe(size)
        filled = 0
        head = 0
      }
      const n = Math.min(frame.length - filled, chunk.length - at)
      chunk.copy(frame, filled, at, at + n)
      at += n
      filled += n
      if (filled < frame.length) return
      try {
        received(JSON.parse(frame.toString("utf8")))
      } catch {
        return fail("unreadable JSON")
      }
      frame = undefined
    }
  }
  stream.on("data", data)
  stream.on("error", () => fail("a broken pipe"))
  stream.once("end", () => { if (head || frame) fail("an incomplete message") })
}

export function writeFrame(stream: Writable, message: unknown, limit = MAX_FRAME) {
  const json = JSON.stringify(message)
  const size = Buffer.byteLength(json)
  if (size > limit || stream.writableLength + size > limit * 2) throw new Error("The plugin message exceeds the pipe limit.")
  const frame = Buffer.allocUnsafe(4 + size)
  frame.writeUInt32BE(size)
  frame.write(json, 4)
  stream.write(frame)
}
