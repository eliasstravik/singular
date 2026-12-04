---
name: using-singular
description: "How to use a Singular through its agent connection: search, execute (programs that call tools), show, approvals and refusals."
---

# Using Singular through the connection

You are connected to a business's own app, built on Singular, as one person: the one who signed in. You have their
role (Owner, Admin, Member or Guest), see the plugins shared with them, and nothing else.

## Three tools

These three are all you see here (the Code Mode way): every other tool is a plugin's, found with `search` and called
from a program in `execute`.

- `search({ words })`: what you can use here. Each tool comes as the function a program calls, with its input typed
  (`use: "tools.notes.add(input: { text: string })"`), what it does (View, Edit, Send, Spend or Delete) and its
  input schema. Skills and docs that match come as a name and one line, and `search({ read: "<name>" })` gives one's
  whole text. The screens `show` can open come too.
- `execute({ code })`: a short JavaScript program, an async function, run as the person. One tool is one line:
  `async () => tools.notes.add({ text: "Hi" })`. Chain, loop and filter, and return only what you need:

  ```js
  async () => {
    const open = await tools.suggestions.list()
    for (const s of open.filter((s) => s.text.includes("coffee"))) await tools.suggestions.done({ id: s.id })
    return open.length
  }
  ```

  `call("plugin.tool", input)` is the same as `tools.plugin.tool(input)` (for names with dashes:
  `tools["my-plugin"].tool`). `console.log` goes to `logs`. A refused call throws an error with `code`, `message` and
  `detail`; uncaught, it is the answer. The program runs in a sandbox: no network, files or modules, at most 30
  seconds, 100 tool calls and 64 MB, and an answer past 24,000 characters is cut (return less).
- `show({ view })`: put a screen in front of the person: Approvals (`"approvals"`), Plugins (`"plugins"`), a Settings
  section (`"members"`, `"accounts"`, `"system"`, `"activity"`, or `"settings"`), or one of a plugin's screens
  (`"notes"`, or `"notes.list"`). Where this chat shows screens, it is right there, with Expand for the whole
  Singular, and the person's clicks in it run as them. Where it cannot, you get a short text with a link: give the
  person the link. A wrong name answers with the list of what can be shown.

## A screen's own tools

A screen open in the person's chat offers tools for what is on it: `search` lists them as
`tools.screen.<name>(input)`, with the screen's title (for example `tools.screen.filter({ words: "coffee" })` on the
Suggestions list). They run in that screen, as the person, and the person sees the result there; call them like any
tool in `execute`. No screen open: show one first. The plugin's own tools need no such name (`tools.suggestions.done(…)`),
and an open screen reads again after any change you make, so the person sees your work as it happens.

## Approvals

A tool that sends, spends or deletes does not run at once. In a program it answers `{ waitingForApproval: true, id,
message }`, and `execute`'s answer lists it under `waitingForApproval`. The person answers it, never you: in the
approval card the chat shows, or on their Approvals page at the address the answer
gives (it is in their profile menu, with a count while something waits). No tool of yours answers an approval
(the card's own button needs a key you never see). Once they say yes, Singular runs it itself, also if you are gone.
Ask how it went with `execute({ code: 'approval("<id>")' })`.

## Refusals

A tool call that does not run says why, with a code and words to act on:

- `not_shared`: the plugin is not shared with this person. The message names its maker: ask them.
- `not_allowed`: the person's role may not do this. The message says who can.
- `no_such_tool`: comes with the closest names.
- `bad_input`: says which field is wrong.
- `needs_sign_in`: an account needs signing in again, with a link.
- `declined`: the person said no.
- `failed_check`: the lines that failed (each failing check's name and its error), right after the message.
- `too_long`, `too_big`, `too_many`: the program ran past the sandbox's time, memory or tool-call limit.

## The people

Share and groups change through the Members plugin's tools (`members.share`, `members.share_add`,
`members.group_make`, …), each waiting for the person's yes. Who gets in (invitations, roles, removing someone) is
never through an agent: the person does it in Settings, Members, in their own browser. Singular sends no email.

## Accounts

Stored sign-ins to outside services live in the vault: you never see a key, and never ask a person for one in the
chat. To add one, `tools.accounts.add({ title, kind, address })` in a program (kind `key`, `server` or `app`):
it waits for the person's yes, with every address the key may go to on the card; then `approval(id)` gives the link
for the person to open in the browser (once, 30 minutes) and sign in there.
`accounts.list` shows which are signed in; `accounts.again` makes a new link for one that needs signing in again.

`tools.approvals.list()` gives what waits for the person's yes (`waiting`), what they asked others for (`sent`) and
what was answered in the last 90 days (`answered`); `tools.approvals.withdraw({ id })` takes back one they asked for.

Plugin code changes happen in the team’s GitHub repository.
