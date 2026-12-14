import { expect, test } from '@playwright/test';
import { casaNopalExample } from '../../unfol/casa-nopal';

for (const width of [1280, 390]) {
  test(`Casa Nopal filters ZUNO inventory and reopens the revised chat at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/?agent=casa-nopal');
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await page.getByRole('button', { name: casaNopalExample }).click();
    await prompt.press('Enter');
    const views = page.getByRole('region', { name: 'Vista de inventario' });
    const current = views.last();
    const branch = current.getByRole('combobox', { name: 'Sucursal' });
    const product = current.getByRole('combobox', { name: 'Producto' });
    await expect(branch).toBeVisible();
    await branch.selectOption('norte');
    await expect(current.getByRole('columnheader', { name: 'Centro' })).toHaveCount(0);
    await prompt.fill('Agrega el filtro de producto');
    await prompt.press('Enter');
    await expect(views).toHaveCount(2);
    await expect(branch).toHaveValue('norte');
    await product.selectOption('plato-olivo');
    await expect(current.getByRole('row')).toHaveCount(2);
    await expect(current.getByRole('row').last()).toContainText('Plato Olivo');
    await expect(current.getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/product=plato-olivo/);
    if (width === 390) {
      const table = current.getByRole('region', { name: 'Inventario table' });
      await table.focus();
      await table.press('ArrowRight');
      await expect.poll(() => table.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    }
    await page.reload();
    await expect(views).toHaveCount(2);
    await expect(product).toHaveValue('plato-olivo');
    await expect(branch).toHaveValue('norte');
    await expect(current.getByRole('row').last()).toContainText('Plato Olivo');
    await expect(views.first().getByRole('combobox', { name: 'Producto' })).toHaveCount(0);
    await expect(views.getByRole('alert')).toHaveCount(0);
    await product.focus();
    await product.press('v');
    await product.press('Tab');
    await expect(product).toHaveValue('vaso-ambar');
    await expect(current.getByRole('row').last()).toContainText('Vaso Ámbar');
    await prompt.fill('Hola');
    await prompt.press('Enter');
    await expect(page.getByText('¿Qué quieres consultar del inventario?')).toBeVisible();
    await expect(views).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}

test('an archived Casa Nopal conversation keeps its original catalog', async ({ page }) => {
  const spec = {
    schemaVersion: '1.2', catalogVersion: 'casa-nopal/1', id: 'casa-nopal-inventory',
    root: { type: 'ComparisonTable', props: { title: 'Inventario anterior', branch: 'norte' } },
  };
  await page.route('**/unfol/casa-nopal/chat/archive', route => route.fulfill({
    json: { turns: [{ runId: 'archived', prompt: 'Inventario', answer: 'Listo', status: 'completed', spec }], spec },
  }));
  await page.goto('/?agent=casa-nopal&chat=archive');
  const view = page.getByRole('region', { name: 'Vista de inventario' });
  await expect(view.getByRole('table')).toBeVisible();
  await expect(view.getByRole('row').filter({ hasText: 'Plato Olivo' })).toContainText('3 · Bajo mínimo');
  await expect(view.getByRole('alert')).toHaveCount(0);
});
