# Local Q&A demo (on this machine)

This folder is a tiny document set for a **fully local** Q&A demo. After models are pulled once, indexing and questions talk only to Ollama on `127.0.0.1` — no cloud APIs.

## Models (why these)

| Role | Ollama model | Why |
| --- | --- | --- |
| Chat / answer | `llama3.2:3b` | Small instruct model (~2GB quantized). Strong enough for short policy Q&A, light enough for an 8GB edge box. |
| Embeddings | `nomic-embed-text` | Local retrieval embedding via Ollama. Built for semantic search; no OpenAI key. |

Ollama is preferred over raw llama.cpp here because one daemon serves both chat and embeddings, model pulls are one command, and the demo stays a short terminal sequence.

**Vector store:** a JSON index under `.tfai/rag/index.json` (chunk text + float embeddings, cosine top‑k). No Chroma, no cloud vector DB — intentional for a minimal edge footprint.

## One-time setup (needs network)

```bash
# From the ToolFuse repo root
npm install

# Install Ollama from https://ollama.com if needed, then:
ollama serve          # if it is not already running
ollama pull llama3.2:3b
ollama pull nomic-embed-text
```

## End-to-end demo (offline after pulls)

```bash
npm run rag:demo
```

Same thing via the CLI:

```bash
npm run tfai -- rag demo
```

Or step by step:

```bash
npm run tfai -- rag ingest samples/rag
npm run tfai -- rag ask "What is the return window for unworn boots?"
npm run tfai -- rag          # interactive questions
```

The index is written to `.tfai/rag/` in the current working directory (mode `0700` / files `0600`, same privacy pattern as the rest of tfai).

## Dashboard (Ask documents showcase)

After ingest or `rag demo`, run `npm run tfai -- dashboard` from the same folder and use **query workspace → Ask documents**. Connect remote stores or drag-and-drop more files from the **ETL loading workspace** above the query panels.

## If Ollama is missing

`tfai rag` fails with a plain-language message: install and start Ollama, pull the two models above, then try again. Nothing is sent to the public internet when you ask a question.
