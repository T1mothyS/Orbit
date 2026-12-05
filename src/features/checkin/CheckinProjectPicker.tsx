import { useState } from 'react';
import { Button, InlineNotice, LoadingState, Select, Sheet } from '../../ui';
import type { CheckinProject } from '../../utils/checkin';

export function CheckinProjectPicker({ title, projects, loading, error, onRetry, onCreate, onClose, onSelect }: {
  title: string;
  projects: CheckinProject[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onCreate: () => void;
  onClose: () => void;
  onSelect: (project: CheckinProject) => void;
}) {
  const [selected, setSelected] = useState('');
  const selectedProject = projects.find(project => project.projectId === selected) ?? projects[0];
  return <Sheet open title={title} onOpenChange={open => { if (!open) onClose(); }}
    footer={<>
      <Button variant={selectedProject && !error && !loading ? 'secondary' : 'primary'} onClick={onCreate}>＋ 新建打卡项目</Button>
      {selectedProject && !error && !loading && <Button variant="primary" onClick={() => onSelect(selectedProject)}>继续</Button>}
    </>}>
    {loading ? <LoadingState label="正在读取打卡项目…" />
      : error ? <><InlineNotice tone="danger" title={error} /><Button variant="quiet" onClick={onRetry}>重试</Button></>
      : !projects.length ? <p className="oui-help">先启用一个打卡项目。</p>
      : <Select label="选择打卡项目" value={selectedProject?.projectId ?? null}
          options={projects.map(project => ({ value: project.projectId, label: project.config.name }))}
          onValueChange={value => setSelected(value ?? '')} />}
  </Sheet>;
}
