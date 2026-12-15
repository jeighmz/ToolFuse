/** Full terminal help for a non-technical small-business owner. */

function block(title: string, body: string): string {
  return `${title}\n${body.replace(/^\n+/, "").replace(/\n+$/, "")}\n`;
}

function flag(name: string, body: string): string {
  return `  ${name}\n      ${body.trim().replace(/\n/g, "\n      ")}\n`;
}

function cmd(name: string, body: string): string {
  return `${name}\n  ${body.trim().replace(/\n/g, "\n  ")}\n`;
}

function tldrLine(name: string, blurb: string): string {
  const pad = name.length >= 28 ? "  " : " ".repeat(28 - name.length);
  return `  ${name}${pad}${blurb}`;
}

/**
 * Comprehensive guide printed by `tfai help`, `tfai --help`, and `tfai -h`.
 * Keep this the single source of truth for owner-facing command docs.
 */
export function renderHelp(): string {
  const sections: string[] = [];

  sections.push(`ToolFuse — help

Local-first data management and analytics: ETL loading, database configuration,
query workspace, and RAG (Ask documents) — the retained showcase feature.
Written for a non-technical owner: what each command does, when to use it, and what to expect.
Run any of these to see this guide again: tfai help · tfai --help · tfai -h
`);

  sections.push(
    block(
      "TLDR",
      [
        tldrLine("tfai", "Guided setup wizard"),
        tldrLine("tfai onboard", "Same as tfai"),
        tldrLine("tfai plan", "Status of tools and AI"),
        tldrLine("tfai dashboard", "Local ETL, database, query, RAG"),
        tldrLine("tfai gmail triage", "Group inbox threads by intent"),
        tldrLine("tfai gmail digest", "Last 24 hours, actions and deadlines"),
        tldrLine("tfai gmail radar", "Find quiet threads and open questions"),
        tldrLine("tfai test", "Check that keys on file work"),
        tldrLine("tfai catalog", "List known tools and services"),
        tldrLine("tfai catalog refresh", "Re-check public provider docs"),
        tldrLine("tfai catalog refresh <id>", "Refresh one tool only"),
        tldrLine("tfai rag", "Interactive local Q&A"),
        tldrLine('tfai rag ingest [path]', "Build/replace the Q&A index"),
        tldrLine('tfai rag ask "…"', "Ask one question"),
        tldrLine("tfai rag demo", "Ingest sample + ask once"),
        tldrLine("tfai sql schema", "Show SQLite tables/columns"),
        tldrLine('tfai sql ask "…"', "Natural language → SQL → rows"),
        tldrLine("--source files", "RAG from markdown/text files"),
        tldrLine("--source sqlite", "RAG from a SQLite database"),
        tldrLine("-h, --help", "Show this guide"),
        tldrLine("npm run seed:shoes", "Rebuild shoe sample database"),
        tldrLine("npm run rag:demo", "Shortcut for tfai rag demo"),
        tldrLine("npm run tfai -- …", "Run CLI from this repo"),
      ].join("\n") + "\n",
    ),
  );

  sections.push(`Full descriptions
`);

  sections.push(
    block(
      "Global flags",
      flag(
        "-h, --help",
        `Shows this full guide and exits. You can also run "tfai help".
Nothing is changed on disk when you ask for help.`,
      ),
    ),
  );

  sections.push(
    block(
      "Setup wizard",
      cmd(
        "tfai",
        `Starts the guided setup (same as "tfai onboard").
Asks what kind of business this is, which database and tools you use,
and which AI services to stage (RAG). Keys you paste stay on this machine
in .tfai/workspace.json. The wizard is for data, queries, and RAG — it
does not offer Gmail, inbox, or front-desk agent setup.
Use this the first time, or when you want to change the stack.
Needs an interactive terminal.`,
      ) +
        cmd(
          "tfai onboard",
          `Same as running plain "tfai". Kept for people who prefer an explicit name.`,
        ),
    ),
  );

  sections.push(
    block(
      "Plan and status",
      cmd(
        "tfai plan",
        `Prints a plain-language status of the current workspace: which tools have
a key on file, which still need sign-in, and which AI services are ready
to stage vs still waiting. Does not call your vendors or change anything.
Requires a workspace from "tfai" first.`,
      ) +
        cmd(
          "tfai dashboard",
          `Opens a local browser page on this computer at http://127.0.0.1:… and
saves a copy as .tfai/dashboard.html. Nothing is published to the internet.
The page is the product surface: ETL loading (connect a vector store and
ingest documents), database configuration, and the query workspace.
Ask documents (RAG) is the retained showcase — the top quick links frame RAG
across unstructured docs and structured tables. Use query workspace → Ask
documents or Ask database. Leave the terminal open while you look; press
Ctrl+C to stop the local page. Requires a workspace from "tfai" first.`,
        ) +
        cmd(
          "tfai test",
          `Checks whether the keys already on file actually work: opens a short
database connection, asks Notion or Airtable for a safe account read when those
sources are connected, and so on. AI services pass only when the tools they need
also pass. Writes .tfai/test-report.json without secret values. Exit code 1 if
something failed. Uses your keys for one read each — it does not scrape
dashboards for credentials. Requires a workspace from "tfai" first.`,
        ),
    ),
  );

  sections.push(
    block(
      "Gmail reports (read-only)",
      cmd("tfai gmail triage", "Tag inbox messages locally and show one summary per conversation. No Gmail labels change.") +
        cmd("tfai gmail digest [--watch]", "Group the last 24 hours of incoming mail by project or contact. With --watch, repeat every 24 hours.") +
        cmd("tfai gmail radar [--watch]", `Review 30 days of conversations for unanswered requests and 48 hours of silence after you wrote.
Reply suggestions stay local. With --watch, repeat every 30 minutes. Ctrl+C stops either watch.
Gmail CLI reports need a workspace with a Gmail connector already on file.
Reports use local rules, not cloud AI.`),
    ),
  );

  sections.push(
    block(
      "Catalog",
      cmd(
        "tfai catalog",
        `Lists the databases, software connectors, and AI services ToolFuse knows
about. The setup wizard only offers databases, Notion, Airtable, and RAG from
this menu — not payments, CRM, calendar, messaging, or CMS tools. Read-only;
does not need a workspace.`,
      ) +
        cmd(
          "tfai catalog refresh",
          `Re-reads each provider's public documentation page and records whether the
page still describes that auth method. Writes .tfai/catalog-refresh.json.
Does not sign in anywhere and does not store secret values. Needs network
for the refresh itself; the next wizard run can warn if docs drifted.`,
        ) +
        cmd(
          "tfai catalog refresh <id>",
          `Same as catalog refresh, but for one tool only (for example: stripe).
Merges that one result into the existing report and leaves the others alone.`,
        ),
    ),
  );

  sections.push(
    block(
      "Local Q&A (RAG) — showcase",
      `Ask documents is ToolFuse's retained showcase. CLI "tfai rag …" commands and
the dashboard query workspace share the same local index under .tfai/rag/
(or a connected vector store via ETL). All talk to Ollama on this machine
after models are pulled. First-time model downloads need network; after that,
ask/demo can run offline. Prefer the dashboard query workspace for day-to-day
asks; use the CLI for scripts and the sample demo.

` +
        cmd(
          "tfai rag",
          `Interactive questions against the local index. Needs a prior ingest (or demo)
and an interactive terminal. Press Ctrl+C to stop.`,
        ) +
        cmd(
          "tfai rag ingest [path]",
          `Builds or replaces the local index from a document source.
Default without flags: sample markdown/text under samples/rag.
Optional path: a folder of .md/.txt files, or (with --source sqlite) a .db file.
Chunks text, embeds with nomic-embed-text via Ollama, writes .tfai/rag/index.json
including raw chunk text beside vectors. The dashboard ETL loading workspace
can also ingest into a connected remote vector store.`,
        ) +
        cmd(
          "tfai rag ask \"…\"",
          `Asks one question using the local index and llama3.2:3b via Ollama.
Retrieves the closest passages, then answers only from that context.
Needs a prior ingest and Ollama running with the chat and embed models pulled.
Same capability as query workspace → Ask documents on the dashboard.`,
        ) +
        cmd(
          "tfai rag demo",
          `One-shot showcase demo: ingest a sample source, then ask a sample question.
Use --source to choose sample files vs the shoe-company SQLite database
(see flags below). Good first run after "ollama pull". Then open the dashboard
query workspace to keep asking.`,
        ),
    ),
  );

  sections.push(
    block(
      "Text-to-SQL (read-only)",
      `Ask questions against the SQLite database path on your plan. Separate from RAG:
these commands generate SELECT statements and return rows. Writes and DDL are refused.
Uses Ollama when available; otherwise a small demo mapper covers the shoe-company sample.

` +
        cmd(
          "tfai sql schema",
          `Prints tables and columns for the SQLite file on this workspace plan.
Requires a workspace with a SQLite connector (filePath). Does not change the database.`,
        ) +
        cmd(
          'tfai sql ask "…"',
          `Turns a natural-language question into a SELECT, runs it, and prints the rows.
Example: tfai sql ask "How many stores are there?"
Needs the same SQLite path as sql schema. Prefer Ollama (qwen2.5-coder:7b) for
schema-grounded SQL; falls back to a deterministic mapper for common shoe-company
questions when the model is offline.`,
        ),
    ),
  );

  sections.push(
    block(
      "RAG flags (ingest and demo)",
      `When you omit --source in an interactive terminal, tfai prompts you to pick
a source with friendly labels ("Sample files" vs "Shoe-company database").

` +
        flag(
          "--source files",
          `Use markdown and text policy files. Default path is samples/rag
(returns, shipping, gift cards, hours). Pass an optional folder path after
the subcommand to point at your own .md/.txt set.`,
        ) +
        flag(
          "--source sqlite",
          `Use a SQLite database turned into plain-language passages for Q&A
(customers, products, orders, stores). Default path is
samples/shoe-company/shoe-company.db. Pass an optional .db path to use
another compatible file. Run "npm run seed:shoes" first if the sample DB
is missing.`,
        ) +
        flag(
          "--source <alias>",
          `Also accepted: file, docs, md → files; db, database, shoe, shoes → sqlite.`,
        ),
    ),
  );

  sections.push(
    block(
      "Related npm scripts (not tfai subcommands)",
      cmd(
        "npm run seed:shoes",
        `Rebuilds the sample shoe-company SQLite database under samples/shoe-company/.
Stable fake data for demos and for "tfai rag … --source sqlite".
Same as: node samples/shoe-company/seed.mjs`,
      ) +
        cmd(
          "npm run rag:demo",
          `Shortcut for "tfai rag demo" via the project scripts.`,
        ) +
        cmd(
          "npm run tfai -- <command>",
          `Runs the CLI from this repo without a global install.
Example: npm run tfai -- plan`,
        ),
    ),
  );

  sections.push(
    block(
      "Notes",
      `• Run commands from the business project folder so .tfai/ is written there.
• Do not run setup from your home directory; tfai refuses that for safety.
• Secrets stay local; plan/dashboard/test/rag output should not print pasted keys.`,
    ),
  );

  return sections.join("\n").trimEnd() + "\n";
}

/** Short usage blurb for error paths; points at the full guide. */
export function usage(): string {
  return `ToolFuse

Data management and analytics — ETL, database config, query, and RAG (Ask documents showcase).

Quick commands
  tfai                 Start or update your plan
  tfai plan            Show what is connected and what is waiting
  tfai dashboard       Local browser (ETL · database · query · Ask documents)
  tfai gmail triage    Sort inbox conversations by intent
  tfai gmail digest    Brief for the last 24 hours
  tfai gmail radar     Follow-ups and local reply suggestions
  tfai test            Check that keys on file actually work
  tfai catalog         List databases, software, and services
  tfai rag demo        Showcase local Q&A demo (needs Ollama)
  tfai sql schema      Show SQLite tables on your plan
  tfai sql ask "…"     Natural language → SQL → rows
  tfai help            Full guide for every command and flag

Flags
  -h, --help           Same as tfai help

For complete explanations: tfai help
`;
}
