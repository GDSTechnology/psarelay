---
title: User-defined fields
description: See and change Autotask custom fields (UDFs), and find the workflow rules that use or set them.
---

See every custom field in Autotask, find and change records by it, add or change fields, and see which workflow rules use
or set them. Field definitions are read from Autotask on every call, so a UDF added a minute ago is included.

| Tool | What it does |
|---|---|
| `autotask_list_udfs` | All UDFs: record type, data type, list values, default, active, how many mirrored records have a value, and the rules that check or set each. `createdSince` shows the new ones. Read-only |
| `autotask_get_udf_usage` | One UDF: the values in use, rules with all their conditions and actions, webhooks, last changes. Read-only |
| `autotask_list_udf_rules` | Workflow rules that use (`role: "uses"`) or set (`role: "sets"`) UDFs. Read-only |
| `autotask_find_by_udf` | Records by UDF value: `eq`, `noteq`, `contains`, `exist`, `notExist`. Read-only |
| `autotask_set_udf_value` | Set or clear one UDF on up to 50 records; preview first |
| `autotask_create_udf` | Add a UDF, with its list values; preview first |
| `autotask_update_udf` | Rename, describe, default, required, order, or switch off; preview first |
| `autotask_save_udf_list_value` | Add, rename or switch off a value of a list; preview first |

Record types: ticket, company, contact, configuration item, contract, opportunity, project, task, product, service,
service bundle, site configuration, sales order, subscription.

## Ask for it

- *"Which UDFs do we have on tickets, and which workflow rules use them?"*
- *"Which UDFs were added this month?"*
- *"Show open tickets where Stage is Waiting, and set it to Done on these three."*
- *"What breaks if we rename this field?"*

## Workflow rules

Autotask's API has no workflow rules. When a rule runs on a ticket, though, Autotask writes a note with the whole rule:
when it runs, its conditions and its actions. PSArelay reads those notes from the Postgres mirror. So:

- a rule shows **as it was when it last ran** (`lastRan`);
- a rule that never ran in the mirrored history (`since`) is **not listed**, nor is one that works on other records than
  tickets;
- `changedByUnseenRule` names ticket UDFs that Autotask's own account changed although no listed rule sets them: look for
  that rule in Autotask;
- rules can only be changed in Autotask: **Admin → Workflow Rules**.

Setting a ticket UDF can start a rule, and a rule can e-mail a customer. The preview of `autotask_set_udf_value` lists the
rules that run on an edit and whose UDF condition the new value meets. Their other conditions are shown, not checked.

## What to know

- **Only the given UDF is sent.** The rest of the record stays as it is. Each record is read back afterwards.
- **Clearing a field:** Autotask's documentation says an update without a value keeps the old one. If a field doesn't
  clear, the reply says so.
- **A UDF can't be deleted** through the API, and its record type and data type can't change. Switch it off instead.
- **A rename breaks what writes the field by name** (integrations, automations). The preview lists rules and webhooks, but
  can't know other systems.
- **Limits** of active UDFs (Autotask): ticket 150, company 200, contact 100, configuration item 500, contract 50,
  opportunity 200, project 200, task 100, product 200, site configuration 500, sales order 100, subscription 100.
- **Multi-select and reference UDFs** are left out of the records the API returns, so their values can't be counted, found or set;
  they are marked `notInApi`. Rules and ticket history do show them. They can't be made through the API either. Required ticket and task UDFs are set on the ticket
  category in Autotask.
- **Passwords are never shown:** for protected and encrypted fields, and fields named like a password or key, only whether
  there is a value. They can't be searched by value either.
- Counts and values in use come from the mirror; tickets there cover its history window.
