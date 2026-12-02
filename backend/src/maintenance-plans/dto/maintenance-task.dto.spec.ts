import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateMaintenanceTaskDto } from './create-maintenance-task.dto';
import { UpdateMaintenanceTaskDto } from './update-maintenance-task.dto';

async function errorsFor<T extends object>(
  cls: new () => T,
  plain: Record<string, unknown>,
) {
  const dto = plainToInstance(cls, plain);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return { dto, errors };
}

describe.each([
  ['CreateMaintenanceTaskDto', CreateMaintenanceTaskDto],
  ['UpdateMaintenanceTaskDto', UpdateMaintenanceTaskDto],
])('%s', (_name, cls) => {
  it('accepts a normal description and trims surrounding whitespace', async () => {
    const { dto, errors } = await errorsFor(cls as any, {
      description: '  Check lubrication  ',
    });
    expect(errors).toHaveLength(0);
    expect((dto as any).description).toBe('Check lubrication');
  });

  it.each([
    ['missing', {}],
    ['empty', { description: '' }],
    ['whitespace only', { description: '   ' }],
    ['not a string', { description: 42 }],
    ['over 255 characters', { description: 'x'.repeat(256) }],
  ])('rejects a description that is %s', async (_label, body) => {
    const { errors } = await errorsFor(cls as any, body);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('accepts exactly 255 characters', async () => {
    const { errors } = await errorsFor(cls as any, {
      description: 'x'.repeat(255),
    });
    expect(errors).toHaveLength(0);
  });

  it.each(['orderIndex', 'planId', 'id'])(
    'rejects client-supplied %s',
    async (field) => {
      const { errors } = await errorsFor(cls as any, {
        description: 'ok',
        [field]: field === 'orderIndex' ? 0 : 'abc',
      });
      expect(errors.length).toBeGreaterThan(0);
    },
  );
});
