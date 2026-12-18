# Devpost submission: Validation OS

Paste each section into the matching Devpost field. Replace every `[…]` before submitting.

---

## Tagline (one line)

Has your idea been done, why hasn't it worked in your market yet, and should you build it? Cited answers in minutes. You make every call.

## Links

- **Live demo (free test access):** https://validation-os-do3d.onrender.com (the first load can take ~50 s while the free server wakes up). Open the example project ("A subscription that delivers pre-portioned ingredients…") to see a finished run without waiting.
- **Public repo:** https://github.com/ayediti/validation-os
- **Demo video (≤ 3 min):** https://youtu.be/D-ePHl7Jg2s
- **Architecture diagram:** `docs/architecture.png` in the repo (also upload it to the Devpost image gallery)

## Inspiration

Most first-time founders lose months on one of two mistakes: building something that already exists, or building something that worked abroad without asking why nobody has done it in their own market. The second one is subtle. Meal kits are huge in Germany and the US, so a founder in India sees an "obvious gap", while in many Indian cities a part-time home cook costs about the same per month as a meal-kit subscription. That single local fact decides the business, and generic AI chat tools never surface it. They are also happy to tell you your idea is great.

We wanted an agent that does the tedious research honestly, says plainly what it found, and leaves the judgment to the founder.

## What it does

Validation OS takes a founder from idea to a recorded decision in five steps, with a human checkpoint at each one:

1. **Idea:** the founder describes the idea, customer and target market.
2. **Been done?** Agents find the closest companies worldwide, verify each one on Wikipedia, Wikidata and the App Store, check who really operates in the founder's market (real local traction, not just an app listing), and rebuild the dated history of the closest ones. The page answers: *Done elsewhere? Done in your market? How much competition?* Then the key question: **what has held this model back in your market so far**, with concrete reasons, what people use instead, and what would have to change. *Checkpoint:* if rivals exist, the founder must write how they'll win and reply to an investor-style challenge.
3. **What must be true:** the idea is split into testable assumptions, including the local barriers from step 2. *Checkpoint:* the founder picks up to 5 and sets a "drop if" rule for each **before seeing any evidence**, so they can't move the goalposts later.
4. **Evidence:** agents search for evidence for **and against** each assumption, extract verbatim quotes, and **code checks every quote word for word** against its source (fake quotes are discarded and counted). A doubter agent writes "what could prove you wrong". *Checkpoint:* the founder counts or discards each quote; only counted evidence moves their confidence.
5. **Decision:** *checkpoint:* the founder chooses GO / PIVOT / STOP and writes why, first. Code then checks the decision against their own rules (for example "you chose GO but this assumption is below the line you set") and an agent writes a memo plus the next interview script. The agent is forbidden to recommend a choice.

## How we built it

- **Runtime:** Node.js with zero npm dependencies: a plain HTTP server, a file-based project store, server-sent events for live agent progress, and a vanilla JavaScript single-page UI.
- **Models (free / open-weight only):** gpt-oss-120b and Qwen on Groq's free tier, with automatic fallback to Gemini's free tier, OpenRouter `:free` models, or a local Ollama model. One shared client handles per-model rate limits, JSON repair, caching and token accounting.
- **Data (free, official APIs):** Wikipedia, Wikidata, Apple's iTunes Search API across 10 countries, Hacker News (Algolia) and Stack Exchange, plus the founder's own interview notes.
- **Principle: the LLM proposes, code verifies, the human decides.** Everything that shapes a decision is deterministic, readable code: quote verification, company verification, market presence, evidence strength, the confidence engine (log-odds with counter-evidence weighted more) and the decision consistency check.
- **Tests:** unit tests for the verifiers and confidence engine, and an end-to-end test that runs the whole pipeline against the real public sources with a mock LLM that *deliberately* hallucinates quotes, events and a wrong verdict, to prove the guardrails catch them.

## Challenges we ran into

- **Hallucinated presence.** An early run claimed HelloFresh operates in India because its app is technically listed in the Indian App Store (54 ratings vs ~60,000 at home). We added a code rule that separates real local traction from a mere listing, and verdict text that claims presence without proof is sent back to the model for correction.
- **Invented numbers.** Asked why meal kits haven't taken off in India, the model produced confident but wrong prices and a made-up statistic. We now forbid specific prices and percentages in that analysis, ask for plain comparisons, and label the section as the AI's reading, not fact.
- **Fuzzy matching.** A company called "FreshBox" matched an unrelated "FreshBox: Smart Fridge" app and unrelated forum posts, producing a meaningless history. Matches now need real traction or a matching developer name, and a history is only shown when Wikipedia/Wikidata back it.
- **Free-tier limits.** Groq's free tier allows roughly 8k tokens per minute per model. A per-model cooldown scheduler routes calls to the next free model instead of waiting.

## Accomplishments we're proud of

- Every quote and history event shown to the founder is verified against its source by code, and the UI shows how many fake ones were removed.
- The "what has held it back in your market" analysis turns "it worked elsewhere" into testable local assumptions.
- Pre-registered "drop if" rules and a consistency check make confirmation bias visible instead of hiding it.
- It runs end to end on free models, with zero dependencies, and can be hosted for free.

## What we learned

The hard part of a trustworthy agent isn't generating text, it's deciding what the model is *not* allowed to decide. Moving verification, presence and scoring into plain code made the product more honest and easier to explain. Tone matters too: neutral wording keeps ideas alive long enough to be tested properly.

## What's next

- Local-language and non-Western sources (regional forums, app stores, news) to reduce the English-language bias.
- A shareable read-only memo link for co-founders and mentors.
- Interview scheduling and transcription that feed straight back into the evidence step.

## Built with

`node.js` · `javascript` · `groq` · `gpt-oss-120b` · `qwen` · `gemini` · `ollama` · `wikipedia-api` · `wikidata` · `itunes-search-api` · `hacker-news-api` · `stack-exchange-api` · `render`

---

## Required sections (also in the README)

The README in the repo contains the full **AI Disclosure Statement**, **Time-Saved Report**, **Human Judgment by design** and **Responsible AI** sections. Devpost asks for them explicitly, so paste them or link to them:

- AI Disclosure: `README.md#ai-disclosure-statement`
- Time-Saved Report: `README.md#time-saved-report`
- Human Judgment: `README.md#human-judgment-by-design`
- Responsible AI: `README.md#responsible-ai`

**Time saved, in one line:** about 5.8 hours of manual desk research becomes about 5 minutes of agent time plus 20–30 minutes of founder review, which we deliberately don't count as saved.

---

## Demo video script (≤ 3:00)

Record on your local app (http://localhost:3000) with your "hellofresh in india" project: it already has steps 2–4 done, so you don't wait on the AI. The hosted example only covers step 2. Speak slowly; the timings leave room.

| Time | On screen | Say |
|---|---|---|
| 0:00–0:15 | Home page | "Most founders either build something that already exists, or copy something that worked abroad without asking why nobody has done it locally. Validation OS answers both, with sources, and leaves the decision to you." |
| 0:15–0:30 | Click "Check an idea", show the idea form, then open your finished project | "You describe your idea and market. Here's a finished run: a meal-kit subscription for India." |
| 0:30–1:05 | Step 2: the three answers, then the dark "What has held it back" block | "Done elsewhere? Yes, HelloFresh and Blue Apron. Done in India? Not verified. Note that HelloFresh's app is *listed* in India, but code checked its traction and it isn't operating there. Then the real question: why hasn't it worked here? A part-time cook costs about the same as the subscription. That one fact matters more than any competitor list." |
| 1:05–1:20 | Scroll to the closest match's history and "Worked elsewhere" | "Every event in this history is checked against Wikipedia or Wikidata. If the model invents one, it's dropped." |
| 1:20–1:30 | The "Your turn" checkpoint | "Because rivals exist, you must write how you'll win, and an investor-style agent pushes back." |
| 1:30–1:55 | Step 3: tick a row, show "Drop if", open Adjust | "These are the assumptions your idea depends on, riskiest first. Before seeing any evidence, you decide what would make you drop each one, so you can't move the goalposts later." |
| 1:55–2:30 | Step 4: the "What could prove you wrong" box, then a quote with Count it / Don't count | "Agents searched for evidence for *and* against. Every quote is checked word for word against its source; fake quotes are thrown out and counted. Only what you count moves your confidence, and counter-evidence weighs more." |
| 2:30–2:50 | Step 5: choose a decision, show the consistency check and memo | "You decide: go, pivot or stop, and you write why first. The agent never recommends. It only checks your call against your own rules, then writes your memo and next interview script." |
| 2:50–3:00 | Back to the home page | "Free, open models only. The AI researches, code verifies, you decide. That's Validation OS." |

## Final checklist

- [ ] Team of 2–4 registered on Devpost (add your teammates)
- [ ] Groq key rotated (the old one was pasted in a chat), and the new key set only in Render's settings
- [x] Repo public and live demo link added
- [x] Video link added to the README and Devpost
- [ ] Architecture image uploaded to the Devpost gallery
- [ ] Submitted with time to spare before the deadline
