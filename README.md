# Validation OS

**Has your idea been done? Why hasn't it worked in your market yet? Should you build it?**
Validation OS is a team of AI agents that does the desk research behind idea validation, with every claim checked against a source. The founder makes every call.

> AI should not think for founders. It should free them to think better.

Built for the *AI Agents for Founders Challenge, HETIC 2026*. Runs **only on free-tier / open-weight models**. Zero npm dependencies.

- **Live demo:** https://validation-os-do3d.onrender.com (free hosting: the first load can take ~50 s while it wakes up; open the **Example** project to see a finished run instantly)
- **Demo video:** https://youtu.be/D-ePHl7Jg2s

---

## Why

A founder's first big risk is building something that already exists, or that nobody in their market needs. Checking properly takes **5–6 hours** of desk research: finding similar companies in every country, reading their history, working out why the model hasn't taken off locally, and digging through forums for real pain. Most founders do it badly: they search for confirmation, count compliments as validation, and never write down what would prove them wrong.

Validation OS automates the research and **structures the judgment**, without making it.

## What it does (5 steps, 4 human checkpoints)

| # | Step | The agents do | The founder decides |
|---|------|---------------|---------------------|
| 1 | **Idea** | n/a | Describes the idea, customer and target market |
| 2 | **Been done?** | Find the closest companies **worldwide**, verify each one on Wikipedia, Wikidata and the App Store, check who really operates in the founder's market, rebuild the dated history of the closest ones, and answer three questions: *Done elsewhere? Done in your market? How much competition?* Then the key one: **what has held this model back in your market so far** (e.g. "a part-time cook costs about the same as a meal-kit subscription"). | ◆ **If rivals already exist, the founder must write why they will win.** An investor-style agent rates how easily that edge could be copied; the founder must reply before continuing. |
| 3 | **What must be true** | Lists the assumptions the idea depends on, including the local barriers found in step 2, riskiest first, each with a suggested "drop if" rule | ◆ **The founder picks up to 5 and fixes a "drop if" rule and confidence line for each, before seeing any evidence.** Research is refused until this is done. |
| 4 | **Evidence** | Searches for evidence **for and against** each assumption (Hacker News, Stack Exchange, the founder's own interview notes), extracts verbatim quotes, **checks every quote word for word in code**, and writes "what could prove you wrong" for each assumption | ◆ **The founder counts or discards each quote.** Only counted evidence moves confidence. |
| 5 | **Decision** | Checks the decision against the founder's own rules, writes the memo and the next interview script | ◆ **The founder chooses GO / PIVOT / STOP and writes the reasons first.** The agent never recommends a choice. |

## Architecture

![Validation OS architecture](docs/architecture.png)

The same flow in detail:

```mermaid
flowchart TD
    U[Founder: idea + market] --> C

    subgraph S1["Step 2 · Been done?"]
      C[Concept agent LLM<br/>similar companies worldwide] --> V{Verifier code<br/>Wikipedia · Wikidata · App Store}
      V -->|verified| J[History agent LLM<br/>events from article text only]
      V -->|not found| UV[labelled 'unverified']
      J --> QV{Quote check code}
      QV -->|quote not in source| D1[dropped + counted]
      M[Market scan code<br/>App Store × 10 countries] --> R
      P2[Presence check code<br/>real local traction vs. store listing] --> R
      QV --> R[Verdict agent LLM<br/>+ why not in your market yet]
      R --> G{Guardrails code<br/>competition score · presence claims}
    end

    G --> H0[◆ Founder: how will you win?]
    H0 --> CH[Investor-style challenge agent] --> H0b[◆ Founder replies]
    H0b --> MAP[Assumption mapper LLM<br/>uses the local barriers]
    MAP --> H1[◆ Founder: pick, edit,<br/>set 'drop if' rules first]

    subgraph S3["Step 4 · Evidence"]
      P[Query planner LLM<br/>for + against] --> COL[Collectors code<br/>HN · Stack Exchange · interviews · Reddit* · web*]
      COL --> EX[Extractor LLM<br/>verbatim quote, stance, signal]
      EX --> SR{Strength rule code<br/>behaviour = strong, opinion = weak}
      SR --> QV2{Quote check code}
      QV2 -->|not in source| D2[discarded + counted]
      QV2 --> SK[Doubter agent LLM<br/>what could prove you wrong]
    end

    H1 --> P
    SK --> H2[◆ Founder: count / don't count each quote]
    H2 --> CE[Confidence engine code<br/>start → log-odds, asymmetric weights]
    CE --> H3[◆ Founder: GO / PIVOT / STOP + reasons]
    H3 --> MM{Consistency check code<br/>vs own rules, bias signals}
    MM --> MEMO[Memo + interview script LLM<br/>forbidden to recommend]
```

`*` optional, needs a free key. All LLM calls go through one client with a **provider fallback chain** (Groq gpt-oss-120b → Groq Qwen → Gemini → OpenRouter `:free` → local Ollama; quotas are per model, so a rate limit routes the call to the next model), JSON repair, a response cache, and token accounting.

**Design principle: the LLM proposes, code verifies, the human decides.** Everything that shapes a decision (verification, presence in a market, signal strength, confidence, competition score, consistency check) is deterministic code that anyone can read in [`src/confidence.js`](src/confidence.js), [`src/util.js`](src/util.js) and [`src/agents/precedents.js`](src/agents/precedents.js).

## Run it

### Locally (free, ~3 minutes)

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

### Hosted (free, Render)

1. On [render.com](https://render.com): **New → Blueprint**, pick this repo ([`render.yaml`](render.yaml) is already set up).
2. Paste your free `GROQ_API_KEY` (and optionally `GEMINI_API_KEY`) when asked. Keys live only in Render's settings, never in the repo.

The hosted version runs in **public demo mode** (`PUBLIC_DEMO=1`): each browser only sees its own projects, the shipped example is read-only, and AI runs are capped per visitor per day so one person can't use up the shared free quota. The free plan sleeps when idle, so the first visit can take ~50 seconds, and projects are cleared when the server restarts.

### Tests

```bash
npm test          # unit tests: quote verifier, JSON repair, confidence engine, presence rules, consistency checks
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

**Measured usage per full run** (real runs, 3–4 assumptions tested): **~35–45 LLM calls, ~50–70k tokens, about 4–5 minutes**, mostly spent on evidence extraction and on waiting out free-tier per-minute limits. Groq's free tier gives each model about 8k tokens/minute and about 100 requests/day, so one key supports a few full runs a day; a free Gemini key as fallback raises that. Every project shows its exact numbers in the header. Identical re-runs come from the cache at 0 tokens.

**AI-assisted building:** the code was written with the help of Claude Code (Anthropic). That's only a development tool: the agent's **runtime** uses only the free models listed above.

## Time-Saved Report

| Task | By hand (estimate) | With Validation OS |
|---|---|---|
| Find and research ~10 similar companies worldwide (what they do, founding, funding, outcome) | ~10 min each → **~100 min** | ~1–2 min agent run |
| Check who is live in 10 markets | ~4 min each → **~40 min** | included |
| Find, read and annotate ~25 forum threads per assumption × 4 | ~1.5 min per document → **~150 min** | ~2–4 min agent run |
| Synthesis into a memo and interview script | **~60 min** | ~30 s |
| **Total** | **≈ 5.8 hours** | **≈ 5 min of agent time + 20–30 min of founder review** |

The founder's review time is **not** counted as saved: that's the part that should stay human. The per-item baselines are our estimates of careful manual research, not lab measurements. The app recomputes this estimate for each project from its real counts (companies, markets, documents read) on the Decision page.

## Human Judgment by design

- **The agent never decides.** It's forbidden to recommend GO / PIVOT / STOP. The founder writes the decision and the reasons first.
- **Rules before evidence.** "Drop if" rules and confidence lines are required *before* the evidence is seen, so the founder can't move the goalposts later.
- **Forced confrontation with reality.** If the idea already exists, the founder can't continue without writing how they'll win and answering an investor-style challenge.
- **The local question, made explicit.** "Done elsewhere" isn't treated as proof. The app asks what has held the model back in the founder's market, and those barriers become assumptions the founder tests.
- **Anti-confirmation-bias mechanics:** searches *against* the idea run on purpose; counter-evidence is shown first and weighs more (−1.2 vs +0.9 log-odds); opinions and compliments always count as weak; indirect evidence counts 60%; repeats have diminishing returns.
- **Your own bias, flagged.** The consistency check points out when a decision contradicts the founder's own line, when evidence was never reviewed, when only supporting evidence was counted, when all evidence comes from one source, or when far more counter-evidence than supporting evidence was discarded.
- **Transparent confidence.** A simple, documented formula, with the founder's starting point visible on the gauge.

## Responsible AI

- **Data used:** only public data (Wikipedia, Wikidata, App Store metadata, public Hacker News and Stack Exchange posts) and the interview notes the founder pastes. Official APIs only, with an honest User-Agent on every request.
- **Privacy:** projects are stored as JSON files on the server. In the hosted demo each browser only lists its own projects. Interview notes are sent only to the configured LLM provider; with Ollama nothing leaves the machine. Anonymize transcripts before pasting them. No API key is ever stored in the repo.
- **Hallucination control:** every quote and history event is checked against its source by code; failures are discarded and counted in the UI. Companies that can't be verified are labelled "unverified". Presence in a market is decided by code (headquarters or real local app traction), never by the model; an app merely listed in a store doesn't count, and verdict text claiming otherwise is sent back to the model for correction. The model is told not to invent prices or statistics in the "why not here" analysis, and that section is labelled as the AI's reading, not fact.
- **Tone:** the agents are instructed to stay neutral and describe barriers as conditions that can change, not as reasons an idea is bad.
- **Known limitations and bias:**
  - Hacker News and Stack Exchange skew toward tech-savvy, English-speaking, Western users. The doubter agent states this bias for each assumption, and the app pushes founders toward interviews.
  - Wikipedia covers famous companies better than small or non-Western ones, so players from emerging markets may show up as "unverified".
  - App Store keyword search is fuzzy, and rating counts are only a rough traction signal.
  - Free-tier rate limits can slow runs; the app switches model automatically and says so in plain words when the daily quota is used up.
  - The confidence formula is a structured heuristic, not a statistical probability.
- **Failure cases:** if every LLM provider is down, the step fails with a clear message and nothing is half-written. If a source fails, it's skipped and logged. If no evidence is found, the app says so explicitly, because silence is information too.

## Project structure

```
server.js                 HTTP API + job runner + live progress (SSE) + public demo limits (no framework)
src/llm.js                provider fallback chain, JSON repair, cache, token accounting
src/confidence.js         deterministic confidence + consistency checks
src/agents/precedents.js  step 2: concept, verification, market scan, history, verdict, local barriers, challenge
src/agents/assumptions.js step 3: assumption mapper
src/agents/research.js    step 4: query planner, collectors, extractor, quote verifier, doubter
src/agents/decision.js    step 5: consistency check, memo, Markdown export
src/sources/*             Wikipedia/Wikidata, App Store, HN, Stack Exchange, Reddit, Tavily
public/                   single-page UI (vanilla JS)
examples/                 example project shipped with the app (read-only in the hosted demo)
test/                     unit + e2e (mock LLM that tries to hallucinate)
render.yaml               one-click free hosting on Render
```

License: MIT
