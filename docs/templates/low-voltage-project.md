# Low voltage project template

One set of blocks for every low voltage job. Pick the blocks the signed quote needs; the Admin phase is always the same.

## 1. The rule for tasks

A task exists only if it is a block of work someone does and logs time on, it holds up other work, or it releases billing.
Everything smaller is a checklist line inside a task. Aim for 15 tasks or fewer, whatever the size of the job.

**No numbers in task or phase titles.** Autotask numbers them itself, so ours would conflict. Refer to a task by its name, and set the
order with dependency links, never with "After: 1.1" in the text.

## 2. Admin phase: runs for the whole project

| Task | Add when |
|---|---|
| Signed and deposit received | always, and it comes first |
| Plan and get site ready | always |
| Weekly coordination | the job runs longer than two weeks |
| Review: was it done? | one for each payment draw the work releases |
| Draw received | only for a draw that holds the next phase until it is paid |
| Payment draws | always: one list of every draw, open until the last is paid |
| Close out | always |

## 3. Work blocks

Hours always come from the quote.

| Block | Add when the quote has | Waits for |
|---|---|---|
| Receive and stage equipment | equipment | deposit |
| Site walk | pathways or doors built by others | deposit |
| Closet and rack | a rack or backboard | site ready, staging |
| Cabling | cable runs | site ready, site walk |
| Access control panel | a separate panel | staging, cabling |
| Network and Wi-Fi | network gear | closet, cabling |
| Doors | door access | staging, and closet or cabling |
| Cameras, Speakers, TVs | each of these | staging, cabling, network where needed |
| System test | programming done by someone else | panel, doors |
| Inspections | fire alarm, license holder or city | system test |

**One task per type, not per door or device.** Doors and devices are lines in the checklist. Give one its own task only when
it will be finished or billed separately.

## 4. If/then rules

| If | Then |
|---|---|
| An item is in stock | Set it aside |
| An item must be ordered | Order it after the deposit, check it in, record serials |
| An item needs setup | Stage it at the office first |
| The customer supplies an item | Count and check it on arrival, photograph the boxes, report damage the same day |
| An item is late | Only the block that needs it waits. Leave labeled cable ready and carry on with the rest |
| One door or area isn't ready | Send written notice, finish and bill the ones that are ready |
| A draw is marked "holds work" and is unpaid | The next phase does not start |
| Any other draw is overdue | Tell the project lead, who decides |
| Work is outside the quote | Written approval before starting |
| Others cause waiting, a return trip or damage | Log it the same day with cause, time and photos, so it can be billed |
| An allowance reaches about 80% | Tell the project lead before it runs out |

## 5. Checklists

**Plan and get site ready:** plans approved, permit issued or not needed, access and power, who supplies what, hardware part
numbers received, dates confirmed

**Every on-site task, at the end of each day:** photos of all work installed, photos of any damage found or caused (existing
damage before starting), the area as it was left, waiting time logged

**Each door:** path clear, cable labeled both ends, hardware checked before wiring, photo before anything is detached, lock,
contact and reader wired, photos of every termination

**Each door test:** valid and invalid badge, relocks, contact reads, forced and held-open alerts, free exit, loss of power

**Life safety:** a lock may be powered for a controlled test, but it stays out of service until its tests and required approvals
are in hand. Billing a door does not mean it is approved for use.

**Close out:** tests, photos and serials collected as the job goes, open items by others listed, punch list done, customer
accepts in writing, service desk told, warranty start recorded

## 6. Billing

- Each draw names the review that releases it, its amount before tax, and whether it holds the next phase.
- A review asks: is the work done, are the photos of each day there, is any damage noted? Yes moves the milestone to Ready to
  Bill. Accounting still approves and posts, and settles tax in the accounting system.
- A draw can be split when part of the work is late, for example cabling now and the panel later. Never bill both versions.
- Lien waivers are lines on the payment draws task.
- Descriptions technicians see never contain prices.

## 7. Example: office build-out

| Task | Hours | After |
|---|---|---|
| Signed and deposit received | 0 | - |
| Plan and get site ready | 4.5 | Signed and deposit received |
| Review: rack and door | 0 | Doors |
| Review: cabling and network | 0 | Network and Wi-Fi |
| Review: devices | 0 | Cameras; Speakers; TVs |
| Close out | 3.5 | Review: rack and door; Review: cabling and network; Review: devices |
| Payment draws | 0 | Signed and deposit received |
| Receive and stage equipment | 10 | Signed and deposit received |
| Closet and rack | 8 | Plan and get site ready; Receive and stage equipment |
| Doors | 5 | Closet and rack |
| Cabling | 24 | Plan and get site ready |
| Network and Wi-Fi | 5 | Closet and rack; Cabling |
| Cameras | 12 | Receive and stage equipment; Network and Wi-Fi |
| Speakers | 6 | Receive and stage equipment; Network and Wi-Fi |
| TVs | 14 | Receive and stage equipment; Cabling |

## 8. Example: access control, six doors, hardware and programming by others

| Task | Hours | After |
|---|---|---|
| Signed and deposit received | 0 | - |
| Plan and get site ready | 8 | Signed and deposit received |
| Weekly coordination | 8 | Signed and deposit received |
| Review: cabling and panel | 0 | Cabling; Access control panel |
| Draw 2 received (holds the doors) | 0 | Review: cabling and panel |
| Review: doors tested | 0 | System test |
| Close out | 6 | Review: doors tested |
| Payment draws | 0 | Signed and deposit received |
| Receive and stage equipment | 3 | Signed and deposit received |
| Site walk | 4.75 | Signed and deposit received |
| Cabling | 62.5 | Plan and get site ready; Site walk |
| Access control panel | 19.75 | Receive and stage equipment; Cabling |
| Doors | 29 | Draw 2 received (holds the doors) |
| System test | 11 | Access control panel; Doors |
| Inspections | 3 | System test |

Close out does not wait for inspections by others: an open one is listed as open, never as passed.
