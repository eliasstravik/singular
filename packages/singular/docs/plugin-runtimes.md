# Plugin execution modes

Start a compatible plugin with `npx singular plugin new feedback`. It creates a portable form, a submit tool and a team list. The form starts private. An authorized member opens Share and selects Anyone with the link before a visitor can use it at `/p/feedback`. The app and the agent call the same tools.

| Manifest runtime | Production execution | Source of authority |
| --- | --- | --- |
| `portable-v1` | Fresh QuickJS/WASM in a supervised Linux process per call | Each tool lists narrowly defined host operations. |
| `application-v1` | Normal Node application code, including startup, in the main deployment | The repo's own folder: `"application-v1"` in singular.json, hashed at start (its pull request is its review). Code added from outside: a separate SHA-256 pin in the deployment repository covers the plugin files, npm lockfile and installed production dependency contents. |
| `node-v1` | Node in Bubblewrap | A Linux host that permits unprivileged user namespaces and the required mounts. Explicit Node mode requires this in dev too. |

The base pack is part of the installed framework. Older manifests without a runtime keep the legacy Node contract. For those manifests in projects without a runtime policy, local dev may use Node permissions when Bubblewrap is unavailable. Production requires Bubblewrap for every Node plugin, including page-only plugins. A namespace denial rejects activation.

## Deployment policy

A new project's `singular.json` includes `"runtimes": {}`. Each unlisted non-base entry then requires `portable-v1`. A project made before this contract keeps its previous selection until it adopts the map. When adding the map, list each remaining Node entry under its exact spec. Pin each trusted application entry separately.

```json
{
  "name": "Example",
  "plugins": ["base:storage", "./plugins/feedback", "./plugins/legacy", "./app/website"],
  "runtimes": {
    "./plugins/feedback": "portable-v1",
    "./plugins/legacy": "node-v1",
    "./app/website": "sha256-<64 lowercase hex characters from plugin pin>"
  }
}
```

The repo's own application code (a folder inside the repo that `singular.lock` does not list as added from outside,
links not followed out of it) is listed as plain `"application-v1"`: `"./plugins/website": "application-v1"`. Its pull
request is its review, so the snapshot's hash is taken at start (`singular audit` shows it) instead of committed. A
committed pin covered the installed dependencies too, so every dependency bump changed it and parallel pull requests
clashed on it while it added nothing the review had not. Code added from outside keeps its exact reviewed pin, and
`"application-v1"` on it is refused.

For application code added from outside, review all source files, bundled code and deployment dependencies. Set the manifest runtime to `application-v1`. From the deployment repo run `npx singular plugin pin ./app/website`. Copy the printed value into the map in a separately reviewed repo change. The command only reads files. Installing, updating, copying or approving a plugin never creates this pin. Changed source, lockfile or installed production dependency bytes require another review. Generate the pin on the deployment OS and architecture after installing its locked production dependencies. The loader imports a private snapshot so later edits cannot change lazy imports or page bundles in an active revision.

Trusted code can use host files, settings, networking and the framework's privileged APIs. Its dependencies and everything it chooses to import are part of the trusted app. Keep local imports inside the pinned folder and install external packages through the reviewed lockfile. Symlinks and nested node_modules are rejected in the snapshot. Pack local or workspace dependencies into integrity-checked npm tarballs before pinning an app. Unlisted packages and links are refused. Each active app receives a private copy of its installed production dependencies (up to 512 MiB) and the currently running Singular framework API. Changes to the installation cannot change later imports in that activation. Install from the reviewed lockfile in an immutable deployment image. Put a site's existing pages, layouts, components, message files and tools together in that folder. Tool calls through Singular retain their authenticated person, sharing rules, agent approval policy and Activity hooks. Custom routes are full application code and must authenticate callers before offering protected operations.

## Portable v1 contract

A plugin contains `plugin.json`, `portable/<name>.json`, `portable/<name>.js`, and optionally `page.json`. Each JavaScript file is one function expression receiving JSON input and an async `call(operation, value)`. Return a JSON value. A self-contained, prebuilt JavaScript expression can include pure dependencies. The host never imports it or runs its build. A fresh worker validates the expression before activation.

```json
{"does":"Edit","about":"Save one note.","fields":{"text":"string"},"grants":["records.append"],"asks":true}
```

```js
(input, call) => call("records.append", input.text.trim())
```

`fields` describes up to 32 optional string, number or boolean fields. The host rejects unknown fields. `does` uses the ordinary Singular labels. `asks: true` also makes an agent's call wait for the person's approval. The host retains the tool, plugin, caller, delivery channel, and per-tool grants. Guest input supplies none of them.

| Operation | Input | Result and scope |
| --- | --- | --- |
| `records.append` | One nonblank string, up to 1,024 UTF-8 bytes | An id from the plugin's own table. Requires Edit. For a public form the tool must be shared publicly and listed in places.public.tools. The host stamps the caller. Team guests cannot write. |
| `records.team` | None | Ten newest rows of that plugin, with id, text and author. Requires a non-guest team member. Public calls, customers and devices cannot read this list. |

Each plugin has a separate database role and schema. Plugins cannot submit SQL, choose a table, switch roles, impersonate a person, ask the vault, call another tool, or fetch a URL. An already-authorized host write can complete after the caller disconnects or times out. Reconcile before retrying a submission.

A portable form's `page.json` has the string fields `title`, `label`, `submit`, `sent` and `tool`. The tool is local, accepts `text`, and must be listed under `places.public.tools`. Singular supplies the browser code and escapes server-rendered text. Pages with custom JavaScript, member views, customer routes and layouts require another mode. Node checks, migrations, seeds, triggers, channel hooks, wraps and arbitrary package scripts are outside v1. The loader rejects unsupported files before activation. A failed worker or denied operation fails that call. The next call starts a new worker.

### Resource limits per app process

Each invocation has 3 seconds of wall time, including startup and host work. The guest has an 8 MiB heap and 256 KiB stack. Linux prlimit caps the whole child's address space at 2 GiB, including Node's reserved virtual address ranges. The parent also checks resident memory every 25 ms and kills a child above 128 MiB. The RSS check is sampled. Four children and four outstanding host operations can run across all plugins in one app process. Each child may make eight calls, one at a time. A stalled operation keeps its slot until it settles. Excess load is refused immediately.

Source is limited to 32 KiB and each framed message to 96 KiB. Input JSON is limited to 16 KiB, and result text to 16,384 characters within the frame limit. A plugin has at most 32 portable tools. Workers require Node 24, Linux procfs and util-linux at /usr/bin/prlimit. No extra service or user namespace is needed.

## Deployment and extension entry points

| Entry | Where it runs or is checked |
| --- | --- |
| Dev, start, migrate, safe start, command and MCP calls | The loader selects the execution mode. Safe start lists only the base pack. Migrate rejects a failed activation. |
| Public or team forms, agent search/execute, connectors, stations and clients | Requests enter the existing tool dispatcher with the host's authenticated actor. Client and agent connection manifests remain deployment configuration. |
| Tool files, trigger definitions and jobs, live channel checks | Application snapshot or Linux-isolated Node. Portable tools use their own versioned entry format. |
| Website page loads, metadata, layouts and browser bundles | Application snapshots support existing React and server bundles. Legacy Node rendering stays in Bubblewrap. Portable forms use the framework's form template. Ordinary application and Node browser components execute with the browser origin's authority. |
| Storage, migrations and wraps | Existing application and Node plugins use their usual schema, row rules and vault-backed services. Portable storage uses fixed host statements. |
| Local type generation, plugin checks and builds | Client type generation reads tool definitions through their runtime. Node metadata and plugin-authored Node tests need Bubblewrap. Checks receive a temporary fixture with their own plugin, the framework and its installed dependencies. Portable validation runs in a supervised child. Never run an unreviewed plugin's npm scripts or native builds. Client starter builds and deployment Dockerfiles are trusted repository code. |
| Repo creation, update, CI and generated Dockerfiles | Install packages with npm lifecycle scripts disabled. Source checkout packing runs the framework's reviewed prepack build. Use a reviewed, locked dependency tree. |
| Readiness and rollout | Configure the host to check GET /_singular/ready. A failed runtime produces 503, including on a single ordinary container host. A candidate-aware updater or host keeps the previous healthy version serving before switching. A plain process supervisor alone cannot preserve a previous container. |

## Adopting a pinned framework commit

Use Node 24. Check out the exact reviewed framework commit in its private source repository. Install the framework's development dependencies there. Pack from source so the package contains compiled worker entry points and the matching base pack. Use a distinct tarball name per commit because this change has no package version bump.

```sh
# In the framework checkout at the reviewed commit
npm ci
FRAMEWORK_REF=$(git rev-parse HEAD)
mkdir -p "$APP_REPO/vendor"
PACKED=$(npm pack --silent --workspace packages/singular --pack-destination "$APP_REPO/vendor")
mv "$APP_REPO/vendor/$PACKED" "$APP_REPO/vendor/singular-$FRAMEWORK_REF.tgz"

# In the downstream app
cd "$APP_REPO"
npm install --ignore-scripts --save-exact "./vendor/singular-$FRAMEWORK_REF.tgz"
# Review the website and set its plugin.json runtime to application-v1 first.
npx singular plugin pin ./plugins/website
```

Commit the tarball, package and npm lockfile, both runtime declarations, and the reviewed pin together. For a fresh app the framework source also supports `SINGULAR_VENDOR=1 node packages/singular/bin/singular.js new my-app`. Refresh an older Dockerfile from that vendored scaffold, including util-linux, the non-root user and health check. When the framework is bundled and its dependencies are public, the generated build needs no registry secret mount. If other packages use a private registry, use a builder with secret mounts. An image containing only application and portable modes works without installing Bubblewrap or adding a custom seccomp profile. Node plugins require both Bubblewrap and kernel support. Keep the existing database and vault private.

Run `npx singular check` with the plugin's native tests on a supported build host. Build the production image, run `singular start`, wait for readiness and read `singular audit` inside the running instance. Exercise a public form as a visitor and its list as a team member. On a failed roll-forward restore the last green image and its matching configuration, including its previous pins. Preserve stored data and use additive migrations across this rollback window. Reverting only the runtime field is insufficient.

The Singular Framework site adopts the reviewed framework commit independently. Keep its rich website plugin on application-v1 with a reviewed pin. Remove any requirement to start a Node sandbox for that site's pages. Retain the private vault, existing budget and a readiness-gated deployment.
