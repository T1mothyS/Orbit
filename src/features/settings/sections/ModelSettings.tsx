import { useCallback,useEffect,useRef,useState } from 'react';
import { Button,InlineNotice,Select } from '../../../ui';
import { SettingRow } from "../SettingFields";
import { useSettingsActive,useSettingsFeedback,useSettingsRequest,useSettingsState } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';
const fallbackModels = [
    { modelId: 'glm-5.1', name: 'GLM 5.1（推荐）' },
    { modelId: 'glm-4', name: 'GLM 4' },
    { modelId: 'deepseek-v3', name: 'DeepSeek V3' },
    { modelId: 'kimi-k2', name: 'Kimi K2' },
    { modelId: 'qwen2.5', name: 'Qwen 2.5' },
];
export function ModelSettings({ authHeaders }: {
    authHeaders: SettingsAuthHeaders;
}) {
    const settingsFetch = useSettingsRequest();
    const { request: write } = useSettingsState();
    const active = useSettingsActive();
    const feedback = useSettingsFeedback();
    const [models, setModels] = useState(fallbackModels);
    const [selectedModel, setSelectedModel] = useState('glm-5.1');
    const [savedModel,setSavedModel]=useState('');
    const [loaded, setLoaded] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [saving, setSaving] = useState(false);
    const saveLock = useRef(false);
    const [saveError, setSaveError] = useState('');
    const [refreshing, setRefreshing] = useState(false);
    const loadSelection = useCallback(async () => {
        setLoadError('');
        try {
            const response = await settingsFetch('/api/schedule-model', { headers: authHeaders() });
            const data = await response.json();
            if (!response.ok)
                throw new Error(data.error || '模型设置加载失败');
            setSelectedModel(data.model || 'glm-5.1');setSavedModel(data.model || 'glm-5.1');
            setLoaded(true);
        }
        catch (error: any) {
            if (error instanceof DOMException && error.name === 'AbortError') return;
            setLoadError(error?.message || '模型设置加载失败');
        }
    }, [authHeaders, settingsFetch]);
    const loadModels = useCallback(async (refresh = false) => {
        setRefreshing(true);
        try {
            const response = await settingsFetch(`/api/models${refresh ? '?refresh=1' : ''}`, { headers: authHeaders() });
            const data = await response.json();
            if (!response.ok)
                throw new Error(data.error || '模型列表读取失败');
            if (data.models?.length)
                setModels(data.models);
            if (refresh)
                feedback.success('模型列表已刷新');
        }
        catch (error: any) {
            if (refresh)
                feedback.error(error?.message || '模型列表读取失败');
        }
        finally {
            setRefreshing(false);
        }
    }, [authHeaders, feedback, settingsFetch]);
    useEffect(() => { if (active && !loaded) void loadSelection(); }, [active, loaded, loadSelection]);
    useEffect(() => { if (active) void loadModels(); }, [active, loadModels]);
    const options = models.some(model => model.modelId === selectedModel)
        ? models : [...models, { modelId: selectedModel, name: selectedModel }];
    const saveModel = async (model: string | null) => {
        if (!loaded || !model || model === savedModel || saveLock.current) return;
        saveLock.current = true;
        setSelectedModel(model);
        setSaveError('');
        setSaving(true);
        try {
            const response = await write('/api/schedule-model', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders() },
                body: JSON.stringify({ model }),
            });
            const data = await response.json();
            if (!response.ok)
                throw new Error(data.error || '模型保存失败');
            setSavedModel(data.model || model);
            setSelectedModel(data.model || model);
            feedback.success('AI 模型已保存');
        }
        catch (error) {
            setSelectedModel(savedModel);
            setSaveError(error instanceof Error ? error.message : '模型保存失败');
        }
        finally {
            saveLock.current = false;
            setSaving(false);
        }
    };
    return (<SettingRow label="WorkBuddy 默认解析模型" description="用来识别和整理日程，对话模型可单独选择。">
      {loadError && <div className="settings-status" role="alert">{loadError}<Button variant="secondary" onClick={loadSelection}>重试模型设置</Button></div>}
      <div className="settings-inline-save"><Select label="日程 AI 模型" value={selectedModel} disabled={!loaded || saving || !!loadError} onValueChange={value => void saveModel(value)} options={options.map(model => ({ value: model.modelId, label: model.name || model.modelId }))}/>
      <div className="settings-actions">
        <Button variant="secondary" loading={refreshing} disabled={refreshing || saving} onClick={() => void loadModels(true)}>刷新模型列表</Button>
      </div></div>
      {saveError && <InlineNotice tone="danger" title={saveError} />}
    </SettingRow>);
}
