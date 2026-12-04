# What stays stable

Singular is in the private 0.1 series. Its patch releases may add tools, settings and kit parts. A plugin
can rely on the documented manifest, the public framework exports, the screen kit and the fields in the
tool and trigger contexts for the version it declares. The web and agent entry points follow the same
plugin permissions. Agent connections offer search, execute and show.

Keep the version in the project's package manifest and commit the lockfile. Upgrade on purpose. The
changelog names additions, behavior changes and any action a project needs to take. When we replace part
of a documented interface, we aim to warn first and give existing plugins a way to move. A serious safety
fix may need to change behavior sooner. Run the project's checks before taking the new version.

A project owns its migration files and stored data. Keep applied migrations as written and add a new
numbered file for each change. The backup and restore guide describes what moves between machines. Keep
the version that wrote the backup available until you have checked a restore.

Generated bundles, database schemas owned by the framework, internal HTTP routes and undocumented
imports can change in any patch. Import from the documented entry points and use tools and helpers to
reach plugin data. Application starters are copied into your own project and can evolve there.
