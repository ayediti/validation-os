// Central configuration. Everything is read from environment variables so that
// no secret ever lives in the repository.

const env = (k, d = '') => (process.env[k] ?? '').trim() || d;

function buildProviders() {
  const list = [];
  if (env('GROQ_API_KEY')) {
    // Free-tier quotas are per model (~8k tokens/min, ~100 requests/day), so several
    // open-weight models are chained: when one is exhausted the next takes over.
    const models = env('GROQ_MODELS', env('GROQ_MODEL', 'openai/gpt-oss-120b,qwen/qwen3.8-27b'))
      .split(',').map((s) => s.trim()).filter(Boolean);
    for (const model of models) {
      list.push({
        id: `groq:${model.split('/').pop()}`,
        label: `Groq ${model.split('/').pop()} (free tier)`,
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: env('GROQ_API_KEY'),
        model,
        plan: 'free tier, open-weight model',
        // gpt-oss is a reasoning model: keep its hidden reasoning short to save free-tier tokens
        extra: /gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {},
      });
    }
  }
  if (env('GEMINI_API_KEY')) {
    list.push({
      id: 'gemini',
      label: 'Google Gemini (free tier)',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: env('GEMINI_API_KEY'),
      model: env('GEMINI_MODEL', 'gemini-2.5-flash'),
      plan: 'free tier',
    });
  }
  if (env('OPENROUTER_API_KEY')) {
    const model = env('OPENROUTER_MODEL', 'meta-llama/llama-3.3-70b-instruct:free');
    if (!model.endsWith(':free')) {
      console.warn(`[config] OPENROUTER_MODEL "${model}" is not a :free model - refusing to use it (Equal Access policy).`);
    } else {
      list.push({
        id: 'openrouter',
        label: 'OpenRouter (free models)',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: env('OPENROUTER_API_KEY'),
        model,
        plan: 'free model, open-weight',
      });
    }
  }
  if (env('OLLAMA_BASE_URL') || env('OLLAMA_MODEL')) {
    list.push({
      id: 'ollama',
      label: 'Ollama (local)',
      baseUrl: env('OLLAMA_BASE_URL', 'http://localhost:11434/v1'),
      apiKey: 'ollama',
      model: env('OLLAMA_MODEL', 'qwen2.5:14b'),
      plan: 'local open-weight model',
    });
  }
  return list;
}

export const config = {
  port: Number(env('PORT', '3000')),
  dataDir: env('DATA_DIR', './data'),
  // Public demo mode (hosted link): each browser sees only its own projects, shared examples are
  // read-only, and agent runs are capped per visitor per day so one person cannot drain the free quota.
  publicDemo: env('PUBLIC_DEMO', '') === '1',
  runsPerVisitorPerDay: Number(env('RUNS_PER_VISITOR_PER_DAY', '8')),
  userAgent: 'ValidationOS/0.1 (open-source founder research tool)',
  providers: buildProviders(),
  appStoreCountries: env('APPSTORE_COUNTRIES', 'us,gb,fr,de,in,br,id,ng,jp,mx')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  reddit: { id: env('REDDIT_CLIENT_ID'), secret: env('REDDIT_CLIENT_SECRET') },
  tavilyKey: env('TAVILY_API_KEY'),
  limits: {
    maxResearchAssumptions: 5,
    docsPerAssumption: 24,
    docChars: 700,
  },
};
