# ToolFuse

ToolFuse is a local-first data tool for small businesses. The dashboard has four workspaces: **ETL loading**, **database configuration**, **query**, and **RAG (Ask documents)**.

The `tfai` setup wizard saves your plan and credentials in `.tfai/` on this machine. It covers databases, Notion, Airtable, and RAG. From the dashboard you can load documents into a vector store, connect a database, and ask questions in plain English:

- **Ask documents** searches indexed documents. Try “What’s the return window for unworn boots?”
- **Ask database** queries a connected database. Try “Which shoes sold the most pairs?”

Sample policies are in [samples/rag/](samples/rag/). The [shoe store database](samples/shoe-company/) is for table questions.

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

Save a plan in the wizard before opening the dashboard. To keep a business workspace outside this repo:

```bash
cd /path/to/the-business
node /path/to/ToolFuse/dist/cli.js
node /path/to/ToolFuse/dist/cli.js dashboard
```

`tfai` needs an interactive terminal. `plan`, `dashboard`, `test`, `catalog`, `catalog refresh`, and `rag ingest` / `rag ask` / `rag demo` also work without one.

### Try it locally

**Ask documents.** With [Ollama](https://ollama.com/) running:

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
npm run rag:demo
```

The demo writes `.tfai/rag/index.json`. Open **query → Ask documents** in the same folder to ask your own question. Use **ETL loading** to connect or ingest a different vector store. Details are in the [document demo guide](samples/rag/README.md).

**Ask database.** In the wizard, choose SQLite and enter `./samples/shoe-company/shoe-company.db` from the repo root. For natural-language SQL, run `ollama pull qwen2.5-coder:7b`, then open **query → Ask database**. Example questions are in the [sample database guide](samples/shoe-company/README.md).

### Dashboard

Run `tfai dashboard` from the folder that holds your plan. If you see `No plan yet`, run the wizard there first.

ToolFuse prints a status summary and opens a local page. If the browser does not open, use the `http://127.0.0.1:…` URL from the terminal. Leave the terminal running and press **Ctrl+C** to stop. The copy at `.tfai/dashboard.html` is a local snapshot.

The top of the dashboard has **RAG showcase** quick links: unstructured (documents or a Notion-style corpus → ETL and Ask documents) and structured (databases or Airtable-style tables → database config and Ask database). **ETL loading** connects a vector store and ingests documents. In **Load documents**, **Preview chunks** shows the extracted text beside the chunks that will be embedded (Markdown headings, HTML sections, CSV rows, JSON objects, and so on). **Database configuration** saves a structured source. **Ask documents** and **Ask database** live in the query workspace.

### Other commands

```bash
npm run tfai -- plan
npm run tfai -- test
npm run tfai -- catalog
npm run tfai -- catalog refresh
npm run tfai -- rag demo
```

`tfai test` runs one safe read with the keys already on file (open a database and close it, or read a Notion or Airtable account when that source is on the plan). AI services are marked ready only when the tools they need also pass. Results are written in plain language.

## Where data lives

| Path | What it is |
| --- | --- |
| `.tfai/workspace.json` | Business name, stack, and keys you pasted. Mode `0600`. |
| `.tfai/catalog-refresh.json` | Notes from public provider docs. No secret values. |
| `.tfai/test-report.json` | Last `tfai test` results. No secret values. |
| `.tfai/rag/` | Local RAG index (chunk text + embeddings). Built by `tfai rag ingest`. |
| `.tfai/vector-store.json` | Active vector store connection (mode `0600`). |
| `catalog/` | The software menu, services, and the phrases we look for in provider docs. |
| `samples/rag/` | Sample policy documents for Ask documents. |

The wizard adds `.tfai/` to `.gitignore` when git would otherwise see the workspace file. Catalog refresh reads public documentation only. `tfai test` uses keys already on file.
