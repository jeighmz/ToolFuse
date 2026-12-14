#!/usr/bin/env node
import * as p from "@clack/prompts";
import { parseArgs } from "node:util";
import {
  buildPalette,
  connectAutomationProvider,
  listAutomations,
  parseAutomationGraph,
  saveAutomation,
  templatesFor,
} from "./automation.js";
import { dryRunGraph } from "./automation-run.js";
import { loadCatalog } from "./catalog.js";
import { inferencePublic, saveInferenceKeys } from "./inference.js";
import { renderTestReport, runTests } from "./check.js";
import { renderDashboard } from "./dashboard.js";
import { renderDashboardHtml } from "./dashboard-html.js";
import { loadDashboardSchema, saveStructuredDatabase } from "./db-config.js";
import { askActiveStructured, runActiveStructured } from "./sql-search.js";
import { UserError } from "./errors.js";
import { serveAndOpenHtml } from "./open.js";
import { renderCatalog, renderPlan, renderRefresh } from "./plan.js";
import { renderHelp, usage as shortUsage } from "./help.js";
import { askQuestion, ingestDocuments, renderAskResult } from "./rag.js";
import { loadRagIndex, ragIndexPath } from "./rag-store.js";
import { refreshCatalog } from "./refresh.js";
import { loadRefresh, loadWorkspace, saveDashboardHtml, saveTestReport } from "./store.js";
import { runRawSql } from "./raw-sql.js";
import {
  askWithSql,
  inspectSchema,
  renderSchemaText,
  renderSqlAskResult,
  resolveSqlitePath,
} from "./text-to-sql.js";
import type { ProviderRefresh, RefreshReport } from "./types.js";
import { runWizard } from "./wizard.js";
import {
  loadPaymentSnapshot,
  loginPayment,
  paymentApiBody,
  paymentView,
  pullPayments,
  signOutPayment,
} from "./payments.js";
import { getActiveVectorStorePublicInfo, listRegisteredVectorStores } from "./vector-store-config.js";
import { connectVectorStoreFromInput, disconnectVectorStore } from "./vector-store-connect.js";
import { ingestDocumentsToActiveElasticsearch } from "./rag-ingest-es.js";

/** Short blurb for error paths; full guide is renderHelp(). */
export function usage(): string {
  return shortUsage();
}

async function runPlan(cwd: string): Promise<void> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  const text = renderPlan(workspace, loadCatalog(), await loadRefresh(cwd));
  if (!process.stdout.isTTY) {
    console.log(text);
    return;
  }
  p.intro("terraform4ai · plan");
  p.note(text, workspace.name);
  p.outro("Next: tfai dashboard for a status board, or tfai test to check keys.");
}

async function runDashboard(cwd: string): Promise<void> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  const catalog = loadCatalog();
  const text = renderDashboard(workspace, catalog);
  const vectorStore = await getActiveVectorStorePublicInfo(cwd);
  const registeredStores = await listRegisteredVectorStores(cwd);
  const paymentSnapshot = await loadPaymentSnapshot(cwd);
  const savedAutomations = await listAutomations(cwd, catalog);
  const inference = await inferencePublic(cwd);
  const html = renderDashboardHtml(workspace, catalog, {
    vectorStore,
    registeredStores,
    paymentSnapshot,
    automations: { graphs: savedAutomations, inference },
  });
  const file = await saveDashboardHtml(cwd, html);
  const tty = Boolean(process.stdout.isTTY);

  if (!tty) {
    console.log(text);
    console.log(`Wrote ${file}`);
    return;
  }

  p.intro("terraform4ai · dashboard");
  p.note(text, "Status board");
  const { url, close } = await serveAndOpenHtml(html, {
    openBrowser: true,
    onAsk: async (question, askOptions) => {
      const result = await askQuestion({
        cwd,
        question,
        storeKind: askOptions?.storeKind,
      });
      return {
        answer: result.answer,
        sources: result.hits.map((hit) => hit.chunk.source),
        store: result.store,
      };
    },
    onVectorStoreStatus: async () => getActiveVectorStorePublicInfo(cwd),
    onVectorStoreConnect: async (input) => connectVectorStoreFromInput(cwd, input),
    onVectorStoreDisconnect: async () => disconnectVectorStore(cwd),
    onRagIngest: async (input) => {
      const files = (input.files ?? []).map((file) => ({
        fileName: file.fileName,
        contentType: file.contentType,
        bytes: Buffer.from(file.contentBase64, "base64"),
      }));
      return ingestDocumentsToActiveElasticsearch({
        cwd,
        url: input.url,
        files,
      });
    },
    onSqlSchema: async () => loadDashboardSchema(cwd),
    onDatabaseConnect: async (body) => {
      const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
      const providerId = typeof record.providerId === "string" ? record.providerId : "";
      const fieldsRaw = record.fields;
      const fields =
        typeof fieldsRaw === "object" && fieldsRaw !== null && !Array.isArray(fieldsRaw)
          ? Object.fromEntries(
              Object.entries(fieldsRaw as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : {};
      return saveStructuredDatabase(cwd, { providerId, fields });
    },
    onSqlAsk: async (question) => {
      const result = await askActiveStructured({ cwd, question });
      return {
        sql: result.sql,
        columns: result.columns,
        rows: result.rows,
        answer: result.answer,
      };
    },
    onSqlRaw: async (sql) => {
      const result = await runActiveStructured({ cwd, sql });
      return {
        sql: result.sql,
        columns: result.columns,
        rows: result.rows,
      };
    },
    onPaymentRead: async () => {
      const current = await loadWorkspace(cwd);
      if (!current) throw new UserError("No plan yet. Run tfai to create one.");
      return paymentApiBody(paymentView(current, await loadPaymentSnapshot(cwd)));
    },
    onPaymentLogin: async (body) => paymentApiBody(await loginPayment({ cwd, catalog, body })),
    onPaymentPull: async () => paymentApiBody(await pullPayments({ cwd })),
    onPaymentLogout: async () => paymentApiBody(await signOutPayment(cwd)),
    onAutomation: async (request) => {
      if (request.op === "palette") {
        const current = await loadWorkspace(cwd);
        if (!current) throw new UserError("No plan yet. Run tfai to create one.");
        return { items: buildPalette(catalog, current, { ragReady: true }) };
      }
      if (request.op === "list") {
        const current = await loadWorkspace(cwd);
        if (!current) throw new UserError("No plan yet. Run tfai to create one.");
        return { graphs: await listAutomations(cwd, catalog), templates: templatesFor(current, catalog) };
      }
      if (request.op === "save") return saveAutomation(cwd, catalog, request.body);
      if (request.op === "dry-run") {
        const body = request.body;
        const raw =
          typeof body === "object" && body !== null && "graph" in body ? (body as { graph: unknown }).graph : body;
        return dryRunGraph({
          cwd,
          catalog,
          graph: parseAutomationGraph(raw, catalog),
          knowledge: async (kind, question) => {
            if (kind === "sql") {
              const result = await askActiveStructured({ cwd, question });
              return result.answer || result.sql;
            }
            const result = await askQuestion({ cwd, question });
            return result.answer;
          },
        });
      }
      if (request.op === "connect") return connectAutomationProvider(cwd, catalog, request.body, { ragReady: true });
      if (request.op === "inference-read") return inferencePublic(cwd);
      if (request.op === "inference-save") return saveInferenceKeys(cwd, request.body);
      throw new UserError("Unknown automation request.");
    },
  });
  p.log.success(`Opened the local dashboard at ${url}`);
  p.log.message(`Also saved a copy at ${file}`);
  p.outro("This page stays on your computer — nothing is published. Press Ctrl+C when you are done.");

  await new Promise<void>((resolve) => {
    const stop = (): void => resolve();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  await close();
}

async function runTest(cwd: string): Promise<void> {
  const workspace = await loadWorkspace(cwd);
  if (!workspace) throw new UserError("No plan yet. Run tfai to create one.");
  const catalog = loadCatalog();
  const tty = Boolean(process.stdout.isTTY);
  const spin = tty ? p.spinner() : null;
  if (tty) {
    p.intro("terraform4ai · test");
    p.log.message("Checking the tools on file. Each check is one safe read with your key. Nothing is changed.");
  }
  spin?.start("Checking tools on file");
  let report;
  try {
    report = await runTests(workspace, catalog, {}, (done, total, label) => {
      const message = `Checking ${label} (${done}/${total})`;
      if (spin) spin.message(message);
      else console.error(message);
    });
  } catch (err) {
    spin?.stop("Check stopped");
    throw err;
  }
  spin?.stop("Finished checking");
  await saveTestReport(cwd, report);
  const body = renderTestReport(report);
  if (tty) {
    p.note(body, workspace.name);
    p.outro(
      report.failed > 0
        ? "Some tools failed. Fix them, then run tfai test again. Results: .tfai/test-report.json"
        : "All clear. Results saved to .tfai/test-report.json",
    );
  } else {
    console.log(body);
    console.log("Wrote .tfai/test-report.json");
  }
  if (report.failed > 0) process.exitCode = 1;
}

function runCatalogList(): void {
  const text = renderCatalog(loadCatalog());
  if (!process.stdout.isTTY) {
    console.log(text);
    return;
  }
  p.intro("terraform4ai · catalog");
  p.note(text, "What you can connect");
  p.outro("Run tfai to pick from this list.");
}

async function runRagIngest(cwd: string, sourceDir: string | undefined): Promise<void> {
  const dir = sourceDir ?? "samples/rag";
  const tty = Boolean(process.stdout.isTTY);
  const spin = tty ? p.spinner() : null;
  if (tty) {
    p.intro("terraform4ai · rag ingest");
    p.log.message(
      `Building a local Q&A index from ${dir}. Uses Ollama on this machine — nothing leaves this computer.`,
    );
  }
  spin?.start("Reading documents");
  let result;
  try {
    result = await ingestDocuments({
      cwd,
      sourceDir: dir,
      onProgress: (message) => {
        if (spin) spin.message(message);
        else console.error(message);
      },
    });
  } catch (err) {
    spin?.stop("Indexing stopped");
    throw err;
  }
  spin?.stop(`Indexed ${result.chunkCount} passages from ${result.sources.length} files`);
  const body = [
    `Documents: ${result.sources.join(", ")}`,
    `Passages: ${result.chunkCount}`,
    `Answer model: ${result.chatModel}`,
    `Search model: ${result.embedModel}`,
    `Index: ${result.indexPath}`,
  ].join("\n");
  if (tty) {
    p.note(body, "Local Q&A index");
    p.outro('Next: tfai rag ask "What is the return window?"');
  } else {
    console.log(body);
  }
}

async function runRagAsk(cwd: string, question: string | undefined): Promise<void> {
  const q = question?.trim();
  if (!q) throw new UserError('Ask a question like: tfai rag ask "your question"');
  const tty = Boolean(process.stdout.isTTY);
  const spin = tty ? p.spinner() : null;
  if (tty) p.intro("terraform4ai · rag ask");
  spin?.start("Looking up documents");
  let result;
  try {
    result = await askQuestion({
      cwd,
      question: q,
      onProgress: (message) => {
        if (spin) spin.message(message);
        else console.error(message);
      },
    });
  } catch (err) {
    spin?.stop("Ask stopped");
    throw err;
  }
  spin?.stop("Answer ready");
  const body = renderAskResult(result);
  if (tty) {
    p.note(body, q);
    p.outro(`Answered with ${result.chatModel} · used your local index in .tfai/rag/`);
  } else {
    console.log(body);
  }
}

async function runRagInteractive(cwd: string): Promise<void> {
  const index = await loadRagIndex(cwd);
  if (!index) {
    throw new UserError(
      "No local Q&A index yet. Run tfai rag ingest samples/rag or tfai rag demo first.",
    );
  }
  if (!process.stdout.isTTY) {
    throw new UserError(
      'Interactive Q&A needs a terminal. Use tfai rag ask "your question" instead.',
    );
  }
  p.intro("terraform4ai · rag");
  p.log.message(
    `Local index ready (${index.chunks.length} passages, ${index.embedModel} + ${index.chatModel}). Ask a question, or press Ctrl+C to stop.`,
  );
  while (true) {
    const answer = await p.text({
      message: "Your question",
      placeholder: "What is the return window on boots?",
      validate: (value) => (value.trim() ? undefined : "Type a question, or cancel."),
    });
    if (p.isCancel(answer)) {
      p.cancel("Stopped.");
      return;
    }
    const spin = p.spinner();
    spin.start("Looking up documents");
    try {
      const result = await askQuestion({
        cwd,
        question: String(answer).trim(),
        onProgress: (message) => spin.message(message),
      });
      spin.stop("Answer ready");
      p.note(renderAskResult(result), String(answer).trim());
    } catch (err) {
      spin.stop("Ask stopped");
      throw err;
    }
  }
}

async function runRagDemo(cwd: string): Promise<void> {
  const sample = "samples/rag";
  const question = "What is the return window for unworn boots, and do gift cards expire?";
  const tty = Boolean(process.stdout.isTTY);
  const spin = tty ? p.spinner() : null;
  if (tty) {
    p.intro("terraform4ai · rag demo");
    p.log.message("Index the sample docs, then answer one question — all on this machine with Ollama.");
  }
  spin?.start("Indexing sample docs");
  let ingest;
  try {
    ingest = await ingestDocuments({
      cwd,
      sourceDir: sample,
      onProgress: (message) => {
        if (spin) spin.message(message);
        else console.error(message);
      },
    });
  } catch (err) {
    spin?.stop("Indexing stopped");
    throw err;
  }
  spin?.stop(`Indexed ${ingest.chunkCount} passages`);

  spin?.start("Asking sample question");
  let result;
  try {
    result = await askQuestion({
      cwd,
      question,
      onProgress: (message) => {
        if (spin) spin.message(message);
        else console.error(message);
      },
    });
  } catch (err) {
    spin?.stop("Ask stopped");
    throw err;
  }
  spin?.stop("Answer ready");

  const body = [
    `Q: ${question}`,
    "",
    renderAskResult(result),
    "",
    `Index: ${ingest.indexPath}`,
    `Models: ${ingest.chatModel} + ${ingest.embedModel}`,
  ].join("\n");
  if (tty) {
    p.note(body, "Local Q&A");
    p.outro(`Demo finished. Ask again anytime with tfai rag ask "…". Index: ${ragIndexPath(cwd)}`);
  } else {
    console.log(body);
  }
}

async function runSqlSchema(cwd: string): Promise<void> {
  const tty = Boolean(process.stdout.isTTY);
  if (tty) p.intro("terraform4ai · sql schema");
  const dbPath = await resolveSqlitePath({ cwd });
  const schema = inspectSchema(dbPath);
  const body = renderSchemaText(schema);
  if (tty) {
    p.note(body, "SQLite schema");
    p.outro('Next: tfai sql ask "How many stores are there?"');
  } else {
    console.log(body);
  }
}

async function runSqlAsk(cwd: string, question: string | undefined): Promise<void> {
  const q = question?.trim();
  if (!q) throw new UserError('Ask a question like: tfai sql ask "How many stores are there?"');
  const tty = Boolean(process.stdout.isTTY);
  const spin = tty ? p.spinner() : null;
  if (tty) p.intro("terraform4ai · sql ask");
  spin?.start("Turning your question into SQL");
  let result;
  try {
    result = await askWithSql({
      cwd,
      question: q,
      onProgress: (message) => {
        if (spin) spin.message(message);
        else console.error(message);
      },
    });
  } catch (err) {
    spin?.stop("Ask stopped");
    throw err;
  }
  spin?.stop("Query finished");
  const body = renderSqlAskResult(result);
  if (tty) {
    p.note(body, q);
    p.outro("Read-only SELECT against the SQLite path on your plan.");
  } else {
    console.log(body);
  }
}

async function runRefresh(cwd: string, providerId: string | undefined): Promise<void> {
  const catalog = loadCatalog();
  const tty = Boolean(process.stdout.isTTY);
  const spin = tty ? p.spinner() : null;
  if (tty) p.intro("terraform4ai · catalog refresh");
  spin?.start("Reading public docs");
  let report: RefreshReport;
  let fetched: ProviderRefresh[];
  try {
    ({ report, fetched } = await refreshCatalog({
      catalog,
      cwd,
      providerId,
      onProgress: (done, total, label) => {
        const message = `Reading ${label} (${done}/${total})`;
        if (spin) spin.message(message);
        else console.error(message);
      },
    }));
  } catch (err) {
    spin?.stop("Catalog check stopped");
    throw err;
  }
  spin?.stop("Catalog check finished");
  const body = renderRefresh(report);
  if (tty) {
    p.note(body, "Public docs");
    p.outro("Saved to .tfai/catalog-refresh.json. Run tfai plan to see it on your plan.");
  } else {
    console.log(body);
    console.log("Wrote .tfai/catalog-refresh.json");
  }
  const offline =
    fetched.length > 0 && fetched.every((result) => result.status === "unreachable" && result.httpStatus === null);
  if (offline) {
    throw new UserError(
      "Could not reach any provider docs. The report was saved. Try again when you are online.",
    );
  }
}

async function main(): Promise<void> {
  let positionals: string[] = [];
  let help = false;
  try {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      options: { help: { type: "boolean", short: "h", default: false } },
      allowPositionals: true,
      strict: true,
    });
    positionals = parsed.positionals;
    help = parsed.values.help;
  } catch (err) {
    console.error(err instanceof Error ? err.message : "Invalid arguments.");
    console.error();
    console.error(usage());
    process.exitCode = 1;
    return;
  }

  if (help || positionals[0] === "help") {
    if (positionals[0] === "help" && positionals.length > 1) {
      console.error("tfai help does not take arguments. Try: tfai help");
      process.exitCode = 1;
      return;
    }
    console.log(renderHelp());
    return;
  }

  const command = positionals[0] ?? "onboard";
  const cwd = process.cwd();
  try {
    if (command === "onboard") {
      if (positionals.length > 1) throw new UserError("tfai does not take arguments. Run tfai by itself to start.");
      await runWizard(cwd);
      return;
    }
    if (command === "plan") {
      if (positionals.length > 1) throw new UserError("tfai plan does not take arguments.");
      await runPlan(cwd);
      return;
    }
    if (command === "dashboard") {
      if (positionals.length > 1) throw new UserError("tfai dashboard does not take arguments.");
      await runDashboard(cwd);
      return;
    }
    if (command === "test") {
      if (positionals.length > 1) throw new UserError("tfai test does not take arguments.");
      await runTest(cwd);
      return;
    }
    if (command === "catalog") {
      const sub = positionals[1];
      if (!sub) {
        runCatalogList();
        return;
      }
      if (sub === "refresh") {
        if (positionals.length > 3) {
          throw new UserError("Try: tfai catalog refresh   or   tfai catalog refresh <tool>");
        }
        await runRefresh(cwd, positionals[2]);
        return;
      }
      throw new UserError(`Unknown catalog command "${sub}". Try tfai catalog or tfai catalog refresh.`);
    }
    if (command === "rag") {
      const sub = positionals[1];
      if (!sub) {
        await runRagInteractive(cwd);
        return;
      }
      if (sub === "ingest") {
        if (positionals.length > 3) throw new UserError("Try: tfai rag ingest   or   tfai rag ingest <folder>");
        await runRagIngest(cwd, positionals[2]);
        return;
      }
      if (sub === "ask") {
        const question = positionals.slice(2).join(" ").trim();
        if (!question) throw new UserError('Ask a question like: tfai rag ask "your question"');
        await runRagAsk(cwd, question);
        return;
      }
      if (sub === "demo") {
        if (positionals.length > 2) throw new UserError("tfai rag demo does not take arguments.");
        await runRagDemo(cwd);
        return;
      }
      throw new UserError(
        `Unknown rag command "${sub}". Try tfai rag, tfai rag ingest, tfai rag ask, or tfai rag demo.`,
      );
    }
    if (command === "sql") {
      const sub = positionals[1];
      if (!sub) {
        throw new UserError('Try: tfai sql schema   or   tfai sql ask "your question"');
      }
      if (sub === "schema") {
        if (positionals.length > 2) throw new UserError("tfai sql schema does not take arguments.");
        await runSqlSchema(cwd);
        return;
      }
      if (sub === "ask") {
        const question = positionals.slice(2).join(" ").trim();
        if (!question) throw new UserError('Ask a question like: tfai sql ask "How many stores are there?"');
        await runSqlAsk(cwd, question);
        return;
      }
      throw new UserError(`Unknown sql command "${sub}". Try tfai sql schema or tfai sql ask.`);
    }
    throw new UserError(`Unknown command "${command}".\n\n${usage()}`);
  } catch (err) {
    if (err instanceof UserError) {
      console.error(err.message);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Something went wrong.");
  process.exitCode = 1;
});
