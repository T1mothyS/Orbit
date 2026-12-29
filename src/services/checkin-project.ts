import type { CheckinConfig, CheckinProject } from '../utils/checkin';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { validProject } from './checkin-read';
import { hasFinalJsonStatus, requestJson, type JsonFetcher } from './json-client';

// Compare the stored fields, accounting for the normalizations in parseCheckinConfig.
// The order of weekdays and times is canonical. The order of choices is significant.
function normalized(config: CheckinConfig) {
  const choice = config.fields.includes('choice');
  return {
    name: config.name.trim(), category: config.category.trim(), description: config.description.trim(),
    icon: config.icon, status: config.status, times: [...config.times].sort(), weekdays: [...config.weekdays].sort(),
    fields: config.fields, required: config.required, unit: config.fields.includes('number') ? config.unit.trim() : '',
    options: choice ? config.options.map(option => option.trim()) : [], multi: choice && config.multi,
  };
}

export function sameProjectConfig(saved: CheckinConfig, draft: CheckinConfig) {
  return saved.windowMinutes === 720 && JSON.stringify(normalized(saved)) === JSON.stringify(normalized(draft));
}

// An existing revision is immutable. A newer one may adopt another timezone.
export function projectRevisionIssue(current: CheckinProject, prior: CheckinProject) {
  if (current.projectId !== prior.projectId || Date.parse(current.createdAt) !== Date.parse(prior.createdAt)
    || Date.parse(current.effectiveAt) < Date.parse(prior.effectiveAt)) {
    return '项目与原修订不符，请稍后再核对。';
  }
  if (current.id === prior.id && (current.timezone !== prior.timezone
    || Date.parse(current.effectiveAt) !== Date.parse(prior.effectiveAt)
    || !sameProjectConfig(current.config, prior.config))) {
    return '同一修订的内容不一致，请稍后再核对。';
  }
}

export async function saveCheckinProject(fetcher: JsonFetcher, draft: CheckinConfig, project?: CheckinProject) {
  try {
    const path = '/api/checkin/projects' + (project ? '/' + encodeURIComponent(project.projectId) : '');
    const { data, status } = await requestJson(path, {
      fetcher, method: project ? 'PATCH' : 'POST', body: { ...draft, revisionId: project?.id },
      signal: AbortSignal.timeout(15_000), fallback: '未能保存打卡项目，请重试。',
    });
    if (hasFinalJsonStatus(data, status) && validProject(data) && sameProjectConfig(data.config, draft)
      && (!project || !projectRevisionIssue(data, project))) return data;
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite(error);
  }
  throw unknownWrite();
}
