import type { MetricValueType, TargetDirection } from "@/lib/types";
import { parseTypedNumber } from "@/lib/measures/value-format";
import { targetInForce, type TargetHistoryRow } from "@/lib/measures/target-history";

// WHETHER A VALUE MET ITS TARGET: the one answer (2026-12-06).
//
// The grid's cell colour, the board, the Saturday cron's off-target
// issue, Aimee's measures tool, the AI-apps read and the meeting
// rubric all ask this. They used to answer it in three functions
// (cellStatus, computeStatus, isOffTarget) with five copies of the
// target parser between them, and two of the callers judged by a
// direction stored per week instead of the measure's. That is how
// Meridian's TRIR, 1.28 against a lower-is-better 1.5, read "off" on
// every page and in every Aimee answer (docs/aimee-accuracy-plan.md,
// P0-3). Everything now comes through here.
//
// ---- DIRECTION BELONGS TO THE MEASURE --------------------------
//
// The target NUMBER is judged as it stood that week (target-history.ts):
// lowering a target in September must not turn August's misses into
// hits. The DIRECTION is not. Nobody decides mid-year that safety
// incidents are now good; a change of direction is a correction of a
// setup mistake, and every week judged the wrong way round was wrong.
// So a week always reads with the measure's current direction.

export type ValueStatus = "good" | "off" | "unlogged" | "no_target";

export type MeasureValue = { number: number | null; text: string | null };

export type JudgeRule = {
  target: string | null;
  valueType: MetricValueType;
  direction: TargetDirection;
};

// One value against one rule. Nothing logged reads as unlogged before
// anything else: a week nobody filled in is missing, whatever its
// target.
export function judgeValue(rule: JudgeRule, value: MeasureValue | null): ValueStatus {
  const hasValue =
    value !== null &&
    (rule.valueType === "text"
      ? (value.text ?? "").trim() !== ""
      : value.number != null && Number.isFinite(value.number));
  if (!hasValue) return "unlogged";
  if (!rule.target || rule.target.trim() === "") return "no_target";
  if (rule.valueType === "text") {
    return value.text!.trim().toLowerCase() === rule.target.trim().toLowerCase() ? "good" : "off";
  }
  const target = parseTypedNumber(rule.target);
  if (target === null) return "no_target";
  const actual = value.number as number;
  const hit = rule.direction === "lower_is_better" ? actual <= target : actual >= target;
  return hit ? "good" : "off";
}

// One week of one measure: the target and value type in force that
// week (its history), the direction the measure has now. A measure
// with no history yet is judged by its current target.
export function judgeWeek(
  measure: { target: string | null; value_type: MetricValueType; target_direction: TargetDirection },
  history: readonly TargetHistoryRow[],
  weekEnding: string,
  value: MeasureValue | null
): { status: ValueStatus; target: string | null } {
  const inForce =
    history.length > 0
      ? targetInForce(history, weekEnding)
      : measure.target && measure.target.trim() !== ""
        ? { target: measure.target, valueType: measure.value_type }
        : null;
  if (!inForce) return { status: value && hasAny(value) ? "no_target" : "unlogged", target: null };
  return {
    status: judgeValue({ target: inForce.target, valueType: inForce.valueType, direction: measure.target_direction }, value),
    target: inForce.target,
  };
}

function hasAny(v: MeasureValue): boolean {
  return (v.text ?? "").trim() !== "" || (v.number != null && Number.isFinite(v.number));
}
