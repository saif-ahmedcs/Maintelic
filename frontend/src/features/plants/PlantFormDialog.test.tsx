import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { describe, expect, it } from 'vitest';
import { PlantFormDialog } from './PlantFormDialog';

function renderDialog(
  plant: { id: string; name: string; address: string | null } | null,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlantFormDialog open plant={plant} onClose={() => {}} />
    </QueryClientProvider>,
  );
}

describe('PlantFormDialog', () => {
  it('has no axe violations when creating', async () => {
    const { container } = renderDialog(null);
    await screen.findByRole('dialog', { name: 'Add plant' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations when editing, and prefills the plant', async () => {
    const { container } = renderDialog({
      id: 'p1',
      name: 'Alexandria Plant',
      address: null,
    });
    await screen.findByRole('dialog', { name: 'Edit Alexandria Plant' });
    expect(screen.getByLabelText('Name')).toHaveValue('Alexandria Plant');
    expect(screen.getByLabelText(/Address/)).toHaveValue('');
    expect(await axe(container)).toHaveNoViolations();
  });
});
