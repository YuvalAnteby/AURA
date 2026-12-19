import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { useHub } from '../api/hub';
import { Summary, Warning } from './Status';
import '../i18n';

/** Exercise status against real query transitions. @returns Accessible status summary. */
function Monitor() {
  const hub = useHub();
  return (
    <>
      <Warning hub={hub} />
      <Summary hub={hub} />
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('does not present cached online counts as live after MQTT or backend failure', async () => {
  vi.spyOn(api, 'rooms').mockResolvedValue([]);
  vi.spyOn(api, 'nodes').mockResolvedValue([
    {
      id: 'esp-a1b2c3',
      room: null,
      roomId: null,
      online: true,
      lastSeenAt: null,
      createdAt: '',
      updatedAt: '',
    },
  ]);
  const health = vi
    .spyOn(api, 'health')
    .mockResolvedValue({ status: 'ok', mqtt: 'connected', version: '1' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Monitor />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('1 / 1')).toBeTruthy();
  health.mockResolvedValue({ status: 'ok', mqtt: 'disconnected', version: '1' });
  await client.invalidateQueries({ queryKey: ['health'] });
  expect(await screen.findByText('MQTT disconnected')).toBeTruthy();
  expect(screen.queryByText('1 / 1')).toBeNull();
  health.mockRejectedValue(new TypeError('Network error'));
  await client.invalidateQueries({ queryKey: ['health'] });
  expect(await screen.findByText('Hub unreachable')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Tailscale');
});
