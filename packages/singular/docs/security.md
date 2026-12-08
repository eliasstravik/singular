# Security

## What protects what

- **Sign-in.** One sign-in engine, Better Auth, for the team (Members) and for the people the business serves (Users),
  each with its own tables, cookie and address. Team: email and password (at least 12 characters; ten wrong tries for
  one email, or 50 from one address, wait 15 minutes; five wrong codes wait 10 minutes; counted in the database, so a
  restart or a second box does not reset them), a code app as the second step for owners and admins (its secret kept
  and checked by the vault; each code works once) with ten recovery codes (the engine's backup codes: made only after
  the password is said again, kept encrypted with the engine's secret, each taken out with a compare-and-swap as it is
  checked, so one works once even when two tries race; the engine's own code-app step stays off, since it takes one
  code twice in its window), passkeys (made, listed or removed only by a session all the way in: a password still
  waiting for its code cannot add one), a reset link
  by mail (the same answer whether or not the email is a member's), and work accounts kept by the vault (Google, Microsoft or a company login: the app entry's secret and the code's trade
  stay in the vault, through openid-client, the certified OpenID Connect library: PKCE, state, nonce and the ID token's
  issuer, audience and times checked). Links (owner,
  invitation, reset) are single use, kept only as hashes, and end (30 minutes; invitations 7 days). Passwords use the sign-in engine’s format.
- **Sessions.** The engine's random token, signed, in an `HttpOnly`, `SameSite=Lax` cookie (a browser signed in before
  the engine keeps its session: it moves on the first page it opens). `Secure` on a public address; on an https
  address browsers are also told to keep to https for a year), 30 days from
  last use; a form from another site is refused. Removing a member ends every session and agent connection of theirs.
- **Share.** Checked on every tool call and every page, for people and their agents alike. Nothing waits for a
  person's yes: Singular makes sure who is calling (signing in) and what they may do (roles, Share, read-only links),
  and leaves the rest to the person and their agent. Every call leaves a line in Activity, with whether the person or
  their agent made it. Every agent call through `/mcp`, views and failures too, is also a row in the call history (30
  days, never the contents): each person and their agents read their own, owners and admins everyone's
  (agents.md, Call history).
- **Agent links.** No agent link reaches admin, the widest included (`singular mcp` too): members and roles, removing accounts,
  hosting, deleting Activity, webhook secrets, the business's settings and where event notices may go are for
  the person's own browser, as are Mail's mailbox (reset links and invitations caught before a sending service is set
  up) and its events secret. Groups and Share are reachable. So is
  starting an account (`accounts.add`, `accounts.again`): the person types the key or signs in on the
  vault's own page, which lists every address it may go to; the agent never sees a key. Connecting an agent is one yes: Allow lets it use
  every plugin the person uses, as them (Cancel says no). A link or pass made ahead in Settings can be limited, when
  made or later, at once for every agent and key through it: chosen services, one locked login per account (the agent
  cannot pick another), view only per service. A key for a script or a device
  is tied to one named link, shown once, kept as a hash, and ends by itself.
- **Going standard.** Admin is the owner signing in, from anywhere: to Singular (password and a code app), to the host
  and to the code host, each with its own phone code. The master keys (the host's sign-in, the code host's, the backup
  passphrase, the owner's) live in those places and in the owner's password manager, never tied to one machine. Deploys
  are the host's own: a merge to main deploys, through the host's link to the repo; no host key stays on a machine
  after set-up (`singular audit` warns when one does). A machine an agent works on (a VM) gets only a narrow agent link
  and a code host key that can push branches, never main.
- **Execution modes.** The base pack and pinned application code run inside Singular. Portable tools run in fresh supervised QuickJS processes with per-tool grants. A Linux-isolated Node plugin's code (its tools and triggers)
  runs in a process of its own with no settings at all (no vault token, no database address), reading only its own
  folder and the framework, writing no files and starting no programs. Its tables, files, accounts and events are
  reached through the pipe to Singular, which knows for certain which plugin asks: it gets only its own tables, only
  the accounts its manifest names, and the internet only by `fetch`, only toward the addresses in its `reaches`, in
  dev, on a machine you own and on a host alike. A raw connection, another plugin's account, an unlisted address or
  a look for Singular's settings is refused and written in Activity. Plugin replies and calls have size and time limits.
- **Wrapped services.** A wrapped tool that is not clearly a read (a GET, or a tool server's read-only hint) is Send,
  so it asks first, until its wraps file labels it; `singular check` lists the ones nobody labelled.
- **The vault.** The only holder of keys, a process (a box) of its own. A key goes only toward its own addresses, only
  for plugins whose manifest names it, never follows a redirect, and is taken out of answers. Its unlocking key is a
  file in its own key folder, never in the database, the repo, Singular's settings or a backup. What it keeps is one
  file locked with libsodium's secretbox (the unlocking key hashed to its key with libsodium's BLAKE2b); backups are
  age files; a code app's codes are made by @oslojs/otp (RFC 6238). It holds no cryptography of its own. It also keeps the
  backup passphrase. Code changes go through the team’s repository.
  It keeps the small secrets too, and does the checking itself: each webhook's signing secret, and each code app's secret. Singular asks "does this match" and never holds the value: none is in
  the database, a backup or any tool's answer. A webhook's secret is shown once, on the vault's own page, by a link
  only the person gets (`triggers.secret_page`); the sender's own is pasted there.
- **Who uses a login.** A service can take only each member's own login (`own logins only`): their calls never fall
  back to the shared one. A service, or a member (their logins and every agent link, app sign-in and key of theirs at
  once), is cut off with one switch; a cut-off use is refused before the vault is asked and written in Activity. Every
  use is a line in Activity with whose login it was, its label and the agent pass it came through; each member sees
  their own logins and the passes that used them. Only owners and admins set these, in their own browser.
- **The key page.** It names every address the key may be sent toward; one that is not the service's own needs the
  person's tick, and changing the list later needs a new sign-in.
- **Its own host names only.** Singular answers only to this computer's own names (127.0.0.1, localhost), the host of
  its own address (dev's `--address`, the real one's deployed address) and any listed in `SINGULAR_HOSTS`. Anything
  else gets 421 and one plain line, so a website that points its own name at 127.0.0.1 can never act as you in dev,
  where you are the owner without signing in. A host's health check under another name hears only "up". This check
  is the first step on the web server's router (Hono, on Node's own server), before any address is matched.
- **Agent apps that name themselves.** An app's client ID document is checked by Better Auth's CIMD part and fetched
  by its own transport: only at an https address on the public internet (never this machine or its network), the name
  resolved once and the connection pinned to it, no redirects, at most 64 KB, five seconds, and it must name itself; on
  the real one the vault fetches it, which reads nothing else for anyone. The sign-in page shows that address's host
  beside the name the app gives itself, so a document cannot pass for another app.
- **Agent sign-in.** Better Auth's OAuth provider gives the tokens: opaque (no JWT, so ending a sign-in ends it at
  once), stored as SHA-256 hashes, refresh tokens turned on each use with a reused one ending the whole sign-in.
  Registering is limited to 30 an hour from one address. Return addresses on this computer may use any port (RFC 8252).
- **Webhooks.** The signature is checked before anything else, and one delivery runs once: the standard way's id, or
  for a plain sender the same signed body. A plain sender that signs a time too has an old one refused.
- **Public pages.** Open only at "Anyone with the link" while Sharing outside is on; strangers call only the tools a
  page names, as "Someone outside", 60 calls a minute from one address, with no account unless the page names it.
- **The box.** On a machine you own only the web proxy listens outside; Postgres and the vault have no way out but
  through Singular's network; Singular's box reaches the internet only through the vault, to a short list; nothing
  runs as the machine's administrator. Backups are locked with age (scrypt from the passphrase, then
ChaCha20-Poly1305): the standard `age` program opens one. The running box never fetches or builds code: a merge to
main builds the next image.

## The plugin wall: what it stops, what it does not

For applications and portable tools, see the [runtime contracts](plugin-runtimes.md). The following protections describe the Node backend:
its own process, its own list of addresses, and no settings. On a server (the real mode) the
process is walled by the system's own sandbox, bubblewrap (Linux namespaces: its own users, processes, network and
files; no network at all of its own, only its fetch through Singular), with Node's permission model and Singular's
guards as a second layer. Dev uses the same Linux sandbox when bubblewrap is available. On other machines dev uses
Node's permission model and guards, and says so at start and in `singular audit`. Set `SINGULAR_PLUGIN_WALL=os`
to require the system sandbox. On a
server each plugin signs in to Postgres as its own login with its own small pool: there is no way from it back to
Singular's login, and its SQL may not make functions, triggers or temporary tables (a statement runs at most 30 s).
Dev's embedded database shares one connection and changes roles within a transaction. Dev's weaker wall is for local building.

No plugin is trusted more than another: there is no privileged kind. A plugin that needs more asks for it in its
manifest (`"permissions"`); the merged manifest is the yes: the wall opens exactly that much, and Activity says so. A permission it stops asking for goes. Today there is one:

- `local-network`: reach addresses on this machine or a private network (localhost, a single name like `vault`,
  `.local`, `.internal`, private, loopback and link-local ranges, or a name that resolves to one), still only those in
  its `reaches`. Without it, such an address is refused even when listed. An address with a name and password in it is
  always refused.

It stops a plugin from:

- reading or changing another plugin's tables (its database login owns only its own schema; row rules hold inside it),
  or Singular's own;
- reaching another plugin's files, or any file outside its own folder; starting a program; opening a raw connection;
- using another plugin's account, or any key at all (keys stay in the vault, which adds them on the way out);
- reaching an address its `reaches` does not list, or one on this machine or a private network without
  `local-network` in its manifest, or reading Singular's settings (it has none: no vault token, no database address);
- stopping Singular: a message it sends that is not the pipe's shape ends its own process, a call has a time limit,
  and an agent's program runs on a thread of its own that is ended from outside when it overruns;
- running a tool as someone it is not: every call goes through the same guards (Share, roles, read-only links) as a person's.

It does not stop a plugin from doing what its own manifest allows: it can misuse its own tables, its own accounts and
its listed addresses. On a server the system's
sandbox walls each plugin's process from the rest of the box; a flaw in the Linux kernel itself could still reach
past it. A host that runs boxes without user namespaces gets the second layer only (`singular audit` says so).

So the real gate is earlier: a plugin's code reaches the real one only as a pull request on the repo, and only once a
person says yes to it (merges it). An agent's save, a plugin added from a package, an update: each is a change in the
repo that someone reads and merges. The wall limits what a plugin that got through can do; the pull request and the
person's yes decide what gets through.

## Limits to know

- A Node plugin's process is walled by the system's sandbox on a server (bubblewrap), and everywhere by Node's
  permission model (no files outside its folder, no programs, no threads) and Singular's pipe (no settings, no raw
  connections, fetch only toward its list). On a machine you own, the box around Singular is the outer wall. Someone who can build plugins still decides what a
  plugin does with its own tables and accounts.
- An agent's program (`execute`) runs in QuickJS compiled to WebAssembly: its own engine and memory, fresh for each
  run, with no network, files, modules, timers or `process`. Its only way out is a tool call, run as the person through
  every guard, so it can do no more than the person could with those tools one by one. Limits per run: 5 minutes (an hour in the background), 64 MB, 1,000 tool calls; a longer
  answer is cut.
- On a host that runs boxes, the host can read the settings it runs, and Singular's own box's way out is not walled off;
  each plugin's is (its fetch list holds there too). After a restore on another machine, webhooks need new secrets
  and owners set up their code app again (the owner link covers that), as accounts do.
- Someone with full control of the machine has every key. Nothing on one machine survives that.

## The launch review

Read for the launch: sign-in, sessions, Share, the vault, public pages, and building through the connection.

| Found | Fixed |
| --- | --- |
| Behind the web proxy (and a host's edge) every request came from the proxy's address, so the per-address limits were shared by everyone: ten wrong passwords from anyone made every person wait 15 minutes, and one stranger could use up a public page's 60 calls a minute for all. | The real one trusts the address the proxy saw (`X-Forwarded-For`'s last entry), only when `SINGULAR_TRUST_PROXY` is set, which deploy sets for the box behind its own proxy and a host sets for its edge. |
| A plugin already in the repo when the real one started was "made by someone who has left": the owner could not open it. | The first owner becomes its maker. |
| `plugins.write_file` paths: no `..`, no absolute paths, no dot files; base plugins and plugins added from outside cannot be changed this way. | Nothing to fix. |
| The command's own way in (`singular call`, `mcp`) on the real one. | Nothing to fix: it listens on the box's 127.0.0.1 only, behind a key in the data folder. |
| Dev answered to any host name: a website could point its own name at 127.0.0.1 and, since you are the owner in dev without signing in, run any tool as you (DNS rebinding). | Every request's host is checked first: only this computer's names, the Singular's own address and `SINGULAR_HOSTS`; anything else gets 421. |
| Sign-in links' pages on a host with no web proxy in front. | Nothing to fix: Singular passes `/_vault/` through without cookies or authorization. |

## The sign-in review

Read every way into a public Singular: `/mcp` and its OAuth for agent apps, agent passes and their limits, member
sign-in, webhooks, the vault and its links, live lines, and what answers without a sign-in.

| Found | Fixed |
| --- | --- |
| Someone with an owner's or admin's password but not their code app could add a passkey of their own while the sign-in waited for the code, then sign in with it: the code step skipped. The engine counts a session waiting for its code as signed in. | Every passkey step but signing in with one needs a session all the way in. |
| An agent of an owner or admin could read Mail's mailbox: before a sending service is set up it holds reset links and invitations, so the agent could ask for a member's reset and set their password. It could also open the mail events secret. | `mail.mailbox` and `mail.events_secret` are for the person's own browser, as `triggers.secret_page` is. |
| A pass's limits (view only, chosen services) were checked only when the tool was listed at that moment: a call that came while its plugin reloaded waited for the reload and ran unchecked. | The pass checks again at the one place every call runs, once the tool is found. |
| A live line let a member hear any plugin's channels, also one not shared with them. | A member joins a plugin's channel only while the plugin is shared with them. |
| A request written with a host in its address (`//elsewhere/…`, `http://elsewhere/…`) read as that host where a handler made a URL of it: the vault's pass-through sent it there. | Only a path is a request's address (anything else gets 400), and the pass-through sends only the path and query to the vault. |
| Tokens and link secrets in the log. | Nothing to fix: the log keeps a path without its query, with agent links, file links, vault links, sign-in links and invitations hidden; errors name a code, never a token. |
| Guessing a token, a key or a link. | Nothing to fix: each is long and random; a wrong password, code or pairing code waits (counted in the database). |

Chosen not to fix, and why:

- A work account (Google, Microsoft, a company login) signs an owner in without the code app: that service does its
  own second step, and the owner chooses to switch one on.
- Owners and admins read the mailbox in their own browser, reset links included: they are trusted with who gets in,
  and an owner's or admin's account still needs its code after a reset.
- Webhook addresses, `/mcp` and the HTTP door answer a wrong signature or token without a per-address limit: each
  check is one cheap comparison, the secrets are too long to guess, and a flood is the host's edge's to stop.
- Users' engine answers its own `/account/api/oauth2/*` addresses (its apps and consents) to a signed-in user: they
  are that user's own, and its tokens reach only the Site's agent door.
- A vault link given to an agent (`accounts.add`) can be opened by that agent: by design the person types the key or
  signs in there, and the agent never sees a key that is already kept.
