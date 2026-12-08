/** What where() needs of a sidebar item (frame/data's SidebarItem has more). */
type SidebarItem = { name: string; problem?: string }

/**
 * Which part of Singular an address is: Settings (a section, and a page of its own under it), Plugins, a
 * plugin's Details (and a page of its own under it: share, remove, group), a plugin's page (and which screen), or home.
 * Every form or question has its own address like these: Singular opens no pop-ups.
 */
export function where(path: string, sidebar: SidebarItem[]) {
  const [a, b, c, d] = path.split("/").filter(Boolean).map((s) => decodeURIComponent(s))
  if (!a) return { kind: "home" as const, plugin: sidebar.find((s) => !s.problem)?.name }
  if (a === "settings") return { kind: "settings" as const, section: b, page: c, id: d }
  if (a === "plugins") return { kind: "plugins" as const }
  if (b === "details") return { kind: "details" as const, plugin: a, page: c }
  return { kind: "plugin" as const, plugin: a, view: b }
}

/** The pages of their own under a plugin's Details: each one's title, as a message id (messages/en.json). */
export const DETAIL_PAGES = {"share": "page.details.share", "remove": "page.details.remove", "group": "page.details.group", "rollback": "page.details.rollback"} as Record<string, string>

/** The pages of their own under a Settings section: each one's title, as a message id. */
export const SETTINGS_PAGES: Record<string, Record<string, string>> = {
  "members": {
    "invite": "page.members.invite",
    "email": "page.members.email",
    "remove": "page.members.remove",
    "owner": "page.members.owner",
    "work": "page.members.work",
    "group": "page.members.group",
    "cut": "page.members.cut"
  },
  "accounts": {
    "add": "page.accounts.add",
    "key": "page.accounts.key",
    "mine": "page.accounts.mine",
    "remove": "page.accounts.remove",
    "cut": "page.accounts.cut"
  },
  "services": {
    "add": "page.services.add",
    "remove": "page.services.remove"
  },
  "users": {
    "user": "page.users.user",
    "erase": "page.users.erase"
  },
  "system": {
    "zone": "page.system.zone",
    "jobs": "system.jobsTitle",
    "delete": "page.system.delete"
  },
  "clients": {
    "remove": "page.clients.remove"
  },
  "skills": {
    "new": "page.skills.new",
    "edit": "page.skills.edit",
    "remove": "page.skills.remove",
    "source": "page.skills.source",
    "unsource": "page.skills.unsource"
  },
  "programs": {
    "new": "page.programs.new",
    "edit": "page.programs.edit",
    "runs": "page.programs.runs",
    "delete": "page.programs.delete"
  },
  "you": {
    "link": "page.you.link",
    "end": "page.you.end",
    "revoke": "page.you.revoke",
    "limits": "page.you.limits"
  }
}
