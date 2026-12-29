import type { NoteColor } from '../utils/note-colors.js';
import type { NoteImage } from '../utils/note-images.js';

export interface NoteItem {
  id: string;
  content: string;
  images: NoteImage[];
  isOptimized: boolean;
  optimizationCount: number;
  contentRevision: number;
  completed: boolean;
  completedAt: string | null;
  color: NoteColor;
  /** @deprecated 仅为旧 API/备份兼容保留，界面不展示。 */
  linkedScheduleIds: string[];
  createdAt: string;
  updatedAt: string;
}
