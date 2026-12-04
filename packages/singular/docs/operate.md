# Running the real one

What to do, step by step, once `singular deploy` has made the real one on a machine you own. Commands run in the
business's repo on that machine (or with `--where ssh:<user@host>` from yours). The real one's home on the machine is
`~/.local/share/singular/<name>/`: its settings (`.env`), the compose file, the updater and its log.

## Your own name and https

Deploy again with `--reach public:<your domain>`, after pointing the domain's DNS at the machine (an A record, and
AAAA for IPv6). The web proxy gets and renews the certificate by itself; ports 80 and 443 must be open to it. For a
private one behind your own network's https (a tailnet name, say): `--reach private:<address>:<port> --address
https://<name>`. Every link Singular hands out follows the address.

## An update, and what to watch

A merge to main makes a new image (the repo's checks workflow, a few minutes). Then the updater, a timer on the
machine (the updater looks every minute):

1. takes a backup and reads it through (three failed tries: the update is refused and owners are told);
2. starts the new version beside the running one, with migrations that only add (a new table, a new column);
3. checks the new one at `/_singular/ready`, then starts and checks the replacement before accepting it;
4. runs the second-step files that change data or constraints on the accepted version. If that step fails, the
   updater log tells the owner which migration needs attention.

Watch: `tail -f ~/.local/share/singular/<name>/updater.log`, Settings, System in the app, and Activity. If the
candidate fails its check, the old version keeps serving and changes to existing rows and constraints wait.
Additive schema changes from the first step can already be present.

Storage uses a Postgres administrator for `DATABASE_URL` to create the isolated plugin logins. A server
with a memory limit below 1 GiB stops at startup with the amount it needs.

## Roll back

`singular rollback` puts the version before the last update back at once and holds the newer one, so the updater does
not take it again. It names the backup taken just before the update. When a fixed version is on main:
`singular rollback --resume`. A rollback never touches the database: what the newer version added stays, unused. To
undo data changes too, restore the named backup (below).

## A backup, and a restore drill

Backups run nightly at 02:00 (the business's time zone) and with `singular backup`. Each is one file, locked with the
backup passphrase. Kept: everything from the last 48 hours, the last three taken before an update, and the rest by
the keeping rule (Settings, System).

- `singular backup --check`: the newest backup unlocked, read through and restored into a scratch database, then
  thrown away. Nothing running is touched. It also runs monthly.
- `singular restore <file>`: checks the file opens first, then stops the app, puts the database and files back, and
  starts it. Every stored sign-in then reads "sign in again".

Archive creation, locking, opening and extraction were exercised with a 2 GiB file and a restored
embedded database. The drill peaked at about 1,005 MiB with an existing database. Creating a fresh embedded
database took about 1.14 GiB here. Work files are written to the data disk. Allow enough disk space for the archive, the extracted files and the scratch database.

A drill on a new machine: `singular deploy` there (same repo), copy one backup file into its backup folder, then
`singular restore <file>` with the passphrase on standard input (`--passphrase-stdin`) if the new machine's vault does
not hold it. Owners set up their code app again with a new owner link (`singular owner-link`); accounts and webhooks
need new keys and secrets (`singular revoke` prints where to change each).

## Changing secrets

- **The backup passphrase**: deploy again with the new one (`--passphrase-stdin`). New backups use it; older ones
  still need the old one, so keep it until they are gone.
- **The vault's unlock key**: `singular vault rotate`.
- **The database password**: in the Postgres box, `ALTER USER singular PASSWORD '<new>'`; then set `POSTGRES_PASSWORD`
  in the home's `.env` to the same and `docker compose -p singular-<name> up -d`. Each plugin's own login follows from
  it at the next start.
- **Every stored sign-in**: `singular revoke`.

## Moving to another machine

Take a backup, deploy on the new machine, restore there (the drill above), point the name at the new machine, then on
the old one: Settings, System, Delete (or `docker compose -p singular-<name> down -v`, remove its updater timer and
its home).

## Two copies

`singular deploy --copies 2` runs two copies of Singular's box on one Postgres. The web proxy spreads requests over
the copies that answer `/_singular/ready`; jobs run once across them (the queue in Postgres). A copy that stops is
started again by Docker. Agent connections and their short-lived file links are shared across the copies. Commands
like `backup` run inside the first copy.

## What to watch

- `/_singular/ready` answers 200 while Singular and its database answer, 503 while the database is away.
- `SINGULAR_ALERT_URL`: a failed backup, update or start, and any error nobody caught, are posted there as JSON (any
  error service or chat webhook takes it). Owners are mailed the same.
- The log: `docker compose -p singular-<name> logs -f singular`, one JSON line each, with a request id on every
  request (the `x-request-id` answer header says which).
- Disk: the backup folder and Docker's own. Logs are capped at 30 MB per box.

## The site is down

1. `docker compose -p singular-<name> ps`: which box is not healthy.
2. `docker compose -p singular-<name> logs --tail 100 <box>`: the last lines say why. A plugin that fails is switched
   off and the rest run; `singular safe` starts with only the base pack to get back in.
3. The updater's log: was it an update? `singular rollback`.
4. Postgres: `docker compose -p singular-<name> logs postgres`. While it is away, pages answer "back in a moment"
   (503) and Singular waits for it.
5. Still down: `docker compose -p singular-<name> up -d` starts every box again; nothing is lost by it.

## The updater's log

`~/.local/share/singular/<name>/updater.log`, one line per step with the time: the image it took, the backup before
it, whether the new version answered, the switch, a refusal and why. Its last result is also in
`data/control/update-result.json`, which Settings, System reads.
