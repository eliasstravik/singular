// Two plugins for the Site's tests and the end-to-end try: a website (its layout, front page and menu) and bookings
// (classes anyone may read, drawn on the server, and a users/ page of your own bookings).
import { manifest, VIEW } from "./helpers.ts"

export const website = (): Record<string, string> => ({
  "plugin.json": manifest("website", { places: { public: { front: true }, site: { nav: [{ label: "Home", href: "/" }] } } }),
  "views/list.tsx": VIEW,
  "public/_layout.tsx": `export default function Layout({ nav, business, children, user }: any) {
  return <div className="min-h-dvh"><header className="flex gap-4 p-4"><strong>{business}</strong><nav>{nav.map((n: any) => <a key={n.href} href={n.href} className="underline">{n.label}</a>)}</nav>{user ? <a href="/account">{user.name}</a> : <a href="/account/sign-in">Sign in</a>}</header><main className="p-4">{children}</main><footer>Made with care</footer></div>
}
`,
  "public/index.tsx": `export const meta = { title: "Acme Gym", description: "Classes every day in the city centre." }
export default function Home() { return <h1 className="text-3xl">Welcome to Acme Gym</h1> }
`,
  "public/about.tsx": `export default function About() { return <p>We opened in 2019.</p> }
`,
  "public/book-a-call.tsx": `export const csp = { "frame-src": ["https://cal.example"], "script-src": ["https://cal.example/embed.js", "'unsafe-inline'"], "object-src": ["https://x.example"] }
export default function Call() { return <p>Pick a time.</p> }
`,
  "public/og.txt": "a picture",
  "public/fonts/sans.woff2": "a font",
  "public/_secret.txt": "not served",
  "public/notes.md": "not a file type the Site serves",
})

export const classes = (): Record<string, string> => ({
  "plugin.json": manifest("bookings", {
    places: { public: { tools: ["classes", "class"] }, users: { tools: ["book", "mine"] }, site: { nav: [{ label: "Classes", href: "/classes" }, { label: "My bookings", href: "/mine" }] } },
    tables: { bookings: { users: "own", onErase: "delete" }, classes: { users: "read" } },
  }),
  "views/list.tsx": VIEW,
  "migrations/001.sql": `create table classes (id bigint generated always as identity primary key, name text not null, about text not null default '');
create table bookings (id bigint generated always as identity primary key, user_id text not null, class bigint not null);
insert into classes (name, about) values ('Yoga', 'Slow and strong.'), ('Spin', 'Fast.');
`,
  "tools/classes.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every class.", run: (_i, ctx) => ctx.db.query("select id, name from classes order by id") })
`,
  "tools/class.ts": `import { tool, Refusal } from "@eliasstravik/singular"
export default tool({ does: "View", about: "One class.", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  run: async (i: { id: string }, ctx) => { const c = /^\\d+$/.test(i.id) ? await ctx.db.one("select id, name, about from classes where id = $1", [Number(i.id)]) : undefined; if (!c) throw new Refusal("not_found", "No such class."); return c } })
`,
  "tools/rename.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Rename a class (the team).", input: { type: "object", properties: { id: { type: "number" }, name: { type: "string" } }, required: ["id", "name"] },
  run: (i: { id: number; name: string }, ctx) => ctx.db.query("update classes set name = $2 where id = $1", [i.id, i.name]) })
`,
  "tools/book.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Book a class.", input: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
  run: (i: { id: number }, ctx) => ctx.db.one("insert into bookings (user_id, class) values ($1, $2) returning id", [ctx.user!.id, i.id]) })
`,
  "tools/mine.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Your bookings.", run: (_i, ctx) => ctx.db.query("select b.id, b.user_id, c.name from bookings b join classes c on c.id = b.class order by b.id") })
`,
  "public/classes/index.tsx": `import { Card, CardHeader, CardTitle } from "@eliasstravik/singular/kit"
export const revalidate = 60
export async function load({ call }: any) { return call("classes") }
export const meta = { title: "Classes", description: "Every class this week." }
export default function Classes({ data, base }: any) {
  return <div>{data.map((c: any) => <Card key={c.id}><CardHeader><CardTitle><a href={base + "/classes/" + c.id}>{c.name}</a></CardTitle></CardHeader></Card>)}</div>
}
`,
  "public/classes/[id].tsx": `export const sitemap = { tool: "classes", id: "id" }
export async function load({ params, call }: any) { return call("class", { id: params.id }) }
export function meta({ data }: any) { return { title: data.name + " at Acme Gym", description: data.about } }
export default function Class({ data }: any) { return <article><h1>{data.name}</h1><p>{data.about}</p></article> }
`,
  "users/mine.tsx": `export async function load({ call }: any) { return call("mine") }
export default function Mine({ data, user }: any) { return <div><h1>{user.name}'s bookings</h1><ul>{data.map((b: any) => <li key={b.id}>{b.name} for {b.user_id}</li>)}</ul></div> }
`,
})
