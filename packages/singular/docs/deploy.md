# The real one on a machine you own

Choose execution modes and set the readiness path before rollout. [Runtime deployment guide](plugin-runtimes.md)


A rented VM, a small always-on computer, or your own computer; Linux or Mac. No account is needed anywhere.

```
echo "$PASSPHRASE" | npx singular deploy --where this --reach private --backups /mnt/backup \
  --time-zone Europe/Stockholm --passphrase-stdin
```

- `--where`: `this` machine, or `ssh:<user@host>` for another one you can reach without a password prompt.
- `--reach`: `private` (the machine's private address, its tailnet address when it has one; `private:<address>:<port>`
  to pick) or `public:<domain>` (the web proxy gets a certificate by itself). Chat apps on a phone, the installed app
  and nudges need public.
- `--backups`: a folder, best on another disk (deploy warns when it is the same one). The passphrase comes on standard
  input and is kept in the vault's key folder, so the nightly run can use it. Without it no backup can be opened.
- `--image`: where CI pushes the box, like `ghcr.io/acme/acme`; from the repo's GitHub address when left out.
- `--database embedded`: the small shape for one person's own Singular: no Postgres box, the embedded database in the
  data folder. Postgres stays the default for a business.

## One box, built by CI

Every repo has one `Dockerfile` (`singular new` writes it): the repo's packages and its code as of one commit, on
Singular's prebuilt base image (`ghcr.io/eliasstravik/singular-base:0.1`: Node, the plugin sandbox, the Postgres tools
for backups, and npm's cache warmed with Singular, rebuilt on every merge to Singular's main). The packages install
before the code is copied, so a change to the code alone reuses that layer: a build takes about a minute. A plugin
that needs more of the system (Chrome, FFmpeg) adds one `RUN apt-get install` line under `FROM`. The same image runs on a machine you own and on any host, with settings only; the
vault is the same image started with `SINGULAR_ROLE=vault`. The running app never fetches or builds code.

A merge to main is the deploy. The checks workflow (`.github/workflows/checks.yml`) runs `singular check` and, at the
same time, builds the image and pushes it to GitHub's private container registry as `:<commit>`; once the checks pass
it becomes `:main`. `singular check` also fails on a migration that changed or went away since the pull request's base
(or main before the push): a migration that may have run already is never left for the live start to refuse (a private npm mirror's
token, if the repo uses one, goes in as a build secret, never into the image). On a machine you own the updater, every minute,
pulls `:main`; when it is new it takes a backup (read through before it counts; three failed tries and the update is
refused), runs the migrations that only add (`singular migrate`; a file marked `-- second step`, and every one after
it, waits), starts the new box beside the old one, checks that it answers, and only then switches. It then watches the new one for its first three minutes
(`WATCH_SECONDS` in the updater's settings): one that crashes (its box restarts) or stops answering three times in a
row goes back to the old one at once, is never taken again, and Activity says why. Only then does the second step
run. A version that does not start is never switched to (Activity says so), and the one
before stays on the machine (`SINGULAR_IMAGE_BEFORE` in its `.env`): `singular rollback` switches back to it at once
and holds the newer one until `singular rollback --resume`; it names the backup taken just before the update, for when
the data has to go back too. Pulling a private image
needs the machine signed in to the registry once: `docker login ghcr.io` with a token that may read packages.

Deploy installs the container runtime when it is missing, commits the `Dockerfile` and its workflow to the repo, keeps
everything that is the machine's own (the compose file, passwords, ports, data, the vault's keys) in
`~/.local/share/singular/<name>/` (the machine holds no copy of the repo), takes the first image (from the registry, or
built there once when CI has not made one yet), starts the boxes (Singular, the vault, Postgres unless the small
shape, a web proxy) that start again after a reboot, sets up the updater, and prints the address and a one-time owner
link (30 minutes). The real one always asks for sign-in and starts with the plugins and no data: dev data never moves.

## Following Singular's main

Every merge to Singular's main is on the npm registry within minutes as a `next` build
(`@eliasstravik/singular@<next patch>-next.<run>.<commit>`, dist-tag `next`); the stable releases (`latest`, last + 0.0.1)
are batched and nobody waits for them. A repo follows main by default: its `.github/workflows/singular-update.yml`
("Update Singular", written by `singular new`) hears of each new build (`singular-next`, or `singular-released` for a
repo whose `FOLLOW` variable is `latest`; and every morning), runs `singular update`, runs `singular check` in that
same job, and opens a pull request with auto-merge on. Merged, it goes live like any other merge.

A pull request opened with a workflow's own `GITHUB_TOKEN` starts no workflows: GitHub shows its checks as waiting
for approval (action_required). Give the repo a `SINGULAR_UPDATE_TOKEN` secret so the pull request's own checks run
and a host that waits for checks (Railway's "Wait for CI") sees them: best a GitHub App's installation token (an app
with Contents and Pull requests: read and write, installed on the repo; mint it in the job with
`actions/create-github-app-token`), else a fine-grained personal token for that repo with the same two permissions.
Turn on "Allow auto-merge" in the repo's settings. Without the token the checks still ran in the job that opened it.

The framework repo tells an app repo of each build with a `repository_dispatch` (`singular-next` or
`singular-released`, with the version). Wait on these events, never on a tight poll of GitHub's API: its rate
limits stop every workflow of the account once spent.

## Several on one machine, private over https

Each business's Singular is its own project on the machine: its own boxes, home (`~/.local/share/singular/<name>/`),
port, backups and updater. Give each its own port on the machine's own address, and the https address people use
when the private network gives it https (tailscale serve, say):

```
npx singular deploy --where this --reach private:127.0.0.1:4102 --address https://mini.example.ts.net:8482 …
tailscale serve --bg --https=8482 4102
```

It listens only on `127.0.0.1:4102`; every link it hands out (owner link, invitations, agent links) uses the https
address. Deploy refuses a port another Singular on the machine already holds.

## A backup anyone can open

A backup is a plain tar (`meta.json`, the database, every file under `files/`) locked with
[age](https://age-encryption.org) using the backup passphrase. Two standard programs open it without Singular:

```sh
age -d -o acme.tar acme-2026-12-02T02-00-00Z.backup   # asks for the passphrase
tar -xf acme.tar                                       # meta.json, database.dump (or database.tar.gz), files/
```

`database.dump` is a `pg_dump` file (`pg_restore` reads it); a dev copy's `database.tar.gz` is the embedded
database's own folder. `singular restore` reads these and the older backups made before.

## Backups off the machine

Every night's locked backup is kept in the backup folder. Set `SINGULAR_BACKUP_S3` when you deploy, and each one is
also copied to S3-style storage (any service that speaks the S3 way): `s3://<bucket>/<folder>?endpoint=https://…&region=…`,
with `SINGULAR_BACKUP_S3_KEY_ID` and `SINGULAR_BACKUP_S3_SECRET` for a key that may write to that bucket. Only the vault
holds that key, and the files are locked before they leave. Both copies keep the newest backup of each of the last 7
days, 4 weeks and 6 months, everything from the last 48 hours, and the last 3 taken just before an update
(`<name>-before-update-<time>.backup`); older ones go. A machine that lost its folder restores from the copy (`singular restore`
finds it there).

Once a month, after the night's backup, the restore check unlocks the newest backup (from the copy off the machine
when there is one), reads it through to its end, and restores its database into a scratch database beside the real one
(then drops it); nothing real is touched. Owners hear how it went in Activity.
`singular backup --check` runs it now.

## Files in object storage

Files are kept in the data folder unless `SINGULAR_FILES_S3` is set when you deploy: then they are kept in object
storage (any service that speaks the S3 API), `s3://<bucket>/<folder>?endpoint=https://…&region=…`, with
`SINGULAR_FILES_S3_KEY_ID` and `SINGULAR_FILES_S3_SECRET` for a key that may read and write that folder. Its host goes
on the way out's allow list by itself. Several boxes then share one set of files. A browser sends a big file straight
there and fetches it from there, by a signed address that ends within minutes (`ctx.files.uploadLink` and `link`).
Backups still hold every file (fetched from object storage for the night's backup), a user's copy of their data and
erasing them reach it too, and a restored backup's files go back to object storage at the next start.

## More than one box on one database

A new version starts beside the old one on the same database, and a host may run more than one. Each plugin's
migrations run one box at a time (a lock in Postgres: the second waits, then finds them done). Background work (a
trigger's job, a mail, an agent's background run, an event notice) goes through one job queue, pg-boss, kept in its
own schema of the same database: each job runs once, on one box, and a new one wakes a box at once. What a job has
done so far stays in the plugin's own tables, held by the box running it; a job whose box stopped is taken up by
another after two minutes. A schedule's minute is one job however many boxes see it. A queue job that runs past 15
minutes is given up, so long work goes in slices (`job.slices`, `job.each`): each slice's end is kept, and the job steps
aside every half minute, to go on where it stopped, on whichever box takes it next.

## When something fails

- Every request has an id (`x-request-id`, the web proxy's own when it gives one): it is in the answer, in a failed
  page's words, and in every log line about it. The log is one JSON object per line with a `level` (`info`, `warn`,
  `error`).
- `/_singular/status` says the app is up; `/_singular/ready` says it is up and the database answers (503 when not).
  The image's health check, the updater and a host's check use `ready`.
- The database away for a moment (a restart, a network blink): requests get a 503 with `Retry-After: 5`, the pools
  connect again by themselves, and nothing has to restart.
- A stop lets the requests under way finish, up to 20 seconds.
- A failure is an `error` line, and a post to `SINGULAR_ALERT_URL` when it is set (any webhook). A failed backup,
  update or restore check is also mailed to every owner and admin, and is a line in Activity.

## Looking after it

| Command | What it does |
| --- | --- |
| `singular backup` | one locked file with the database and the files, in the backup folder (also nightly at 02:00) |
| `singular restore <file>` | first checks, with the real one still running, that the backup opens and reads through (`--check` does only that); then the real one stops, the database and files come back, it starts again; stored sign-ins read "sign in again" |
| `singular rollback [--resume]` | back to the version before the last update at once; the newer one is held until `--resume` |
| `singular update [version\|next]` | the newest version on the npm registry (or the one named; `next`: the build of the newest merge to Singular's main) into `package.json`, installed, committed with its changelog entries; merged to main, CI builds the box and the updater switches to it once it answers |
| `singular owner-link` | a new one-time owner link, run where the repo is |
| `singular safe [--off]` | start with only the base pack, to get back in after a bad plugin |
| `singular revoke` | wipe every stored sign-in, and print where to change each key at its service |
| `singular audit [--json]` | who and what can reach what: people, agent links and what each reaches, accounts and the hosts their keys may go to, plugins, triggers and webhooks; and what is worth a second look (a machine's link that reaches everything, a key that may go beyond its service, wrapped tools nobody labelled, a plain webhook with no signed time, an owner or admin without a second step) |

Developers change plugins in the repository. When the team merges to main, CI builds the next box. Settings, System shows where it runs, the backups, the version and Delete (owner only: it stops
and removes the boxes and their data; the repo and old backups stay).

Admin is the owner signing in from anywhere (password and a code app), never a key on one machine: the backup
passphrase and the owner's sign-in belong in the owner's password manager. A machine an agent works on gets a named
agent link (Settings, You) and a code host key that can push branches only; its changes reach main as a pull request
someone merges.

Tried for the launch on a Linux VM: deploy, backup, restore and update, each from a fresh `singular new`.
