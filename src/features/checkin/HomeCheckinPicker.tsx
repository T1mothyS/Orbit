import { useCallback, useEffect, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { readCheckinDay, readCheckinProjects } from '../../services/checkin-read';
import { CheckinProjectPicker, type ProjectPickerNavigation } from './CheckinProjectPicker';
import { ProjectSheet } from './ProjectSheet';
import type { RecordTarget } from './api';

type PickerProps = { onClose: () => void; onSelect: (record: RecordTarget) => void };

export function HomeCheckinPicker(props: PickerProps) {
  const [creating, setCreating] = useState(false);
  const [selection, setSelection] = useState<string | null>();
  if (creating) return <ProjectSheet onClose={() => setCreating(false)} />;
  return <CurrentProjects {...props} initialSelection={selection}
    onCreate={value => { setSelection(value); setCreating(true); }} />;
}

function CurrentProjects({ onClose, onSelect, ...navigation }: PickerProps & ProjectPickerNavigation) {
  const request = usePageRequest();
  const read = useCallback(async (signal: AbortSignal) => {
    const [day, projects] = await Promise.all([
      readCheckinDay(request, signal, ''), readCheckinProjects(request, signal),
    ]);
    return { day, projects: projects.filter(project => project.config.status === 'active') };
  }, [request]);
  const { data, error, loading, load, isCurrent } = useSnapshotRead(read);
  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener('orbit:data-change', refresh);
    return () => window.removeEventListener('orbit:data-change', refresh);
  }, [load]);
  return <CheckinProjectPicker title="随手记录" projects={data?.projects ?? []} loading={loading} error={error}
    onRetry={() => void load()} onClose={onClose} {...navigation}
    onSelect={project => {
      if (!data || !isCurrent()) return;
      onSelect({ projectId: project.projectId, config: project.config, day: data.day.today, today: data.day.today, timezone: data.day.timezone });
    }} />;
}
