// Settings, Saved programs: small programs that run by themselves, on a schedule or when their webhook address is
// called, as the person who saved them, under the pass they saved them through. Each member sees their own (the owner
// and admins: everyone's): pause, resume, run now, a webhook's secret (the vault's own page, in a new tab), its runs
// (/settings/programs/runs/<id>), a new one (/settings/programs/new), a change (/settings/programs/edit/<id>) and a
// delete (/settings/programs/delete/<id>, a ConfirmCard): pages of their own, no pop-ups.
import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { call, changed, inChat } from "@/lib/api";
import { format, useFormat } from "@/lib/format";
import { useTool } from "@/lib/hooks";
import { Link, useNav } from "@/lib/router";
import { Problem } from "@/screen";
import { Block } from "./parts";

type Program = {
  id: string;
  title: string;
  kind: "schedule" | "webhook";
  when: string;
  schedule?: string;
  timeZone?: string;
  address?: string;
  state: "On" | "Paused" | "Stopped";
  why?: string;
  by: string;
  pass: string;
  last?: { at: string; ok: boolean; note?: string };
  code?: string;
};
type Run = {
  job: string;
  state: string;
  at: string;
  endedAt?: string;
  tries: number;
  startedBy?: string;
  result?: unknown;
  error?: string;
  logs?: string[];
  toolCalls?: number;
};

const BACK = {
  to: "/settings/programs",
  get label() {
    return format().t("section.programs");
  },
};
const RUN_STATES = ["done", "failed", "running", "ready", "waiting", "retrying"];
const STATE: Record<Program["state"], string> = { On: "programs.on", Paused: "programs.paused", Stopped: "programs.stopped" };

export function Programs() {
  const f = useFormat();
  const list = useTool<Program[]>("triggers.programs");
  const [busy, setBusy] = React.useState("");
  if (list.error) return <Problem title={list.error.message} />;
  if (!list.data) return null;
  const act = async (id: string, tool: string, done: string) => {
    setBusy(id);
    try {
      await call(tool, { id });
      changed();
      toast.success(done);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  const secret = async (p: Program) => {
    setBusy(p.id);
    // Opened at once, so the browser lets the page open it; the vault's link goes in when it comes back.
    const tab = window.open("", "_blank");
    try {
      const r: any = await call("triggers.secret_page", { plugin: "triggers", trigger: p.id });
      if (tab) tab.location.href = r.link;
      else window.location.href = r.link;
    } catch (e: any) {
      tab?.close();
      toast.error(e.message);
    } finally {
      setBusy("");
    }
  };
  return (
    <Block title={f.t("programs.title")} hint={f.t("programs.hint")}>
      <div>
        <Button size="sm" render={<Link to="/settings/programs/new" />}>
          {f.t("programs.add")}
        </Button>
      </div>
      {!list.data.length && <p className="text-base text-muted-foreground sm:text-sm">{f.t("programs.none")}</p>}
      <ul className="grid gap-2">
        {list.data.map((p) => (
          <li key={p.id} className="flex flex-col gap-3 rounded-lg border px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="text-base font-medium sm:text-sm">{p.title}</span>
                <span className="text-sm text-pretty text-muted-foreground">{p.kind === "webhook" ? f.t("programs.onWebhook") : p.when}</span>
                {p.address && <code className="font-mono text-xs break-all text-muted-foreground">{p.address}</code>}
                <span className="text-xs text-muted-foreground">{f.t("programs.byLine", { by: p.by, pass: p.pass })}</span>
                {p.last && (
                  <span className={p.last.ok ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
                    {f.t(p.last.ok ? "programs.lastOk" : "programs.lastFailed", { when: new Date(p.last.at).toLocaleString(), note: p.last.note ?? "" })}
                  </span>
                )}
                {p.why && p.state !== "On" && <span className="text-sm text-destructive">{p.why}</span>}
              </div>
              <Badge variant={p.state === "Stopped" ? "destructive" : "outline"}>{f.t(STATE[p.state])}</Badge>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => void act(p.id, "triggers.run_program", f.t("programs.runStarted", { title: p.title }))}>
                {f.t("programs.runNow")}
              </Button>
              {p.state === "On" ? (
                <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => void act(p.id, "triggers.pause_program", f.t("programs.pausedNow", { title: p.title }))}>
                  {f.t("programs.pause")}
                </Button>
              ) : (
                <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => void act(p.id, "triggers.resume_program", f.t("programs.resumedNow", { title: p.title }))}>
                  {f.t("programs.resume")}
                </Button>
              )}
              <Button size="sm" variant="outline" render={<Link to={`/settings/programs/runs/${p.id}`} />}>
                {f.t("programs.runs")}
              </Button>
              {p.kind === "webhook" && !inChat && (
                <Button size="sm" variant="outline" disabled={busy === p.id} onClick={() => void secret(p)}>
                  {f.t("programs.secret")}
                </Button>
              )}
              <Button size="sm" variant="outline" render={<Link to={`/settings/programs/edit/${p.id}`} />}>
                {f.t("programs.edit")}
              </Button>
              <Button size="sm" variant="outline" render={<Link to={`/settings/programs/delete/${p.id}`} />}>
                {f.t("programs.delete")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Block>
  );
}

/** A page of its own under Saved programs: a new one, a change, its runs, or a delete. */
export function ProgramsPage({ page, id }: { page: string; id?: string }) {
  const f = useFormat();
  if (!["new", "edit", "runs", "delete"].includes(page) || (page !== "new" && !id)) return <Problem title={f.t("settings.noSuchPage")} />;
  if (page === "new") return <ProgramForm />;
  return <Existing page={page} id={id!} />;
}

function Existing({ page, id }: { page: string; id: string }) {
  const f = useFormat();
  const got = useTool<Program>("triggers.program", { id });
  if (got.error)
    return (
      <SubPage back={BACK} title={f.t(`page.programs.${page}`)} className="mx-0">
        <Problem title={got.error.message} />
      </SubPage>
    );
  if (!got.data) return null;
  if (page === "edit") return <ProgramForm was={got.data} />;
  if (page === "runs") return <Runs program={got.data} />;
  return <DeleteProgram program={got.data} />;
}

function ProgramForm({ was }: { was?: Program }) {
  const f = useFormat();
  const { go } = useNav();
  const [title, setTitle] = React.useState(was?.title ?? "");
  const [kind, setKind] = React.useState<Program["kind"]>(was?.kind ?? "schedule");
  const [schedule, setSchedule] = React.useState(was?.schedule ?? "0 9 * * 1-5");
  const [zone, setZone] = React.useState(was?.timeZone ?? "");
  const [code, setCode] = React.useState(was?.code ?? "");
  const [busy, setBusy] = React.useState(false);
  const kinds = { schedule: f.t("programs.onSchedule"), webhook: f.t("programs.onWebhook") };
  return (
    <SubPage back={BACK} title={f.t(was ? "page.programs.edit" : "page.programs.new")} description={f.t("programs.formHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await call("triggers.save_program", {
              ...(was ? { id: was.id } : {}),
              title: title.trim(),
              ...(code !== was?.code ? { code } : {}),
              ...(kind === "schedule" ? { schedule, timeZone: zone.trim() } : was?.kind === "webhook" ? {} : { webhook: true }),
            });
            changed();
            toast.success(f.t(was ? "programs.saved" : "programs.added", { title: title.trim() }));
            go(BACK.to);
          } catch (err: any) {
            toast.error(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="program-title">{f.t("programs.name")}</FieldLabel>
          <Input id="program-title" name="title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} autoComplete="off" autoFocus={!was} className="max-sm:text-base" />
        </Field>
        <Field>
          <FieldLabel id="program-kind-label">{f.t("programs.runsWhen")}</FieldLabel>
          <Select items={Object.entries(kinds).map(([value, label]) => ({ value, label }))} value={kind} onValueChange={(v) => setKind(v as Program["kind"])}>
            <SelectTrigger aria-labelledby="program-kind-label">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(kinds).map(([v, label]) => (
                <SelectItem key={v} value={v}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {kind === "schedule" ? (
          <>
            <Field>
              <FieldLabel htmlFor="program-schedule">{f.t("programs.schedule")}</FieldLabel>
              <Input id="program-schedule" name="schedule" value={schedule} onChange={(e) => setSchedule(e.target.value)} required autoComplete="off" spellCheck={false} className="font-mono max-sm:text-base" />
              <FieldDescription>{f.t("programs.scheduleHint")}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="program-zone">{f.t("programs.timeZone")}</FieldLabel>
              <Input id="program-zone" name="timeZone" value={zone} onChange={(e) => setZone(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono max-sm:text-base" />
              <FieldDescription>{f.t("programs.timeZoneHint")}</FieldDescription>
            </Field>
          </>
        ) : (
          <p className="text-sm text-pretty text-muted-foreground">{f.t("programs.webhookHint")}</p>
        )}
        <Field>
          <FieldLabel htmlFor="program-code">{f.t("programs.code")}</FieldLabel>
          <Textarea id="program-code" name="code" value={code} onChange={(e) => setCode(e.target.value)} required rows={12} spellCheck={false} className="min-h-56 font-mono" />
          <FieldDescription>{f.t(kind === "webhook" ? "programs.codeHookHint" : "programs.codeHint")}</FieldDescription>
        </Field>
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy || !title.trim() || !code.trim()}>
            {f.t("common.save")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  );
}

function Runs({ program }: { program: Program }) {
  const f = useFormat();
  const runs = useTool<Run[]>("triggers.program_runs", { id: program.id });
  return (
    <SubPage back={BACK} title={f.t("page.programs.runs")} description={program.title} className="mx-0">
      {runs.error && <Problem title={runs.error.message} />}
      {runs.data && !runs.data.length && <p className="text-base text-muted-foreground sm:text-sm">{f.t("programs.noRuns")}</p>}
      <ul className="grid gap-2">
        {(runs.data ?? []).map((r) => (
          <li key={r.job} className="grid gap-1 rounded-lg border px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">{new Date(r.at).toLocaleString()}</span>
              <Badge variant={r.state === "failed" ? "destructive" : "outline"}>{f.t(`programs.run.${RUN_STATES.includes(r.state) ? r.state : "running"}`)}</Badge>
            </div>
            <span className="text-xs text-muted-foreground">
              {f.t("programs.runLine", { calls: r.toolCalls ?? 0, tries: r.tries, by: r.startedBy ?? "" })}
            </span>
            {r.error && <span className="text-sm text-pretty text-destructive">{r.error}</span>}
            {r.result !== undefined && <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all">{JSON.stringify(r.result, null, 2)}</pre>}
            {!!r.logs?.length && <pre className="max-h-32 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap break-all text-muted-foreground">{r.logs.join("\n")}</pre>}
          </li>
        ))}
      </ul>
    </SubPage>
  );
}

function DeleteProgram({ program }: { program: Program }) {
  const f = useFormat();
  const { go } = useNav();
  const [busy, setBusy] = React.useState(false);
  return (
    <SubPage back={BACK} title={f.t("page.programs.delete")} className="mx-0">
      <ConfirmCard
        title={f.t("programs.deleteTitle", { title: program.title })}
        description={f.t("programs.deleteHint")}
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
                  await call("triggers.delete_program", { id: program.id });
                  changed();
                  toast.success(f.t("programs.deleted", { title: program.title }));
                  go(BACK.to);
                } catch (e: any) {
                  toast.error(e.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {f.t("programs.delete")}
            </Button>
          </>
        }
      />
    </SubPage>
  );
}
