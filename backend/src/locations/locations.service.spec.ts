import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RequestUser } from '../auth/interfaces/request-user.interface';
import { Plant } from '../plants/entities/plant.entity';
import { RoleName } from '../users/entities/role.entity';
import { Location } from './entities/location.entity';
import { LocationsService } from './locations.service';

describe('LocationsService', () => {
  let service: LocationsService;
  let locationRepo: { findOneBy: jest.Mock; createQueryBuilder: jest.Mock };
  let manager: {
    findOneBy: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
  };
  let dataSource: { transaction: jest.Mock };
  let auditService: { record: jest.Mock };

  const actor: RequestUser = {
    id: 'user-1',
    email: 'admin@example.com',
    roles: [RoleName.ADMIN],
  };

  beforeEach(() => {
    locationRepo = { findOneBy: jest.fn(), createQueryBuilder: jest.fn() };
    manager = {
      findOneBy: jest.fn(),
      findOne: jest.fn(async () => ({ id: 'plant-1' })),
      create: jest.fn((_entity, plain) => plain),
      save: jest.fn(async (entity) => ({ ...entity, id: 'location-1' })),
      remove: jest.fn(async (entity) => entity),
    };
    dataSource = { transaction: jest.fn((cb) => cb(manager)) };
    auditService = { record: jest.fn(async () => ({})) };

    service = new LocationsService(
      locationRepo as any,
      dataSource as any,
      auditService as any,
    );
  });

  describe('create', () => {
    it('throws NotFoundException when the plant does not exist', async () => {
      manager.findOneBy.mockResolvedValue(null);

      await expect(
        service.create(
          { plantId: 'missing-plant', name: 'Area A' } as any,
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the parent location does not exist', async () => {
      manager.findOneBy.mockImplementation(
        async (entity: unknown, where: { id: string }) => {
          if (entity === Plant && where.id === 'plant-1') {
            return { id: 'plant-1' };
          }
          return null;
        },
      );

      await expect(
        service.create(
          {
            plantId: 'plant-1',
            name: 'Sub-area',
            parentLocationId: 'missing-parent',
          } as any,
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when the parent belongs to a different plant', async () => {
      manager.findOneBy.mockImplementation(
        async (entity: unknown, where: { id: string }) => {
          if (entity === Plant && where.id === 'plant-1') {
            return { id: 'plant-1' };
          }
          if (entity === Location && where.id === 'parent-1') {
            return { id: 'parent-1', plantId: 'plant-OTHER' };
          }
          return null;
        },
      );

      await expect(
        service.create(
          {
            plantId: 'plant-1',
            name: 'Sub-area',
            parentLocationId: 'parent-1',
          } as any,
          actor,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it('creates the location and records a CREATE audit entry when the plant exists and there is no parent', async () => {
      manager.findOneBy.mockImplementation(async (entity: unknown) => {
        if (entity === Plant) return { id: 'plant-1' };
        return null;
      });

      const result = await service.create(
        { plantId: 'plant-1', name: 'Area A' } as any,
        actor,
      );

      expect(manager.save).toHaveBeenCalled();
      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          entityType: 'Location',
          action: 'CREATE',
          after: expect.objectContaining({ plantId: 'plant-1' }),
        }),
      );
      expect(result.id).toBe('location-1');
    });

    it('accepts a valid parent that belongs to the same plant', async () => {
      manager.findOneBy.mockImplementation(
        async (entity: unknown, where: { id: string }) => {
          if (entity === Plant && where.id === 'plant-1') {
            return { id: 'plant-1' };
          }
          if (entity === Location && where.id === 'parent-1') {
            return { id: 'parent-1', plantId: 'plant-1' };
          }
          return null;
        },
      );

      await service.create(
        {
          plantId: 'plant-1',
          name: 'Sub-area',
          parentLocationId: 'parent-1',
        } as any,
        actor,
      );

      expect(auditService.record).toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('throws NotFoundException when the location does not exist', async () => {
      manager.findOneBy.mockResolvedValue(null);

      await expect(
        service.update('missing-id', { name: 'X' } as any, actor),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when trying to set a location as its own parent', async () => {
      manager.findOneBy.mockResolvedValue({
        id: 'loc-1',
        plantId: 'plant-1',
        name: 'A',
      });

      await expect(
        service.update('loc-1', { parentLocationId: 'loc-1' } as any, actor),
      ).rejects.toThrow('A location cannot be its own parent');
      expect(manager.save).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when the new parent belongs to a different plant', async () => {
      manager.findOneBy.mockImplementation(
        async (entity: unknown, where: { id: string }) => {
          if (where.id === 'loc-1') {
            return { id: 'loc-1', plantId: 'plant-1', name: 'A' };
          }
          if (where.id === 'parent-2') {
            return { id: 'parent-2', plantId: 'plant-OTHER' };
          }
          return null;
        },
      );

      await expect(
        service.update('loc-1', { parentLocationId: 'parent-2' } as any, actor),
      ).rejects.toThrow('Parent location must belong to the same plant');
      expect(manager.save).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it('allows detaching a location from its parent by passing parentLocationId: null', async () => {
      manager.findOneBy.mockResolvedValue({
        id: 'loc-1',
        plantId: 'plant-1',
        name: 'A',
        parentLocationId: 'old-parent',
      });
      manager.save.mockImplementation(async (entity) => entity);

      const result = await service.update(
        'loc-1',
        { parentLocationId: null } as any,
        actor,
      );

      expect(result.parentLocationId).toBeNull();
      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ action: 'UPDATE' }),
      );
    });

    describe('hierarchy cycles', () => {
      // loc-1 (root) -> loc-2 -> loc-3, plus loc-4 as a separate root, all in
      // plant-1. Fresh objects per test so mutations can be asserted on.
      let nodes: Record<string, any>;

      beforeEach(() => {
        nodes = {
          'loc-1': {
            id: 'loc-1',
            plantId: 'plant-1',
            name: 'Root',
            parentLocationId: null,
          },
          'loc-2': {
            id: 'loc-2',
            plantId: 'plant-1',
            name: 'Child',
            parentLocationId: 'loc-1',
          },
          'loc-3': {
            id: 'loc-3',
            plantId: 'plant-1',
            name: 'Grandchild',
            parentLocationId: 'loc-2',
          },
          'loc-4': {
            id: 'loc-4',
            plantId: 'plant-1',
            name: 'Other root',
            parentLocationId: null,
          },
          'loc-x': {
            id: 'loc-x',
            plantId: 'plant-OTHER',
            name: 'Foreign',
            parentLocationId: null,
          },
        };
        manager.findOneBy.mockImplementation(
          async (_entity: unknown, where: { id: string }) =>
            nodes[where.id] ?? null,
        );
        manager.save.mockImplementation(async (entity) => entity);
      });

      it.each([
        ['a direct child', 'loc-2'],
        ['a grandchild', 'loc-3'],
      ])(
        'rejects making %s the new parent, without saving or auditing',
        async (_label, parentId) => {
          await expect(
            service.update(
              'loc-1',
              { name: 'Renamed', parentLocationId: parentId } as any,
              actor,
            ),
          ).rejects.toThrow(
            new BadRequestException(
              'A location cannot be moved under one of its own descendants',
            ),
          );

          expect(manager.save).not.toHaveBeenCalled();
          expect(auditService.record).not.toHaveBeenCalled();
          // Nothing on the loaded entity was changed either.
          expect(nodes['loc-1'].name).toBe('Root');
          expect(nodes['loc-1'].parentLocationId).toBeNull();
        },
      );

      it('rejects a cycle in the middle of a chain (loc-2 under its own child)', async () => {
        await expect(
          service.update('loc-2', { parentLocationId: 'loc-3' } as any, actor),
        ).rejects.toThrow(BadRequestException);
        expect(manager.save).not.toHaveBeenCalled();
      });

      it('still rejects a location being its own parent', async () => {
        await expect(
          service.update('loc-2', { parentLocationId: 'loc-2' } as any, actor),
        ).rejects.toThrow('A location cannot be its own parent');
        expect(manager.save).not.toHaveBeenCalled();
      });

      it.each([
        ['an unrelated root', 'loc-3', 'loc-4'],
        ['one of its ancestors', 'loc-3', 'loc-1'],
        ['a sibling branch', 'loc-2', 'loc-4'],
      ])(
        'allows re-parenting under %s and audits the change',
        async (_label, id, parentId) => {
          const before = nodes[id].parentLocationId;

          const result = await service.update(
            id,
            { parentLocationId: parentId } as any,
            actor,
          );

          expect(result.parentLocationId).toBe(parentId);
          expect(manager.save).toHaveBeenCalledTimes(1);
          expect(auditService.record).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({
              action: 'UPDATE',
              before: expect.objectContaining({ parentLocationId: before }),
              after: expect.objectContaining({ parentLocationId: parentId }),
            }),
          );
        },
      );

      it('still rejects a parent from another plant before looking at the hierarchy', async () => {
        await expect(
          service.update('loc-1', { parentLocationId: 'loc-x' } as any, actor),
        ).rejects.toThrow('Parent location must belong to the same plant');
        expect(manager.save).not.toHaveBeenCalled();
      });

      it('locks the plant row before reading the proposed parent chain', async () => {
        await service.update(
          'loc-3',
          { parentLocationId: 'loc-4' } as any,
          actor,
        );

        expect(manager.findOne).toHaveBeenCalledWith(Plant, {
          where: { id: 'plant-1' },
          lock: { mode: 'pessimistic_write' },
        });
        const lockOrder = manager.findOne.mock.invocationCallOrder[0];
        const parentLookups = manager.findOneBy.mock.calls
          .map((call, index) => ({
            id: call[1].id,
            order: manager.findOneBy.mock.invocationCallOrder[index],
          }))
          .filter((lookup) => lookup.id === 'loc-4');
        expect(parentLookups.length).toBeGreaterThan(0);
        for (const lookup of parentLookups) {
          expect(lockOrder).toBeLessThan(lookup.order);
        }
      });

      it('does not lock or walk the hierarchy when only renaming or detaching', async () => {
        await service.update('loc-2', { name: 'Renamed' } as any, actor);
        await service.update('loc-2', { parentLocationId: null } as any, actor);

        expect(manager.findOne).not.toHaveBeenCalled();
      });

      it('terminates on data that is already cyclic instead of looping forever', async () => {
        nodes['loc-a'] = {
          id: 'loc-a',
          plantId: 'plant-1',
          name: 'A',
          parentLocationId: 'loc-b',
        };
        nodes['loc-b'] = {
          id: 'loc-b',
          plantId: 'plant-1',
          name: 'B',
          parentLocationId: 'loc-a',
        };

        const result = await service.update(
          'loc-4',
          { parentLocationId: 'loc-a' } as any,
          actor,
        );

        expect(result.parentLocationId).toBe('loc-a');
      });
    });
  });

  describe('remove', () => {
    it('throws NotFoundException when the location does not exist', async () => {
      manager.findOneBy.mockResolvedValue(null);

      await expect(service.remove('missing-id', actor)).rejects.toThrow(
        NotFoundException,
      );
      expect(manager.remove).not.toHaveBeenCalled();
    });
  });
});
