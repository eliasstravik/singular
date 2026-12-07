# Security

This file says how to tell us about a security hole in Singular and what we do with it.

## Telling us

Write to Elias Stravik at elias@eliasstravik.com, or open a private security advisory on the repo
(Security, Advisories, Report a vulnerability). Never an open issue. Say what you did, what happened, and what you
expected; a short way to repeat it helps most.

You hear back within three working days. A fix for a hole that lets someone in, out of the vault, or past a role or Share
ships as the next version (0.0.1 up) as soon as it is ready, with a line in `packages/singular/CHANGELOG.md`.

## What counts

How Singular keeps a business's data safe is written down in `packages/singular/docs/security.md`: who may sign in,
what an agent may do, the vault, plugins in their own process, the host names it answers to. Anything that breaks one
of those promises is a security hole. `packages/singular/test/security.test.ts` tries every way out it knows; a new
hole gets a test there with its fix.
