import { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import type { CheckinDay, CheckinProject } from '../../utils/checkin';
import { CheckinProjectPicker } from './CheckinProjectPicker';
import { ProjectSheet } from './ProjectSheet';
import { checkinRequest, type RecordTarget } from './api';

export function HomeCheckinPicker({ onClose, onSelect }: { onClose: () => void; onSelect: (record: RecordTarget) => void }) {
  const { authHeaders } = useAuth();
  const [creating, setCreating] = useState(false);
  const [state, setState] = useState<{ day: CheckinDay; projects: CheckinProject[] }>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void Promise.all([
      checkinRequest<CheckinDay>(authHeaders, '/day', { signal: controller.signal }),
      checkinRequest<{ projects: CheckinProject[] }>(authHeaders, '/projects', { signal: controller.signal }),
    ]).then(([day, value]) => {
      if (!controller.signal.aborted) setState({ day, projects: value.projects.filter(project => project.config.status === 'active') });
    }).catch(cause => {
      if (!controller.signal.aborted) setError((cause as Error).message);
    });
    return () => controller.abort();
  }, [authHeaders, retry]);
  if (creating) return <ProjectSheet onClose={() => { setRetry(value => value + 1); setCreating(false); }} />;
  return <CheckinProjectPicker title="随手记录" projects={state?.projects ?? []} loading={!error && !state} error={error}
    onRetry={() => setRetry(value => value + 1)} onClose={onClose}
    onCreate={() => setCreating(true)}
    onSelect={project => {
      if (!state) return;
      onSelect({ projectId: project.projectId, config: project.config, day: state.day.today, today: state.day.today, timezone: state.day.timezone });
    }} />;
}
