import { describe, expect, it } from 'vitest';
import type { NotificationStatus } from '../alerts/api';
import type { WorkOrderStatus } from '../work-orders/api';
import {
  ACTIVE_NOTIFICATION_STATUSES,
  ACTIVE_WORK_ORDER_STATUSES,
  selectActiveAiNote,
} from './activeDiagnosticNote';

function wo(status: WorkOrderStatus, aiNote: string | null) {
  return { status, aiNote };
}

function notif(status: NotificationStatus, aiNote: string | null) {
  return { status, aiNote };
}

describe('active status definitions', () => {
  it('treat OPEN, ASSIGNED, IN_PROGRESS and BLOCKED work orders as active', () => {
    expect([...ACTIVE_WORK_ORDER_STATUSES].sort()).toEqual([
      'ASSIGNED',
      'BLOCKED',
      'IN_PROGRESS',
      'OPEN',
    ]);
  });

  it('treat UNREAD and ACKNOWLEDGED notifications as active, RESOLVED as not', () => {
    expect([...ACTIVE_NOTIFICATION_STATUSES].sort()).toEqual([
      'ACKNOWLEDGED',
      'UNREAD',
    ]);
  });
});

describe('selectActiveAiNote', () => {
  describe('an active record with an AI note', () => {
    it.each(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] as const)(
      'returns the note of a %s work order',
      (status) => {
        expect(selectActiveAiNote([wo(status, 'note')], [])).toBe('note');
      },
    );

    it.each(['UNREAD', 'ACKNOWLEDGED'] as const)(
      'returns the note of a %s notification',
      (status) => {
        expect(selectActiveAiNote([], [notif(status, 'note')])).toBe('note');
      },
    );
  });

  describe('a completed or cancelled work order with an AI note', () => {
    it.each(['COMPLETED', 'CANCELLED'] as const)(
      'ignores a %s work order',
      (status) => {
        expect(selectActiveAiNote([wo(status, 'stale')], [])).toBeNull();
      },
    );
  });

  describe('a resolved notification with an AI note', () => {
    it('ignores it', () => {
      expect(selectActiveAiNote([], [notif('RESOLVED', 'stale')])).toBeNull();
    });
  });

  describe('multiple records with different statuses', () => {
    it('returns the first eligible work order in the given order', () => {
      expect(
        selectActiveAiNote(
          [
            wo('COMPLETED', 'completed'),
            wo('CANCELLED', 'cancelled'),
            wo('IN_PROGRESS', null),
            wo('BLOCKED', 'first active'),
            wo('OPEN', 'second active'),
          ],
          [notif('UNREAD', 'notification')],
        ),
      ).toBe('first active');
    });

    it('prefers an active work order over an active notification', () => {
      expect(
        selectActiveAiNote(
          [wo('OPEN', 'work order')],
          [notif('UNREAD', 'notification')],
        ),
      ).toBe('work order');
    });

    it('falls back to the first eligible notification when no work order qualifies', () => {
      expect(
        selectActiveAiNote(
          [wo('COMPLETED', 'completed'), wo('OPEN', null)],
          [
            notif('RESOLVED', 'resolved'),
            notif('UNREAD', null),
            notif('ACKNOWLEDGED', 'first active'),
            notif('UNREAD', 'second active'),
          ],
        ),
      ).toBe('first active');
    });

    it('is not fooled by a newer inactive record shadowing an older active one', () => {
      expect(
        selectActiveAiNote(
          [wo('COMPLETED', 'newer, done'), wo('BLOCKED', 'older, still open')],
          [],
        ),
      ).toBe('older, still open');
    });
  });

  describe('no eligible diagnostic note', () => {
    it('returns null for empty lists', () => {
      expect(selectActiveAiNote([], [])).toBeNull();
    });

    it('returns null while the queries have not returned data', () => {
      expect(selectActiveAiNote(undefined, undefined)).toBeNull();
    });

    it('returns null when active records have no note', () => {
      expect(
        selectActiveAiNote(
          [wo('OPEN', null)],
          [notif('UNREAD', null), notif('ACKNOWLEDGED', '')],
        ),
      ).toBeNull();
    });

    it('returns null when every record with a note is inactive', () => {
      expect(
        selectActiveAiNote(
          [wo('COMPLETED', 'a'), wo('CANCELLED', 'b')],
          [notif('RESOLVED', 'c')],
        ),
      ).toBeNull();
    });

    it('still uses the other source when one query has not returned', () => {
      expect(
        selectActiveAiNote(undefined, [notif('UNREAD', 'only notification')]),
      ).toBe('only notification');
      expect(
        selectActiveAiNote([wo('OPEN', 'only work order')], undefined),
      ).toBe('only work order');
    });
  });
});
