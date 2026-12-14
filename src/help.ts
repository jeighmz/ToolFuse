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

  sections.push(`terraform4ai — help

Ramp AI onto the software a small business already runs.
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
        tldrLine("tfai dashboard", "Terminal + local browser board"),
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
and which AI services to stage. Keys you paste stay on this machine in
.tfai/workspace.json. Nothing goes live until a later apply step.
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
          `Shows the same bundle status (RAG, Agents, Inbox) in the terminal, then
opens a local browser page on this computer at http://127.0.0.1:… and
saves a copy as .tfai/dashboard.html. Nothing is published to the internet.
Payment analytics sits above the ETL workspace: sign in to Stripe, Square,
or Shopify on that page, or stay signed in when the wizard already saved
that key. Figures come from payments pulled onto this machine.
Automations is its own tab. This beta only looks things up: ask your records
or ask your tables. It does not send mail, place a call, or charge a card.
Leave the terminal open while you look; press Ctrl+C to stop the local page.
Requires a workspace from "tfai" first.`,
        ) +
        cmd(
          "tfai test",
          `Checks whether the keys already on file actually work: opens a short
database connection, asks Stripe or Twilio for a safe account read, and so on.
AI services pass only when the tools they need also pass. Writes
.tfai/test-report.json without secret values. Exit code 1 if something failed.
Uses your keys for one read each — it does not scrape dashboards for credentials.
Requires a workspace from "tfai" first.`,
        ),
    ),
  );

  sections.push(
    block(
      "Catalog",
      cmd(
        "tfai catalog",
        `Lists the databases, business software, and AI services terraform4ai knows
about — the menu the wizard offers. Read-only; does not need a workspace.`,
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
      "Local Q&A (RAG)",
      `All "tfai rag …" commands talk to Ollama on this machine only after models
are pulled. The index lives under .tfai/rag/. First-time model downloads need
network; after that, ask/demo can run offline.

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
including raw chunk text beside vectors.`,
        ) +
        cmd(
          "tfai rag ask \"…\"",
          `Asks one question using the local index and llama3.2:3b via Ollama.
Retrieves the closest passages, then answers only from that context.
Needs a prior ingest and Ollama running with the chat and embed models pulled.`,
        ) +
        cmd(
          "tfai rag demo",
          `One-shot demo: ingest a sample source, then ask a sample question.
Use --source to choose sample files vs the shoe-company SQLite database
(see flags below). Good first run after "ollama pull".`,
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
  return `terraform4ai

Ramp AI onto the software a small business already runs.

Quick commands
  tfai                 Start or update your plan
  tfai plan            Show what is connected and what is waiting
  tfai dashboard       Terminal + local browser status board
  tfai test            Check that keys on file actually work
  tfai catalog         List databases, software, and services
  tfai rag demo        Local Q&A demo (needs Ollama)
  tfai sql schema      Show SQLite tables on your plan
  tfai sql ask "…"     Natural language → SQL → rows
  tfai help            Full guide for every command and flag

Flags
  -h, --help           Same as tfai help

For complete explanations: tfai help
`;
}
