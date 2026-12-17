# Validation OS

**An evidence ledger for founders before product-market fit.**
Find out if your idea already exists anywhere in the world and how those companies' journeys went. Then test what must be true, with cited evidence for *and against*. The founder makes every decision.

> AI should not think for founders. It should free them to think better.

Built for the *AI Agents for Founders Challenge, HETIC 2026*. Runs **only on free-tier / open-weight models**. Zero npm dependencies.

---

## Why

A founder's first big risk is building something that already exists, or that nobody needs. Validating an idea properly takes **20–40 hours** of desk research: finding competitors in every market, reading their history, digging through forums for real pain, and synthesizing it all. Founders usually do it badly. They search for confirmation, count compliments as validation, and never write down what would prove them wrong.

Validation OS automates the research and **structures the judgment**, without making it.

## What it does (5 steps, 4 human checkpoints)

| # | Step | Agent does | Human decides |
|---|------|-----------|---------------|
| 1 | **Idea** | n/a | Describes the idea, customer and target market |
| 2 | **Precedent Scout** | Finds the nearest existing companies **worldwide** (direct rivals, the same model in other countries, failed attempts), verifies each one on Wikipedia, Wikidata and the App Store, scans who is live in 10+ markets, and rebuilds the **dated journey** of the nearest ones (founding, funding, metrics, IPO or shutdown), with every event quoted from a source. Gives a verdict: `already_solved` · `crowded_with_gaps` · `proven_elsewhere` · `novel_unproven`. | ◆ **If the idea is already solved or crowded, the founder must write why they will win.** A skeptical-investor agent rates how easily rivals could copy that edge. The founder must answer before continuing. |
| 3 | **Assumption map** | Splits the idea into falsifiable assumptions (desirability, viability, feasibility, differentiation) and turns precedent lessons into assumptions (e.g. a competitor's churn crisis becomes "customers stay > 3 months") | ◆ **The founder edits, ranks, selects up to 5, and pre-commits a kill criterion and kill line for each, before seeing any evidence.** Research is refused until this is done. |
| 4 | **Evidence swarm** | Plans **confirming and disconfirming** searches. Collects from Hacker News, Stack Exchange, the founder's own interviews (plus Reddit and web if keys are given). Extracts verbatim quotes, classifies the signal (behaviour vs. opinion), **verifies every quote in code**, and writes the skeptic's case against each assumption. | ◆ **The founder accepts, rejects or re-reads each item.** Only accepted evidence moves confidence. |
| 5 | **Decision** | Checks the decision against the founder's own rules and writes the memo and next interview script | ◆ **The founder writes GO / PIVOT / KILL and the reasons first.** The agent never recommends a verdict. |

## Architecture

```mermaid
flowchart TD
    U[Founder: idea + market] --> C

    subgraph S1[Precedent Scout]
      C[Concept agent LLM<br/>candidates worldwide] --> V{Verifier code<br/>Wikipedia · Wikidata · App Store}
      V -->|verified| J[Journey agent LLM<br/>events from article text only]
      V -->|not found| UV[labelled 'unverified']
      J --> QV{Quote check code}
      QV -->|quote not in source| D1[dropped + counted]
      M[Market scan code<br/>App Store × 10 countries] --> R
      QV --> R[Verdict agent LLM]
      R --> G{Guardrail rules<br/>saturation score}
    end

    G --> H0[◆ Founder: differentiation]
    H0 --> CH[Skeptical investor agent] --> H0b[◆ Founder responds]
    H0b --> MAP[Assumption mapper LLM]
    MAP --> H1[◆ Founder: select, edit,<br/>pre-commit kill criteria]

    subgraph S3[Evidence swarm]
      P[Query planner LLM<br/>confirm + disconfirm] --> COL[Collectors code<br/>HN · Stack Exchange · interviews · Reddit* · web*]
      COL --> EX[Extractor LLM<br/>verbatim quote, stance, signal]
      EX --> SR{Strength rule code<br/>behaviour = strong, opinion = weak}
      SR --> QV2{Quote check code}
      QV2 -->|hallucinated| D2[discarded + counted]
      QV2 --> SK[Skeptic agent LLM]
    end

    H1 --> P
    SK --> H2[◆ Founder: accept / reject / re-read each item]
    H2 --> CE[Confidence engine code<br/>prior → log-odds, asymmetric weights]
    CE --> H3[◆ Founder: GO / PIVOT / KILL + reasons]
    H3 --> MM{Consistency check code<br/>vs own kill lines, bias signals}
    MM --> MEMO[Memo + interview script LLM<br/>forbidden to recommend]
```

`*` optional, needs a free key. All LLM calls go through one client with a **provider fallback chain** (Groq gpt-oss-120b → Groq Qwen → Gemini → OpenRouter `:free` → local Ollama; quotas are per model, so a rate limit routes the call to the next model), JSON repair, a response cache, and token accounting.

**Design principle: the LLM proposes, code verifies, the human decides.** Everything that shapes a decision (verification, signal strength, confidence, saturation score, consistency check) is deterministic code that anyone can read in [`src/confidence.js`](src/confidence.js) and [`src/util.js`](src/util.js).

## Quick start (free, ~3 minutes)

Requirements: **Node.js 22+**. No `npm install` needed (zero dependencies).

```bash
git clone <this repo> && cd validation-os
cp .env.example .env
# put ONE free key in .env, e.g. GROQ_API_KEY (https://console.groq.com/keys)
#   or GEMINI_API_KEY (https://aistudio.google.com/apikey)
#   or run fully locally with Ollama: OLLAMA_MODEL=qwen2.5:14b
npm start
# open http://localhost:3000
```

Click one of the example ideas to see a full run.

### Tests

```bash
npm test          # unit tests: quote verifier, JSON repair, confidence engine, consistency checks
npm run test:e2e  # full pipeline against the REAL public sources, with a mock LLM that deliberately
                  # hallucinates quotes, events and a wrong verdict, to prove the guardrails catch them
```

## AI Disclosure Statement

| Model / tool | Provider | Role in the agent | Plan |
|---|---|---|---|
| gpt-oss-120b (open-weight, OpenAI) | Groq | All LLM agents (first choice), low reasoning effort | Free tier |
| Qwen 3.8 27B (open-weight, Alibaba) | Groq | Automatic second model when the first hits its per-minute limit | Free tier |
| Gemini 2.5 Flash | Google AI Studio | Automatic fallback when Groq is rate-limited | Free tier |
| Llama 3.3 70B Instruct `:free` | OpenRouter | Optional fallback. The app **refuses** any non-`:free` model | Free model |
| Any Ollama model (e.g. Qwen 2.5) | Local | Optional, fully offline LLM | Open-weight, local |
| Wikipedia, Wikidata, Apple iTunes Search, HN Algolia, Stack Exchange APIs | Public | Data sources (no AI) | Free, keyless |
| Reddit API, Tavily | Optional | Extra evidence sources | Free tiers |

**Measured usage per full run** (real run, 3 assumptions tested): **~35–45 LLM calls, ~50–65k tokens, about 4–5 minutes**, mostly spent on evidence extraction and on waiting out free-tier per-minute limits. Groq's free tier gives each model about 8k tokens/minute and about 100 requests/day, so one key supports about 2–3 full runs a day. Adding a free Gemini key as a fallback raises that. Every run shows the exact numbers in the header, broken down by agent and provider. Identical re-runs come from the cache at 0 tokens.

**AI-assisted building:** the code was written with the help of Claude Code (Anthropic). That's only a development tool: the agent's **runtime** uses only the free models listed above.

## Time-Saved Report

| Task | By hand | With Validation OS |
|---|---|---|
| Find and research ~10 precedents worldwide (what they do, founding, funding, outcome) | ~10 min each → **~100 min** | ~1–2 min agent run |
| Check who is live in 10 markets | ~4 min each → **~40 min** | included |
| Find, read and annotate ~25 forum threads per assumption × 4 | ~1.5 min per doc → **~150 min** | ~2–4 min agent run |
| Synthesis into a memo and interview script | **~60 min** | ~30 s |
| **Total** | **≈ 5.8 hours** | **≈ 5 min of agent time + 20–30 min of founder review** |

The founder's review time is **not** counted as saved: that's the part that should stay human. The app calculates this estimate for each project from its real counts (precedents, markets, documents) on the Decision page. *Method: per-item baselines are estimates. TODO before submission: time the manual process on 2 sample ideas and replace these numbers with the measurements.*

## Human Judgment by design

- **The agent never decides.** It's forbidden to recommend go/pivot/kill. The founder writes the decision and the reasons first.
- **Pre-registration.** Kill criteria and kill lines are required *before* the evidence is seen, so the founder can't move the goalposts later.
- **Forced confrontation with reality.** If the idea already exists, the founder can't continue without writing a differentiation and answering a skeptic's challenge.
- **Direct vs. proxy evidence.** Evidence about exactly your claim is marked "direct". Indirect evidence (same customer, same behaviour, existing alternatives) is marked "proxy" and counts 60%.
- **Anti-confirmation-bias mechanics:** disconfirming searches run on purpose; counter-evidence is shown first; it weighs more than supporting evidence (−1.2 vs +0.9 log-odds); opinions and compliments are always "weak"; repeats have diminishing returns.
- **Your own bias, flagged.** The consistency check points out when a decision contradicts the founder's own kill line, when evidence was never reviewed, when only supporting evidence was accepted, when all evidence comes from one source, or when the founder rejected far more counter-evidence than supporting evidence.
- **Transparent confidence.** A simple, documented formula, with the founder's prior visible on the gauge, plus a "what if you accepted everything pending" marker.

## Responsible AI

- **Data used:** only public data (Wikipedia, Wikidata, App Store metadata, public Hacker News and Stack Exchange posts) and the interview text the founder pastes. No scraping of sites that block bots, and an honest User-Agent on every request.
- **Privacy:** projects are stored as local JSON files in `data/`. Interview transcripts are sent only to the LLM provider the founder configured. With Ollama, nothing leaves the machine. Anonymize transcripts before pasting them into a cloud provider. No API key is ever stored in the repo.
- **Hallucination control:** every quote and timeline event is checked against its source document by code, and failures are discarded and counted in the UI. Companies that can't be verified are labelled "unverified (model memory)". A rule-based guardrail can override the model's verdict.
- **Known limitations and bias:**
  - Hacker News and Stack Exchange skew toward tech-savvy, English-speaking, Western users. The skeptic agent states this source bias for each assumption, and the app pushes founders toward interviews.
  - Wikipedia covers famous companies better than small or non-Western ones, so precedents from emerging markets may show up as "unverified".
  - App Store keyword search can include unrelated apps, and rating counts are only a rough traction proxy.
  - Free-tier rate limits can slow runs. The app waits or switches provider automatically.
  - The confidence formula is a structured heuristic, not a statistical probability.
- **Failure cases:** if every LLM provider is down, the step fails with a clear message and nothing is half-written. If a source fails, it's skipped and logged. If no evidence is found, the app says so explicitly, because silence is information too.

## Project structure

```
server.js                 HTTP API + job runner + SSE live progress (no framework)
src/llm.js                provider fallback chain, JSON repair, cache, token accounting
src/confidence.js         deterministic confidence + consistency checks
src/agents/precedents.js  Precedent Scout (concept, verify, market scan, journey, verdict, challenge)
src/agents/assumptions.js assumption mapper
src/agents/research.js    query planner, collectors, extractor, verifier, skeptic
src/agents/decision.js    consistency check, memo, Markdown export
src/sources/*             Wikipedia/Wikidata, App Store, HN, Stack Exchange, Reddit, Tavily
public/                   single-page UI (vanilla JS)
test/                     unit + e2e (mock LLM that tries to hallucinate)
```

License: MIT
