import { branchNames, casaNopalData, isBranchSelection, type Branch, type BranchSelection, type Product } from './casa-nopal';

const branches = Object.keys(branchNames) as Branch[];
const branchOptions = [
  { value: 'all', label: 'Todas las sucursales' },
  ...branches.map((value) => ({ value, label: branchNames[value] })),
];
const productOptions = [
  { value: 'all', label: 'Todos los productos' },
  ...casaNopalData.products.map(({ id, name }) => ({ value: id, label: name })),
];

export type InventoryFilters = {
  branch: BranchSelection;
  product: string;
  onlyLow: boolean;
  excludeProduct: string;
};

function isProductSelection(value: unknown): value is string {
  return typeof value === 'string' && productOptions.some((option) => option.value === value);
}

export function inventoryFilterState(input: unknown): Partial<InventoryFilters> {
  if (!input || typeof input !== 'object') return {};
  const { branch, product, onlyLow, excludeProduct } = input as Record<string, unknown>;
  return {
    ...(isBranchSelection(branch) ? { branch } : {}),
    ...(isProductSelection(product) ? { product } : {}),
    ...(typeof onlyLow === 'boolean' ? { onlyLow } : {}),
    ...(isProductSelection(excludeProduct) ? { excludeProduct } : {}),
  };
}

export function replenishment(row: Product, visible: Branch[]) {
  return visible.filter((branch) => row[branch] < row.minimum).map((branch) => {
    const origin = branches.reduce((best, candidate) => row[candidate] > row[best] ? candidate : best);
    return row[origin] > row.minimum
      ? `${branchNames[branch]} ← ${branchNames[origin]} (${row[origin]} ud.)`
      : `${branchNames[branch]} · sin excedente en otras sucursales`;
  }).join(' · ') || '—';
}

export function inventoryData({ branch = 'all', product = 'all', onlyLow = false, excludeProduct = 'all' }: Partial<InventoryFilters>) {
  const visible = branch === 'all' ? branches : [branch];
  const selected = casaNopalData.products
    .filter(({ id }) => (product === 'all' || id === product) && id !== excludeProduct)
    .map((row) => ({ row, low: visible.some((key) => row[key] < row.minimum) }))
    .filter(({ low }) => !onlyLow || low);
  const columns = ['Producto', ...visible.map((key) => branchNames[key]), 'Mínimo', 'Estado', 'Posible origen'];
  const products = selected.map(({ row, low }) => ({
    ...row, status: low ? 'Bajo mínimo' : 'En nivel',
    stock: visible.map((key) => `${branchNames[key]}: ${row[key]} ud.`).join(' · '),
    replenishment: replenishment(row, visible),
  }));
  const rows = products.map((row) => ({
    Producto: row.name, Centro: row.centro, Norte: row.norte, Sur: row.sur,
    Mínimo: row.minimum, Estado: row.status, 'Posible origen': row.replenishment,
  }));
  return {
    inventory: {
      branchOptions, productOptions, columns, rows, products,
      metrics: {
        products: selected.length,
        lowStock: selected.filter(({ low }) => low).length,
        units: selected.reduce((sum, { row }) => sum + visible.reduce((total, key) => total + row[key], 0), 0),
      },
    },
  };
}

const string = { type: 'string', nonBlank: true } as const;
const number = { type: 'number' } as const;
const boolean = { type: 'boolean' } as const;
const options = { type: 'array', items: { type: 'object', properties: { label: string, value: string } } } as const;

export const inventoryDataShape = {
  inventory: {
    type: 'object',
    properties: {
      branchOptions: options,
      productOptions: options,
      columns: { type: 'array', items: string, description: 'Table columns for the selected branches.' },
      rows: { type: 'array', items: { type: 'object', properties: {
        Producto: string, Centro: number, Norte: number, Sur: number,
        Mínimo: number, Estado: string, 'Posible origen': string,
      } } },
      products: { type: 'array', items: { type: 'object', properties: {
        id: string, name: string, minimum: number, centro: number, norte: number, sur: number,
        status: string, stock: string, replenishment: string,
      } } },
      metrics: { type: 'object', properties: { products: number, lowStock: number, units: number } },
    },
  },
} as const;

export const inventoryActions = {
  'inventory.setBranch': { description: 'Filter inventory by branch. Use its option value.', args: { branch: string } },
  'inventory.setProduct': { description: 'Filter inventory by product. Use its option value.', args: { product: string } },
  'inventory.setOnlyLow': { description: 'Show only products below their minimum stock.', args: { onlyLow: boolean } },
} as const;
