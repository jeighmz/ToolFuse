# ToolFuse

ToolFuse is a local-first AI dashboard for small businesses. Connect the tools you already use and ask questions about your documents and databases in plain English.

The `tfai` setup wizard saves your plan and credentials in `.tfai/` on your machine. The dashboard opens on **Overview**, where you can check connections and see which services are ready. The **Automations** beta supports two read-only lookups:

- **Ask records** searches indexed documents. Try “What’s the return window for unworn boots?”
- **Ask tables** queries a connected database. Try “Which shoes sold the most pairs?”

You can try both with the [sample policies](samples/rag/) and [shoe store database](samples/shoe-company/). For planned features, see [PROPOSAL.md](PROPOSAL.md).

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

### Try the lookups locally

**Ask records:** With [Ollama](https://ollama.com/) running, pull the answer and search models, then index the sample policies and run the terminal demo:

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
npm run rag:demo
```

The demo saves the index in `.tfai/rag/index.json`. Open **Automations → Ask records** in the same workspace to ask your own question. See the [document demo guide](samples/rag/README.md) for details.

**Ask tables:** Choose SQLite in the setup wizard and enter `./samples/shoe-company/shoe-company.db` from the repo root. Run `ollama pull qwen2.5-coder:7b` for natural-language SQL queries, then open **Automations → Ask tables**. The [sample database guide](samples/shoe-company/README.md) includes example questions and expected results.

### Using the dashboard

Run `tfai dashboard` from the folder where you saved your plan. If you see `No plan yet`, run the wizard there first.

ToolFuse prints a status summary and opens a local page in your browser. If the browser doesn't open, copy the `http://127.0.0.1:…` URL from the terminal. Keep the terminal running for live lookups and press **Ctrl+C** to stop the server. The saved copy at `.tfai/dashboard.html` is a snapshot, not a public website.

### Connection tests

`tfai test` uses the keys already on file for one safe read against each tool (open Postgres and close it, Stripe account lookup, Twilio account lookup, and so on). AI services are marked ready only when their required tools pass. Results are written in plain language. Nothing customer-facing is started.

## Where data lives

| Path | What it is |
| --- | --- |
| `.tfai/workspace.json` | Business name, stack, and keys you pasted. Mode `0600`. |
| `.tfai/catalog-refresh.json` | Notes from public provider docs. No secret values. |
| `.tfai/test-report.json` | Last `tfai test` results. No secret values. |
| `.tfai/rag/` | Local RAG index (chunk text + embeddings). Built by `tfai rag ingest`. |
| `catalog/` | The software menu, bundles, and the phrases we look for in provider docs. |

The wizard adds `.tfai/` to `.gitignore` when git would otherwise see the workspace file.

Catalog refresh reads public documentation only. It does not sign in to Stripe, Google, or anyone else. `tfai test` uses keys the business already pasted; it does not scrape dashboards for credentials.
