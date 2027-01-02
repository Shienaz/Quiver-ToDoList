import { randomUUID } from "node:crypto";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sha256Hex, Store, type Task } from "@quiver/core";
import { NodeFsAdapter } from "@quiver/core/node";
import { readScope } from "@quiver/cli/snapshot";
import { CliError } from "@quiver/cli/args";
import { Access, AccessDenied, type Policy, type Event } from "./access";
import { result, reviewInput } from "./tools";

type Change =
  { action: "trash" } | { action: "set_priority"; priority: Task["priority"] };
type Preview = {
  id: string;
  expires: number;
  change: Change;
  taskIds: string[];
  fingerprint: string;
  message: string;
};
const invalid = (): never => {
  throw new CliError("USAGE", "无效的预览请求");
};
const conflict = (): never => {
  throw new CliError("CONFLICT", "请核实变更后重新预览");
};
// Keep untrusted titles on one line and visually separate from the action.
const label = (s: string) =>
  JSON.stringify(
    s.slice(0, 96).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ") +
      (s.length > 96 ? "…" : ""),
  );

async function resolveTargets(
  p: Policy,
  taskIds: string[],
  change: Change,
  signal: AbortSignal,
) {
  const adapter = new NodeFsAdapter(p.root, {
    beforePublish: () => signal.throwIfAborted(),
  });
  const store = new Store(adapter, "mcp");
  const { data, w, legacy } = await readScope(
    adapter,
    store,
    {
      command: "task list",
      arg: "",
      source: "mcp",
      flags: { project: p.projectId },
    },
    { projectId: p.projectId, signal },
  );
  if (!w || w.id !== p.projectId) throw new AccessDenied();
  if (store.conflicts.length) return conflict();
  const targets = taskIds.map((id) => {
    const t = data.items.find(
      (t) =>
        t.id === id &&
        t.workspaceId === w.id &&
        !t.deletedAt &&
        t.status !== "archived",
    );
    if (!t) throw new CliError("NOT_FOUND", "任务不可用");
    if (legacy.has(id) || t.recurrence || t.status === "done")
      return conflict();
    return t;
  });
  const fingerprint = sha256Hex(
    JSON.stringify([
      w.id,
      w.name,
      change,
      targets.map((t) => [t.id, store.baselineOf(t).hash]),
    ]),
  );
  const scope = { id: w.id, name: w.name.slice(0, 128) };
  const action =
    change.action === "trash"
      ? "移入回收站，可恢复"
      : "修改优先级为 " + change.priority;
  const message = [
    "Quiver 项目 " + label(w.name) + " (" + scope.id + ")",
    action + "，共 " + targets.length + " 条。下方引号内仅为任务标题。",
    ...targets.map((t) => t.id + " · " + t.priority + " · " + label(t.title)),
    "只确认以上变更。不确定时请选择取消。",
  ].join("\n");
  return { fingerprint, project: scope, targets, message, store };
}

// A preview exists only on this connection. The client cannot substitute a
// target at submit time, send an approval flag or resume after disconnection.
export class Review {
  private pending = new Map<string, Preview>();
  constructor(
    private readonly access: Access,
    private readonly server: Server,
  ) {}
  private locked<T>(event: Event, fn: (p: Policy) => Promise<T>) {
    return this.access.locked(async () => {
      const p = await this.access.current();
      try {
        return await fn(p);
      } catch (error) {
        const result =
          error instanceof CliError
            ? error.code
            : error instanceof AccessDenied
              ? "DENIED"
              : "ABORTED";
        await this.access.audit(p, { ...event, result });
        throw error;
      }
    });
  }
  async run(
    args: unknown,
    event: Event,
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    const access = this.access;
    const first = await this.locked(event, async (p) => {
      signal.throwIfAborted();
      await access.prune(p.days);
      if (!p.review) throw new AccessDenied();
      const request = reviewInput.safeParse(args);
      if (!request.success) return invalid();
      const { phase, requestId, action, taskIds, priority, previewId } =
        request.data;
      event.reviewHash = sha256Hex(requestId);
      await access.audit(p, { ...event, result: phase + "_requested" });
      for (const [key, v] of this.pending)
        if (v.expires <= Date.now()) this.pending.delete(key);
      const previous = this.pending.get(requestId);
      if (phase === "preview") {
        if (
          previewId ||
          !taskIds ||
          !action ||
          new Set(taskIds).size !== taskIds.length
        )
          return invalid();
        if (
          action === "trash" &&
          (taskIds.length !== 1 || priority !== undefined)
        )
          return invalid();
        const change: Change =
          action === "trash"
            ? { action }
            : { action, priority: priority ?? invalid() };
        const { fingerprint, project, message } = await resolveTargets(
          p,
          taskIds,
          change,
          signal,
        );
        if (previous && previous.fingerprint !== fingerprint) return conflict();
        if (!previous && this.pending.size >= 32) return conflict();
        const plan = previous ?? {
          id: randomUUID(),
          expires: Date.now() + 300000,
          change,
          taskIds,
          fingerprint,
          message,
        };
        this.pending.set(requestId, plan);
        await access.audit(p, { ...event, result: "preview" });
        return {
          reply: result({
            project,
            previewId: plan.id,
            expiresAt: new Date(plan.expires).toISOString(),
            message,
            requiresConfirmation: true,
          }),
        };
      }
      if (action || taskIds || priority || !previewId) return invalid();
      if (!previous || previous.id !== previewId) return conflict();
      this.pending.delete(requestId);
      if (phase === "cancel") {
        await access.audit(p, { ...event, result: "cancelled" });
        return {
          reply: result({ project: { id: p.projectId }, cancelled: true }),
        };
      }
      if (!this.server.getClientCapabilities()?.elicitation?.form) {
        await access.audit(p, { ...event, result: "CONFIRMATION_REQUIRED" });
        return { reply: result({ error: "CONFIRMATION_REQUIRED" }, true) };
      }
      if (!(await access.claimReview(requestId))) return conflict();
      return { plan: previous };
    });
    if (first.reply) return first.reply;
    const plan = first.plan;
    signal.throwIfAborted();
    // Never hold the grant or a data lock while waiting for a human. A revoke
    // during a prompt must take effect even if the dialog is still open.
    const choice = await this.server
      .elicitInput(
        {
          mode: "form",
          message: plan.message,
          requestedSchema: {
            type: "object",
            properties: {
              confirm: {
                type: "boolean",
                title: "我已核对项目、任务和操作，确认执行",
                default: false,
              },
            },
            required: ["confirm"],
          },
        },
        { signal, timeout: 60000 },
      )
      .catch(() => null);
    return this.locked(event, async (p) => {
      if (!p.review) throw new AccessDenied();
      if (
        signal.aborted ||
        choice?.action !== "accept" ||
        choice.content?.confirm !== true ||
        Date.now() >= plan.expires
      ) {
        await access.audit(p, { ...event, result: "cancelled" });
        return result({ error: "CANCELLED" }, true);
      }
      const { fingerprint, project, targets, store } = await resolveTargets(
        p,
        plan.taskIds,
        plan.change,
        signal,
      );
      if (fingerprint !== plan.fingerprint) return conflict();
      const applied: string[] = [];
      await access.audit(p, { ...event, result: "confirmed" });
      for (const t of targets) {
        try {
          signal.throwIfAborted();
          const patch =
            plan.change.action === "trash"
              ? { deletedAt: new Date().toISOString() }
              : { priority: plan.change.priority };
          const saved = await store.update(
            store.baselineOf(t),
            { ...t, ...patch },
            { checkProject: true },
          );
          applied.push(t.id);
          await access.audit(p, {
            ...event,
            action: plan.change.action,
            result: "ok",
            taskId: t.id,
            before: t.revision,
            after: saved.record.revision,
          });
        } catch {
          const error = applied.length
            ? "PARTIAL"
            : signal.aborted
              ? "CANCELLED"
              : "CONFLICT";
          await access
            .audit(p, { ...event, taskId: t.id, result: error })
            .catch(() => {});
          return result({ error, applied, project }, true);
        }
      }
      return result({ project, applied });
    });
  }
}
