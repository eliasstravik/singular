-- Members sign in through the same engine as Users (Better Auth), on the members table itself: the same ids, so every
-- row that names a member stays as it is. Its own tables beside it, as its schema generator writes them (1.7), with
-- two fields of ours on a session: where it is in the sign-in (in, or the second step still to do) and the browser.
alter table members add column email_verified boolean not null default true;
alter table members add column image text;
alter table members add column updated_at timestamptz not null default now();
-- The engine finds people by their email in lower case.
update members set email = lower(email) where email <> lower(email);

create table "session" ("id" text not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" text not null references members ("id") on delete cascade, "stage" text, "device" text);
create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references members ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);
create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);
create table "passkey" ("id" text not null primary key, "name" text, "publicKey" text not null, "userId" text not null references members ("id") on delete cascade, "credentialID" text not null, "counter" integer not null, "deviceType" text not null, "backedUp" boolean not null, "transports" text, "createdAt" timestamptz, "aaguid" text);
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
create index "session_userId_idx" on "session" ("userId");
create index "account_userId_idx" on "account" ("userId");
create index "verification_identifier_idx" on "verification" ("identifier");
create index "passkey_userId_idx" on "passkey" ("userId");
create index "passkey_credentialID_idx" on "passkey" ("credentialID");

-- Each member's password moves to the engine as it is (an scrypt hash): it is checked as before, and made again in the
-- engine's own form the next time they sign in. The old column stays, unused, so the version before can still start.
insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
  select 'pw_' || id, id, 'credential', id, password, made_at, now() from members where password is not null;

-- Browsers signed in before the move stay signed in: the first time one comes back, its row in sessions (the table
-- from before) moves to the engine's session.

-- Recovery codes for the second step: ten at a time, each works once, kept only as hashes.
create table recovery_codes (
  member text not null references members (id) on delete cascade,
  hash text not null,
  made_at timestamptz not null default now(),
  used_at timestamptz,
  primary key (member, hash)
);
