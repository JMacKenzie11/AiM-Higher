"use client";

import { useState } from "react";
import { Drawer } from "@/components/ui/Drawer";
import { deleteBotAction, saveBotAction, type BotInput } from "@/lib/diagnostics/actions";
import { RUN_EVERY, botStatusLabel, runEveryLabel, suggestBotCode, type BotStatus } from "@/lib/diagnostics/bots";
import type { BotView, ClientTask } from "@/lib/diagnostics/service";
import { useDxAction } from "../../useDxAction";
import { shortDate } from "../../format";
import admin from "../../../admin/companies/admin.module.css";
import styles from "../../diagnostics.module.css";
import a from "./automation.module.css";

// A client's bots (0308, simplified in 0334; Jason, 2026-11-30): each
// bot's name and code (0336), the tasks it does, how often it should run at least, and
// its dollar figure per hour. The bot reports each run through the MCP
// server's record_bot_run, signed in as the client's automation
// account; its health comes from those runs (lib/diagnostics/bots.ts).

const DOT: Record<BotStatus, string> = {
  running_well: a.dotGood,
  late: a.dotWarn,
  needs_attention: a.dotWarn,
  stopped: a.dotBad,
  not_live: a.dotOff,
};

// A coloured dot with its status as text for screen readers and on hover.
export function BotDot({ status, label = false }: { status: BotStatus; label?: boolean }) {
  return (
    <span className={a.dotWrap} title={botStatusLabel(status)}>
      <span className={`${a.dot} ${DOT[status]}`} aria-hidden="true" />
      {label ? <span>{botStatusLabel(status)}</span> : <span className={a.srOnly}>{botStatusLabel(status)}</span>}
    </span>
  );
}

const money = (n: number, cur: string) => `$${n.toLocaleString("en-CA", { maximumFractionDigits: 2 })} ${cur}`;
const when = (iso: string) => new Date(iso).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" });

export function ClientBots({
  clientId,
  clientName,
  country,
  bots,
  tasks,
  archived,
}: {
  clientId: string;
  clientName: string;
  country: string | null;
  bots: BotView[];
  tasks: ClientTask[];
  archived: boolean;
}) {
  const [editing, setEditing] = useState<BotView | "new" | null>(null);
  return (
    <section className={styles.card} aria-labelledby="client-bots">
      <div className={styles.cardHeader}>
        <h2 id="client-bots" className={styles.cardTitle}>
          Bots
        </h2>
        <span className={styles.cardMeta}>{bots.length}</span>
        {archived ? null : (
          <span className={styles.headerAction}>
            <button type="button" className={`${styles.secondary} ${styles.small}`} onClick={() => setEditing("new")}>
              Add a bot
            </button>
          </span>
        )}
      </div>
      {bots.length === 0 ? (
        <p className={styles.empty}>No bots yet. Add one, tick the tasks it does, and give its code to the Grok Bot so it can report each run.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Bot</th>
                <th>Works on</th>
                <th>Should run</th>
                <th>Rate</th>
                <th>Health</th>
                <th>Last run</th>
                <th>Runs this week</th>
              </tr>
            </thead>
            <tbody>
              {bots.map((b) => (
                <tr key={b.bot.id}>
                  <td>
                    <button type="button" className={`${styles.link} ${styles.linkButton}`} onClick={() => setEditing(b)}>
                      {b.bot.name}
                    </button>
                    <div className={styles.muted}>
                      <code>{b.bot.code}</code>
                    </div>
                  </td>
                  <td>{b.tasks.length ? <span className={a.links}>{b.tasks.map((t) => <span key={t.id} className={a.linkChip}>{t.name}</span>)}</span> : <span className={styles.muted}>No task</span>}</td>
                  <td>{runEveryLabel(b.bot.run_every)}</td>
                  <td>{b.bot.hourly_rate ? `${money(b.bot.hourly_rate, b.bot.currency)}/h` : <span className={styles.muted}>Not set</span>}</td>
                  <td>
                    <BotDot status={b.health.status} label />
                    {b.health.reason ? <div className={styles.muted}>{b.health.reason}</div> : null}
                  </td>
                  <td>{b.lastRunAt ? when(b.lastRunAt) : <span className={styles.muted}>Not yet</span>}</td>
                  <td>{b.runsThisWeek}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing ? (
        <BotDrawer
          clientId={clientId}
          clientName={clientName}
          country={country}
          bot={editing === "new" ? null : editing}
          tasks={tasks}
          archived={archived}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

function BotDrawer({
  clientId,
  clientName,
  country,
  bot,
  tasks,
  archived,
  onClose,
}: {
  clientId: string;
  clientName: string;
  country: string | null;
  bot: BotView | null;
  tasks: ClientTask[];
  archived: boolean;
  onClose: () => void;
}) {
  const [form, setForm] = useState<BotInput>({
    name: bot?.bot.name ?? "",
    code: bot?.bot.code ?? suggestBotCode(clientName, ""),
    run_every: bot?.bot.run_every ?? "week",
    hourly_rate: bot ? String(bot.bot.hourly_rate || "") : "",
    currency: bot?.bot.currency ?? (country === "US" ? "USD" : "CAD"),
    task_ids: bot?.tasks.map((t) => t.id) ?? [],
  });
  // A new bot's id once it has saved, so a second Save updates it.
  const [savedId, setSavedId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const { pending, error, run } = useDxAction();
  const set = (k: keyof BotInput) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const id = bot?.bot.id ?? savedId;

  return (
    <Drawer
      open
      onClose={onClose}
      name="client-bot"
      eyebrow={bot ? "Bot" : "Add a bot"}
      title={bot?.bot.name ?? "New bot"}
      footer={
        archived ? null : (
          <>
            <button
              type="button"
              className={styles.primary}
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const r = await saveBotAction(clientId, id, form);
                  if (r.ok && r.id && !id) setSavedId(r.id);
                  return r;
                }, onClose)
              }
            >
              Save
            </button>
            <button type="button" className={styles.secondary} onClick={onClose} disabled={pending}>
              Cancel
            </button>
            {bot ? (
              removing ? (
                <button type="button" className={styles.danger} disabled={pending} onClick={() => run(() => deleteBotAction(clientId, bot.bot.id), onClose)}>
                  Remove the bot and its runs
                </button>
              ) : (
                <button type="button" className={styles.danger} onClick={() => setRemoving(true)} disabled={pending}>
                  Remove
                </button>
              )
            ) : null}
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
        <div className={admin.field}>
          <label className={admin.label} htmlFor="bot-name">
            Bot name
          </label>
          <input id="bot-name" className={admin.input} value={form.name} onChange={set("name")} maxLength={100} placeholder="Invoice reminders" disabled={archived} />
          <p className={a.note}>What the bot is called in the lists.</p>
        </div>
        <div className={admin.field}>
          <label className={admin.label} htmlFor="bot-code">
            Bot code
          </label>
          <input id="bot-code" className={admin.input} value={form.code} onChange={set("code")} maxLength={60} spellCheck={false} autoCapitalize="off" disabled={archived} />
          <p className={a.note}>The name the bot reports under. Lower case words and digits joined by hyphens.</p>
        </div>
        <div className={admin.field}>
          <label className={admin.label} htmlFor="bot-run_every">
            Should run at least once every
          </label>
          <select id="bot-run_every" className={admin.select} value={form.run_every} onChange={set("run_every")} disabled={archived}>
            {RUN_EVERY.map((e) => (
              <option key={e.value} value={e.value}>
                {e.label}
              </option>
            ))}
          </select>
          <p className={a.note}>Late once it&rsquo;s half that again overdue, Stopped after two missed. A bot that runs whenever someone is at the office is a week; a quarterly pull is a quarter.</p>
        </div>
        <div className={styles.grid2}>
          <div className={admin.field}>
            <label className={admin.label} htmlFor="bot-hourly_rate">
              Dollars per hour saved
            </label>
            <input id="bot-hourly_rate" className={admin.input} inputMode="decimal" placeholder="50" value={String(form.hourly_rate ?? "")} onChange={set("hourly_rate")} disabled={archived} />
          </div>
          <div className={admin.field}>
            <label className={admin.label} htmlFor="bot-currency">
              Currency
            </label>
            <select id="bot-currency" className={admin.select} value={form.currency} onChange={set("currency")} disabled={archived}>
              <option value="CAD">CAD</option>
              <option value="USD">USD</option>
            </select>
          </div>
        </div>
        <fieldset className={a.pick}>
          <legend className={admin.label}>Tasks it does</legend>
          {tasks.length === 0 ? <p className={styles.muted}>No tasks yet. Add them under What we&rsquo;re automating.</p> : null}
          {tasks.map((t) => (
            <label key={t.id}>
              <input
                type="checkbox"
                checked={form.task_ids?.includes(t.id) ?? false}
                disabled={archived}
                onChange={(e) => setForm((f) => ({ ...f, task_ids: e.target.checked ? [...(f.task_ids ?? []), t.id] : (f.task_ids ?? []).filter((x) => x !== t.id) }))}
              />
              <span>{t.name}</span>
            </label>
          ))}
        </fieldset>
        {bot ? (
          <div>
            <p className={admin.label}>Recent runs</p>
            {bot.recent.length ? (
              <ul className={styles.plainList}>
                {bot.recent.slice(0, 5).map((r) => (
                  <li key={r.ran_at}>
                    <span className={styles.muted}>{when(r.ran_at)}</span>
                    <span>{r.result === "worked" ? "Worked" : `Failed${r.note ? `: ${r.note}` : ""}`}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.muted}>No runs reported since it was added on {shortDate(bot.bot.created_at.slice(0, 10))}.</p>
            )}
          </div>
        ) : null}
      </div>
    </Drawer>
  );
}
