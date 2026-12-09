# 🩹 Incident learning records

> **Summary** — Blameless reviews of significant failures and near misses in
> NEAT-AI. The policy — when a review is due, what it records, and what it must
> not do — is
> [principle 13](../ENGINEERING_PRINCIPLES.md#13-learn-from-significant-failures-without-blame)
> of the family engineering principles. This page holds only the location and
> the template.

## 📁 Where records go

- One Markdown file per incident in this directory, named
  `YYYY-MM-DD-short-slug.md`, written once the failure is contained.
- Link the record from the issue that reported the failure and from each
  preventive-action issue.
- Describe the failure in library terms. Scrub private downstream evidence —
  product names, data, accounts, figures — before committing: this repository is
  public.
- An ordinary, isolated defect gets a failing regression test and the normal
  issue and pull-request evidence, not a record here.

No records have been filed yet.

## 🔁 How a review flows

```mermaid
flowchart LR
    F["Significant failure<br/>or near miss"] --> C["Contain: restore<br/>safe operation"]
    C --> R["Blameless record<br/>in docs/incidents/"]
    R --> P["Preventive actions as<br/>linked issues"]
    P --> V["Verified at the<br/>affected boundary"]
```

## 📝 Template

```markdown
# YYYY-MM-DD — <short title in library terms>

- **Status:** contained | preventive actions open | closed
- **Why reviewed:** <which principle 13 trigger applies, and the potential
  impact>

## What happened

<Observable facts in time order, with UTC times.>

## Provenance

<NEAT-AI version and commit, `neatCore.rev`, fixtures, corpora and benchmarks
involved.>

## Causes

- **Confirmed:** <cause, with the evidence that confirms it>
- **Suspected:** <hypothesis, and what would confirm or rule it out>
- **Missing evidence:** <what could not be recovered>

## Why the safeguards missed it

<Which tests, checks or reviews were in the path, and why each let it through.>

## What worked

<Safeguards, signals or responses that helped.>

## Preventive actions

| Action | Catches the failure class by | Issue | Verified by |
| ------ | ---------------------------- | ----- | ----------- |
```

---

**Up to:** [`ENGINEERING_PRINCIPLES.md`](../ENGINEERING_PRINCIPLES.md) ·
[`docs/README.md`](../README.md) (topic index).
