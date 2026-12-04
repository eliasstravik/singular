/** One mail as Mail hands it to a sender: who from, who to, the words, and extra headers (List-Unsubscribe). */
export type Out = { from: string; to: string; subject: string; text: string; html?: string; headers: Record<string, string> }

/**
 * A sending service Mail knows by name: its usual address, the header its key goes in (the account named mail is
 * added with it), and the JSON body it takes. Each is a small file in this folder.
 */
export type Sender = { id: string; title: string; api: string; header: string; body: (m: Out) => unknown }
