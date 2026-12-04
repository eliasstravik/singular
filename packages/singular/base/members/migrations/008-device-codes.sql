-- Signing in with a code shown on a device (RFC 8628): the sign-in engine's device authorization part, through its
-- OAuth provider, as its schema generator writes it (1.7), with one field of ours: who the tokens are for (a station's
-- own device, or the client a person signed in through), set by the /pair page when the person says yes.
create table "deviceCode" ("id" text not null primary key, "deviceCode" text not null, "userCode" text not null, "userId" text references "members" ("id") on delete cascade, "expiresAt" timestamptz not null, "status" text not null, "lastPolledAt" timestamptz, "pollingInterval" integer, "clientId" text, "scope" text, "resources" jsonb, "oauthClientId" text, "referenceId" text);
create unique index "deviceCode_deviceCode_uidx" on "deviceCode" ("deviceCode");
create unique index "deviceCode_userCode_uidx" on "deviceCode" ("userCode");
