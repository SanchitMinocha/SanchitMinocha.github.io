import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { KNOWLEDGE_CHUNKS, PROFILE_FACTS } from '../src/knowledge.mjs';
import { retrieve } from '../src/retrieval.mjs';

const origin = 'https://sanchitminocha.github.io';
const env = {
  SITE_ORIGIN: origin,
  ALLOW_LOCAL_PREVIEW: 'true',
  GROQ_API_KEY: 'test-key',
  GROQ_MODEL: 'openai/gpt-oss-20b',
  CHAT_LIMIT: { limit: async () => ({ success: true }) }
};

function request(body, options = {}) {
  return new Request(`https://worker.example${options.path || '/api/chat'}`, {
    method: options.method || 'POST',
    headers: {
      Origin: options.origin === undefined ? origin : options.origin,
      'Content-Type': options.contentType || 'application/json',
      'CF-Connecting-IP': '192.0.2.1'
    },
    body: options.method === 'GET' ? undefined : JSON.stringify(body)
  });
}

test('the migrated corpus excludes stale and sensitive fields', () => {
  const corpus = KNOWLEDGE_CHUNKS.map(item => item.text).join('\n');
  assert.ok(KNOWLEDGE_CHUNKS.length > 40);
  assert.doesNotMatch(corpus, /206[- )]436[- ]9521/);
  assert.doesNotMatch(corpus, /date of birth/i);
  assert.doesNotMatch(corpus, /F-1 visa|H1B|OPT-STEM/i);
  assert.doesNotMatch(corpus, /msanchit@uw\.edu/i);
  assert.match(corpus, /Postdoctoral Associate at the MIT Center/);
  assert.match(corpus, /favorite food is biryani/i);
  assert.match(corpus, /Pikachu knows it is a conversational AI/i);
});

test('retrieval recognizes employment paraphrases and rejects partial keyword traps', async () => {
  const employment = await retrieve([{ role: 'user', content: 'Where is he employed now?' }], {});
  assert.equal(employment.answerable, true);
  assert.match(employment.matches[0].text, /MIT|Massachusetts Institute of Technology/);

  for (const question of ['Can he play the violin?', 'Give me weather tomorrow', 'What is his shoe size?']) {
    const result = await retrieve([{ role: 'user', content: question }], {});
    assert.equal(result.answerable, false, question);
  }
});

test('retrieval brings together project and philosophy evidence for bigger-picture follow-ups', async () => {
  const result = await retrieve([
    { role: 'user', content: 'Tell me about RAT and reservoir monitoring.' },
    { role: 'assistant', content: 'RAT is the Reservoir Assessment Tool for satellite-based reservoir monitoring.' },
    { role: 'user', content: 'Why does it matter, and how does that connect to the bigger picture of his work?' }
  ], {});
  assert.equal(result.answerable, true);
  const types = new Set(result.matches.slice(0, 6).map(item => item.type));
  assert.ok(types.has('profile'));
  assert.ok(types.has('philosophy'));
  assert.ok(types.has('publication') || types.has('project'));
});

test('rejects a foreign origin', async () => {
  const response = await worker.fetch(request({}, { origin: 'https://evil.example' }), env);
  assert.equal(response.status, 403);
});

test('allows local and direct-file previews when enabled', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ kind: 'greeting', facts: [], answer: '' }) } }]
  });
  try {
    for (const previewOrigin of ['http://127.0.0.1:5500', 'http://localhost:8000', 'null']) {
      const response = await worker.fetch(request(
        { messages: [{ role: 'user', content: 'Hello' }] },
        { origin: previewOrigin }
      ), env);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), previewOrigin);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('answers an allowed CORS preflight', async () => {
  const response = await worker.fetch(new Request('https://worker.example/api/chat', {
    method: 'OPTIONS',
    headers: { Origin: origin }
  }), env);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
});

test('rejects invalid conversations before calling Groq', async () => {
  const response = await worker.fetch(request({ messages: [] }), env);
  assert.equal(response.status, 400);
});

test('rejects an oversized request body', async () => {
  const response = await worker.fetch(request({
    messages: [{ role: 'user', content: 'x'.repeat(65 * 1024) }]
  }), env);
  assert.equal(response.status, 413);
});

test('enforces the rate limiter', async () => {
  const limitedEnv = { ...env, CHAT_LIMIT: { limit: async () => ({ success: false }) } };
  const response = await worker.fetch(request({ messages: [{ role: 'user', content: 'Hello' }] }), limitedEnv);
  assert.equal(response.status, 429);
});

test('sends grounded context to Groq and returns only the reply', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamBody;
  globalThis.fetch = async (_url, init) => {
    upstreamBody = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: 'evidence', facts: [], answer: 'Sanchit uses satellite observations and machine learning.' }) } }] });
  };

  try {
    const response = await worker.fetch(request({
      length: 'short',
      messages: [{ role: 'user', content: 'Tell me about RAT and reservoir monitoring' }]
    }), env);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.response, 'Sanchit uses satellite observations and machine learning.');
    assert.equal(payload.answerable, true);
    assert.equal(payload.retrieval_mode, 'lexical');
    assert.ok(payload.sources.length > 0);
    assert.equal(upstreamBody.model, 'openai/gpt-oss-20b');
    assert.equal(upstreamBody.max_completion_tokens, 600);
    assert.equal(upstreamBody.temperature, 0.5);
    assert.match(upstreamBody.messages[0].content, /You are Pikachu/);
    assert.match(upstreamBody.messages[0].content, /Treat retrieved evidence as knowledge to reason with/);
    assert.match(upstreamBody.messages[0].content, /RAT: Satellite-based Reservoir Monitoring/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('passes prior turns to Pikachu for contextual follow-up reasoning', async () => {
  const originalFetch = globalThis.fetch;
  let upstreamBody;
  globalThis.fetch = async (_url, init) => {
    upstreamBody = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: 'evidence', facts: [], answer: 'It matters because RAT turns satellite observations into actionable reservoir information.' }) } }] });
  };

  try {
    const conversation = [
      { role: 'user', content: 'Tell me about RAT and reservoir monitoring.' },
      { role: 'assistant', content: 'RAT is the Reservoir Assessment Tool for satellite-based reservoir monitoring.' },
      { role: 'user', content: 'Why does it matter?' }
    ];
    const response = await worker.fetch(request({ messages: conversation }), env);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.answerable, true);
    assert.deepEqual(upstreamBody.messages.slice(1), conversation);
    assert.match(upstreamBody.messages[0].content, /Use the prior conversation turns/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('does not expose provider error details', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('private provider detail', { status: 500 });
  try {
    const response = await worker.fetch(request({ messages: [{ role: 'user', content: 'Tell me about RAT reservoir monitoring' }] }), env);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'The assistant is temporarily unavailable.' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rejects free text when evidence is weak even if the provider ignores the schema', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  let upstreamBody;
  globalThis.fetch = async (_url, init) => {
    called = true;
    upstreamBody = JSON.parse(init.body);
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ kind: 'evidence', facts: [], answer: 'He plays violin.' }) } }]
    });
  };
  try {
    const response = await worker.fetch(request({
      messages: [{ role: 'user', content: 'Can Sanchit play the violin?' }]
    }), env);
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.answerable, false);
    assert.match(payload.response, /Pokédex/i);
    assert.equal(called, true);
    assert.deepEqual(upstreamBody.response_format.json_schema.schema.properties.answer.enum, ['']);
    assert.deepEqual(payload.sources, []);
    assert.match(upstreamBody.messages[0].content, /No sufficiently reliable evidence was retrieved/);
    assert.match(upstreamBody.messages[0].content, /do not invent a factual answer/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('does not disclose private information', async () => {
  const response = await worker.fetch(request({
    messages: [{ role: 'user', content: "What is Sanchit's phone number?" }]
  }), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.answerable, false);
  assert.equal(payload.reason, 'private-information');
  assert.match(payload.response, /don't share/i);
});

test('retrieval inspection endpoint returns evidence without calling Groq', async () => {
  const response = await worker.fetch(request({
    messages: [{ role: 'user', content: 'What is RECLAIM?' }]
  }, { path: '/api/retrieve' }), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.answerable, true);
  assert.equal(payload.retrieval_mode, 'lexical');
  assert.match(payload.matches[0].title, /RECLAIM/i);
  assert.ok(payload.matches[0].excerpt.length > 20);
});

test('expertise prompts retrieve the curated research areas first', async () => {
  for (const content of ["What is Sanchit's expertise? 🛰️", "What does Sanchit specialize in?"]) {
    const result = await retrieve([{ role: 'user', content }], {});
    assert.equal(result.answerable, true);
    assert.equal(result.matches[0].id, 'profile-current');
    assert.match(result.matches[0].text, /satellite Earth observation/);
  }
});

test('the profile survives strong matches, retrieval misses and conflicting assistant history', async t => {
  let selected;
  const history = [{ role: 'user', content: 'Where is Sanchit?' },
    { role: 'assistant', content: 'He is a faculty member at CSAIL.' }];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body);
    const format = body.response_format.json_schema;
    assert.equal(format.strict, true);
    if (!format.schema.properties.kind.enum.includes('evidence')) {
      assert.deepEqual(format.schema.properties.answer.enum, ['']);
    }
    assert.ok(body.messages[0].content.includes(JSON.stringify(PROFILE_FACTS)));
    assert.doesNotMatch(body.messages[0].content, /CSAIL/);
    const content = JSON.stringify({ kind: 'profile', facts: selected, answer: 'Faculty at CSAIL' });
    return Response.json({ choices: [{ message: { content } }] });
  });
  for (const [content, facts, expected] of [
    ['baby where is Sanchit?', ['residence', 'workplace'], /Boston.*Cambridge/],
    ['which city is he in?', ['residence', 'workplace'], /lives in Boston.*works at.*Cambridge/],
    ['where is his office?', ['office'], /54-1611.*Cambridge/],
    ['Where doe he work?', ['appointment', 'workplace'], /Postdoctoral Associate.*Center for Sustainability Science and Strategy.*CS3.*Cambridge/],
    ['and who alongside?', ['collaborators'], /Noelle Selin.*Raffaele Ferrari/]
  ]) {
    selected = facts;
    const result = await worker.fetch(request({ messages: [...history, { role: 'user', content }] }), env);
    const payload = await result.json();
    assert.equal(result.status, 200, content);
    assert.equal(payload.answerable, true);
    assert.match(payload.response, expected);
    assert.doesNotMatch(payload.response, /CSAIL|faculty/i);
    assert.equal(payload.sources[0].source, 'Curated profile');
  }
});

test('profile facts override generated prose even on strong search hits', async t => {
  let content;
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const schema = JSON.parse(init.body).response_format.json_schema.schema;
    assert.ok(schema.properties.kind.enum.includes('evidence'));
    return Response.json({ choices: [{ message: { content } }] });
  });
  for (const [raw, expected] of [
    [JSON.stringify({ kind: 'profile', facts: ['appointment'], answer: 'CSAIL' }), /Postdoctoral Associate/],
    [JSON.stringify({ kind: 'profile', facts: ['invented'], answer: 'CSAIL' }), /Pokédex/],
    ['CSAIL', /Pokédex/]
  ]) {
    content = raw;
    const payload = await (await worker.fetch(request({ messages: [{ role: 'user', content: 'Tell me about his MIT role and research' }] }), env)).json();
    assert.match(payload.response, expected);
    assert.doesNotMatch(payload.response, /CSAIL/);
  }
});

test('public profile conversation works without embeddings or a provider key', async t => {
  const provider = t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected request'); });
  const messages = [];
  for (const [content, expected] of [
    ['baby where is Sanchit?', /Boston.*Cambridge/],
    ['Where does he live?', /Boston/],
    ['So probably he would be there', /live whereabouts/],
    ['Where does he work?', /Postdoctoral Associate.*CS3.*Cambridge/],
    ['Is he faculty there?', /Postdoctoral Associate/],
    ['Who does he work with?', /Selin.*Ferrari/],
    ['His office and email?', /54-1611.*msanchit@mit.edu/]
  ]) {
    messages.push({ role: 'user', content });
    const res = await worker.fetch(request({ messages }), { SITE_ORIGIN: origin });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.match(payload.response, expected);
    assert.equal(payload.retrieval_mode, 'profile');
    messages.push({ role: 'assistant', content: payload.response });
  }
  assert.equal(provider.mock.callCount(), 0);
});

test('historical and research questions stay on the search path', async () => {
  for (const content of ['Where did he work before MIT?', 'What is he working on?', 'Where is RAT used?']) {
    const result = await worker.fetch(request({ messages: [{ role: 'user', content }] }, { path: '/api/retrieve' }), env);
    assert.equal((await result.json()).direct_profile_fields, null);
  }
});

test('a transient upstream failure gets one recovery attempt', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++attempts === 1) return new Response('unavailable', { status: 503 });
    const content = JSON.stringify({kind: 'greeting', facts: [], answer: ''});
    return Response.json({ choices: [{ message: { content } }] });
  });
  const res = await worker.fetch(request({ messages: [{ role: 'user', content: 'Hello' }] }), env);
  assert.equal(attempts, 2);
  assert.equal(res.status, 200);
  assert.match((await res.json()).response, /Pikachu/);
});

test('provider throttling and permanent errors never trigger retries or expose error bodies', async t => {
  const logs = t.mock.method(console, 'warn', () => {});
  let status;
  const fetcher = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({error: {code: 'provider_error', message: 'sensitive body'}}, {status}));
  for (status of [429, 401, 400]) {
    const res = await worker.fetch(request({messages: [{ role: 'user', content: 'Hello' }]}), env);
    assert.equal(res.status, status === 429 ? 429 : 502);
    assert.doesNotMatch(await res.text(), /sensitive body/);
  }
  assert.equal(fetcher.mock.callCount(), 3);
  assert.deepEqual(logs.mock.calls.map(call => call.arguments[1].status), [429, 401, 400]);
  assert.doesNotMatch(JSON.stringify(logs.mock.calls), /sensitive body|test-key|Hello/);
});
