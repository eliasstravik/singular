# Singular

Singular runs a business's own app. A plugin holds its data, screens, tools and scheduled work in one
folder. Team members use the web app. Agents use three tools to find what the app can do, run actions
as a person and show screens in chat. The person approves actions that need their yes.

This package contains the framework, base plugins and the `singular` command. It needs Node.js 24.
It is on the public npm registry. Start a project with
`npm create @eliasstravik/singular acme` and use `npx singular dev` from the generated project.
Dev uses local test data and listens on 127.0.0.1. Run `npx singular check` to validate the plugins.
To run plugin-provided checks, use Linux with bubblewrap available.

- [Start a project and build a plugin](docs/start.md)
- [Deploy, back up and restore](docs/deploy.md)
- [Connect your agent](docs/agents.md)
- [See what stays stable](docs/stability.md)

The web app's third-party licenses are shipped at `base/ui/dist/THIRD_PARTY_NOTICES.txt`.
For a security report, write to elias@eliasstravik.com.
