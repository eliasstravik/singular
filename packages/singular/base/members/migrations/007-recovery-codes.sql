-- Recovery codes move to the sign-in engine's backup codes (Better Auth's two-factor part, its sign-in step off): one
-- row per member, the codes encrypted with the engine's secret, each taken out as it is used. As its schema generator
-- writes it (1.7). The code app's secret stays in the vault ("secret" here only says so). Codes made before still work
-- from recovery_codes until the member makes new ones.
create table "twoFactor" ("id" text not null primary key, "secret" text not null, "backupCodes" text not null, "userId" text not null references "members" ("id") on delete cascade, "verified" boolean, "failedVerificationCount" integer, "lockedUntil" timestamptz);
create index "twoFactor_secret_idx" on "twoFactor" ("secret");
create index "twoFactor_userId_idx" on "twoFactor" ("userId");
