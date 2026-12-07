// Settings, Skills: the business's own skills for agents, kept in the app. Everyone at the business reads the list;
// the owner and admins add one (/settings/skills/new), change one (/settings/skills/edit/<name>) and remove one
// (/settings/skills/remove/<name>, a ConfirmCard): pages of their own, no pop-ups. Agents add files beside a skill.
// Below, the GitHub repos skills also come from: added on /settings/skills/source, read again with Sync now, stopped on
// /settings/skills/unsource/<id>. A skill from a repo is changed in the repo.
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useFrame } from "@/frame/data";
import { call, changed } from "@/lib/api";
import { format, useFormat } from "@/lib/format";
import { useTool } from "@/lib/hooks";
import { Link, useNav } from "@/lib/router";
import { Problem } from "@/screen";
import { Block } from "./parts";

type Item = {
  name: string;
  description: string;
  files: string[];
  changedAt: string;
  from?: string;
};
type Source = {
  id: number;
  repo: string;
  folder: string;
  ref: string;
  account: string | null;
  syncedAt: string | null;
  problem: string | null;
  skills: string[];
};
const sourceName = (s: { repo: string; folder: string }) =>
  s.folder ? `${s.repo}/${s.folder}` : s.repo;
type Whole = Item & { body: string };

const BACK = {
  to: "/settings/skills",
  get label() {
    return format().t("section.skills");
  },
};
const mayEdit = (role: string) => role === "Owner" || role === "Admin";

export function Skills() {
  const f = useFormat();
  const { frame } = useFrame();
  const list = useTool<Item[]>("skills.list");
  const sources = useTool<Source[]>("skills.sources");
  const edit = mayEdit(frame.me.role);
  const [syncing, setSyncing] = React.useState(false);
  if (list.error) return <Problem title={list.error.message} />;
  if (!list.data) return null;
  return (
    <>
      <Block title={f.t("skills.title")} hint={f.t("skills.hint")}>
        {edit && (
          <div>
            <Button size="sm" render={<Link to="/settings/skills/new" />}>
              {f.t("skills.add")}
            </Button>
          </div>
        )}
        {!list.data.length && (
          <p className="text-base text-muted-foreground sm:text-sm">
            {f.t("skills.none")}
          </p>
        )}
        <ul className="grid gap-2">
          {list.data.map((s) => (
            <li
              key={s.name}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3"
            >
              <div className="grid min-w-0 flex-1 gap-0.5">
                <code className="font-mono text-sm font-medium">{s.name}</code>
                <span className="text-sm text-pretty text-muted-foreground">
                  {s.description}
                </span>
                {s.files.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {f.t("skills.files", { count: s.files.length })}
                  </span>
                )}
                {s.from && (
                  <span className="text-xs text-muted-foreground">
                    {f.t("skills.from", { from: s.from })}
                  </span>
                )}
              </div>
              {edit && !s.from && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <Link
                        to={`/settings/skills/edit/${encodeURIComponent(s.name)}`}
                      />
                    }
                  >
                    {f.t("skills.edit")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <Link
                        to={`/settings/skills/remove/${encodeURIComponent(s.name)}`}
                      />
                    }
                  >
                    {f.t("skills.remove")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Block>
      <Block title={f.t("skills.sources")} hint={f.t("skills.sourcesHint")}>
        {edit && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" render={<Link to="/settings/skills/source" />}>
              {f.t("skills.addSource")}
            </Button>
            {!!sources.data?.length && (
              <Button
                size="sm"
                variant="outline"
                disabled={syncing}
                onClick={async () => {
                  setSyncing(true);
                  try {
                    await call("skills.sync", {});
                    changed();
                    toast.success(f.t("skills.syncedNow"));
                  } catch (e: any) {
                    toast.error(e.message);
                  } finally {
                    setSyncing(false);
                  }
                }}
              >
                {f.t("skills.syncNow")}
              </Button>
            )}
          </div>
        )}
        {!sources.data?.length && (
          <p className="text-base text-muted-foreground sm:text-sm">
            {f.t("skills.noSources")}
          </p>
        )}
        <ul className="grid gap-2">
          {(sources.data ?? []).map((o) => (
            <li
              key={o.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3"
            >
              <div className="grid min-w-0 flex-1 gap-0.5">
                <code className="font-mono text-sm font-medium break-all">
                  {sourceName(o)}
                  {o.ref ? `@${o.ref}` : ""}
                </code>
                <span className="text-sm text-muted-foreground">
                  {f.t("skills.sourceLine", {
                    count: o.skills.length,
                    when: o.syncedAt
                      ? new Date(o.syncedAt).toLocaleString()
                      : f.t("skills.never"),
                  })}
                </span>
                {o.problem && (
                  <span className="text-sm text-destructive">{o.problem}</span>
                )}
              </div>
              {edit && (
                <Button
                  size="sm"
                  variant="outline"
                  render={<Link to={`/settings/skills/unsource/${o.id}`} />}
                >
                  {f.t("skills.stop")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Block>
    </>
  );
}

/** A page of its own under Skills: add, change or remove one. */
export function SkillsPage({ page, id }: { page: string; id?: string }) {
  const f = useFormat();
  const { frame } = useFrame();
  if (
    !mayEdit(frame.me.role) ||
    !["new", "edit", "remove", "source", "unsource"].includes(page) ||
    (page !== "new" && page !== "source" && !id)
  )
    return <Problem title={f.t("settings.noSuchPage")} />;
  if (page === "new") return <SkillForm />;
  if (page === "source") return <SourceForm />;
  if (page === "unsource") return <StopSource id={Number(id)} />;
  return <Existing page={page} name={id!} />;
}

function Existing({ page, name }: { page: string; name: string }) {
  const f = useFormat();
  const got = useTool<Whole>("skills.get", { name });
  const title = f.t(
    page === "edit" ? "page.skills.edit" : "page.skills.remove",
  );
  if (got.error)
    return (
      <SubPage back={BACK} title={title} className="mx-0">
        <Problem title={got.error.message} />
      </SubPage>
    );
  if (!got.data) return null;
  return page === "edit" ? (
    <SkillForm was={got.data} />
  ) : (
    <RemoveSkill name={got.data.name} />
  );
}

function SkillForm({ was }: { was?: Whole }) {
  const f = useFormat();
  const { go } = useNav();
  const [name, setName] = React.useState(was?.name ?? "");
  const [description, setDescription] = React.useState(was?.description ?? "");
  const [body, setBody] = React.useState(was?.body ?? "");
  const [busy, setBusy] = React.useState(false);
  return (
    <SubPage
      back={BACK}
      title={f.t(was ? "page.skills.edit" : "page.skills.new")}
      description={f.t("skills.formHint")}
      className="mx-0"
    >
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await call("skills.save", {
              name: name.trim(),
              description,
              body,
              ...(was ? { was: was.name } : {}),
            });
            changed();
            toast.success(
              f.t(was ? "skills.saved" : "skills.added", { name: name.trim() }),
            );
            go(BACK.to);
          } catch (err: any) {
            toast.error(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="skill-name">{f.t("skills.name")}</FieldLabel>
          <Input
            id="skill-name"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            pattern="[a-z0-9][a-z0-9\-]{0,63}"
            autoComplete="off"
            spellCheck={false}
            autoFocus={!was}
            className="font-mono max-sm:text-base"
          />
          <FieldDescription>{f.t("skills.nameHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="skill-description">
            {f.t("skills.description")}
          </FieldLabel>
          <Textarea
            id="skill-description"
            name="description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
            maxLength={1024}
            rows={2}
          />
          <FieldDescription>{f.t("skills.descriptionHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="skill-body">{f.t("skills.body")}</FieldLabel>
          <Textarea
            id="skill-body"
            name="body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={14}
            spellCheck={false}
            className="min-h-64 font-mono"
          />
          <FieldDescription>{f.t("skills.bodyHint")}</FieldDescription>
        </Field>
        {was && was.files.length > 0 && (
          <div className="grid gap-1">
            <span className="text-sm font-medium">
              {f.t("skills.otherFiles")}
            </span>
            <ul className="grid gap-0.5">
              {was.files.map((p) => (
                <li key={p}>
                  <code className="font-mono text-sm">{p}</code>
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">
              {f.t("skills.otherFilesHint")}
            </p>
          </div>
        )}
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button
            type="submit"
            disabled={busy || !name.trim() || !description.trim()}
          >
            {f.t("common.save")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  );
}

function RemoveSkill({ name }: { name: string }) {
  const f = useFormat();
  const { go } = useNav();
  const [busy, setBusy] = React.useState(false);
  return (
    <SubPage back={BACK} title={f.t("page.skills.remove")} className="mx-0">
      <ConfirmCard
        title={f.t("skills.removeTitle", { name })}
        description={f.t("skills.removeHint")}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await call("skills.remove", { name });
                  changed();
                  toast.success(f.t("skills.removed", { name }));
                  go(BACK.to);
                } catch (e: any) {
                  toast.error(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {f.t("skills.remove")}
            </Button>
          </>
        }
      />
    </SubPage>
  );
}

function SourceForm() {
  const f = useFormat();
  const { go } = useNav();
  const [repo, setRepo] = React.useState("");
  const [folder, setFolder] = React.useState("");
  const [ref, setRef] = React.useState("");
  const [account, setAccount] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  return (
    <SubPage
      back={BACK}
      title={f.t("page.skills.source")}
      description={f.t("skills.sourceHint")}
      className="mx-0"
    >
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const r = await call<{ skills?: string[]; problem?: string }>(
              "skills.add_source",
              {
                repo: repo.trim(),
                folder: folder.trim(),
                ref: ref.trim(),
                ...(account.trim() ? { account: account.trim() } : {}),
              },
            );
            changed();
            if (r?.problem) toast.error(r.problem);
            else
              toast.success(
                f.t("skills.sourceAdded", { count: r?.skills?.length ?? 0 }),
              );
            go(BACK.to);
          } catch (err: any) {
            toast.error(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="source-repo">{f.t("skills.repo")}</FieldLabel>
          <Input
            id="source-repo"
            name="repo"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            required
            autoComplete="off"
            spellCheck={false}
            autoFocus
            className="font-mono max-sm:text-base"
          />
          <FieldDescription>{f.t("skills.repoHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="source-folder">
            {f.t("skills.folder")}
          </FieldLabel>
          <Input
            id="source-folder"
            name="folder"
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="font-mono max-sm:text-base"
          />
          <FieldDescription>{f.t("skills.folderHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="source-ref">{f.t("skills.ref")}</FieldLabel>
          <Input
            id="source-ref"
            name="ref"
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="font-mono max-sm:text-base"
          />
          <FieldDescription>{f.t("skills.refHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="source-account">
            {f.t("skills.account")}
          </FieldLabel>
          <Input
            id="source-account"
            name="account"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="font-mono max-sm:text-base"
          />
          <FieldDescription>{f.t("skills.accountHint")}</FieldDescription>
        </Field>
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy || !repo.trim()}>
            {f.t("skills.addSource")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  );
}

function StopSource({ id }: { id: number }) {
  const f = useFormat();
  const { go } = useNav();
  const sources = useTool<Source[]>("skills.sources");
  const [busy, setBusy] = React.useState(false);
  if (sources.error) return <Problem title={sources.error.message} />;
  if (!sources.data) return null;
  const o = sources.data.find((x) => x.id === id);
  if (!o)
    return (
      <SubPage back={BACK} title={f.t("page.skills.unsource")} className="mx-0">
        <Problem title={f.t("skills.sourceGone")} />
      </SubPage>
    );
  return (
    <SubPage back={BACK} title={f.t("page.skills.unsource")} className="mx-0">
      <ConfirmCard
        title={f.t("skills.stopTitle", { name: sourceName(o) })}
        description={f.t("skills.stopHint", { count: o.skills.length })}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await call("skills.remove_source", { source: o.id });
                  changed();
                  toast.success(f.t("skills.stopped", { name: sourceName(o) }));
                  go(BACK.to);
                } catch (e: any) {
                  toast.error(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {f.t("skills.stop")}
            </Button>
          </>
        }
      />
    </SubPage>
  );
}
