"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import styles from "./meeting.module.css";

// The room's progress through a step, live: how many areas have a
// headline this week, how many people are marked here (Jason,
// 2026-12-10, option B of https://claude.ai/artifact/XLzEEK4KVEXmYZhc7WuAqK).
// The step's fields report to it as they save, and the meter in the
// step's navy header and each card's check read from it, so the count
// moves the moment a box is filled, without a reload.

type Tally = { done: ReadonlySet<string>; total: number; mark: (key: string, on: boolean) => void };

const TallyContext = createContext<Tally | null>(null);

export function TallyProvider({ initial, total, children }: { initial: string[]; total: number; children: ReactNode }) {
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set(initial));
  const mark = useCallback((key: string, on: boolean) => {
    setDone((s) => {
      if (s.has(key) === on) return s;
      const next = new Set(s);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const value = useMemo(() => ({ done, total, mark }), [done, total, mark]);
  return <TallyContext.Provider value={value}>{children}</TallyContext.Provider>;
}

// Outside a provider it is null, and whoever reports to it does nothing.
export function useTally(): Tally | null {
  return useContext(TallyContext);
}

// "2 of 4" (Jason, 2026-12-10: just the numbers on Headlines), or with
// a noun after it, "6 of 8 here", over a bar of one segment per thing
// counted (a plain bar past 16, where segments would be slivers).
// srNoun says what is counted to a screen reader when nothing visible does.
export function TallyMeter({ noun, srNoun }: { noun?: string; srNoun?: string }) {
  const tally = useTally();
  if (!tally || tally.total === 0) return null;
  const n = Math.min(tally.done.size, tally.total);
  const segmented = tally.total <= 16;
  return (
    <div className={styles.tally}>
      <p className={styles.tallyCount} aria-live="polite">
        <b>{n}</b> of {tally.total}
        {noun ? ` ${noun}` : null}
        {srNoun ? <span className={styles.srOnly}> {srNoun}</span> : null}
      </p>
      <div className={styles.tallyBar} aria-hidden>
        {segmented ? (
          Array.from({ length: tally.total }, (_, i) => (
            <span key={i} className={styles.tallySeg} data-on={i < n ? "true" : undefined} />
          ))
        ) : (
          <span className={styles.tallyFill} style={{ width: `${Math.round((n / tally.total) * 100)}%` }} />
        )}
      </div>
    </div>
  );
}

// A card's own mark: a filled chartreuse check once it counts.
export function TallyCheck({ k, doneLabel, openLabel }: { k: string; doneLabel: string; openLabel: string }) {
  const tally = useTally();
  const on = tally?.done.has(k) ?? false;
  return (
    <span className={styles.check} data-on={on ? "true" : undefined} role="img" aria-label={on ? doneLabel : openLabel}>
      {on ? (
        <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden>
          <path d="M3 7.5l2.5 2.5L11 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
    </span>
  );
}
