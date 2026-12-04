# Clients

An app, station, agent connector or other program connects through a client file in `clients/<name>/client.json`.
Enable Clients and Live with `singular enable clients`. The app starter enables both when it makes a folder.

```json
{
  "name": "front-desk",
  "title": "Front Desk",
  "kind": "station",
  "for": "device",
  "reach": { "plugins": ["doors"] },
  "offers": ["open-door"]
}
```

The owner approves the client on the Approvals page before it can connect. Changing its reach, powers, return
addresses, origins or unattended tools asks again. Settings → Clients shows sign-ins and devices and can end them.
A client sign-in cannot create agent links or keys.

The `client.schema.json` in the Singular package lists fields. `for` is `members` for team apps and systems or
`device` for a station. `reach.plugins`, `reach.tools` and `reach.readOnly` limit what a signed-in client can call.

## Signing in

- Desktop and phone apps open the system browser and use PKCE. The return address must match `returns` in the
  client file. The desktop starter listens on a temporary loopback port. The phone starter uses its custom scheme.
- Stations show a code. An owner or admin approves it on `/pair`, names the device and can assign its place. The
  station acts as itself and its token requires proof from its own key. It calls only plugin tools listed under
  `places.devices.tools`.
- Systems use a short-lived key created by an owner or admin with `clients.make_key`. Give the system the smallest
  reach it needs. Keep the key in the program's secret store.

## Calling tools

- `POST /api/v1/tools/<plugin>/<tool>` takes JSON input and returns `{ "result": … }`.
- `GET /api/v1/openapi.json` describes what the caller can reach.
- `GET /api/v1/approvals/<id>` gives the outcome when a system's call waits for a person's yes.

Send the access token or system key in `Authorization: Bearer …`. A station uses `DPoP` and a proof. A system's
send, spend or delete asks first unless the owner approved the tool in `unattended`. An app's own tap behaves like
the team web app. Browser requests from other origins must match the client's `origins`.

An `Idempotency-Key` reserves one call. Repeat the same key with the same tool and JSON body within 24 hours to
read its answer. A call still underway returns 409. A key used with a different tool or body also returns 409.
If a server stopped before recording the result, check the outcome before trying a new key. The rate limit is
600 requests per minute for each caller across all copies.

Use `@eliasstravik/singular-client` for sign-in, calls, Live and station orders. `singular client types` writes
`singular.d.ts` from tools that the client reaches, for use as `createClient<Tools>()`'s type parameter.
The library can keep an answer for offline use and queue writes with a retry key.

## App starters

Run `singular app new <kind> <name>` in your Singular repo. It takes the matching version of
`@eliasstravik/create-singular-app` from the project's npm registry or a local workspace. The source goes in
`clients/<name>/`. `singular client new` also creates client files for systems and connectors.

- **Station** runs on Node 24. A plugin with an approved `device:open-door` permission can call
  `ctx.devices.send(device, "open-door", input, { within: "10 seconds" })`. The station runs the order in its
  `orders/` folder and answers before the deadline. The starter keeps credentials in its owner-only `.station/`.
- **Desktop** uses Tauri and the operating system's credential store. The starter builds a Linux `.deb` with Rust
  and Tauri's native prerequisites, including WebKitGTK. Linux needs a Secret Service session for credentials.
- **Phone** uses Capacitor and the operating system's credential store. The starter builds an Android debug APK
  with the Android SDK and JDK 21. An iOS project needs to be set up separately on a Mac.

`singular client list`, `singular client offer`, `singular client dev` and `singular client build` work from
the same repo. Set the workflow variable `SINGULAR_ADDRESS` to the app’s real address before building. The generated workflow saves the unsigned Linux package and the Android debug APK in the CI run.
An owner or admin uploads a build with `clients.release` and `clients.release_done`. For an update, team members
get the new package at `/get/<name>` and install it again.

`singular login <address>` shows a pairing code for the command line. After approval, `singular call --at <address>`
can use the allowed tools there. `singular logout <address>` ends the sign-in.
