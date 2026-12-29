/** The schedule is editable. The effective timezone and delivery capabilities are read-only. */
export interface WeeklyPreferences {
  enabled: boolean;
  weekday: number;
  hour: number;
  minute: number;
  timezone: string;
  runnerEnabled: boolean;
  emailRunnerEnabled: boolean;
}

export type WeeklyFields = Pick<WeeklyPreferences, 'enabled' | 'weekday' | 'hour' | 'minute'>;
