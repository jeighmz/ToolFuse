import type { AutomationGraph, PaletteItem } from "./automation.js";
import type { InferencePublic } from "./inference.js";

export type AutomationPageBoot = {
  items: PaletteItem[];
  templates: AutomationGraph[];
  graphs: AutomationGraph[];
  inference: InferencePublic;
};

export function automationStyles(): string {
  return `
    .lookup-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.85rem;
    }
    .lookup-card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 0.9rem 1rem 1rem;
    }
    .lookup-card h3 { margin: 0 0 0.35rem; font-size: 1rem; }
    .lookup-card p { margin: 0 0 0.75rem; color: var(--muted); font-size: 0.88rem; }
    .lookup-card textarea {
      width: 100%;
      min-height: 5rem;
      margin: 0 0 0.55rem;
      padding: 0.55rem 0.7rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--text);
      font: inherit;
      resize: vertical;
    }
    .lookup-card button {
      margin: 0;
      padding: 0.45rem 0.8rem;
      border: 1px solid var(--border);
      border-radius: 2px;
      background: var(--bg-elevated);
      color: var(--text);
      font: inherit;
      font-weight: 700;
      cursor: pointer;
    }
    .lookup-card button:hover { border-color: var(--orange); }
    .lookup-out {
      margin: 0.75rem 0 0;
      color: var(--text);
      font-size: 0.9rem;
      white-space: pre-wrap;
    }
    @media (max-width: 800px) {
      .lookup-grid { grid-template-columns: 1fr; }
    }
  `;
}

/** Beta hub: two lookups. No canvas, arrows, or multi-step jobs. */
export function renderAutomationsSection(_boot: AutomationPageBoot): string {
  return `<header class="section-head" data-row="automations-title">
  <div>
    <p class="eyebrow">Automations</p>
    <h2>Lookups</h2>
    <p class="section-deck">This beta only looks things up. Ask your records or ask your tables. It does not send mail, place a call, or charge a card.</p>
  </div>
  <p class="gloss"><span class="pill">Beta</span></p>
</header>
<div class="lookup-grid" data-row="automations-workspace">
  <section class="lookup-card" aria-label="Ask records">
    <h3>Ask records</h3>
    <p>One question against the document index on this machine.</p>
    <form id="lookup-records-form" action="/api/rag/ask" method="post">
      <label class="rag-label" for="lookup-records-q">Question</label>
      <textarea id="lookup-records-q" name="question" required placeholder="What is the return policy?"></textarea>
      <button type="submit">Look up</button>
    </form>
    <p id="lookup-records-out" class="lookup-out" role="status" hidden></p>
  </section>
  <section class="lookup-card" aria-label="Ask tables">
    <h3>Ask tables</h3>
    <p>One question against the database on this plan. Reads only.</p>
    <form id="lookup-tables-form" action="/api/sql/ask" method="post">
      <label class="rag-label" for="lookup-tables-q">Question</label>
      <textarea id="lookup-tables-q" name="question" required placeholder="How many stores are there?"></textarea>
      <button type="submit">Look up</button>
    </form>
    <p id="lookup-tables-out" class="lookup-out" role="status" hidden></p>
  </section>
</div>`;
}

export function automationClientScript(): string {
  return `(function () {
    function wire(formId, inputId, outId, url) {
      var form = document.getElementById(formId);
      var input = document.getElementById(inputId);
      var out = document.getElementById(outId);
      if (!form || !input || !out) return;
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var question = input.value.trim();
        if (!question) return;
        out.hidden = false;
        out.textContent = "Looking up…";
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ question: question })
        }).then(function (res) {
          return res.json().then(function (data) { return { ok: res.ok, data: data }; });
        }).then(function (result) {
          if (!result.ok) {
            out.textContent = (result.data && result.data.error) || "Lookup failed.";
            return;
          }
          out.textContent = result.data.answer || result.data.sql || "No answer.";
        }).catch(function () {
          out.textContent = "Lookup needs the local dashboard server.";
        });
      });
    }
    wire("lookup-records-form", "lookup-records-q", "lookup-records-out", "/api/rag/ask");
    wire("lookup-tables-form", "lookup-tables-q", "lookup-tables-out", "/api/sql/ask");
  })();`;
}
