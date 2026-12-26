import { isModelId } from '../src/utils/ai-selection.js';
import { queryAll, run } from './database/connection.js';

type StoredModels = {
  id: string; configured_models_json: string; default_model: string; directory_models_json: string;
};
type Match = (text: string) => boolean;

export function filterDirectory(entries: [string, string][], sensitive: Match): [string, string][] {
  const directory: [string, string][] = [];
  for (const [id, title] of entries) {
    if (!isModelId(id) || sensitive(id)) continue;
    directory.push([id, typeof title === 'string' && !sensitive(title) ? title : id]);
  }
  return directory;
}

export function filteredModels(row: StoredModels, sensitive: Match) {
  const configured = JSON.parse(row.configured_models_json) as string[];
  const entries = JSON.parse(row.directory_models_json) as [string, string][];
  const models = configured.filter(model => isModelId(model) && !sensitive(model));
  const defaultModel = isModelId(row.default_model) && !sensitive(row.default_model) ? row.default_model : '';
  const directory = filterDirectory(entries, sensitive);
  const masked = models.length !== configured.length || defaultModel !== row.default_model ||
    directory.length !== entries.length || directory.some((entry, index) => entries[index][1] !== entry[1]);
  return { models, defaultModel, directory, masked };
}

export function pruneCatalogs(userId: string, sensitive: Match) {
  // Future overrides are editable model settings. Historical usage and
  // its immutable price snapshots remain independent of them.
  const prices = queryAll<{ connection_id: string; model_id: string }>(
    'SELECT connection_id,model_id FROM ai_model_pricing WHERE user_id=?', [userId]);
  for (const price of prices) {
    if (sensitive(price.model_id)) {
      run('DELETE FROM ai_model_pricing WHERE user_id=? AND connection_id=? AND model_id=?',
        [userId, price.connection_id, price.model_id]);
    }
  }
  const rows = queryAll<StoredModels>(
    'SELECT id,configured_models_json,default_model,directory_models_json FROM ai_connections WHERE user_id=?', [userId]);
  for (const row of rows) {
    let matched = false;
    const next = filteredModels(row, value => {
      if (!sensitive(value)) return false;
      matched = true;
      return true;
    });
    if (matched) {
      run(`UPDATE ai_connections SET configured_models_json=?,default_model=?,directory_models_json=?
        WHERE user_id=? AND id=?`, [JSON.stringify(next.models), next.defaultModel, JSON.stringify(next.directory), userId, row.id]);
    }
  }
}
