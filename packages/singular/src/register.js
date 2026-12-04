// `node --import <this file>`: what the singular command does for itself, for a plugin's checks.
import { register } from "node:module"
process.removeAllListeners("warning")
process.on("warning", (w) => {
  if (w.name !== "ExperimentalWarning") console.error(w)
})
register("./strip.js", import.meta.url)
