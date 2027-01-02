# Projects from blocks

Low voltage projects (cabling, network, door access, cameras, speakers, TVs) are planned from **blocks**. A task exists only
if someone logs time on it, it holds up other work, or it releases billing. Everything smaller is a checklist line in the
task, so most jobs come to about 15 tasks.

## Plan a project

Ask your AI client: *"Plan this project from the signed quote."* It calls `autotask_plan_project` with the hours per block and
the payment draws. Nothing is written: the answer is the task list, or the questions to answer first. Hours and draws come from
the quote and are never guessed. The plan then goes to `autotask_build_project_from_plan` (new project) or
`autotask_extend_project` (existing one), each a dry run first.

- **Deposit first.** Every task waits for it, directly or through another.
- **One Admin phase** over the whole job: deposit, site ready, a "was it done?" review per draw, payments, close out.
- **Items** come from the equipment ticket (`ticketID`): in stock and free, or to order. Stock held for another job never counts
  as available. Items to set up at the office and items the customer sends become lines on "Receive and stage equipment".
- **A block that isn't in the job** is skipped, and what followed it waits for what it waited for.
- **No numbers in titles.** Autotask numbers tasks itself, so a typed "1.1" is dropped.
- **Statement of work.** `autotask_extract_project_scope` sorts a scope into included, excluded, by others and so on. It reads pasted text,
  a PDF or Word document on an opportunity, an Autotask quote (quantities and quoted hours, no prices), or a contract (description,
  estimated hours, charges, services and milestones, no amounts). With a quote and a contract, hours and items come from the quote. It
  never guesses.
- **Weekend dates.** Autotask moves a task date on a weekend to Monday. A task without dates takes the project's, ending on the Friday
  before if the project ends on a weekend.
- **Prices are refused** in task text, because technicians read it.

## Plan before the deal is won

Build the project from the quote while the deal is open, as a **Proposal**: `autotask_build_project_from_plan` with
`projectDefaults.projectType: 2`, then link it with `autotask_link_to_opportunity`. When the deal is won, `autotask_close_opportunity`
with `createProject: true` takes that project live: its type becomes Client, and its phases, tasks and dates stay as planned. It is a
dry run first, and never makes a second project.

- **Won on Autotask's website, or by your quoting tool?** Run the same call. The deal isn't changed, only the project.
- **The deal moves to your closing stage** when it is closed this way ("Closed Won", "Won" or "Closed", also as "Stage 5 Closed"). With no
  such stage, the stage stays as it is.
- **Dates are not moved.** If the planned start is before the close date, the answer says so.
- **An inactive proposal** becomes New. A completed one is left alone, unless you name it with `projectID`.
- `autotask_report_sales_cycle` lists won deals whose project is still a proposal.

## Where it stands

`autotask_get_project_progress` answers what can start now, what is blocked and by what, which reviews can release billing, days
on site without photos, and every draw: waiting for work, ready to bill, invoiced, overdue or paid. Amounts are before tax. An
invoice counts as paid once its paid date has arrived.

## Finishing the work releases the billing

A review task carries its contract milestone as `[MILESTONE-ID:123]` in the description (the plan adds it). When the review is
completed, the milestone can move to **Ready to Bill**, if:

- every task before the review is complete, and the review is linked to that work;
- the milestone is In Progress and belongs to the project's contract;
- each day with time on an on-site task (`[ON-SITE]`) has a photo, on the task or on that day's time entry.

Accounting still approves and posts in Autotask. There are two ways to release:

- **By hand:** `autotask_release_project_billing`, a dry run first. A person can waive missing photos, but not unfinished work.
- **By itself:** switch on *Release project billing when a review is completed* in the console (Settings → Defaults). It is
  **off** by default and needs Postgres. PSArelay checks every 10 minutes, also for reviews completed on Autotask's website.
  Switching it on includes reviews completed in the last 30 days. It releases a milestone once: if accounting puts it back, it
  stays back. A notification says when billing was released or held back, and when a review was reopened afterwards.

| Mark in a task's description | Meaning |
|---|---|
| `[MILESTONE-ID:123]` | Completing this task releases that milestone |
| `[WAITS-FOR-PAYMENT:123]` | This task is done when that milestone's invoice is paid. A person completes it |
| `[ON-SITE]` | Photos are expected for every day time is logged |

The blocks, their order and two worked examples: [templates/low-voltage-project.md](templates/low-voltage-project.md).

## Linking a milestone to a task

`autotask_link_milestone_to_task` links contract milestones to the task that releases them, moves them to another task, or removes
the link (`unlink`). It works through the API, by keeping `[MILESTONE-ID:123]` in the task's description, and takes the milestone off
every other task. A dry run comes first. It refuses a completed task, a milestone of another contract, and one that is no longer In
Progress.

## Milestones linked in Autotask

On the website, a contract milestone can be linked to a phase or task. Completing that task moves the milestone to Ready to Bill,
with no help from PSArelay. The API doesn't show the link. Before you complete, merge or reuse tasks on a project that has a
contract, open the contract's milestone list and check the **Phase or Task** column. Link each milestone to its review task (or to
close out), so both ways of releasing it agree.

When a task is completed through PSArelay, the contract's milestones are read before and after. The answer names each one Autotask
moved to Ready to Bill, with a warning if the task doesn't carry it. A task completed on the website isn't checked.
