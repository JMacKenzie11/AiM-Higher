import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Two numbers describing the same job must count the same things.
//
// The filter chips said "9 not yet logged" while the line beside them
// said "28 of 28 still to log". Both were arithmetically correct over
// different populations. The same shape produced B&B Electric showing
// 100%, 62% and "13 for 13" follow-through on three surfaces at once,
// which is why `summarizeFollowThrough` exists as one definition.
//
// The rule that keeps falling over: when a page shows two counts of
// one thing, they must be derived from one list.
//
// In the grid there are exactly two consumers of that list, and they
// are the two that would hurt most if they diverged: the line telling
// you how many you have left, and the button that saves them. A save
// covering rows the count ignored writes values nobody was told
// about; a count covering rows the save ignores never reaches zero.

const FILE = join(process.cwd(), "src/app/(app)/measures/MeasuresGrid.tsx");
const src = readFileSync(FILE, "utf8");
// Comments name the things they describe, so a raw search finds
// "writableRows" in a sentence about it. rhythm.test.ts and
// grid-alignment.test.ts have both been bitten by this.
const code = src
  .split("\n")
  .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
  .join("\n");

function block(name: string): string {
  const start = code.indexOf(`const ${name} =`);
  if (start === -1) throw new Error(`${name} not found`);
  const end = code.indexOf("\n  );", start);
  if (end === -1) throw new Error(`${name} has no end`);
  return code.slice(start, end);
}

const strip = readFileSync(
  join(process.cwd(), "src/lib/measures/grid-strip.ts"),
  "utf8"
);

// The strip above the grid (Option B, 2026-11-06) replaced the one
// line, and holds three counts and a filter. All of them are derived
// from ONE list, `loggableRows`, by ONE function, summarizeStrip, and
// the save writes the same list.
describe("the strip and the save count one population", () => {
  it("derives the caller's rows once", () => {
    expect(block("loggableRows")).toContain("g.canLog");
  });

  it("hands that list, and only that list, to the strip", () => {
    expect(block("strip")).toContain("summarizeStrip(loggableRows");
  });

  it("counts a row only in a week it is due", () => {
    // A fortnightly measure in an off week is not outstanding.
    expect(strip).toContain("rows.filter((r) => isDueIn(r, lastWeek))");
    expect(strip).toContain("rows.filter((r) => isDueIn(r, currentWeek))");
    expect(strip).toContain("isDueIn(r, w) && !hasValue(r, w)");
  });

  it("chases the week that just closed, which is the one with a deadline", () => {
    // The Saturday nudge asks about the closed week and makes it due
    // the coming Friday, so the strip's first chip is that week.
    expect(block("strip")).toContain("lastWeek: data.previousWeekEnding");
    expect(block("strip")).toContain("currentWeek: weekEnding");
  });

  it("reads the live boxes, so a typed number counts at once", () => {
    expect(block("strip")).toContain('(values[cellKey(r.id, w)] ?? "").trim() !== ""');
  });

  it("judges on target from the cell's own status, not a second rule", () => {
    expect(strip).toContain('status === "good"');
    expect(strip).not.toMatch(/>=\s*target|<=\s*target/);
  });

  it("is what My week counts too", () => {
    const toLog = readFileSync(
      join(process.cwd(), "src/lib/measures/to-log.ts"),
      "utf8"
    );
    expect(toLog).toContain("summarizeStrip(");
  });

  it("saves every editable cell it owns, across both open weeks", () => {
    // Wider than the chased set on purpose, and only in one
    // direction: a value typed into the current column has to save
    // too, or the box lies. Still filtered to canLog, so it never
    // reaches another function.
    const save = code.slice(code.indexOf("function save("));
    const upToTransition = save.slice(0, save.indexOf("startTransition"));
    expect(upToTransition).toContain("filter((g) => g.canLog)");
    expect(upToTransition).toContain("editableWeeks");
    expect(upToTransition).toContain("isDueInWeek");
  });

  it("says nothing at all to somebody with nothing to log", () => {
    // Silence rather than "0 of 0": the strip shows only when
    // something is due, and each chip only when its own week is.
    expect(code).toContain(
      "const showStrip = strip.current.due > 0 || (strip.last?.due ?? 0) > 0;"
    );
    expect(code).toContain("last && last.due > 0 ?");
    expect(code).toContain("current.due > 0 ?");
  });

  it("filters to a snapshot, so a row does not vanish while it is typed in", () => {
    expect(code).toContain("new Set(strip.needsNumber)");
    // A drag among a filtered handful would save the whole function's
    // order from part of it.
    expect(code).toContain("enabled={!needsOnly && group.canLog && rows.length > 1}");
  });
});

// ---- What a reader can type into -------------------------------
//
// A function's owner sees every function on this page, and must be
// able to type into exactly one of them.
//
// The worry worth guarding is not that the save would write somebody
// else's row: it would not, because `writableRows` is filtered above
// and RLS on success_measure_entries admits only the lead, an admin
// or a guide. It is that the page might INVITE the typing. An input
// you can fill in and then quietly lose on save is worse than no
// input, and it is the shape of bug that survives review because
// everything behind it is correct.
describe("only your own functions get an input", () => {
  it("renders an input only on an editable week AND with canLog", () => {
    expect(code).toContain("if (editable && canLog) {");
  });

  it("opens two weeks to everyone, and the whole page to an admin (or to everyone under past-numbers)", () => {
    // The window is what makes a closed week a record rather than a
    // running draft: a Lead quietly revising April is the thing it
    // prevents, and it still does.
    expect(block("openWeeks")).toContain("data.previousWeekEnding");
    // An admin is exempt, decided 2026-09-19. Correcting an old
    // number was "a conversation rather than a keystroke", which is
    // not a rule anybody chose — it is the absence of a control.
    // Under the "past-numbers" switch everyone who can log gets the
    // same window (Jeff and Jason, 2026-10-19), through one rule:
    // anyWeekOpen in entry-window.ts, which the server checks too.
    expect(code).toContain("const wideWindow = anyWeekOpen(isAdmin);");
    expect(block("editableWeeks")).toContain("wideWindow ? data.weeks : openWeeks");
  });

  it("tints and captions the OPEN weeks, not the editable ones", () => {
    // Otherwise an admin sees every column in a year tinted "still
    // open", which says something false about the deadline everyone
    // else is working to.
    expect(code).toContain("const open = openWeeks.includes(w);");
    expect(code).toContain("open && w !== weekEnding");
    expect(code).toContain("open={col.weeks.some((w) => openWeeks.includes(w))}");
    expect(code).not.toContain("editableWeeks.includes(w)");
  });

  it("saves only the cells that actually changed", () => {
    // Sending every editable cell was harmless while that meant two
    // columns. An admin can now edit a year of them.
    expect(code).toContain(
      '(values[cellKey(r.id, w)] ?? "") !== valueAt(r, cellOf(r, w))'
    );
  });

  it("passes canLog down per function, not per page", () => {
    // `group.canLog`, not the page-wide `authoring`. An admin gets
    // every function because their canLog is true everywhere, which
    // is the same rule reaching a different answer rather than a
    // second rule.
    expect(code).toContain("canLog={group.canLog}");
  });

  it("falls back to reading the value, not to a disabled box", () => {
    // A greyed-out input is a tease and leaves a dead column. The
    // cell shows the number instead, which is what a reader came for.
    const cellView = code.slice(code.indexOf("function GridCellView"));
    expect(cellView).toContain("cell.displayValue");
    expect(cellView).not.toContain("disabled={!canLog}");
  });
});

// ---- What a reader with no seat sees ---------------------------
//
// A team member who leads no function is a reader of this page:
// every value, no inputs, no pencil, no bin, and no way to add. That
// is three separate controls that each have to be gated, and the one
// most likely to be forgotten is the add button, because it lives in
// the toolbar rather than on a row.
describe("someone who owns no function gets no authoring controls", () => {
  it("derives authoring from the same canLog the rows use", () => {
    // Not a separate isAdmin check. An admin reaches it because their
    // canLog is true everywhere, which is one rule giving a different
    // answer rather than a second rule to keep in step.
    expect(code).toContain(
      "const authoring = isAdmin || data.groups.some((g) => g.canLog)"
    );
  });

  it("offers only the functions this caller may add to", () => {
    expect(code).toContain(
      "const addableGroups = data.groups.filter((g) => g.canLog)"
    );
  });

  it("hides the add control when there are none", () => {
    // One placement since the navy band (2026-11-29): the card's
    // header, whatever else shows, and it carries the gate.
    const gates = code.match(/addableGroups\.length > 0/g) ?? [];
    expect(gates.length).toBeGreaterThanOrEqual(1);
    expect(code).not.toMatch(/\{\s*authoring \?\s*\(\s*<button[^>]*Add a critical/);
  });

  it("gives the name button and the row menu only to a function's authors", () => {
    // The pencil and bin were a column; they are the clickable name
    // and the ⋯ menu now, and both are decided per function. A reader
    // gets the name as text.
    expect(code).toContain("{group.canLog ? (");
    expect(code).toContain("<MeasureRowMenu");
    expect(code).toContain("className={styles.nameText}");
  });

  it("offers Pull now in the menu only where the drawer would", () => {
    // A mapping, and a caller allowed to pull: the same two facts the
    // drawer's own Pull now checks, and the same default week.
    expect(code).toContain("if (mapping && canPull) {");
    expect(code).toContain("defaultPullWeek(mapping, weeks)");
  });
});

// ---- Connecting a measure to a spreadsheet ---------------------
//
// It lived in the row's settings strip, and deleting ManagedMeasureRow
// for the grid took it with it. The import survived in EditMeasureForm
// and nothing rendered it, so a company with external_measures on had
// no way to map a measure at all. The same shape as the add control
// disappearing, and just as invisible: nothing throws, the flag is
// still on, and the surface is simply not there.
describe("the external-source controls are reachable", () => {
  it("renders them in the drawer", () => {
    expect(code).toContain("<ExternalSourceControls");
    expect(code).toContain("measureId={editingRow.id}");
  });

  it("asks the owning function whether this caller may configure it", () => {
    // PER MEASURE, not per page. A company's admin and an assigned
    // guide may configure any of its measures; a function's Lead may
    // configure the ones they lead and no others. `canLog` already
    // carries exactly that answer, and it is the same one RLS gives.
    expect(code).toContain("canAdminister={");
    expect(code).toContain("g.rows.some((r) => r.id === editingRow.id)");
    expect(code).toContain("?.canLog ?? false");
  });

  it("stays open on a new measure so the fields go live", () => {
    // A mapping needs a measure to attach to and there is no id until
    // the create returns. Closing the drawer there would mean adding
    // the measure, finding it in the table and opening it again to do
    // the half of the job the panel was already showing.
    expect(code).toContain("onCreated={(id) =>");
    expect(code).toContain("setEditing(id)");
    // And it says so while adding, rather than leaving a gap where
    // the fields will be.
    expect(code).toContain("drawerHint");
  });

  it("is flat, not behind a disclosure", () => {
    const ext = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/external/ExternalSourceControls.tsx"),
      "utf8"
    );
    // The disclosure earned its place on a table row, under every
    // measure on the page. In a drawer holding one measure, a click
    // to reach half its settings is a click for nothing.
    expect(ext).not.toContain("<details");
    expect(ext).not.toContain("<summary");
  });

  it("is not imported anywhere that does not render it", () => {
    // The dead import is how this went unnoticed: the symbol was
    // still referenced, so nothing flagged it as unused.
    const form = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/EditMeasureForm.tsx"),
      "utf8"
    );
    expect(form).not.toContain("ExternalSourceControls");
  });
});

// ---- Show on company dashboard ---------------------------------
//
// Stored and set from the settings panel, and read by nothing yet.
// What the dashboard does with it is a decision that has not been
// made; landing the storage on its own means a later change reads
// data people have curated rather than a column full of defaults.
describe("show on company dashboard", () => {
  it("is on the settings panel, under the cadence", () => {
    // This used to assert it sat below the auto_track checkbox.
    // That checkbox went with migration 0232, and indexOf returned
    // -1 for it, so the case kept passing while asserting that
    // show_on_dashboard came after nothing — the same field twice.
    // Anchored to a control that still exists.
    const form = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/EditMeasureForm.tsx"),
      "utf8"
    );
    const frequency = form.indexOf('name="update_frequency"');
    const dash = form.indexOf('name="show_on_dashboard"');
    expect(frequency).toBeGreaterThan(-1);
    expect(dash).toBeGreaterThan(-1);
    expect(dash).toBeGreaterThan(frequency);
  });

  it("defaults to on, so nothing that reads it later blanks a card", () => {
    // Every live measure is on the dashboard's card today. An opt-in
    // default would empty it for every company the moment something
    // filters on this, and the card hides itself when there is
    // nothing to plot, so the failure is a screen going quietly
    // blank.
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/0218_show_on_dashboard.sql"),
      "utf8"
    );
    expect(migration).toContain("not null default true");
  });

  it("is written by both the create and the update path", () => {
    const actions = readFileSync(
      join(process.cwd(), "src/lib/chart/actions.ts"),
      "utf8"
    );
    expect(
      (actions.match(/show_on_dashboard: showOnDashboard/g) ?? []).length
    ).toBe(2);
  });
});

// ---- Success Tracking does not reach this page -----------------
//
// It used to. The flag decided whether the week columns existed at
// all, so a company without it got a table it could read and never
// type into — and the Target field was hidden on the form besides.
// That was the KPI-era gate outliving the KPIs.
//
// The flag now governs only what happens WITHOUT being asked: the
// Friday nudge, the Issue raised from a below-target entry, the
// commitment raised for an actual nobody entered. None of those is
// this page. So this page must not read it, and these pin that: a
// re-gate would be a one-word edit and would silently take the
// week columns away from every company again.
describe("Success Tracking does not gate the grid", () => {
  it("does not read the flag anywhere in the grid", () => {
    expect(code).not.toContain("trackingEnabled");
    expect(code).not.toContain("performance_tracking");
  });

  it("renders every month it was given", () => {
    expect(code).toContain("const visibleMonths = data.months;");
    expect(code).toContain("visibleMonths.flatMap((m): Column[] =>");
  });

  it("is not read by the page that renders the grid either", () => {
    const page = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/page.tsx"),
      "utf8"
    );
    expect(page).not.toContain("performance_tracking");
  });

  it("leaves the Target field on the form unconditionally", () => {
    // The field itself was inside `{trackingEnabled ? (`, so a
    // company without the flag could not type a target at all.
    const form = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/EditMeasureForm.tsx"),
      "utf8"
    );
    expect(form).not.toContain("trackingEnabled");
    expect(form).toContain('name="target"');
    expect(form).toContain('name="target_direction"');
  });

  it("keeps the add button in the toolbar, not in a second place", () => {
    // One toolbar, whichever half has anything in it.
    const toolbars = (code.match(/styles\.gridToolbar\}/g) ?? []).length;
    expect(toolbars).toBe(1);
  });

  it("holds the left half so the actions stay right", () => {
    // Without a placeholder the buttons slide across when there is no
    // count to show, which is the difference between the two
    // placements it used to have.
    const toolbar = code.slice(code.indexOf("styles.gridToolbar}"));
    expect(toolbar.slice(0, toolbar.indexOf("gridToolbarActions"))).toContain(
      "<span />"
    );
  });
});

// ---- A company with functions and no measures -------------------
//
// The page rendered a hero and then blank space. Reported on the
// PromiseOne instance, where ALL THIRTEEN companies are in exactly
// this state: two functions each, zero measures.
//
// The page's own branches look complete and are not. No functions
// gets an empty state; a non-admin with no measures gets a line
// explaining where measures live; everyone else falls through to the
// grid — which returned null the moment nothing had been logged. The
// person that caught was the ADMIN, the only one who could fix it,
// and it handed them a blank screen with no Add button on it.
describe("functions but no measures still renders a card", () => {
  it("only bails for someone who cannot author", () => {
    // `!data.hasRows` alone is what made it blank.
    expect(code).toContain("if (!data.hasRows && !authoring) return null;");
    expect(code).not.toContain("if (!data.hasRows) return null;");
  });

  it("keeps Add in the card's band, so it is reachable", () => {
    // The band is always there (2026-11-29) and holds Add whenever
    // there is anywhere to add to; addableGroups is every function the
    // caller can log against, which for an admin is all of them.
    expect(code).toContain("<header className={styles.gridHead}>");
    expect(code).toContain(
      "const addableGroups = data.groups.filter((g) => g.canLog);"
    );
  });

  it("shows a titled card saying so, not an empty table", () => {
    expect(code).toContain("No Critical Success Factors have been created yet.");
    expect(code).toContain("styles.gridEmptyTitle");
    // The table and its scrollbar are skipped: a year of week columns
    // with no rows under them is worse than a sentence.
    expect(code).toContain("{data.hasRows ? (");
  });

  it("still has something for a reader with no seat", () => {
    const page = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/MeasuresView.tsx"),
      "utf8"
    );
    expect(page).toContain("!grid.hasRows && !isAdmin");
    expect(page).toContain("Nobody has set critical success factors");
  });
});

// ---- A yes/no measure is a yes/no measure everywhere -------------
//
// Two reports, one root: the form was describing storage rather than
// the choice being made, and it was offering settings that do not
// apply to that choice.
describe("the yes/no value type", () => {
  const FORMS = [
    "src/app/(app)/measures/EditMeasureForm.tsx",
    "src/app/(app)/chart/InlineForms.tsx",
    "src/app/(app)/chart/function/[id]/AddMetricRow.tsx",
  ];

  it("is called Yes/No, not Text, in every dropdown that offers it", () => {
    // "Text (yes/no)" named the column it lands in. Nobody picking it
    // is choosing a storage format; they are saying the answer is yes
    // or no. All three forms now say the same thing, which they did
    // not before — one already said "Yes / No" with spaces.
    for (const rel of FORMS) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src, `${rel} still offers "Text"`).not.toMatch(
        /label:\s*"Text/
      );
      expect(src, `${rel} does not offer Yes\/No`).toContain(
        '{ value: "text", label: "Yes/No" }'
      );
    }
  });

  it("hides Direction and Units rather than disabling them", () => {
    // A greyed control still takes a row and still invites "why can't
    // I use this?". Hidden says the question does not apply. Both are
    // still SUBMITTED: target_direction is not null, and flipping the
    // type back to Number should find the direction where it was left.
    const form = readFileSync(
      join(process.cwd(), "src/app/(app)/measures/EditMeasureForm.tsx"),
      "utf8"
    );
    expect(form).toContain('{valueType === "text" ? (');
    expect(form).toContain(
      '<input type="hidden" name="target_direction" value={direction} />'
    );
    expect(form).toContain("{scaleApplies(valueType) ? (");
    expect(form).toContain('<input type="hidden" name="value_scale" value={scale} />');
  });

  it("drops the comparison operator from its target in the grid", () => {
    // "≥ Yes" is not a comparison anybody makes.
    expect(code).toMatch(/row\.valueType === "text"\s*\?\s*null/);
  });
});

// ---- A monthly measure is one box across its month ---------------
//
// Asked for so somebody can put the month's number in whenever they
// have it, rather than only in the month's last week.
//
// THE SPANNING CELL IS WHAT MAKES IT POSSIBLE, not just what makes it
// tidy. A monthly value lands on the last week BEGINNING in its
// month, and for most months that week ends in the next one:
// September's ends 2 October. The grid draws columns up to the
// current week, so that column does not exist yet.
//
// A box that IS a week therefore has nowhere to live. A cell
// addressed by MONTH does not care — it spans whatever columns of its
// month are on screen and writes to the month's own week either way,
// which is why no future column has to appear on the page.
describe("a monthly measure spans its month", () => {
  it("collapses a month's week columns into one cell", () => {
    expect(code).toContain("function cellUnits(");
    expect(code).toContain("{cellUnits(row, columns).map((col) =>");
    // Only monthly rows collapse; everything else draws the columns
    // as they are.
    expect(code).toContain('if (row.frequency !== "monthly") {');
  });

  it("gives that cell the colSpan, on every path it can return", () => {
    // Including the not-due path. A cell that spans 3 on one row and
    // 1 on another puts every cell after it in the wrong column, and
    // a table does not complain — it just draws it wrong.
    // Bounded to GridCellView itself. An unbounded slice runs on
    // into the next component, whose <td>s are pinned columns and
    // rightly have no span — which is a failure about the test, not
    // about the grid.
    const from = code.indexOf("function GridCellView(");
    const to = code.indexOf("\nfunction ", from + 1);
    const view = code.slice(from, to > 0 ? to : undefined);
    const tds = view.match(/<td\b[^>]*/g) ?? [];
    expect(tds.length).toBeGreaterThan(2);
    for (const td of tds) {
      expect(td, `a <td> in GridCellView has no colSpan: ${td}`).toContain(
        "colSpan={span}"
      );
    }
  });

  it("reads and writes the month's own week, not the column's", () => {
    expect(code).toContain("const own = storageWeekFor(row.frequency, col.key);");
    expect(code).toContain("const key = cellKey(row.id, own);");
    expect(code).toContain("cell={cellOf(row, own)}");
  });

  it("opens the whole month, or the feature does not exist", () => {
    // The ordinary window is this week and the one just closed. A
    // monthly value lives on the month's LAST week, so on the 3rd
    // that week is three weeks away and unwritable — which is exactly
    // what somebody asked to be able to do.
    // The rule itself is shared with the server and proved, month and
    // all, in lib/measures/entry-window.test.ts. What this pins is that
    // the grid asks it, by the row's own frequency, rather than keeping
    // a copy of its own that could drift.
    expect(code).toContain("isEntryWeekOpen({ frequency: row.frequency, week, currentWeek: weekEnding, isAdmin })");
  });

  it("names the month, not a week, for a screen reader", () => {
    // Four weeks announced for one number is worse than none.
    expect(code).toContain("const month = monthKeyOf(storageWeek);");
    expect(code).toContain("`${row.description}, ${monthLabel(month)}`");
  });
});
