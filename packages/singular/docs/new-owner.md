# A new owner's Singular in one go

One Singular per owner: its own repo, its own host, its own logins and backups. `singular owner new` stands up a new
owner's on Railway in one command, from a folder outside any repo:

```
npx @eliasstravik/singular owner new acme
```

It asks for what it is not given, then:

1. Makes the repo `acme/` from the template, with Skills on, adds the Railway shape (below), commits it and pushes it to
   GitHub as a private repo (`--repo owner/name`; your GitHub account's `<name>` by default).
2. Makes the owner's own skills repo, private, when it is not there yet (`--skills owner/name`; `<repo>-skills` by
   default). One that is there already is used as it is.
3. Makes a Railway project named after the owner in the workspace you name (`--workspace`), from the repo's
   `.railway/railway.ts`: Railway's Postgres, the vault and Singular, each built from main's `Dockerfile`, each box
   with a disk of its own (Railway's daily, weekly and monthly backups on), and a public `https://…up.railway.app`
   address for Singular only.
4. Hands the vault its two keys on standard input: its token (made there, never shown) and the backup passphrase.
5. Adds the skill sources through the `SINGULAR_SKILL_SOURCES` setting: the general skills repos every owner gets
   (`--shared-skills a/b,c/d`), then the owner's own (read with their GitHub account when private).
6. Waits until Singular answers (Railway builds the box first: a few minutes), asks the running box for the first
   one-time owner link (`railway ssh`), and prints it, with the address agents connect to (`<address>/mcp`).

No key is printed, written to the repo or put on a command line. The backup passphrase comes on standard input with
`--passphrase-stdin` (or typed, hidden); keep it in the owner's password manager: without it no backup can be opened.

For an agent, nothing asked:

```
echo "$PASSPHRASE" | npx @eliasstravik/singular owner new acme --title "Acme" --repo acme-co/acme \
  --workspace "Acme" --skills acme-co/skills --shared-skills you/skills --time-zone Europe/Stockholm --passphrase-stdin
```

`--dry-run` checks the sign-ins and names, and says what it would make. `--json` answers in JSON.

## What it needs

- `gh`, GitHub's command, signed in to an account that may make repos where `--repo` and `--skills` point.
- `railway`, Railway's command, signed in (`railway login`; the owner's own workspace, or yours for an owner you host).
- Railway's GitHub app may read the new repo (on GitHub: Settings, Applications, Railway, repository access). With
  access to every repo of that account it needs nothing more.

## After it

- The owner opens the owner link within 30 minutes (it works once) and sets a password and a code app. A new link:
  `railway ssh --service singular -- singular owner-link`, from the repo's folder.
- A private skills repo is read once the owner adds a GitHub account that may read it (Settings, Accounts); until
  then Settings, Skills shows the source waiting for it. Sources are read every hour, or at once with Sync now.
- Agents connect to `<address>/mcp`; a pass for an exe.dev VM is `singular key vm <vm>` ([exe-dev.md](exe-dev.md)).
- A merge to main is the deploy: Railway builds the box from main and switches once `/_singular/ready` answers. The
  checks workflow runs `singular check` beside it.

## When it stops halfway

It says what it made so far and how to take each away (`railway delete --project <id> --yes`,
`gh repo delete <owner/name> --yes`, the folder). Nothing is made before both commands are signed in and the names are
free.

## The Railway shape in the repo

| File | What it is |
| --- | --- |
| `.railway/railway.ts` | Railway's description of the project (Railway's SDK, a dev dependency): Postgres, the vault and Singular, their disks, settings that are not secret, and the two keys kept as Railway holds them (`preserve()`). Change a setting here and run `railway config apply`. |
| `Dockerfile` | The one standard box, plus Caddy in front (Railway's edge reaches it on `$PORT`) and Postgres 18's tools for backups. |
| `.railway/Caddyfile` | Caddy's settings: Railway's edge to Singular on loopback, with the caller's address passed on. |
| `scripts/start-container.sh` | Makes the disk's folders the box's own user's, then starts Caddy and Singular (or the vault). |
| `.github/workflows/checks.yml` | `singular check` on every pull request and push; no image job, as Railway builds the box. |

Taking an owner's Singular away: `railway delete --project <id> --yes` (its disks and backups go with it), then the repos
on GitHub when they are no longer wanted.
