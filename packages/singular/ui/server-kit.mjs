// The kit for drawing Site pages on the server: the same parts as in the browser, built for Node with React left out
// (each page's bundle brings one copy). The browser's globals a part reads at load are stand-ins that do nothing. A
// part built for Node that asks for React with require() (the charts) gets the page's own copy.
import path from "node:path"
import * as esbuild from "esbuild"

const here = path.dirname(new URL(import.meta.url).pathname)
const STANDINS = `const __noop = () => {};
const window = { addEventListener: __noop, removeEventListener: __noop, postMessage: __noop, dispatchEvent: __noop, location: { href: "http://server/", pathname: "/", search: "", hash: "", origin: "http://server", host: "server" }, matchMedia: () => ({ matches: false, addEventListener: __noop, removeEventListener: __noop }), history: { pushState: __noop, replaceState: __noop, state: null }, innerWidth: 1280, innerHeight: 800, navigator: { userAgent: "server", platform: "" }, setTimeout, clearTimeout };
window.parent = window; window.top = window; window.self = window;
const document = { addEventListener: __noop, removeEventListener: __noop, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => ({ style: {}, setAttribute: __noop, appendChild: __noop, remove: __noop }), head: { appendChild: __noop }, documentElement: { classList: { add: __noop, remove: __noop, toggle: __noop, contains: () => false }, style: {} }, body: {}, cookie: "", visibilityState: "visible" };
const localStorage = { getItem: () => null, setItem: __noop, removeItem: __noop };
const sessionStorage = localStorage; const navigator = window.navigator; const location = window.location;
const self = window;
import * as __kitReact from "react"; import * as __kitReactDom from "react-dom"; import * as __kitJsx from "react/jsx-runtime";
const __kitMods = { react: __kitReact, "react-dom": __kitReactDom, "react/jsx-runtime": __kitJsx };
const require = (m) => __kitMods[m] ?? process.getBuiltinModule(m);`
await esbuild.build({
  entryPoints: [path.join(here, "src", "kit.ts")],
  outfile: path.join(here, "..", "base", "ui", "dist", "kit-server.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  jsx: "automatic",
  alias: { "@": path.join(here, "src") },
  external: ["react", "react-dom", "react/jsx-runtime", "react-dom/client", "react-dom/server"],
  loader: { ".css": "empty", ".svg": "dataurl", ".woff2": "empty", ".woff": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"PROD":true,"DEV":false,"MODE":"production"}' },
  banner: { js: STANDINS },
  minify: true,
  legalComments: "none",
  logLevel: "error",
})
