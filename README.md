# terraform4ai

Connect a small business to AI from the software it already runs.

The first slice is a terminal wizard. It asks which database and tools the business uses, stores keys the business already owns on this machine, and adds a few AI services to the plan (answer from your records, a front desk agent, inbox drafts). Nothing is live until a later apply step.

The phased plan is in [PROPOSAL.md](PROPOSAL.md).

## Run

```bash
npm install
npm run build
```

Run it from the business's project folder. Keys and the plan are written there.

```bash
cd /path/to/the-business
node /path/to/terraform4ai/dist/cli.js
```

From this repo, `npm run tfai` is the same wizard and writes `.tfai/` in the current directory.

```bash
npm run tfai -- plan
npm run tfai -- dashboard
npm run tfai -- test
npm run tfai -- catalog
npm run tfai -- catalog refresh
npm run tfai -- catalog refresh stripe
npm run tfai -- rag demo
```

`tfai` (the wizard) needs an interactive terminal. `plan`, `dashboard`, `test`, `catalog`, `catalog refresh`, and `rag ingest` / `rag ask` / `rag demo` also work without one.

### Local Q&A demo (on this machine)

A terminal Q&A demo runs entirely on this machine after models are pulled once: Ollama serves `llama3.2:3b` (answers) and `nomic-embed-text` (search). Documents under [`samples/rag/`](samples/rag/) are indexed into `.tfai/rag/index.json` and searched locally — no cloud LLM at demo time.

```bash
ollama pull llama3.2:3b && ollama pull nomic-embed-text
npm run rag:demo
```

See [`samples/rag/README.md`](samples/rag/README.md) for setup and step-by-step `tfai rag ingest` / `tfai rag ask`.

### How to open the dashboard

This is a local status board for the business's AI bundles. It does **not** open a public website.

1. Finish setup once: from the business folder, run `npm run tfai` (or `node /path/to/terraform4ai/dist/cli.js`) and save a plan. You need a `.tfai/workspace.json` in that folder.
2. Open a terminal in that same folder.
3. Run: `npm run tfai -- dashboard`  
   (or `node /path/to/terraform4ai/dist/cli.js dashboard`)
4. **Terminal view:** a short summary of each bundle — ready, waiting, or not on the plan.
5. **Browser view:** your system browser opens a local page at `http://127.0.0.1:…` with the same bundles. A copy is also saved as `.tfai/dashboard.html`.
6. When you are done looking, press **Ctrl+C** in the terminal to stop the local page.

If it says `No plan yet`, go back to step 1. If the browser does not open, copy the `http://127.0.0.1:…` line from the terminal into the browser. Nothing is uploaded; the page only runs on this computer.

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

Sample practice data for a made-up shoe store lives under [`samples/shoe-company/`](samples/shoe-company/) (`npm run seed:shoes`).

Local RAG sample policies live under [`samples/rag/`](samples/rag/) (`npm run rag:demo`).
