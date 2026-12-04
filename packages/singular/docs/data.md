# Your data

Where a business's data lives with Singular, what leaves the machine, and how a person's data is copied or erased.

## Where it lives

- **The database**: everything plugins keep, people, roles, approvals and Activity. In dev an embedded database
  inside `.singular/` in the repo; on the real one Postgres in its own box (or the host's), on that machine's disk.
- **Files**: in the data folder on the machine (`/data` in the box), or in S3-style storage when `SINGULAR_FILES_S3`
  is set.
- **The vault**: stored sign-ins to other services, keys and secrets, locked with libsodium. Only the vault's box
  reads it; plugins never see a secret.
- **Backups**: one locked file per backup in the backup folder (and S3-style storage when `SINGULAR_BACKUP_S3` is
  set), locked with a passphrase only the machine keeps.

## What leaves the machine

These features can send data to other services:

- mail, through the mail account it connects;
- backups copied off the machine (`SINGULAR_BACKUP_S3`), locked before they leave;
- alerts to `SINGULAR_ALERT_URL`;
- what a plugin sends to the addresses in its `reaches`, or a person's agent reads through its connection;
- nudges to a person's own phone, through their browser's push service;
- requests for a newer framework version to the private npm registry on a deployed copy;
- requests to a plugin catalog if the business configures Browse (`SINGULAR_BROWSE_URL`).

Singular sends no usage data anywhere.

## How long it is kept

- Activity: 365 days by default (Settings, System).
- Backups: everything from the last 48 hours, the last 3 taken before an update, then one a day for 7 days, a week
  for 4 weeks and a month for 6 months.
- Users who have not signed in for a while can be removed by a rule the business sets (Users' settings).

## A person's data

- **A copy**: Users' `export` tool makes a copy of everything kept about a user, from every plugin.
- **Erasing**: a user may ask to be erased (or the team does it): they are blocked at once and erased after 14 days
  unless they sign in to keep it. Each plugin's tables say what goes and what stays (a paid receipt stays, without
  the name). An erased user stays erased after a restore.
