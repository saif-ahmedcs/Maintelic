import type { Location } from './api';

export interface LocationRow {
  location: Location;
  depth: number;
}

const PATH_SEPARATOR = ' › ';

function byName(a: Location, b: Location): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function indexById(locations: Location[]): Map<string, Location> {
  return new Map(locations.map((location) => [location.id, location]));
}

export function childrenByParent(
  locations: Location[],
): Map<string, Location[]> {
  const map = new Map<string, Location[]>();
  for (const location of locations) {
    if (!location.parentLocationId) continue;
    const siblings = map.get(location.parentLocationId);
    if (siblings) siblings.push(location);
    else map.set(location.parentLocationId, [location]);
  }
  return map;
}

export function getDescendantIds(
  locations: Location[],
  id: string,
): Set<string> {
  const children = childrenByParent(locations);
  const found = new Set<string>();
  const queue = [id];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    for (const child of children.get(current) ?? []) {
      if (!found.has(child.id)) {
        found.add(child.id);
        queue.push(child.id);
      }
    }
  }
  found.delete(id);
  return found;
}

export function locationPath(
  location: Location,
  byId: Map<string, Location>,
): string {
  const names = [location.name];
  const seen = new Set([location.id]);
  let parentId = location.parentLocationId;
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    seen.add(parent.id);
    names.unshift(parent.name);
    parentId = parent.parentLocationId;
  }
  return names.join(PATH_SEPARATOR);
}

export interface ParentOption {
  value: string;
  label: string;
}

export function parentOptionsFor(
  locations: Location[],
  plantId: string,
  editingId?: string,
): ParentOption[] {
  const byId = indexById(locations);
  const excluded = editingId
    ? getDescendantIds(locations, editingId).add(editingId)
    : new Set<string>();

  return locations
    .filter((location) => location.plantId === plantId)
    .filter((location) => !excluded.has(location.id))
    .map((location) => ({
      value: location.id,
      label: locationPath(location, byId),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function buildLocationRows(
  locations: Location[],
  plantNameById: Map<string, string>,
): LocationRow[] {
  const byId = indexById(locations);
  const children = childrenByParent(locations);
  const rows: LocationRow[] = [];
  const visited = new Set<string>();

  function visit(location: Location, depth: number) {
    if (visited.has(location.id)) return;
    visited.add(location.id);
    rows.push({ location, depth });
    for (const child of [...(children.get(location.id) ?? [])].sort(byName)) {
      if (child.plantId === location.plantId) visit(child, depth + 1);
    }
  }

  const plantIds = [...new Set(locations.map((l) => l.plantId))].sort((a, b) =>
    (plantNameById.get(a) ?? a).localeCompare(plantNameById.get(b) ?? b),
  );

  for (const plantId of plantIds) {
    const inPlant = locations.filter((l) => l.plantId === plantId).sort(byName);
    const isRoot = (l: Location) =>
      !l.parentLocationId ||
      byId.get(l.parentLocationId)?.plantId !== l.plantId;
    for (const location of inPlant.filter(isRoot)) visit(location, 0);
    for (const location of inPlant) visit(location, 0);
  }

  return rows;
}
