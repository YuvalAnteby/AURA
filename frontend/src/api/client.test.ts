import { afterEach, expect, it, vi } from 'vitest';
import { api } from './client';

afterEach(() => vi.unstubAllGlobals());

it('distinguishes a successful empty delete from an unavailable gateway', async () => {
  const fetch = vi
    .fn<typeof window.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response('Gateway unavailable', { status: 502 }));
  vi.stubGlobal('fetch', fetch);
  await expect(api.deleteRoom(7)).resolves.toBeUndefined();
  await expect(api.rooms()).rejects.toMatchObject({ status: 502 });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('preserves HTTP conflict status for a localized duplicate-name error', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof window.fetch>()
      .mockResolvedValue(Response.json({ message: 'Duplicate' }, { status: 409 })),
  );
  await expect(api.createRoom({ name: 'Study' })).rejects.toMatchObject({ status: 409 });
});
