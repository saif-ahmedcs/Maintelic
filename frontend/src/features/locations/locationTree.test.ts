import { describe, expect, it } from 'vitest';
import type { Location } from './api';
import {
  buildLocationRows,
  childrenByParent,
  getDescendantIds,
  locationPath,
  parentOptionsFor,
} from './locationTree';

function loc(
  id: string,
  name: string,
  plantId = 'p1',
  parentLocationId: string | null = null,
): Location {
  return { id, name, plantId, parentLocationId };
}

const HALL = loc('hall', 'Main Hall');
const BAY = loc('bay', 'Bay 2', 'p1', 'hall');
const CELL = loc('cell', 'Cell A', 'p1', 'bay');
const YARD = loc('yard', 'Yard', 'p2');
const ALL = [CELL, YARD, BAY, HALL];

describe('getDescendantIds', () => {
  it('returns every nested descendant but not the location itself', () => {
    expect([...getDescendantIds(ALL, 'hall')].sort()).toEqual(['bay', 'cell']);
    expect(getDescendantIds(ALL, 'cell').size).toBe(0);
  });

  it('terminates on a parent cycle', () => {
    const a = loc('a', 'A', 'p1', 'b');
    const b = loc('b', 'B', 'p1', 'a');
    expect([...getDescendantIds([a, b], 'a')]).toEqual(['b']);
  });
});

describe('locationPath', () => {
  it('joins the ancestor chain outermost first', () => {
    const byId = new Map(ALL.map((l) => [l.id, l]));
    expect(locationPath(CELL, byId)).toBe('Main Hall › Bay 2 › Cell A');
  });

  it('stops at a missing parent and at cycles', () => {
    const orphan = loc('o', 'Orphan', 'p1', 'gone');
    expect(locationPath(orphan, new Map([[orphan.id, orphan]]))).toBe('Orphan');
    const a = loc('a', 'A', 'p1', 'b');
    const b = loc('b', 'B', 'p1', 'a');
    expect(locationPath(a, new Map([a, b].map((l) => [l.id, l])))).toBe(
      'B › A',
    );
  });
});

describe('parentOptionsFor', () => {
  it('offers only locations of the given plant', () => {
    const labels = parentOptionsFor(ALL, 'p1').map((o) => o.label);
    expect(labels).toEqual([
      'Main Hall',
      'Main Hall › Bay 2',
      'Main Hall › Bay 2 › Cell A',
    ]);
  });

  it('excludes the edited location and its descendants', () => {
    expect(parentOptionsFor(ALL, 'p1', 'bay').map((o) => o.value)).toEqual([
      'hall',
    ]);
  });
});

describe('childrenByParent', () => {
  it('groups direct children by parent id', () => {
    const map = childrenByParent(ALL);
    expect(map.get('hall')?.map((l) => l.id)).toEqual(['bay']);
    expect(map.has('yard')).toBe(false);
  });
});

describe('buildLocationRows', () => {
  const plants = new Map([
    ['p1', 'Alexandria'],
    ['p2', 'Borg'],
  ]);

  it('groups by plant name and lists sub-locations after their parent', () => {
    const rows = buildLocationRows(ALL, plants);
    expect(rows.map((r) => [r.location.id, r.depth])).toEqual([
      ['hall', 0],
      ['bay', 1],
      ['cell', 2],
      ['yard', 0],
    ]);
  });

  it('keeps orphaned and cyclic locations instead of dropping them', () => {
    const orphan = loc('o', 'Orphan', 'p1', 'gone');
    const a = loc('a', 'A', 'p1', 'b');
    const b = loc('b', 'B', 'p1', 'a');
    const rows = buildLocationRows([orphan, a, b], plants);
    expect(rows.map((r) => r.location.id).sort()).toEqual(['a', 'b', 'o']);
  });

  it('treats a parent in another plant as no parent', () => {
    const stray = loc('s', 'Stray', 'p2', 'hall');
    const rows = buildLocationRows([HALL, stray], plants);
    expect(rows.find((r) => r.location.id === 's')?.depth).toBe(0);
  });
});
