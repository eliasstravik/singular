# Settings

Every setting Singular reads from its environment. Deploy writes the ones a real one needs (into the machine's `.env`,
or as a host's variables); a person sets only the few marked "you". Secrets are marked: they go in as secrets (standard
input, a host's secret variables), never into the repo or a command line.

## The real one

| Setting | What it is |
| --- | --- |
| `SINGULAR_ADDRESS` | The address people use (`https://…`): every link it hands out, and the host name it answers to. |
| `SINGULAR_HOSTS` | More host names it answers to, comma-separated (you: a second name in front of it). Others get 421. |
| `SINGULAR_PORT` (or `PORT`) | The port it listens on inside its box (3000; a host may set `PORT`). |
| `SINGULAR_LISTEN` | The address it listens on inside its box (127.0.0.1 outside a box). |
| `SINGULAR_DATA` | Its data folder (the box's `/data`). |
| `DATABASE_URL` | Postgres for the real one (secret). Without it, the embedded database. |
| `SINGULAR_DB_POOL` | How many connections each box keeps to the real database: 1 to 500, 10 by default. Raise it for many users at once (each box times its copies must stay under the database's own limit). |
| `SINGULAR_COPIES` | How many copies of Singular's box run on the machine (set by `deploy --copies`, 1 to 8, Postgres only). The web proxy spreads requests over the copies that answer. |
| `SINGULAR_MEMORY` | The most memory Singular's box may use, in Docker's form: `2g` by default. The vault's box has 1 GB of its own. |
| `SINGULAR_DB_PLUGIN_POOL` | On a server database each plugin signs in as itself, with a small pool of its own: 1 to 50 connections, 3 by default. |
| `SINGULAR_PLUGIN_WALL` | Legacy local dev Node workers may select `os` or `node`. Production and explicitly declared Node workers require Bubblewrap. Application and portable workers use their declared runtime. |
| `SINGULAR_ALERT_URL` | Where a failure is posted as JSON (`{ name, at, title, detail, source, requestId, text }`): any service that takes a webhook. Every failure is also an `error` line in the log, and the base's own failures (a backup, an update, the restore check) are mailed to every owner and admin. Deploy keeps it in the machine's `.env` and lets the vault reach its host. |
| `SINGULAR_USERS_CODES_PER_HOUR` | The most sign-in codes users may ask for in one hour, all together: 1,000 by default. Past it, new codes wait and Activity says so (a guard against someone mailing codes to many addresses). |
| `SINGULAR_MAIL_HOURLY` | The most mails one plugin may send in an hour: 200 by default. Past it, its next send is refused until the hour has passed. The base's own mails (codes, invitations, alerts) do not count. |
| `SINGULAR_JOB_TURN_MS` | How long a long job works before it steps aside between two slices (`job.slices`, `job.each`), in milliseconds: 30000 (half a minute) by default. |
| `SINGULAR_TIME_ZONE` | The business's time zone at deploy (an IANA name); Settings changes it after. |
| `SINGULAR_SAFE` | Start with only the base pack (`singular safe`), to get back in after a bad plugin. |
| `SINGULAR_TRUST_PROXY` | Trust the web proxy's word for who is calling (set by deploy behind its own proxy). |
| `SINGULAR_LOG` | `text` keeps plain log lines; the real one logs JSON lines otherwise. |
| `SINGULAR_SKILL_SOURCES` | The skill repos a new Singular starts with, comma-separated, each `owner/repo[/folder][@ref][#account]` (`#github` for a private one, read once a GitHub account is in Settings, Accounts). Each is added once: one removed in the app stays removed. `owner new` writes it. |
| `SINGULAR_RAILWAY_EDGE`, `SINGULAR_EDGE_LISTEN` | On Railway (`owner new`): the box starts Caddy in front of Singular, listening on `$PORT` at that address (`::`), and Singular on `SINGULAR_PORT` at 127.0.0.1 ([new-owner.md](new-owner.md)). |
| `SINGULAR_RUNS_ON` | Where it runs, in words, for Settings, System. |
| `SINGULAR_PROJECT`, `SINGULAR_HOME`, `SINGULAR_IMAGE`, `SINGULAR_UID`, `SINGULAR_GID` | A machine you own: its compose project, its home folder, the image that runs now and the user it runs as. |
| `SINGULAR_IMAGE_FROM` | A machine you own: where CI pushes the box (`ghcr.io/<owner>/<repo>`); the updater takes each new `:main`. |
| `SINGULAR_IMAGE_BEFORE` | A machine you own: the image that ran before the last switch, kept for roll back. |
| `SINGULAR_BACKUPS` | The backup folder as the machine names it (shown in Settings). |
| `SINGULAR_RESTORE` | A restore asked for on a host (`singular restore` sets it): done once, before anything starts. |
| `SINGULAR_CANDIDATE` | Set on a box that only proves it starts (the updater's trial, `singular migrate`): it runs no jobs. |
| `SINGULAR_DEFER_MIGRATIONS` | Internal. The replacement waits to run data changes until its health check passes. |
| `SINGULAR_APPLY_SECOND_STEP` | Internal. The updater sets this through `migrate --second-step` after accepting the replacement. |
| `NODE_AUTH_TOKEN` | Only for a private mirror of the npm registry (you, secret): the token npm uses for it. The public registry needs none. |
| `SINGULAR_REGISTRY` | Another package registry for the framework (a stand-in in tests). |

## The vault

| Setting | What it is |
| --- | --- |
| `SINGULAR_ROLE` | `vault`: this box runs the vault, not Singular. |
| `SINGULAR_VAULT` | Where Singular finds the vault (its address). |
| `SINGULAR_VAULT_TOKEN` | The token Singular shows the vault (secret; made by deploy). |
| `SINGULAR_VAULT_KEYS` | The vault's key folder (its own disk): the unlock key, the store, the backup passphrase. |
| `SINGULAR_VAULT_BACKUPS` | Where the vault keeps locked backups. |
| `SINGULAR_VAULT_LISTEN`, `SINGULAR_VAULT_PORT` | Where the vault listens (inside the box network; 4300). |
| `SINGULAR_VAULT_ALLOW` | The addresses the base may reach through the vault, comma-separated. |
| `SINGULAR_VAULT_PARENT` | Dev's process: the dev vault stops when it does. |
| `SINGULAR_BACKUP_PASSPHRASE` | The backup passphrase (you, secret; at deploy): written once into the vault's key folder. |
| `SINGULAR_BACKUP_WORK` | How hard a backup's passphrase is to guess at (age's scrypt work factor): 18 by default, as age itself. |
| `SINGULAR_BACKUP_S3` | Copies of every backup off the machine: `s3://bucket/folder?endpoint=https://…&region=…` (you). |
| `SINGULAR_BACKUP_S3_KEY_ID`, `SINGULAR_BACKUP_S3_SECRET` | The storage's key (you, secret). |
| `SINGULAR_FILES_S3` | Files in object storage instead of the data folder: `s3://bucket/folder?endpoint=https://…&region=…` (you). |
| `SINGULAR_FILES_S3_KEY_ID`, `SINGULAR_FILES_S3_SECRET` | Its key, which may read and write that folder (you, secret). |
| `HTTPS_PROXY`, `HTTP_PROXY` | Singular's only way out: the vault, with its token (set by deploy). |

## Making and running it

| Setting | What it is |
| --- | --- |
| `SINGULAR_CONFIG_HOME` | Where `singular login` keeps this computer's sign-ins (`logins.json`, only you read it); else `XDG_CONFIG_HOME`, else `~/.config`, each with `singular/`. |
| `SINGULAR_VENDOR` | `singular new` (and `singular client new`, for the client package) from Singular's own source packs into `vendor/` instead of the registry. |
| `SINGULAR_APP_STARTERS` | Set by the app creator command. Points to the matching installed starter package. |
| `SINGULAR_CODE_HOST` | Where plugins are fetched from (a mirror of the code host, or a stand-in in tests). |
| `SINGULAR_BROWSE_URL` | Where Browse looks for plugins. Without it, Browse stays hidden. |
| `SINGULAR_CHECK_BASE` | The commit `singular check` compares migrations with: one changed or removed since it fails the check. The checks workflow sets it to the pull request's base, or main before the push; unset, the pull request's base branch on GitHub, else `origin/HEAD`. |
| `SINGULAR_UPDATE_TOKEN` | A repo secret for the "Update Singular" workflow: a GitHub App's token or a fine-grained token (Contents and Pull requests: read and write), so the pull request it opens runs its checks. |
| `SINGULAR_TEST_DATABASE_URL` | Tests only: a Postgres server the real-database tests may make databases on. |
| `SINGULAR_GITHUB_API` | Where Skills reads its GitHub sources: `https://api.github.com` unless set. Tests point it at a stand-in on 127.0.0.1; a GitHub Enterprise server is its `/api/v3` address. |
