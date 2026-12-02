"use client";

import { useEffect, useState, useTransition } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Drawer } from "@/components/ui/Drawer";
import { deleteClientTaskAction, reorderClientTasksAction, saveClientTaskAction, type ClientTaskInput } from "@/lib/diagnostics/actions";
import type { BotView, ClientTask } from "@/lib/diagnostics/service";
import { useDxAction } from "../../useDxAction";
import { shortDate } from "../../format";
import { BotDot } from "./ClientBots";
import admin from "../../../admin/companies/admin.module.css";
import styles from "../../diagnostics.module.css";
import a from "./automation.module.css";

// A client's automation tasks (0334; Jason, 2026-11-30): the work that
// could be automated, the hours a week each would save, its status and
// the bots doing it. One list in place of the diagnostic steps and the
// automations card. Drag the ⠿ handle to reorder; add a task in one
// line at the foot; select a task to edit it and choose its bots.

export const TASK_STATUS: Record<ClientTask["status"], { label: string; tone: string }> = {
  requirements: { label: "Requirements", tone: styles.chipInfo },
  building: { label: "Building", tone: styles.chipWarn },
  deployed: { label: "Deployed", tone: "" },
};
const ORDER: ClientTask["status"][] = ["requirements", "building", "deployed"];

export function TaskStatusChip({ status }: { status: ClientTask["status"] }) {
  return <span className={`${styles.chip} ${TASK_STATUS[status].tone}`}>{TASK_STATUS[status].label}</span>;
}

const hrs = (h: number) => (Math.round(h * 10) / 10).toLocaleString("en-CA");

export function AutomationTasks({ clientId, tasks, bots, archived }: { clientId: string; tasks: ClientTask[]; bots: BotView[]; archived: boolean }) {
  const [order, setOrder] = useState(tasks);
  const [filter, setFilter] = useState<ClientTask["status"] | "all">("all");
  const [editing, setEditing] = useState<ClientTask | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const add = useDxAction();
  const [draft, setDraft] = useState({ name: "", hours: "", status: "requirements" as ClientTask["status"] });
  const botById = new Map(bots.map((b) => [b.bot.id, b]));

  useEffect(() => {
    if (!pending) setOrder(tasks);
  }, [tasks, pending]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = order.findIndex((t) => t.id === active.id);
    const to = order.findIndex((t) => t.id === over.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(order, from, to);
    setOrder(next);
    setError(null);
    startTransition(async () => {
      const r = await reorderClientTasksAction(clientId, next.map((t) => t.id));
      if (!r.ok) {
        setError(r.message);
        setOrder(tasks);
      }
    });
  }

  const sum = (s: ClientTask["status"]) => order.filter((t) => t.status === s).reduce((n, t) => n + t.hours_saved, 0);
  const count = (s: ClientTask["status"]) => order.filter((t) => t.status === s).length;
  const shown = filter === "all" ? order : order.filter((t) => t.status === filter);
  const canDrag = !archived && filter === "all" && order.length > 1;

  return (
    <section className={styles.card} aria-labelledby="client-tasks">
      <div className={styles.cardHeader}>
        <h2 id="client-tasks" className={styles.cardTitle}>
          What we&rsquo;re automating
        </h2>
        <span className={styles.cardMeta}>{order.length}</span>
      </div>
      <div className={a.body}>
        <div className={a.strip} aria-label="Hours a week">
          <div className={a.tile}>
            <b>{hrs(sum("deployed"))}</b>
            <span>Hours a week saved now</span>
          </div>
          <div className={a.tile}>
            <b>{hrs(sum("building"))}</b>
            <span>Hours a week being built</span>
          </div>
          <div className={a.tile}>
            <b>{hrs(sum("requirements"))}</b>
            <span>Hours a week in requirements</span>
          </div>
        </div>

        {order.length ? (
          <div className={a.filters} role="group" aria-label="Show">
            {(["all", ...ORDER] as const).map((f) => (
              <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {f === "all" ? "All" : TASK_STATUS[f].label} {f === "all" ? order.length : count(f)}
              </button>
            ))}
          </div>
        ) : null}

        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}

        {order.length === 0 ? (
          <p className={styles.muted}>No tasks yet. Add the first one below: what the work is and how many hours a week automating it would save.</p>
        ) : (
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
            <SortableContext items={shown.map((t) => t.id)} strategy={verticalListSortingStrategy}>
              <ul className={a.tasks}>
                {shown.map((t) => (
                  <TaskRow key={t.id} task={t} canDrag={canDrag} botById={botById} onOpen={() => setEditing(t)} />
                ))}
              </ul>
            </SortableContext>
          </DndContext>
        )}

        {archived ? null : (
          <form
            className={a.add}
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.name.trim()) return;
              add.run(
                () => saveClientTaskAction(clientId, null, { name: draft.name, hours_saved: draft.hours, status: draft.status }),
                () => setDraft({ name: "", hours: "", status: draft.status })
              );
            }}
          >
            <input
              id="task-add-name"
              className={admin.input}
              placeholder="Add a task that could be automated"
              aria-label="Task"
              maxLength={300}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            <input
              id="task-add-hours"
              className={admin.input}
              placeholder="Hours saved a week"
              aria-label="Hours saved a week"
              inputMode="decimal"
              value={draft.hours}
              onChange={(e) => setDraft({ ...draft, hours: e.target.value })}
            />
            <select id="task-add-status" className={admin.select} aria-label="Status" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as ClientTask["status"] })}>
              {ORDER.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS[s].label}
                </option>
              ))}
            </select>
            <button type="submit" className={styles.secondary} disabled={add.pending || !draft.name.trim()}>
              Add
            </button>
            {add.error ? (
              <span className={styles.error} role="alert">
                {add.error}
              </span>
            ) : null}
          </form>
        )}
      </div>
      {editing ? <TaskDrawer clientId={clientId} task={editing} bots={bots} archived={archived} onClose={() => setEditing(null)} /> : null}
    </section>
  );
}

function TaskRow({ task: t, canDrag, botById, onOpen }: { task: ClientTask; canDrag: boolean; botById: Map<string, BotView>; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: t.id, disabled: !canDrag });
  return (
    <li ref={setNodeRef} className={a.task} data-dragging={isDragging || undefined} style={{ transform: CSS.Transform.toString(transform), transition }}>
      {canDrag ? (
        <button type="button" ref={setActivatorNodeRef} className={a.handle} aria-label={`Move ${t.name}`} {...attributes} {...listeners}>
          ⠿
        </button>
      ) : null}
      <button type="button" className={a.taskMain} onClick={onOpen}>
        <span className={a.taskName}>{t.name}</span>
        <span className={a.taskWho}>{[t.who, t.category].filter(Boolean).join(" · ")}</span>
      </button>
      <span className={a.save}>
        {hrs(t.hours_saved)} h<small>saved a week</small>
      </span>
      <span className={a.statusCell}>
        <TaskStatusChip status={t.status} />
        {t.status === "deployed" && t.deployed_on ? <small className={styles.muted}>Since {shortDate(t.deployed_on)}</small> : null}
      </span>
      <span className={a.bots}>
        {t.bot_ids.length ? (
          t.bot_ids.map((id) => {
            const b = botById.get(id);
            return b ? (
              <span key={id} className={a.bot}>
                <BotDot status={b.health.status} />
                <span>{b.bot.name}</span>
              </span>
            ) : null;
          })
        ) : (
          <span className={styles.muted}>No bot yet</span>
        )}
      </span>
    </li>
  );
}

function TaskDrawer({ clientId, task, bots, archived, onClose }: { clientId: string; task: ClientTask; bots: BotView[]; archived: boolean; onClose: () => void }) {
  const [form, setForm] = useState<ClientTaskInput>({
    name: task.name,
    who: task.who ?? "",
    category: task.category ?? "",
    hours_saved: String(task.hours_saved),
    status: task.status,
    deployed_on: task.deployed_on ?? "",
    bot_ids: task.bot_ids,
  });
  const [removing, setRemoving] = useState(false);
  const { pending, error, run } = useDxAction();
  const set = (k: keyof ClientTaskInput) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const field = (k: "name" | "who" | "category" | "hours_saved", label: string, props: Record<string, unknown> = {}) => (
    <div className={admin.field}>
      <label className={admin.label} htmlFor={`task-${k}`}>
        {label}
      </label>
      <input id={`task-${k}`} className={admin.input} value={String(form[k] ?? "")} onChange={set(k)} disabled={archived} {...props} />
    </div>
  );
  const deployed = form.status === "deployed";

  return (
    <Drawer
      open
      onClose={onClose}
      name="client-task"
      eyebrow="Task"
      title={task.name}
      footer={
        archived ? null : (
          <>
            <button type="button" className={styles.primary} disabled={pending} onClick={() => run(() => saveClientTaskAction(clientId, task.id, form), onClose)}>
              Save
            </button>
            <button type="button" className={styles.secondary} onClick={onClose} disabled={pending}>
              Cancel
            </button>
            {removing ? (
              <button type="button" className={styles.danger} disabled={pending} onClick={() => run(() => deleteClientTaskAction(clientId, task.id), onClose)}>
                Remove the task
              </button>
            ) : (
              <button type="button" className={styles.danger} onClick={() => setRemoving(true)} disabled={pending}>
                Remove
              </button>
            )}
            {error ? (
              <span className={styles.error} role="alert">
                {error}
              </span>
            ) : null}
          </>
        )
      }
    >
      <div className={styles.body}>
        {field("name", "Task", { maxLength: 300 })}
        <div className={styles.grid2}>
          {field("who", "Who does it now", { maxLength: 200 })}
          {field("category", "Category", { maxLength: 120 })}
        </div>
        <div className={styles.grid2}>
          {field("hours_saved", "Hours saved a week", { inputMode: "decimal" })}
          <div className={admin.field}>
            <label className={admin.label} htmlFor="task-status">
              Status
            </label>
            <select id="task-status" className={admin.select} value={form.status} onChange={set("status")} disabled={archived}>
              {ORDER.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS[s].label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {deployed ? (
          <div className={admin.field}>
            <label className={admin.label} htmlFor="task-deployed_on">
              Saving time since
            </label>
            <input id="task-deployed_on" type="date" className={admin.input} value={form.deployed_on ?? ""} onChange={set("deployed_on")} disabled={archived} />
          </div>
        ) : null}
        <p className={a.note}>
          {deployed
            ? "The owner's dashboard counts these hours every week from this day, while one of the bots below is running. Leave the date empty for today."
            : "Starts counting on the owner's dashboard once it's Deployed."}
        </p>
        <fieldset className={a.pick}>
          <legend className={admin.label}>Bots doing this task</legend>
          {bots.length === 0 ? <p className={styles.muted}>No bots yet. Add one under Bots, then tick it here.</p> : null}
          {bots.map((b) => (
            <label key={b.bot.id}>
              <input
                type="checkbox"
                checked={form.bot_ids?.includes(b.bot.id) ?? false}
                disabled={archived}
                onChange={(e) =>
                  setForm((f) => ({ ...f, bot_ids: e.target.checked ? [...(f.bot_ids ?? []), b.bot.id] : (f.bot_ids ?? []).filter((x) => x !== b.bot.id) }))
                }
              />
              <span>{b.bot.name}</span>
              <span className={a.pickStatus}>
                <BotDot status={b.health.status} />
              </span>
            </label>
          ))}
        </fieldset>
      </div>
    </Drawer>
  );
}
