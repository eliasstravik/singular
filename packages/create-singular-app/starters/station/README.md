# {{title}}

A station for {{business}}: a program on site (a till, a door, a kiosk) that signs in once and then acts as itself.

- Run it: `SINGULAR_ADDRESS=https://<your address> npm start`. It shows a code; an owner or admin types it on `<address>/pair`, names it and picks its place.
- What it may call: the tools plugins open to devices (`"places": { "devices": { "tools": [...] } }`), within this client's `reach`.
- Orders: each file in `orders/` is a power it offers (listed in `client.json` under `"offers"`). A plugin asks for `device:<power>` and the owner says yes once.
- Types: `singular client types` writes `singular.d.ts` from the plugins' own tool files.
- Its sign-in and key are in `.station/` (never committed). To pair it again, delete that folder.
