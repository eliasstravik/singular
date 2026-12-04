// An order a plugin may send this station: await ctx.devices.send("<station's name>", "open-door", { door: 1 }).
// The plugin asks for it in its plugin.json ("permissions": ["device:open-door"]) and the owner says yes once.
// Here: whatever the hardware needs (a relay, a serial line, a local service). It answers in time, or not at all.
export default async function openDoor(input: { door?: number }) {
  console.log(`Opening door ${input?.door ?? 1}`)
  return { opened: input?.door ?? 1, at: new Date().toISOString() }
}
