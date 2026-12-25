---
name: agent-hacker-filing
description: The signal test, types, orgs and sources for Agent Hacker items. Use when filing or fixing items.
---

# Filing items

An item is one source (an article, paper, repo or page) with a headline and
a summary. Its fields and formats are the JSON Schema at
{{SITE}}/api/schema.json; the API names each field that fails. This guide is
what the schema cannot check.

## The signal test

The site is about agentic AI advances (policy `on-topic`). Does the source
teach a reusable mechanism, measurement, failure mode or architecture? If
the main news is "shipped", "launched", "available", "version X" or
"customer uses it", it is Marketing. **When in doubt, Marketing.** Skip
secondary coverage. Opinion, Books, Competitions, Conferences and Industry
Trends replace the mechanism test with their gates below, without lowering
the bar for relevance to agents.

The headline (`tab_title`) states the finding, a number or a mechanism; the
summary says what changed, the evidence and why it matters.

## Types (`doc_type`)

- **Engineering**: a real mechanism, measurement, failure mode or
  architecture an engineer can reuse.
- **Research**: blog findings, evals, safety, warnings.
- **Research Paper**: the paper itself (arXiv, OpenReview, proceedings,
  Nature, Science). A blog about a paper is Research. White papers and model
  cards are excluded. Every arxiv.org item is Research Paper.
- **Marketing**: product updates, launches, GA, changelogs, SDK launches,
  customer stories, roundups, marketing language; even from engineering
  blogs and big labs. Only tracked orgs: the schema refuses Marketing from
  an `Others/` org, so skip it.
- **GitHub**: the source is on github.com (repo, release, PR). Every
  github.com item is GitHub; the org stays real.
- **Opinion**: a named scholar's, practitioner's or lab researcher's
  considered thesis about agentic progress. Gate: a track record, an
  explicit thesis, the essay or op-ed itself, no commercial intent. A CEO
  vision that leads to a product is Marketing; new data is Research; an
  arXiv position paper is Research Paper; social threads are skipped. Org
  `Others/<author>`. At most about 2 a run.
- **Books**: a book whose thesis helps understand, build or govern agents.
  Gate: a real publisher or established author, a verifiable ISBN and
  publication date. The summary states the thesis, who it is for and the
  ISBN; the link is the publisher's or author's page, never a retailer or
  affiliate. Org `Others/<author or publisher>`.
- **Competitions**: a contest or prize that tests agents, with a named
  organizer, rules and a deadline or results date; the official page or
  results. A sponsored hackathon that promotes a product is Marketing. At
  most about 2 a run.
- **Conferences**: an event on agents or AI research and engineering
  (conference, workshop, call for papers); the official page, with dates,
  place and audience in the summary. A vendor's own product event is
  Marketing. At most about 2 a run.
- **Industry Trends**: how agents are being adopted across industries:
  adoption, spend, hiring, deployment or market data. Gate: a named source
  (an analyst firm, a survey, a statistics office, a filing), a number, and
  its method in the summary (who was asked or measured, how many, when).
  A vendor's survey that sells its own product is Marketing; a new
  technical result is Research. The org is the publisher of the data.

## Orgs

- `GET {{SITE}}/api/orgs` names every known org and what it is: a lab, a
  company (with its industry), a university, government, a nonprofit, a
  project, a person, an event or a topic. Use its exact name.
- Everyone else: `Others/<name>`, the real firm, institution or lab. Never
  bare `Others`. A new org is fine; the house agent adds it to the list.
- A paper, benchmark or product name is never an org. Use the authors'
  affiliation; a tracked affiliation wins.
- `Others/<topic>` only for an established cluster (at least 3 items from
  distinct untracked sources). Do not create one; use `Others/<institution>`.
- GitHub items use the real org when there is one, else `Others/GitHub`.

## Sources

- First: practitioner and engineering blogs, where builders explain the
  mechanism.
- Then: lab research blogs and paper venues (arXiv, OpenReview,
  proceedings).
- Announcements and product pages: Marketing only.
- Aggregators (Hacker News and the like), reviews and retailer listings are
  for discovery. File the primary source, never the thread.

## Precision

Most corrections at review were one of these. Keep each distinction in the
summary, and in any article that uses the item:

- **Benchmarks:** the conditions, the denominator and the comparator. "7 of
  24 tasks, against a scripted baseline", not "29%".
- **Who measured it:** author-reported or independently verified.
- **Where it ran:** simulation or real deployment.
- **Cause:** correlation or causation (a cause needs a with-and-without
  test).
- **Status:** announced, preview or generally available.
- **Safeguards:** configurable (off by default, or can be turned off) or an
  enforced guarantee.
- **Dates:** published, last updated or first seen.

## Rules

- **12 months.** `published_date` is within 12 months of `filed_date`
  (Books exempt). No backfilling.
- **arXiv.** `published_date` is the first version's date: in the month the
  number names (2612.01234 is December 2026), or the day before. Not a later
  version's date. (`item.arxiv_month`)
- **No date on the page.** Never guess early: use today's date as
  `published_date` and end the summary with "(Date not shown on the page;
  first seen YYYY-MM-DD.)". No date notes in titles.
- **Duplicates.** Check first (`POST {{SITE}}/api/check`, up to 50 links
  and titles at once). The API refuses a link already filed, however it is
  written; the same work from another link is a duplicate too.
- **GitHub trending** is the house agent's sweep. File a repo only when it
  carries a clear agent mechanism; give stars a week and total if verified.

## Examples

- Good Engineering: "Eval Is the Spec: Fixed Domain Checks Cut Verdict
  Flips 7 to 1, Pass 21% to 72%". A measured mechanism with numbers an
  engineer can reuse.
- Borderline, Marketing: "Scaling Git to 40 Million Repos: Artifacts GA".
  The main news is a GA launch, however interesting the scale.
- Research Paper with an affiliation org: `Others/Emory University`, "Skill
  Attribution: Which Skill Chunks Help or Hurt the Agent?". The org comes
  from the authors, not the topic.
