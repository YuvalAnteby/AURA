import { expect, test } from '@playwright/test';

test('discover nodes, manage a room, persist assignments and unassign on delete', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('1 / 2')).toBeVisible();
  await expect(page.getByText('No rooms yet')).toBeVisible();
  await page.getByRole('button', { name: 'Add room' }).click();
  const name = page.getByLabel('Room name');
  const description = page.getByLabel('Description');
  await name.fill('  Living room  ');
  await description.fill('TV & speakers');
  await page.getByRole('button', { name: 'Create room' }).click();
  await page.getByRole('link', { name: /Living room/ }).click();
  await expect(page.getByText('No nodes assigned')).toBeVisible();
  await page.getByRole('navigation').getByText('Nodes').click();
  const picker = page.getByRole('combobox', { name: 'Room for esp-a1b2c3' });
  await picker.selectOption({ label: 'Living room' });
  await expect(picker).not.toHaveValue('');
  await page.reload();
  await expect(picker.locator('option:checked')).toHaveText('Living room');
  await picker.selectOption({ label: 'Unassigned' });
  await expect(picker).toHaveValue('');
  await picker.selectOption({ label: 'Living room' });
  await expect(picker).not.toHaveValue('');
  await page.getByRole('navigation').getByText('Rooms').click();
  await page.getByRole('link', { name: /Living room/ }).click();
  await expect(page.getByText('esp-a1b2c3')).toBeVisible();
  await page.getByRole('button', { name: 'Edit room' }).click();
  await name.fill('Lounge');
  await description.clear();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Lounge' })).toBeVisible();
  await expect(page.getByText('TV & speakers')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Lounge' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete room' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete room' }).click();
  await expect(page.getByText('No rooms yet')).toBeVisible();
  await page.getByRole('navigation').getByText('Nodes').click();
  await expect(picker).toHaveValue('');
});

test('duplicate names keep the form open and preserve user input', async ({ page, request }) => {
  const created = await request.post('/api/rooms', { data: { name: 'Office' } });
  expect(created.status()).toBe(201);
  await page.goto('/rooms');
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByLabel('Room name').fill(' Office ');
  await page.getByRole('button', { name: 'Create room' }).click();
  await expect(page.getByRole('alert')).toContainText('already exists');
  await expect(page.getByLabel('Room name')).toHaveValue(' Office ');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Hebrew layout and light mode persist on a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Light' }).click();
  await page.getByRole('button', { name: 'עברית' }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'he');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'הוספת חדר' }).click();
  await page.getByLabel('שם החדר').fill('חדר TV');
  await page.getByRole('button', { name: 'יצירת חדר' }).click();
  await expect(page.getByText('חדר TV')).toBeVisible();
  await page.getByRole('navigation').getByText('יחידות').click();
  await expect(page.getByText('esp-a1b2c3')).toHaveCSS('direction', 'ltr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('losing the hub during editing preserves the draft and retry restores live status', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('Hub connected').first()).toBeVisible();
  await page.getByRole('button', { name: 'Add room' }).click();
  await page.getByLabel('Room name').fill('Studio');
  await page.route('**/api/nodes', (route) => route.fulfill({ status: 502 }));
  await expect(page.getByText('Could not refresh rooms and nodes.')).toBeAttached({
    timeout: 10000,
  });
  await expect(page.getByLabel('Room name')).toHaveValue('Studio');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Unknown').first()).toBeVisible();
  await page.unroute('**/api/nodes');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('1 / 2')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
