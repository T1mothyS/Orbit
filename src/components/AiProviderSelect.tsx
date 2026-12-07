import { AI_PROVIDER_NAMES, isAiProvider, isByokProvider, type AiConnection, type AiProvider, type ProviderStatus } from '../utils/ai-selection';
import { Select } from '../ui';
import { OrbitSegmentedControl } from './OrbitSegmentedControl';

export function AiProviderSelect({ provider, providers, disabled, onChange, label = 'AI 服务', selectOnly = false, connectionId, connections, onConnectionChange }: {
  provider: AiProvider; providers: ProviderStatus[]; disabled?: boolean; onChange: (provider: AiProvider) => void; label?: string; selectOnly?: boolean;
  connectionId?: string; connections?: AiConnection[]; onConnectionChange?: (id: string) => void;
}) {
  if (connections) return <Select label={label} value={connections.some(item => item.id === connectionId) ? connectionId! : null}
    placeholder="选择 AI 连接" disabled={disabled || !connections.length}
    options={connections.map(item => ({ value: item.id, label: item.builtin ? item.name : item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType] }))}
    onValueChange={value => { if (value) onConnectionChange?.(value); }} />;
  const connected = providers.filter(item => isByokProvider(item.id) && item.connected);
  if (selectOnly || connected.length || isByokProvider(provider)) {
    const options = [{ value: 'workbuddy', label: 'WorkBuddy' }, { value: 'chatgpt', label: 'ChatGPT' },
      ...connected.map(item => ({ value: item.id, label: item.name || AI_PROVIDER_NAMES[item.id] }))];
    if (!options.some(item => item.value === provider)) options.push({ value: provider, label: AI_PROVIDER_NAMES[provider] });
    return <Select label={label} value={provider} disabled={disabled} options={options} onValueChange={value => { if (isAiProvider(value)) onChange(value); }} />;
  }
  return <OrbitSegmentedControl label={label} value={provider} disabled={disabled} onChange={onChange}
    options={[{ value: 'workbuddy', label: 'WorkBuddy' }, { value: 'chatgpt', label: 'ChatGPT' }]} />;
}
