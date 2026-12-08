# Singular's docs

Served by each Singular through its agent connection, from the version it runs: `search` finds a page by its words
(a name and one line), and `search` with `read` (like `{ "read": "docs/kit" }`) gives its whole text.

| Page | What it covers |
| --- | --- |
| [start.md](start.md) | Starting a repo, running it in dev, a plugin's parts, the Example plugin |
| [new-owner.md](new-owner.md) | A new owner's Singular in one go on Railway: the repo, the Railway project, skills and the first sign-in link |
| [deploy.md](deploy.md) | The real one on a machine you own: deploy, backups, restore, update, the safe start, delete |
| [operate.md](operate.md) | Running the real one: your own name, an update and what to watch, roll back, a restore drill, changing secrets, moving machines, two copies, "the site is down" |
| [trouble.md](trouble.md) | When something goes wrong: the messages people meet most and what to do |
| [data.md](data.md) | Your data: where it lives, what leaves the machine, how long it is kept, a copy and erasing |
| [kit.md](kit.md) | The screen kit: every part a screen imports, and no pop-ups: a form on a page of its own, with a pick-one list |
| [outside.md](outside.md) | Users (the people a business serves), the Site, the Live line, and users' own agents |
| [clients.md](clients.md) | Desktop and phone apps, stations, systems and connectors: one file each in clients/, sign-in, the HTTP door, the typed client, device powers, builds |
| [services.md](services.md) | Outside services added at runtime with no code: the catalog (Gmail, Slack, GitHub, …), any tool server or API, their tools for the people allowed |
| [agents.md](agents.md) | The agent plugin, the connection, chat apps and a team's own copy |
| [exe-dev.md](exe-dev.md) | Connect an exe.dev VM: a pass per VM kept in an exe.dev integration, never on the VM |
| [plugin-runtimes.md](plugin-runtimes.md) | Runtime contracts, reviewed pins, host requirements and migration |
| [security.md](security.md) | What protects what, and the launch security review |
| [settings.md](settings.md) | Every setting Singular reads from its environment, and which are secrets |
| [stability.md](stability.md) | What a plugin and its users can rely on |
| [reference.md](reference.md) | What a tool's `ctx` and a trigger's `job` hold, field by field |

## Left the base pack

Railway (a hosting plugin) and Stations (small computers on site) left the base pack: a host now runs the one standard
box with settings (on Railway: `owner new`, [new-owner.md](new-owner.md)). Small computers on site came back as clients ([clients.md](clients.md), the station starter).
