import { isModelId } from '../src/utils/ai-selection.js';
import { connectionCredential } from './ai-connection-store.js';
import { AiExecutionError } from './ai-execution.js';
import { anthropicHeaders, deadline, endpoint, jsonObject, redact } from './ai-provider-byok.js';
import { requestByok } from './ai-byok-transport.js';
import { ORBIT_TOOL_LIMITS, type AiProvider } from './ai-provider-contract.js';
import { beginAiUsage, reportedAiCost } from './ai-usage.js';

export const anthropicProvider: AiProvider = {
  id: 'anthropic',
  async generate(request) {
    if (!request.connectionId) throw new AiExecutionError('AUTH', '请先在设置中连接 Anthropic Claude', 'connection');
    const connectionId = request.connectionId;
    const saved = connectionCredential(request.userId, connectionId);
    if (!isModelId(request.model) || request.model.includes(saved.key)) throw new AiExecutionError('PARAMETER', '请选择合适的模型', 'connection');
    if (request.credentialVersion && request.credentialVersion !== saved.version) {
      throw new AiExecutionError('AUTH', '模型凭据已变化，请重新发送', 'connection');
    }
    const signal = deadline(request.controller?.signal);
    const content = request.input.flatMap<Record<string, unknown>>(part => part.type === 'image'
      ? [{ type: 'image', source: { type: 'base64', media_type: part.mime, data: part.data } }]
      : part.text ? [{ type: 'text', text: part.text }] : []);
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown[] }> = [{ role: 'user', content }];
    const tools = request.tools ?? [];
    const step = (id: string, label: string, state: 'running' | 'completed' | 'failed') =>
      request.onStep?.({ id, label, state, at: new Date().toISOString() });
    let called = 0;
    for (let round = 0; round <= ORBIT_TOOL_LIMITS.rounds; round++) {
      signal.throwIfAborted();
      if (connectionCredential(request.userId, connectionId).version !== saved.version) {
        throw new AiExecutionError('AUTH', '模型凭据已变化，请重新发送', 'connection');
      }
      const includeTools = tools.length && round < ORBIT_TOOL_LIMITS.rounds && called < ORBIT_TOOL_LIMITS.calls;
      let finishUsage: ReturnType<typeof beginAiUsage> | undefined;
      const raw = jsonObject(await requestByok(endpoint(saved, 'messages'), saved.key, signal, {
        model: request.model,
        max_tokens: 4096,
        ...(request.instructions ? { system: request.instructions } : {}),
        messages,
        ...(includeTools ? { tools: tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.schema })) } : {}),
      }, anthropicHeaders(saved.key), () => {
        request.assertAuthorized?.();
        finishUsage = beginAiUsage({ ...request, connectionName: saved.name, connectionBaseUrl: saved.baseUrl }, 'anthropic');
      }).catch(error => { finishUsage?.(undefined, undefined, 'error'); throw error; }));
      const blocks = Array.isArray(raw.content) ? raw.content.map(jsonObject) : [];
      const text = blocks.flatMap(block => block.type === 'text' && typeof block.text === 'string'
        ? [redact(block.text, saved.key)] : []).join('\n');
      const calls = blocks.filter(block => block.type === 'tool_use');
      const status = signal.aborted || raw.stop_reason === 'max_tokens' ? 'partial' : text.trim() || calls.length ? 'ok' : 'error';
      finishUsage?.(raw.usage ?? {}, reportedAiCost(raw.usage), status);
      signal.throwIfAborted();
      request.assertAuthorized?.();
      if (!calls.length) {
        if (raw.stop_reason === 'max_tokens' || !text.trim()) throw new AiExecutionError('MODEL_OUTPUT', '模型没有返回完整内容');
        return text;
      }
      if (round >= ORBIT_TOOL_LIMITS.rounds || called + calls.length > ORBIT_TOOL_LIMITS.calls) {
        throw new AiExecutionError('BUDGET', '已达到模型工具调用上限');
      }
      const converted = calls.map(call => {
        const args = JSON.stringify(call.input);
        if (typeof call.id !== 'string' || !call.id || call.id.length > 240 || typeof call.name !== 'string' ||
            !args || args.length > 24_000 || JSON.stringify(call).includes(saved.key)) {
          throw new AiExecutionError('MODEL_OUTPUT', '模型工具调用格式无效');
        }
        return { type: 'tool_use', id: call.id, name: call.name, input: jsonObject(call.input) };
      });
      messages.push({ role: 'assistant', content: [...(text ? [{ type: 'text', text }] : []), ...converted] });
      const results = [];
      for (const call of converted) {
        signal.throwIfAborted();
        called++;
        const tool = tools.find(candidate => candidate.name === call.name);
        let result = '工具不可用或查询失败';
        let isError = true;
        if (tool) {
          step(call.id, tool.name, 'running');
          try {
            result = redact(JSON.stringify(await tool.execute(call.input, signal)) || 'null', saved.key).slice(0, 24_000);
            request.onEvidence?.({ tool: tool.name, args: call.input as Record<string, string>, data: result.slice(0, 2_000) });
            isError = false;
            step(call.id, tool.name, 'completed');
          } catch { signal.throwIfAborted(); request.assertAuthorized?.(); step(call.id, tool.name, 'failed'); }
        }
        results.push({ type: 'tool_result', tool_use_id: call.id, content: result, is_error: isError });
      }
      messages.push({ role: 'user', content: results });
    }
    throw new AiExecutionError('MODEL_OUTPUT', '模型工具调用未完成');
  },
};
