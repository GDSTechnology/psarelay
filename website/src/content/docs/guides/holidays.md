---
title: Holidays
description: Set up a new year of Autotask holidays from the last one, get reminded, and schedule projects around them.
---

Autotask keeps holidays as single days in a **holiday set**, and each internal location uses one set. Nothing carries
over: every year needs its own entries, and every holiday name must be unique across all years and sets. PSArelay sets
up a year from the last one you entered.

## Set up a year

Ask your AI client: *"Set up the 2027 holidays in Autotask."* It calls `autotask_setup_holiday_year`:

1. **Preview** (the default; nothing is written). The list follows the latest earlier year in the set:
   - each entry is recognised by its **date**, whatever it is called, also when it was entered on its observed day;
   - **new dates** come from the holiday's rule (last Monday of May, fourth Thursday of November…). A fixed date on a
     Saturday is taken on Friday, on a Sunday on Monday;
   - **names** keep your own form with the new year: `Mem-Day-2026` → `Mem-Day-2027`. `naming: "standard"` gives
     `Memorial-Day-2027` instead. A name already used in another set gets `-2`;
   - next year's **New Year's Day** is included, as it is usually entered with the year before it;
   - what is already in Autotask is skipped.
2. **Decide** what it can't work out (`needsDecision`): company days, a date no rule explains, or two holidays that
   land on the same day (Christmas Eve when Christmas is taken on Friday the 24th). They are never guessed. Give a date
   or leave them out with `changes`, and add days with `add`.
3. **Write**: the same call with `dryRun: false` and the preview's `planHash`. A different list, or holidays that
   changed in the meantime, answer `plan_changed` and write nothing. Each holiday is read back. If Autotask refuses
   one, it stops there; preview again to add only what is missing.

Known holidays: New Year's Day, Martin Luther King Jr. Day, Presidents' Day, Good Friday, Memorial Day, Juneteenth,
Independence Day, Labor Day, Columbus / Indigenous Peoples' Day, Veterans Day, Thanksgiving and the day after, Christmas
Eve, Christmas Day, New Year's Eve. Only the ones in your earlier list are proposed. Other countries' holidays come back
in `needsDecision`.

## The tools

| Tool | |
| --- | --- |
| `autotask_list_holidays` | Holidays per set for a `year`, or `from` / `to`; which locations use each set; what this year and next still miss. Read-only |
| `autotask_setup_holiday_year` | Preview, then write, a year |
| `autotask_create_holiday` / `autotask_update_holiday` | One holiday. A used name or a day the set already has is refused before anything is written |
| `autotask_delete_holiday` | Deletes one; needs `confirm: true` |

The API user needs permission to add and change holidays (Admin → Your Organization). Which set a location uses is
changed in Autotask itself.

### For other systems

A system that needs to know the days off reads `autotask_list_holidays` with `from` and `to`, about once a day. Take the
set with `isDefault: true` (or `inUse: true` for all locations). Dates are plain local days, with no time zone:

```json
{ "status": "ok", "from": "2026-01-01", "to": "2027-12-31", "defaultHolidaySetID": 1,
  "sets": [{ "holidaySetID": 1, "name": "Main holidays", "inUse": true, "isDefault": true, "usedBy": ["Head office"],
    "holidays": [{ "id": 101, "name": "Mem-Day-2026", "date": "2026-05-25", "weekday": "Monday" }],
    "holidaysPerYear": { "2026": 7 } }],
  "locationsWithoutSet": [],
  "missing": [{ "year": 2027, "holidaySetID": 1, "set": "Main holidays", "holidays": ["Memorial Day (2027-05-31)"] }] }
```

## Reminder

When a set in use lacks next year's holidays, PSArelay posts **Next year's holidays are not all in Autotask** to the
notification channels that have it ticked (console → Notifications): once a month from October, weekly in December and
January. It needs the Postgres layer. It checks once a day, only in those months (three small reads).

## Project scheduling

`autotask_calculate_project_schedule` skips the default location's holidays (`holidaySetID` for another set) and lists
them in `holidaysSkipped`. Give your own `holidays` to use those instead; `[]` skips weekends only. A schedule that runs
into a year without holidays carries a warning.
