import {SettingsDetail} from '../SettingsDetail';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity,
  AlarmClock,
  CalendarCheck2,
  CheckCircle2,
  ChevronsDownUp,
  ChevronsUpDown,
  CloudSun,
  FileJson,
  FileText,
  HardDrive,
  Inbox,
  KeyRound,
  Library,
  Link2,
  MailCheck,
  MessageSquareQuote,
  Newspaper,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { Accordion, AccordionItem, Badge, Button, CodeBlock, CopyButton, ErrorState, IconButton, LoadingState, Tooltip } from '../../../ui';
import { SettingsGroup } from '../SettingFields';
import { useSettingsActive, useSettingsFeedback, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

interface GuideItem {
  id: string;
  title: string;
  purpose: string;
  configuration: string;
  steps: string[];
  test: string;
  commonFailures: string[];
  boundary: string;
}

interface GuideRule {
  id: string;
  title: string;
  rule: string;
}

interface GuideExample {
  title: string;
  prompt: string;
  expected: string;
}

interface GuideResponse {
  version: string;
  title: string;
  items: GuideItem[];
  rules: GuideRule[];
  examples: GuideExample[];
}

const ITEM_GROUPS: Array<{ id: string; title: string; ids: string[] }> = [
  { id: 'external-services', title: '外部服务接入', ids: ['codebuddy', 'open-meteo', 'oss-backup'] },
  { id: 'mail-channels', title: '邮件通道配置', ids: ['smtp-163', 'qq-imap', 'imap-import'] },
  { id: 'publish-tokens', title: '发布令牌与外部写入', ids: ['daily-report-token', 'knowledge-library-token'] },
];

const CHANNEL_RULE_IDS = new Set([
  'memory-boundary',
  'daily-reminder-boundary',
  'intelligence-report-boundary',
  'personal-weekly-boundary',
]);

const ITEM_ICONS: Record<string, LucideIcon> = {
  codebuddy: KeyRound,
  'open-meteo': CloudSun,
  'oss-backup': HardDrive,
  'smtp-163': Send,
  'qq-imap': Inbox,
  'imap-import': MailCheck,
  'daily-report-token': FileText,
  'knowledge-library-token': Library,
};

const RULE_ICONS: Record<string, LucideIcon> = {
  'memory-boundary': ShieldCheck,
  'daily-reminder-boundary': AlarmClock,
  'intelligence-report-boundary': Newspaper,
  'personal-weekly-boundary': Activity,
  'real-schedule-data': CalendarCheck2,
  'write-confirmation': CheckCircle2,
  'controlled-weather': CloudSun,
  'structured-import': FileJson,
  'scope-boundaries': Link2,
};

function renderInlineCode(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, index) => (
    part.startsWith('`') && part.endsWith('`') && part.length > 2
      ? <code key={index} className="settings-guide-inline-code">{part.slice(1, -1)}</code>
      : part
  ));
}

function extractEnvKeys(configuration: string): string[] {
  const matches = configuration.match(/`([A-Z][A-Z0-9_]{2,})`/g);
  if (!matches) return [];
  return [...new Set(matches.map(token => token.slice(1, -1)))];
}

function formatGuideCopyText(item: GuideItem): string {
  const envKeys = extractEnvKeys(item.configuration);
  if (envKeys.length) return envKeys.map(key => `${key}=`).join('\n');
  return [
    item.title,
    `用途：${item.purpose}`,
    `配置位置：${item.configuration}`,
    `首次配置：\n${item.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`,
    `测试入口：${item.test}`,
  ].join('\n');
}

export function IntegrationGuideSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const settingsFetch = useSettingsRequest(), active = useSettingsActive();
  const feedback = useSettingsFeedback();
  const [guide, setGuide] = useState<GuideResponse | null>(null);
  const [loadError, setLoadError] = useState('');
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});

  const loadGuide = useCallback(async () => {
    setLoadError('');
    try {
      const response = await settingsFetch('/api/ai-linkage-guides', { headers: authHeaders() });
      const result = await response.json();
      if (!response.ok) throw new Error(result?.error || '读取接入指南失败');
      setGuide(result as GuideResponse);
    } catch (error: unknown) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setLoadError(error instanceof Error ? error.message : '接入指南加载失败，请重试。');
    }
  }, [authHeaders, settingsFetch]);

  useEffect(() => { if (active && !guide) void loadGuide(); }, [active, guide, loadGuide]);

  const itemGroups = useMemo(() => {
    if (!guide) return [];
    const byId = new Map(guide.items.map(item => [item.id, item]));
    const assigned = new Set<string>();
    const groups = ITEM_GROUPS.map(group => {
      const items = group.ids.map(id => byId.get(id)).filter((item): item is GuideItem => {
        if (!item) return false;
        assigned.add(item.id);
        return true;
      });
      return { id: group.id, title: group.title, items };
    }).filter(group => group.items.length > 0);
    const extras = guide.items.filter(item => !assigned.has(item.id));
    if (extras.length) groups.push({ id: 'other-services', title: '其他外部服务', items: extras });
    return groups;
  }, [guide]);

  const { channelRules, executionRules } = useMemo(() => {
    if (!guide) return { channelRules: [] as GuideRule[], executionRules: [] as GuideRule[] };
    return {
      channelRules: guide.rules.filter(rule => CHANNEL_RULE_IDS.has(rule.id)),
      executionRules: guide.rules.filter(rule => !CHANNEL_RULE_IDS.has(rule.id)),
    };
  }, [guide]);

  const allAccordionKeys = useMemo(() => {
    if (!guide) return [];
    return [
      ...guide.items.map(item => `item:${item.id}`),
      ...guide.rules.map(rule => `rule:${rule.id}`),
      ...guide.examples.map((example, index) => `example:${index}:${example.title}`),
    ];
  }, [guide]);

  const [groups, setGroups] = useState<Record<string, boolean>>({});
  const disclosure = (id: string) => ({
    expanded: !!groups[id],
    onExpandedChange: (value: boolean) => setGroups(current => ({...current, [id]: value})),
  });
  const allOpen = allAccordionKeys.length > 0 && allAccordionKeys.every(key => !!openMap[key]);

  const toggleAll = () => {
    const next = !allOpen;
    const map: Record<string, boolean> = {};
    for (const key of allAccordionKeys) map[key] = next;
    setGroups(Object.fromEntries([...itemGroups.map(g => g.id), 'channels', 'execution','examples'].map(id => [id, next])));
    setOpenMap(map);
  };

  const setItemOpen = (key: string, next: boolean) => {
    setOpenMap(current => ({ ...current, [key]: next }));
  };

  const notifyCopied = (ok: boolean, successMessage: string, errorMessage = '自动复制失败，请手动选择内容') => {
    if (ok) feedback.success(successMessage);
    else feedback.error(errorMessage);
  };

  const allRulesText = guide ? guide.rules.map(rule => `${rule.title}：${rule.rule}`).join('\n') : '';

  return <section id="settings-guides" aria-label="接入与联动指南" tabIndex={-1} className="settings-guide-shell">
    {loadError && <SettingsGroup title="加载状态"><div className="settings-card-body"><ErrorState title="接入指南暂时无法读取" description={loadError} onRetry={() => void loadGuide()} /></div></SettingsGroup>}
    {!guide && !loadError && <SettingsGroup title="加载状态"><div className="settings-card-body"><LoadingState label="加载接入指南中…" /></div></SettingsGroup>}

    {guide && <div className="settings-group-stack">
      <SettingsGroup title="接入与联动指南">
        <SettingsDetail label="指南工具" value="版本与复制">
          <div className="settings-guide-header">
            <Badge mono>{guide.version}</Badge>
            <div className="settings-guide-header-actions">
              <Tooltip content={allOpen ? '全部收起' : '全部展开'}>
                <IconButton
                  variant="quiet" shape="circle"
                  size="small"
                  label={allOpen ? '全部收起' : '全部展开'}
                  aria-pressed={allOpen}
                  onClick={toggleAll}
                >
                  {allOpen ? <ChevronsDownUp size={15} aria-hidden="true" /> : <ChevronsUpDown size={15} aria-hidden="true" />}
                </IconButton>
              </Tooltip>
              <CopyButton
                variant="button" buttonText="复制全部规则"
                label="复制全部规则"
                text={allRulesText}
                onCopied={ok => notifyCopied(ok, '全部联动规则已复制')}
              />
            </div>
          </div>
        </SettingsDetail>
      {itemGroups.map(group => (
        <SettingsDetail key={group.id} label={group.title} value={`${group.items.length} 项`} {...disclosure(group.id)}>
          <Accordion>
            {group.items.map(item => {
              const key = `item:${item.id}`;
              const Icon = ITEM_ICONS[item.id] || SlidersHorizontal;
              const envKeys = extractEnvKeys(item.configuration);
              const copySnippet = formatGuideCopyText(item);
              const copyTooltip = envKeys.length ? '复制配置变量名' : '复制配置说明';
              return <AccordionItem
                key={item.id}
                title={item.title}
                subtitle={item.purpose}
                icon={<Icon size={15} />}
                open={!!openMap[key]}
                onOpenChange={next => setItemOpen(key, next)}
                actions={<CopyButton
                  text={copySnippet}
                  label={`复制 ${item.title} 配置`}
                  tooltip={copyTooltip}
                  onCopied={ok => notifyCopied(ok, `已复制「${item.title}」配置`)}
                />}
              >
                <div className="settings-guide-detail">
                  <div className="settings-guide-detail-block">
                    <span className="settings-guide-detail-label">配置位置</span>
                    <p>{renderInlineCode(item.configuration)}</p>
                  </div>
                  {envKeys.length > 0 && <CodeBlock
                    label="服务端环境变量"
                    code={envKeys.map(env => `${env}=`).join('\n')}
                    copyLabel={`复制 ${item.title} 环境变量`}
                    copyTooltip="复制变量模板"
                    onCopied={ok => notifyCopied(ok, `已复制「${item.title}」环境变量模板`)}
                  />}
                  <div className="settings-guide-detail-block">
                    <span className="settings-guide-detail-label">首次配置</span>
                    <ol>{item.steps.map(step => <li key={step}>{renderInlineCode(step)}</li>)}</ol>
                  </div>
                  <div className="settings-guide-detail-block">
                    <span className="settings-guide-detail-label">测试入口</span>
                    <p>{renderInlineCode(item.test)}</p>
                  </div>
                  <div className="settings-guide-detail-block">
                    <span className="settings-guide-detail-label">常见失败</span>
                    <ul>{item.commonFailures.map(reason => <li key={reason}>{renderInlineCode(reason)}</li>)}</ul>
                  </div>
                  <p className="settings-guide-boundary"><strong>权限边界：</strong>{renderInlineCode(item.boundary)}</p>
                </div>
              </AccordionItem>;
            })}
          </Accordion>
        </SettingsDetail>
      ))}
      </SettingsGroup>
      <SettingsGroup title="使用说明">

      {channelRules.length > 0 && (
        <SettingsDetail label="令牌与系统边界" value={`${channelRules.length} 项`} {...disclosure('channels')}><div id="setting-guides-chaq97" tabIndex={-1}>
          <Accordion>
            {channelRules.map(rule => {
              const key = `rule:${rule.id}`;
              const Icon = RULE_ICONS[rule.id] || ShieldCheck;
              return <AccordionItem
                key={rule.id}
                title={rule.title}
                subtitle={rule.rule}
                icon={<Icon size={15} />}
                open={!!openMap[key]}
                onOpenChange={next => setItemOpen(key, next)}
                actions={<CopyButton
                  text={`${rule.title}：${rule.rule}`}
                  label={`复制 ${rule.title} 规则`}
                  tooltip="复制规则"
                  onCopied={ok => notifyCopied(ok, `已复制「${rule.title}」规则`)}
                />}
              >
                <p>{renderInlineCode(rule.rule)}</p>
              </AccordionItem>;
            })}
          </Accordion>
        </div></SettingsDetail>
      )}

      {executionRules.length > 0 && (
        <SettingsDetail label="AI 执行与导入规则" value={`${executionRules.length} 项`} {...disclosure('execution')}><div>
          <Accordion>
            {executionRules.map(rule => {
              const key = `rule:${rule.id}`;
              const Icon = RULE_ICONS[rule.id] || CheckCircle2;
              return <AccordionItem
                key={rule.id}
                title={rule.title}
                subtitle={rule.rule}
                icon={<Icon size={15} />}
                open={!!openMap[key]}
                onOpenChange={next => setItemOpen(key, next)}
                actions={<CopyButton
                  text={`${rule.title}：${rule.rule}`}
                  label={`复制 ${rule.title} 规则`}
                  tooltip="复制规则"
                  onCopied={ok => notifyCopied(ok, `已复制「${rule.title}」规则`)}
                />}
              >
                <p>{renderInlineCode(rule.rule)}</p>
              </AccordionItem>;
            })}
          </Accordion>
        </div></SettingsDetail>
      )}

      {guide.examples.length > 0 && (
        <SettingsDetail label="示例提示词" value={`${guide.examples.length} 项`} {...disclosure('examples')}><div id="setting-guides-q3wrbv" tabIndex={-1}>
          <Accordion>
            {guide.examples.map((example, index) => {
              const key = `example:${index}:${example.title}`;
              return <AccordionItem
                key={example.title}
                title={example.title}
                subtitle={example.expected}
                icon={<MessageSquareQuote size={15} />}
                open={!!openMap[key]}
                onOpenChange={next => setItemOpen(key, next)}
                actions={<CopyButton
                  text={example.prompt}
                  label={`复制${example.title}提示词`}
                  tooltip="复制提示词"
                  onCopied={ok => notifyCopied(ok, '提示词已复制', '自动复制失败，请手动选择提示词')}
                />}
              >
                <CodeBlock
                  label="提示词模板"
                  code={example.prompt}
                  copyLabel={`复制${example.title}提示词`}
                  copyTooltip="复制提示词"
                  onCopied={ok => notifyCopied(ok, '提示词已复制', '自动复制失败，请手动选择提示词')}
                />
                <p className="settings-guide-expected"><strong>预期结果：</strong>{example.expected}</p>
              </AccordionItem>;
            })}
          </Accordion>
        </div></SettingsDetail>
      )}
    </SettingsGroup>
    </div>}
  </section>;
}
