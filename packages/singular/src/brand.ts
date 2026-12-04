// The product's name, in one place. Messages, file names and addresses follow it.
// The package name and scope, written here and in the package.json files.
const scope = "@eliasstravik"
const command = "singular"
export const brand = {
  name: "Singular",
  command,
  scope,
  /** The framework: the loader, the base pack and the command. */
  package: `${scope}/${command}`,
  /** The starter; `npm create <scope>/<command>` runs it. */
  starter: `${scope}/create-${command}`,
  appStarter: `${scope}/create-${command}-app`,
  /** The repo's config: which plugins are on. */
  config: `${command}.json`,
  /** Dev data, inside the repo, ignored by git. */
  dir: `.${command}`,
  /** How a config names a plugin of the base pack: "base:storage". */
  base: "base:",
  /** The lock file: the base's version, and every plugin added from outside pinned to its exact commit. */
  lock: `${command}.lock`,
  /** The topic tag that marks a public repo as a plugin, for Browse. A placeholder until the trademark look. */
  topic: `${command}-plugin`,
  /** Where new versions of the framework come from: the public npm registry. */
  registry: "https://registry.npmjs.org",
  /** The code host plugins are added from, by owner/repo. */
  host: "github.com",
  /** Where feedback on the framework goes as an issue, unless the config names another repo ("feedback"). */
  feedback: "eliasstravik/singular",
} as const
