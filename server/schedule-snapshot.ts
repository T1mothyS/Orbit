// Schedule fingerprints are JSON containing the entire schedule, not opaque IDs.
// Filter the stored snapshot itself: a live projection may have moved since delivery.
export function ownedScheduleItems(userId: string, raw: string | null) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) return null;
    const own = items.filter(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      if (item.user_id !== undefined) return item.user_id === userId;
      // Older AI lists can contain only id and title. Linked calendar copies always carry their owner.
      return typeof item.id !== 'string' || !item.id.startsWith('reminder-cycle:');
    });
    return own.length === items.length ? raw : own.length ? JSON.stringify(own) : null;
  } catch { return null; }
}

export function ownedEventState(userId: string, raw: string) {
  try {
    if (typeof raw === 'string' && JSON.parse(raw)?.user_id === userId) return raw;
  } catch { /* An unreadable fingerprint cannot authorize an action. */ }
  return '';
}

export function ownedMessageSnapshots(userId: string, message: { schedule_items: string | null; orbit_meta?: string | null }) {
  const schedule_items = ownedScheduleItems(userId, message.schedule_items);
  const raw = message.orbit_meta;
  if (!raw || typeof raw !== 'string') return { schedule_items, orbit_meta: null };
  try {
    const meta = JSON.parse(raw);
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      if (meta.expectedState !== undefined && !ownedEventState(userId, meta.expectedState)) {
        delete meta.expectedState;
        return { schedule_items, orbit_meta: JSON.stringify(meta) };
      }
      return { schedule_items, orbit_meta: raw };
    }
  } catch { /* Do not copy an unparseable snapshot into another account file. */ }
  return { schedule_items, orbit_meta: null };
}
