import { useEffect, useId, useState } from 'react';
import { Button, InlineNotice, LoadingState, Select, Sheet } from '../../ui';
import type { CheckinProject } from '../../utils/checkin';

// Undefined allows the initial default. Null requires an explicit new choice.
export type ProjectPickerNavigation = {
  initialSelection?: string | null;
  onCreate: (selected?: string | null) => void;
};

export function CheckinProjectPicker({ title, projects, loading, error, onRetry, initialSelection, onCreate, onClose, onSelect }: ProjectPickerNavigation & {
  title: string;
  projects: CheckinProject[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onClose: () => void;
  onSelect: (project: CheckinProject) => void;
}) {
  const [selected, setSelected] = useState(initialSelection);
  const hint = useId();
  const selectedProject = selected === undefined ? projects[0] : projects.find(project => project.projectId === selected);
  useEffect(() => {
    if (!loading && !error && selected && !selectedProject) setSelected(null);
  }, [loading, error, selected, selectedProject]);
  return <Sheet open title={title} onOpenChange={open => { if (!open) onClose(); }}
    footer={<>
      <Button variant={selectedProject && !error && !loading ? 'secondary' : 'primary'}
        onClick={() => onCreate(selected)}>＋ 新建打卡项目</Button>
      {selectedProject && !error && !loading && <Button variant="primary" onClick={() => onSelect(selectedProject)}>继续</Button>}
    </>}>
    {loading ? <LoadingState label="正在读取打卡项目…" />
      : error ? <><InlineNotice tone="danger" title={error} /><Button variant="quiet" onClick={onRetry}>重试</Button></>
      : !projects.length ? <p className="oui-help">先启用一个打卡项目。</p>
      : <>
        {!selectedProject && <p role="status" id={hint} className="oui-help">原项目已不可用，请重新选择。</p>}
        <Select label="选择打卡项目" value={selectedProject?.projectId ?? null}
          describedBy={selectedProject ? undefined : hint}
          options={projects.map(project => ({ value: project.projectId, label: project.config.name }))}
          onValueChange={value => { if (value) setSelected(value); }} />
      </>}
  </Sheet>;
}
