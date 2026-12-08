# Connect an exe.dev VM

An agent on an [exe.dev](https://exe.dev) VM reaches your Singular's `/mcp` with a pass it never holds: the pass is a
key kept in an exe.dev integration of the http-proxy type, and the VM calls `https://<integration>.int.exe.xyz/mcp`.
exe.dev adds the key to each call on its way out, so a VM that is broken into has no key to leak, and you end the pass
in your Singular in seconds.

This is for a Singular exe.dev can reach on the internet (a real one on a host with a public `https://` name). A
Singular reachable only on your own private network (Tailscale and the like) cannot be a target: there the VM signs in
through an agent link itself ([agents.md](agents.md)).

## What a pass is

A pass is one agent link and one key, both named after the VM:

- The link says what the VM's agent reaches. Made by `make_pass` with no limits it reaches what you reach; limit it
  when you make it or later (Settings, You, Agent links, **Limits**): only the services you tick, one locked login per
  account, view only per service ([agents.md](agents.md#limited-passes)). `runsAs` only sets a default login
  (`{ "google": "work" }`) that a call may change; a locked login it may not.
- The key acts as you through that link only. It is shown once, kept only as a hash, and ends after 365 days unless you
  say fewer (`days`, 1 to 365).
- One pass per VM: each VM gets its own, so ending one leaves the others working.

## Steps

1. **Make the pass**, in one of three ways (`office-vm` is the VM's name as exe.dev shows it):
   - Settings, You, Agent links, **New pass for an exe.dev VM**: type the VM's name, tick **Only the services I
     pick** to limit it, Make pass.
   - On the repo's machine: `singular key vm office-vm` (`--days 90` for fewer days). Against a deployed one it
     runs on the server, as its signed-up owner.
   - `tools.agent.make_pass({ vm: "office-vm" })`, as yourself (`singular mcp` on the repo's machine): never through
     an agent link, like every tool that hands out access.

   Each answers the integration's name (`<app>-<vm>`, like `acme-office-vm`), the address the VM calls and two
   commands. The key is inside the first one and is not shown again.

2. **Keep the key in exe.dev.** On a computer that reaches exe.dev over ssh (your laptop, not the VM), run the first
   command as it is:

   ```sh
   printf '%s' '<key>' | ssh exe.dev integrations add http-proxy --name acme-office-vm \
     --target https://acme.example.com --bearer=- --attach vm:office-vm
   ```

   `--bearer=-` reads the key from standard input, so it stays out of your shell history and the process list; exe.dev
   keeps it on its side and sends it as `Authorization: Bearer <key>` with every call from the VM. `--target` is your
   Singular's address with no path; the VM's path (`/mcp`) passes through. `--attach vm:office-vm` lets only that VM
   use it.

3. **Point the VM's agent at it.** On the VM, for Claude Code:

   ```sh
   claude mcp add --transport http acme https://acme-office-vm.int.exe.xyz/mcp
   ```

   or in the project's `.mcp.json`:

   ```json
   {
     "mcpServers": {
       "acme": { "type": "http", "url": "https://acme-office-vm.int.exe.xyz/mcp" }
     }
   }
   ```

   No `headers` and no key: the VM sends nothing secret. Any agent app that speaks MCP over HTTP takes the same
   address.

4. **Check it.** In Claude Code on the VM, `/mcp` lists the server as connected with Singular's tools (`search`,
   `execute`, `show`). In Settings, You, the VM's key shows among the agents signed in, with its last use.

## List and end

- Settings, You: each pass is an agent link named after its VM (Agent links) and a key `Key: <vm>` (Agents signed in,
  with its last use). `singular key list` and `tools.agent.connections()` show the same.
- **End a pass**: Revoke its link in Settings, You (or `tools.agent.revoke({ link })`): the link and its key stop at
  once. `singular key revoke <key id>` ends only the key.
- Then take the integration out of exe.dev (`ssh exe.dev integrations remove acme-office-vm`; `ssh exe.dev help`
  lists every command). It holds a key that no longer works, so this is tidying, not safety.
- **Renew** before the end date: make a new pass for the VM, add the new integration (a new name, or remove the old one
  first), and revoke the old link.

## Skills on the VM

Claude Code starts only the skills it finds on the VM. On the VM, `npx @eliasstravik/singular skills sync --at
https://<integration>.int.exe.xyz` writes a small pointer in `~/.claude/skills` for each skill your Singular serves
(the integration adds the pass, so no sign-in is kept on the VM); run it again to refresh. See
[agents.md](agents.md), "The business's own skills".

## When it does not work

- **401, "Sign in first."**: the key ended or was revoked. Make a new pass.
- **The agent app opens a browser sign-in**: it got a 401 and tried to sign in itself; same cause.
- **The integration cannot reach the target**: the Singular's address must be public `https://` for exe.dev to reach
  it. A private one uses an agent link instead.

## The Claude app and other chat apps

Chat apps that add a custom connector sign in themselves: give them `https://<your app>/mcp` (or a link's
`/mcp/l/<id>`), and the person says yes in the browser ([agents.md](agents.md)). A pass is only for a machine that cannot
sign in in a browser, like an agent on a VM.
