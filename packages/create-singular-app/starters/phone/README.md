# {{title}}

A phone app for {{business}}, made with Capacitor: it signs in in the system's browser, calls the business's Singular,
hears Live, and keeps what is written with no signal until it is back. Most businesses need none of this: the installed
web app is on the home screen already, with nudges. A native app is for the stores, for powers the browser lacks, and
for a watch.

- Android debug build: `singular client build {{name}}` (needs JDK 21 and the Android SDK).
- iPhone: `npx cap add ios` on a Mac, then Xcode.
- Its return address is `{{appId}}:/callback` (in `client.json`). An https link the app owns works too: give
  `client.json` its `appleTeam` and `androidFingerprints`, and the Singular serves the two app-link files.
- Powers: `singular client offer {{name}} camera` adds the power and its permission.
