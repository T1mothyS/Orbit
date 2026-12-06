import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCurlProvider } from '../src/utils/curl-provider-parser.js';

test('cURL import reads an HTTPS URL, Bearer key and JSON model', () => {
  assert.deepEqual(parseCurlProvider(`curl https://api.deepseek.com/v1/chat/completions -H 'Authorization: Bearer synthetic-key' -d '{"model":"deepseek-chat","messages":[]}'`), {
    baseUrl: 'https://api.deepseek.com/v1', apiKey: 'synthetic-key', model: 'deepseek-chat', serviceName: 'DeepSeek',
  });
});

test('cURL import strips Markdown wrappers, Windows newlines and line continuations', () => {
  const command = [
    '```bash',
    '**curl** -X POST **[https://api.openrouter.ai/api/v1/responses](https://api.openrouter.ai/api/v1/responses)** \\',
    '  --header **"x-api-key: **synthetic-markdown**"** \\',
    '  --data-raw "{\\"model\\":\\"openai/example\\"}"',
    '```',
  ].join('\r\n');
  assert.deepEqual(parseCurlProvider(command), {
    baseUrl: 'https://api.openrouter.ai/api/v1', apiKey: 'synthetic-markdown', model: 'openai/example', serviceName: 'OpenRouter',
  });
});

test('cURL import supports URLs in options, key headers and known endpoint suffixes', () => {
  for (const endpoint of ['responses', 'embeddings', 'models', 'chat/completions/', 'images/generations', 'audio/speech']) {
    const result = parseCurlProvider(`curl --url='https://api.atlas.example/v1/${endpoint}?secret=omitted#anchor' --header='API-Key: synthetic-atlas'`);
    assert.equal(result.baseUrl, 'https://api.atlas.example/v1');
    assert.equal(result.apiKey, 'synthetic-atlas');
    assert.equal(result.serviceName, 'Atlas');
    assert.equal(result.model, undefined);
  }
  const gemini = parseCurlProvider(`curl 'https://generativelanguage.googleapis.com/v1beta/models/gemini-flash:generateContent' -H 'x-goog-api-key: synthetic-gemini'`);
  assert.equal(gemini.apiKey, 'synthetic-gemini');
  assert.equal(gemini.model, 'gemini-flash');
  assert.equal(gemini.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
});

test('cURL import tolerates incomplete JSON and never uses a nested model or incomplete identifier', () => {
  for (const source of [
    `'{"model":"retained","messages":[}'`,
    `'{"messages":[{"model":"nested"}],"model":"retained",`,
  ]) assert.equal(parseCurlProvider('curl https://api.example.invalid --data ' + source).model, 'retained');
  for (const source of [
    `'{"messages":[{"model":"nested"}]'`,
    `'{"model":"incomplete`,
    `'{"model":"invalid model"}'`,
    `@/local/not-read.json`,
  ]) assert.equal(parseCurlProvider('curl https://api.example.invalid -d ' + source).model, undefined);
});

test('cURL import rejects non-HTTPS, missing URLs and URLs with embedded credentials', () => {
  for (const source of [
    'curl http://api.example.invalid/v1 https://second.example.invalid',
    "curl -H 'See: https://not-an-endpoint.invalid'",
    'curl ftp://api.example.invalid',
    'curl https://',
    'curl https://name:secret@api.example.invalid',
    'curl https://api.example.invalid/synthetic-leak -H "Authorization: Bearer synthetic-leak"',
  ]) assert.throws(() => parseCurlProvider(source), /HTTPS|凭据/);
  assert.throws(() => parseCurlProvider('wget https://api.example.invalid'), /curl/);
});

test('cURL import reads only the first URL and ignores a chained command', () => {
  const result = parseCurlProvider("curl https://first.example.invalid/v1 https://second.example.invalid && curl https://third.example.invalid -H 'api-key: synthetic-third'");
  assert.equal(result.baseUrl, 'https://first.example.invalid/v1');
  assert.equal(result.apiKey, undefined);
});

test('cURL import resolves a link with a bold HTTPS label', () => {
  const parsed = parseCurlProvider('curl [**https://api.deepseek.com/v1/chat/completions**](https://api.deepseek.com/v1/chat/completions)');
  assert.equal(parsed.baseUrl, 'https://api.deepseek.com/v1');
});

test('cURL import takes the linked HTTPS target from a label such as API', () => {
  const parsed = parseCurlProvider('curl --url "[API](https://api.example.invalid/v1/models)"');
  assert.equal(parsed.baseUrl, 'https://api.example.invalid/v1');
  assert.throws(() => parseCurlProvider('curl [API](http://api.example.invalid/v1/models)'), /HTTPS/);
});

test('cURL import removes paired inline code markers around both URLs and keys', () => {
  const parsed = parseCurlProvider("curl `https://api.example.invalid/v1/responses` -H 'Authorization: Bearer `synthetic-key`'");
  assert.equal(parsed.baseUrl, 'https://api.example.invalid/v1');
  assert.equal(parsed.apiKey, 'synthetic-key');
  assert.equal(parseCurlProvider("curl --url='``https://api.example.invalid/v1/models``' -H 'api-key: **`synthetic-key`**'").apiKey, 'synthetic-key');
});
