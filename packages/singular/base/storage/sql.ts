// Plugin SQL is read with Postgres's own parser (libpg-query: the real Postgres grammar, compiled to WebAssembly),
// split into statements and each checked before it runs. The database's own rights do the walling; this closes the
// ways a statement could switch back to the database's own login, so the laptop's small database holds the same wall
// as a live one. Refusals go by statement kind and by function name after parsing, so quoting or a schema prefix
// cannot hide a name. The same rules apply live, so laptop and live never differ.
import { loadModule, parseSync } from "libpg-query"

await loadModule()

type Node = Record<string, any>

/** Read SQL into its statements, or a plain line when it does not read as Postgres SQL. */
function parse(sql: string): { stmts: { stmt: Node; text: string }[] } | { error: string } {
  let r: { stmts?: { stmt: Node; stmt_location?: number; stmt_len?: number }[] }
  try {
    r = parseSync(sql)
  } catch (e: any) {
    return { error: `This SQL does not read: ${String(e?.message ?? e).replace(/^syntax error/, "a mistake")}.` }
  }
  // The parser's positions count bytes, not letters.
  const bytes = Buffer.from(sql, "utf8")
  const stmts = (r.stmts ?? []).map((s) => {
    const from = s.stmt_location ?? 0
    const text = bytes.subarray(from, s.stmt_len ? from + s.stmt_len : bytes.length).toString("utf8").trim()
    return { stmt: s.stmt, text }
  })
  return { stmts }
}

export class SqlError extends Error {}

/** Split SQL into statements, as Postgres reads it. Throws a SqlError with a plain line when it does not read. */
export function split(sql: string): string[] {
  const r = parse(sql)
  if ("error" in r) throw new SqlError(r.error)
  return r.stmts.map((s) => s.text).filter(Boolean)
}

export type Use = "migration" | "query"

/** Statements a plugin never runs, by the parser's own name for them. */
const NEVER: Record<string, string> = {
  TransactionStmt: "BEGIN, COMMIT and the like",
  VariableSetStmt: "SET",
  DoStmt: "DO",
  CopyStmt: "COPY",
  LoadStmt: "LOAD",
  ListenStmt: "LISTEN",
  UnlistenStmt: "UNLISTEN",
  NotifyStmt: "NOTIFY",
  LockStmt: "LOCK",
  DiscardStmt: "DISCARD",
  GrantStmt: "GRANT and REVOKE",
  GrantRoleStmt: "GRANT and REVOKE",
  AlterDefaultPrivilegesStmt: "ALTER DEFAULT PRIVILEGES",
  SecLabelStmt: "SECURITY LABEL",
  ReassignOwnedStmt: "REASSIGN",
  DropOwnedStmt: "DROP OWNED",
  CallStmt: "CALL",
  VacuumStmt: "VACUUM",
  ClusterStmt: "CLUSTER",
  CheckPointStmt: "CHECKPOINT",
  ImportForeignSchemaStmt: "IMPORT",
  PrepareStmt: "PREPARE",
  ExecuteStmt: "EXECUTE",
  DeallocateStmt: "DEALLOCATE",
  AlterSystemStmt: "ALTER SYSTEM",
  ConstraintsSetStmt: "SET CONSTRAINTS",
  ReindexStmt: "REINDEX",
}

/** Statements that reach beyond the plugin's own corner of the database. */
const BEYOND: Record<string, string> = {
  CreateRoleStmt: "create role",
  AlterRoleStmt: "alter role",
  AlterRoleSetStmt: "alter role",
  DropRoleStmt: "drop role",
  CreatedbStmt: "create database",
  AlterDatabaseStmt: "alter database",
  AlterDatabaseSetStmt: "alter database",
  AlterDatabaseRefreshCollStmt: "alter database",
  DropdbStmt: "drop database",
  CreateSchemaStmt: "create schema",
  CreateExtensionStmt: "create extension",
  AlterExtensionStmt: "alter extension",
  AlterExtensionContentsStmt: "alter extension",
  CreateEventTrigStmt: "create event trigger",
  AlterEventTrigStmt: "alter event trigger",
  CreatePLangStmt: "create language",
  CreateForeignServerStmt: "create server",
  AlterForeignServerStmt: "alter server",
  CreateFdwStmt: "create foreign data wrapper",
  AlterFdwStmt: "alter foreign data wrapper",
  CreateForeignTableStmt: "create foreign table",
  CreateUserMappingStmt: "create user mapping",
  AlterUserMappingStmt: "alter user mapping",
  DropUserMappingStmt: "drop user mapping",
  CreatePublicationStmt: "create publication",
  AlterPublicationStmt: "alter publication",
  CreateSubscriptionStmt: "create subscription",
  AlterSubscriptionStmt: "alter subscription",
  DropSubscriptionStmt: "drop subscription",
  CreateTableSpaceStmt: "create tablespace",
  AlterTableSpaceOptionsStmt: "alter tablespace",
  AlterTableMoveAllStmt: "alter tablespace",
  DropTableSpaceStmt: "drop tablespace",
  CreateCastStmt: "create cast",
  CreateConversionStmt: "create conversion",
  CreateAmStmt: "create access method",
  CreateOpClassStmt: "create operator class",
  CreateOpFamilyStmt: "create operator family",
  AlterOpFamilyStmt: "alter operator family",
  CreateTransformStmt: "create transform",
  AlterOwnerStmt: "change an owner",
  AlterObjectSchemaStmt: "move something to another schema",
}

/** Objects a DROP, DEFINE or ALTER may not touch: they belong to the database, not to one plugin. */
const OUTSIDE_OBJECTS = new Set(["OBJECT_SCHEMA", "OBJECT_ROLE", "OBJECT_DATABASE", "OBJECT_EXTENSION", "OBJECT_EVENT_TRIGGER", "OBJECT_LANGUAGE", "OBJECT_FOREIGN_SERVER", "OBJECT_FDW", "OBJECT_FOREIGN_TABLE", "OBJECT_PUBLICATION", "OBJECT_SUBSCRIPTION", "OBJECT_TABLESPACE", "OBJECT_OPERATOR", "OBJECT_CAST", "OBJECT_CONVERSION", "OBJECT_COLLATION", "OBJECT_ACCESS_METHOD", "OBJECT_OPCLASS", "OBJECT_OPFAMILY", "OBJECT_TRANSFORM"])

/** Functions that switch who a statement runs as, or reach outside the plugin's corner. */
const ROLE_FUNCTIONS = new Set(["set_config"])
/**
 * Functions that run SQL handed to them as text (out of sight of this check), wait, signal other connections, or hold
 * locks across the database. The database's own rights hold the wall (each plugin signs in as itself on a server); this
 * is the second layer.
 */
const HIDDEN_SQL = new Set(["query_to_xml", "query_to_xmlschema", "query_to_xml_and_xmlschema", "table_to_xml", "table_to_xmlschema", "table_to_xml_and_xmlschema", "cursor_to_xml", "cursor_to_xmlschema", "schema_to_xml", "schema_to_xmlschema", "schema_to_xml_and_xmlschema", "database_to_xml", "database_to_xmlschema", "database_to_xml_and_xmlschema", "ts_rewrite", "ts_stat", "pg_sleep", "pg_sleep_for", "pg_sleep_until", "pg_notify", "pg_advisory_lock", "pg_advisory_lock_shared", "pg_advisory_xact_lock", "pg_advisory_xact_lock_shared", "pg_try_advisory_lock", "pg_try_advisory_lock_shared", "pg_try_advisory_xact_lock", "pg_try_advisory_xact_lock_shared", "pg_advisory_unlock", "pg_advisory_unlock_shared", "pg_advisory_unlock_all", "pg_logical_emit_message", "pg_switch_wal", "pg_create_restore_point", "pg_export_snapshot", "pg_import_system_collations", "pg_stat_reset", "pg_stat_reset_shared"])
const OUTSIDE_FUNCTIONS = new Set(["pg_read_file", "pg_read_binary_file", "pg_ls_dir", "pg_stat_file", "lo_import", "lo_export", "lo_from_bytea", "lo_get", "lo_put", "dblink", "dblink_exec", "dblink_connect", "dblink_open", "pg_terminate_backend", "pg_cancel_backend", "pg_reload_conf", "pg_rotate_logfile", "pg_file_write", "pg_logdir_ls"])

const ROW_SECURITY = new Set(["AT_EnableRowSecurity", "AT_DisableRowSecurity", "AT_ForceRowSecurity", "AT_NoForceRowSecurity"])
/** Statements that can safely run while the old version is still using the database. */
const ADDITIVE = new Set(["CreateStmt", "CreateSeqStmt", "IndexStmt", "AlterTableStmt", "CommentStmt"])
const WRITES = new Set(["InsertStmt", "UpdateStmt", "DeleteStmt", "MergeStmt", "CreateTableAsStmt", "RefreshMatViewStmt"])
const SIDE_EFFECTS = new Set(["nextval", "setval"])

const tableKey = (relation: Node = {}) => JSON.stringify([relation.catalogname, relation.schemaname, relation.relname])

function changesExistingData(stmt: Node, created: Set<string>): boolean {
  const kind = kindOf(stmt)
  const body = stmt[kind] as Node
  if (kind === "InsertStmt") {
    const values = body.selectStmt?.SelectStmt?.valuesLists
    return !created.has(tableKey(body.relation)) || !!(body.withClause || body.onConflictClause || body.returningList) || !Array.isArray(values) ||
      !values.every((row: Node) => row.List?.items?.every((value: Node) => !!value.A_Const))
  }
  if (!ADDITIVE.has(kind) || (kind === "IndexStmt" && body.unique)) return true
  if (kind === "AlterTableStmt" && (body.cmds ?? []).some((c: Node) => {
    const cmd = c.AlterTableCmd
    return cmd?.subtype !== "AT_AddColumn" || (cmd.def?.ColumnDef?.constraints ?? []).some((entry: Node) => {
      const c = entry.Constraint
      return c?.contype !== "CONSTR_NULL" && (c?.contype !== "CONSTR_DEFAULT" || !c.raw_expr?.A_Const)
    })
  })) return true
  for (const n of walk(body)) {
    if (n.FuncCall && SIDE_EFFECTS.has(lastName(n.FuncCall.funcname))) return true
    if (Object.keys(n).some((k) => WRITES.has(k))) return true
  }
  // Only an ordinary table created earlier in this same file can be seeded before the update is accepted.
  if (kind === "CreateStmt" && !body.if_not_exists && !body.inhRelations && !body.partbound && !body.partspec &&
    !body.tableElts?.some((element: Node) => element.TableLikeClause) && ![...walk(body)].some((node) => node.FuncCall)) created.add(tableKey(body.relation))
  return false
}

/** Whether a candidate must leave each statement for the second step, in file order. */
export function migrationChanges(statements: string[]): boolean[] {
  const created = new Set<string>()
  return statements.map((statement) => {
    const r = parse(statement)
    return "error" in r || r.stmts.some(({ stmt }) => changesExistingData(stmt, created))
  })
}

const kindOf = (stmt: Node) => Object.keys(stmt)[0]!
const lastName = (names: Node[] | undefined) => String(names?.at(-1)?.String?.sval ?? "").toLowerCase()

/** Every node in a parsed tree, depth first. */
function* walk(n: unknown): Generator<Node> {
  if (Array.isArray(n)) for (const x of n) yield* walk(x)
  else if (n && typeof n === "object") {
    yield n as Node
    for (const v of Object.values(n)) yield* walk(v)
  }
}

/** Why one parsed statement may not run as plugin code, or undefined when it may. */
function refuseNode(stmt: Node, use: Use, changesData: boolean, depth = 0): string | undefined {
  const kind = kindOf(stmt)
  const body = stmt[kind] as Node
  if (NEVER[kind]) return `"${NEVER[kind]}" is not allowed in a plugin's SQL. A plugin reads and writes only its own tables.`
  if (BEYOND[kind]) return `A plugin may not ${BEYOND[kind]}: it has one corner of the database, already made for it.`
  if ((kind === "DropStmt" || kind === "DefineStmt" || kind === "RenameStmt" || kind === "CommentStmt") && OUTSIDE_OBJECTS.has(body.removeType ?? body.kind ?? body.renameType ?? body.objtype))
    return `A plugin may not change a ${String(body.removeType ?? body.kind ?? body.renameType ?? body.objtype).slice(7).toLowerCase().replace(/_/g, " ")}: it has one corner of the database, already made for it.`
  if (kind === "RuleStmt") return `Rules are not allowed; use a trigger or plain code.`
  if (kind === "CreatePolicyStmt" || kind === "AlterPolicyStmt" || (kind === "DropStmt" && body.removeType === "OBJECT_POLICY"))
    return `Row rules are written by the base from "tables" in plugin.json: a plugin's SQL does not change them.`
  if (kind === "AlterTableStmt" && (body.cmds ?? []).some((c: Node) => ROW_SECURITY.has(c.AlterTableCmd?.subtype)))
    return `Row rules are written by the base from "tables" in plugin.json: a plugin's SQL does not change them.`
  // No functions, procedures or triggers at all: a body is SQL the database runs later, out of sight of this check, and
  // the third check showed a function inside a function inside a function getting past a reader. Tables and queries are
  // all a plugin needs; work that runs on a change goes in a trigger file of the plugin (triggers/), in its own code.
  if (kind === "CreateFunctionStmt") return `A plugin's SQL may not make functions or procedures. Put the work in a tool or a trigger file (triggers/) instead.`
  if (kind === "AlterFunctionStmt") return `A plugin's SQL may not change functions.`
  if (kind === "CreateTrigStmt") return `A plugin's SQL may not make database triggers. Put work that runs on a change in a trigger file (triggers/) instead.`
  if (kind === "DropStmt" && ["OBJECT_FUNCTION", "OBJECT_PROCEDURE", "OBJECT_ROUTINE", "OBJECT_TRIGGER", "OBJECT_AGGREGATE"].includes(body.removeType)) return `A plugin's SQL has no functions or database triggers to remove.`
  if (kind === "DefineStmt" && body.kind === "OBJECT_AGGREGATE") return `A plugin's SQL may not make aggregates.`
  for (const n of walk(body)) {
    if (n.FuncCall) {
      const name = lastName(n.FuncCall.funcname)
      if (ROLE_FUNCTIONS.has(name)) return `Switching roles or session settings is not allowed in a plugin's SQL.`
      if (OUTSIDE_FUNCTIONS.has(name)) return `That function (${name}) reaches outside the plugin's corner.`
      if (HIDDEN_SQL.has(name)) return `That function (${name}) is not allowed in a plugin's SQL: it runs SQL given as text, waits, or reaches other connections.`
    }
    // A statement inside another (a WITH, a function body in BEGIN ATOMIC): the same rules.
    for (const k of Object.keys(n)) if ((NEVER[k] || BEYOND[k]) && n[k] && typeof n[k] === "object" && n !== body) return refuseNode({ [k]: n[k] }, use, changesData, depth + 1)
  }
  if (use === "migration") {
    if (kind === "DropStmt" || kind === "TruncateStmt") {
      const word = kind === "DropStmt" ? "DROP" : "TRUNCATE"
      return `Table changes only ever add. "${word}" would break the version before; add a new table or column instead.`
    }
    if (changesData) return `Table changes only ever add before a new version is checked. Put changes to existing rows or constraints in a second step.`
  }
  return undefined
}

/** Why a statement may not run as plugin code, or undefined when it may. */
export function refuse(stmt: string, use: Use, changesData?: boolean): string | undefined {
  const r = parse(stmt)
  if ("error" in r) return r.error
  if (r.stmts.length !== 1) return `Send one SQL statement at a time (this had ${r.stmts.length}).`
  return refuseNode(r.stmts[0]!.stmt, use, changesData ?? (use === "migration" && changesExistingData(r.stmts[0]!.stmt, new Set())))
}
