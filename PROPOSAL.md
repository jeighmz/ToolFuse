# terraform4ai

A small business should be able to turn on a few AI services from the software it already runs: the database, the calendar, the inbox, the card processor. terraform4ai is that ramp. It is closer to a setup wizard than to a new system of record.

The command is `tfai`. The interaction model follows the useful parts of a guided installer such as OpenClaw: a quick path and a custom path, arrow-key menus with hints, skip without losing your place, saved keys kept on a later run, and a written plan before anything is stored.

## What a session feels like

```text
terraform4ai
Ramp AI onto the software this business already runs.
Keys stay in .tfai/ on this machine. Stop with Ctrl-C and nothing is written until you save.

◆ How do you want to start?
● Quick ramp
  a suggested stack for this kind of business
○ Custom

◆ Business name
Northside Dental

◆ What kind of business is this?
● Local service
  salon, clinic, trades

Suggested for local service: Postgres, plus Google Calendar, Twilio, Stripe, QuickBooks.

◆ Where do the records live?
● Postgres
  records · suggested

◆ Which other tools run the business?
● Google Calendar, Twilio, Stripe, QuickBooks

◆ Which AI services should we stage?
● Front desk agent, Answer from your own records

Plan
  + Postgres                 key on file
  ~ Google Calendar          sign-in later
  ~ Twilio                   on the stack · no key yet

  + Answer from your own records   ready to stage
  ~ Front desk agent               waiting · Google Calendar sign-in; Twilio key

Nothing is live. A later apply step will verify each key.
```

Quick ramp pre-checks a stack for the kind of business. Custom starts with nothing checked. Both paths use the same menus. OAuth tools (Gmail, Google Calendar, QuickBooks, Salesforce) stay on the plan as "sign-in later" instead of asking for a password we cannot use yet.

## Security boundary

The business pastes keys it already owns. Those keys are written to `.tfai/workspace.json` with mode `0600`, and the directory is mode `0700`. The plan output says "key on file". It does not print the key.

`tfai catalog refresh` is a docs checker, not a credential harvester.

- It requests the public documentation URL already listed for each provider.
- It records whether that page still contains the auth phrases we depend on ("secret key", "connection string", "OAuth") and which environment-variable names the page uses (`STRIPE_SECRET_KEY`, `DATABASE_URL`).
- It does not sign in, does not open a browser to get around a bot wall, and does not read vendor dashboards.
- If a scraped string looks like a live secret, that string is dropped and is not written to disk.

A bot wall or a client-rendered page is reported as inconclusive. The hints we already ship stay in place.

## Phases

### Phase 1 — Ramp CLI

**In this repo.**

`tfai` walks a business through name, kind of business, database, the rest of the stack, and which services to stage. `tfai plan` prints the same picture later. Re-running the wizard can keep, replace, or drop a saved key.

Exit: someone can finish the wizard and read a plan that says what is on file and what each service is waiting on.

### Phase 2 — Living catalog

**Started in this repo.**

`tfai catalog refresh` re-reads public docs and writes `.tfai/catalog-refresh.json`. The next wizard warns when a provider drifted or could not be reached, and, when the docs still confirm the page, it shows the credential names the page currently uses.

Exit: every provider in the menu comes back confirmed, drifted, inconclusive, or unreachable, and a drift warning shows up the next time someone runs `tfai`. Hand-maintained hints remain the source of the questions we ask. The refresh tells us when those hints may be stale. It does not rewrite the questions by itself.

### Phase 3 — Apply and prove

**Partially in this repo.**

`tfai test` checks the keys the business pasted against the real services and writes `.tfai/test-report.json` in plain language.

- Postgres / Supabase / MySQL / MongoDB / SQLite: open a short connection, run a trivial read, and close it.
- Stripe: `GET /v1/account` with the restricted or secret key.
- Twilio, Shopify, Slack, HubSpot, Notion, Airtable, Calendly, Square, Webflow, WordPress: one authenticated read that does not change customer data.
- OAuth providers: still reported as sign-in later.
- Staged AI services: pass only when the tools they need also pass. The service runtime itself still turns on in a later apply step.

`tfai dashboard` groups catalog services into use-case bundles (RAG, Agents, Inbox) and shows which bundles are ready and what each is missing.

A failed check stays failed. The command does not try a different provider, and it does not mark a bad key as ready. Services whose needs are still unmet stay staged and off.

Exit: `tfai plan`, `tfai dashboard`, and `tfai test` can disagree in a way the owner can read. Full `tfai apply` (persist verified state and start runtimes) remains next.

### Phase 4 — Three services, one vertical

Run the staged services for a local-service business (clinic, salon, trades) before generalizing.

- **Answer from your own records** (RAG). Read the connected database or doc source. Answer a question with citations back to those records. No write access in the first version.
- **Front desk agent.** Draft a booking reply using the calendar slot and the business's hours. A person sends it. The agent does not text or email customers on its own.
- **Inbox drafts.** Draft a reply from Gmail or Slack. A person sends it.

Exit: one local-service workspace can answer a question from its own records and produce a front-desk draft a person can send.

### Phase 5 — Declarative shape

A `tfai.yaml` checked into git describes the stack and the services. Secrets stay in `.tfai/` or in the environment. `tfai plan`, `tfai apply`, and `tfai destroy` operate on that file. Preview and production are two workspaces, not two copies of the wizard answers.

Exit: the same file can stage a preview workspace and a production workspace, and neither file contains a key.

### Phase 6 — More than one business

Separate workspaces, separate keys, an audit log of who pasted or replaced a key. Not before one vertical is boringly reliable.

## What we will not build

- A scraper that signs into Stripe, Google, Intuit, or any other dashboard to lift keys.
- A path that commits `.tfai/` or prints a pasted key in `tfai plan`.
- An agent that messages customers before a person has connected the channel and confirmed the send.

## Risks

Provider docs are often client-rendered or behind a bot check. Phase 2 reports that instead of guessing. When a page is inconclusive, the catalog entry we ship stays the question the wizard asks.

OAuth is the real auth for Google, Intuit, and Salesforce. Pretending a pasted API key covers those would strand the business at apply time, so the wizard says sign-in is later.

Verifying a key is a network call with the customer's credential. That belongs in apply, with an explicit command, not in the docs refresh.
