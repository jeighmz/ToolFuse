# ToolFuse

ToolFuse is a local-first data management and analytics product for small businesses. The dashboard centers on four workspaces: **ETL loading**, **database configuration**, **query**, and **RAG (Ask documents)** — the retained showcase feature.

The `tfai` setup wizard saves your plan and credentials in `.tfai/` on your machine. Open the dashboard to check connections, load documents into a vector store, configure a database, and ask questions in plain English:

- **Ask documents** (RAG showcase) searches your indexed documents from the query workspace. Try “What’s the return window for unworn boots?”
- **Ask database** queries a connected database from the same query workspace. Try “Which shoes sold the most pairs?”

Load sample policies in the [ETL path](samples/rag/) and use the [shoe store database](samples/shoe-company/) for table questions. For planned features, see [PROPOSAL.md](PROPOSAL.md).

## Quick start

Use Node.js 24 for the included SQLite demo. From a terminal:

```bash
git clone https://github.com/jeighmz/ToolFuse.git
cd ToolFuse
npm install
npm run build
npm run tfai
npm run tfai -- dashboard
```

Save a plan in the wizard before opening the dashboard. To keep a business's workspace separate from the repo, run the built CLI from that business's folder instead:

```bash
cd /path/to/the-business
node /path/to/ToolFuse/dist/cli.js
node /path/to/ToolFuse/dist/cli.js dashboard
```

### Other commands

From the ToolFuse repo:

```bash
npm run tfai -- plan
npm run tfai -- test
npm run tfai -- catalog
npm run tfai -- catalog refresh
npm run tfai -- catalog refresh stripe
npm run tfai -- rag demo
```

`tfai` (the wizard) needs an interactive terminal. `plan`, `dashboard`, `test`, `catalog`, `catalog refresh`, and `rag ingest` / `rag ask` / `rag demo` also work without one.

### Try the showcase locally

**Ask documents (RAG):** With [Ollama](https://ollama.com/) running, pull the answer and search models, then index the sample policies and run the terminal demo:

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
npm run rag:demo
```

The demo saves the index in `.tfai/rag/index.json`. Open the dashboard **query workspace → Ask documents** in the same folder to ask your own question (connect or ingest first from the **ETL loading workspace** if you need a different vector store). See the [document demo guide](samples/rag/README.md) for details.

**Ask database:** Choose SQLite in the setup wizard and enter `./samples/shoe-company/shoe-company.db` from the repo root. Run `ollama pull qwen2.5-coder:7b` for natural-language SQL queries, then open the dashboard **query workspace → Ask database**. The [sample database guide](samples/shoe-company/README.md) includes example questions and expected results.

### Using the dashboard

Run `tfai dashboard` from the folder where you saved your plan. If you see `No plan yet`, run the wizard there first.

ToolFuse prints a status summary and opens a local page in your browser. If the browser doesn't open, copy the `http://127.0.0.1:…` URL from the terminal. Keep the terminal running for live lookups and press **Ctrl+C** to stop the server. The saved copy at `.tfai/dashboard.html` is a snapshot, not a public website.

The top of the dashboard has **RAG showcase** quick links: unstructured (documents / Notion-style corpus → ETL and Ask documents) and structured (databases / Airtable-style tables → database config and Ask database). Use **ETL loading** to connect a vector store and ingest documents. In **Load documents**, **Preview chunks** shows extracted/normalized text beside the format-aware chunks that will be embedded (Markdown headings, HTML sections, CSV rows, JSON objects, and so on). Then use **Database configuration** and **Ask documents and tables** in the query workspace.

### Connect Gmail

ToolFuse uses Google sign-in for **read-only** Gmail searches. It never asks for your Gmail password. Set up a Google OAuth client once per workspace:

1. Create or select a [Google Cloud project](https://console.cloud.google.com/projectcreate) and [enable the Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
2. In [Google Auth Platform](https://console.cloud.google.com/auth/overview), configure the app name, support email and audience. For a personal Gmail account, choose **External**, keep the app in **Testing**, and add your address under **Audience → Test users**. Under **Data Access**, add only `https://www.googleapis.com/auth/gmail.readonly`.
3. Under [Clients](https://console.cloud.google.com/auth/clients), create a **Desktop app** client and download its JSON. Keep this file private and outside the repo.
4. Gmail is not part of the setup wizard's data-source menu (that step is Notion and Airtable only). Put a Desktop OAuth client JSON on file as `.tfai/gmail-client.json` (mode `0600`) or import it through the Gmail connector helpers when available, then ensure a Gmail connector is on the workspace plan.
5. Approve read-only access in the browser when prompted. Cancelling sign-in does not revoke permission already given to Google.
6. Run `npm run tfai -- gmail triage` (or `digest` / `radar`) from the same workspace to scan mail locally. ToolFuse does not mark mail as read, send, modify or delete messages, or feed email into an AI model.

Google receives the search query. Search results are not saved to disk. The account address and refresh token stay in the local workspace file; access tokens are requested as needed. `tfai test` checks the Gmail profile without fetching messages. External apps in Testing typically need a new sign-in after seven days. Public distribution may require Google verification for the restricted Gmail scope.

**Disconnect locally** removes the saved grant from this workspace. To revoke Google's authorization as well, remove the app in [Google Account connections](https://myaccount.google.com/connections).

### Gmail reports

After connecting Gmail in the wizard, run reports from the same workspace:

```bash
npm run tfai -- gmail triage
npm run tfai -- gmail digest
npm run tfai -- gmail radar
```

- **Inbox triage** scans the inbox, tags each incoming message as `needs-reply`, `FYI`, `invoice`, or `spam-candidate`, and sorts conversations into those buckets.
- **Daily digest** groups incoming mail from the last 24 hours by project (subjects like `[Apollo]` or `Project Apollo: …`) or sender. The brief highlights requests and deadline phrases. Relative dates like “tomorrow” are quoted from the message, not converted to calendar events.
- **Follow-up radar** checks the last 30 days for unanswered requests in conversations you joined or were addressed on, and for threads with no response for at least 48 hours after you wrote. ToolFuse never creates a Gmail draft.

Append `--watch` to `gmail digest` to repeat daily, or to `gmail radar` to refresh every 30 minutes. The first scan runs immediately. Keep the terminal open; **Ctrl+C** stops it.

Reports page through matching Gmail conversations, so large inboxes can take time. English-language rules analyze the message text locally, skipping quoted replies where possible, with a snippet fallback. They can miss context; review suggestions before acting. No email goes to an AI provider, and ToolFuse does not store reports, change labels or read status, download separate attachments, or send mail.

### Connection tests

`tfai test` uses the keys already on file for one safe read against each connected tool (open Postgres and close it, Notion or Airtable account read when those sources are on the plan, and so on). AI services are marked ready only when their required tools pass. Results are written in plain language. Nothing customer-facing is started.

## Where data lives

| Path | What it is |
| --- | --- |
| `.tfai/workspace.json` | Business name, stack, and keys you pasted. Mode `0600`. |
| `.tfai/gmail-client.json` | Optional Google Desktop OAuth client for Gmail. Keep private. |
| `.tfai/catalog-refresh.json` | Notes from public provider docs. No secret values. |
| `.tfai/test-report.json` | Last `tfai test` results. No secret values. |
| `.tfai/rag/` | Local RAG index (chunk text + embeddings). Built by `tfai rag ingest`. |
| `.tfai/vector-store.json` | Active / registered vector store connection (mode `0600`). |
| `catalog/` | The software menu, services, and the phrases we look for in provider docs. |
| `samples/rag/` | Sample policy documents for the Ask documents demo. |

The wizard adds `.tfai/` to `.gitignore` when git would otherwise see the workspace file.

Catalog refresh reads public documentation only. It does not sign in to Stripe, Google, or anyone else. `tfai test` uses keys the business already pasted; it does not scrape dashboards for credentials.
