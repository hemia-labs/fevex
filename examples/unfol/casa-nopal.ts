export const casaNopalName = 'casa-nopal';
export const casaNopalViewId = 'casa-nopal-inventory';
export const casaNopalContextTurns = 12;

export const branchNames = { centro: 'Centro', norte: 'Norte', sur: 'Sur' } as const;
export type Branch = keyof typeof branchNames;
export type BranchSelection = Branch | 'all';
export type Product = { id: string; name: string; minimum: number } & Record<Branch, number>;

export function isBranchSelection(value: unknown): value is BranchSelection {
  return typeof value === 'string' && (value === 'all' || Object.hasOwn(branchNames, value));
}

export function casaNopalAnswer(revision: boolean) {
  return revision ? 'Vista actualizada.' : 'Vista creada. Puedes pedir cambios en el chat.';
}

export const casaNopalData = {
  products: [
    { id: 'taza-arena', name: 'Taza Arena', centro: 2, norte: 18, sur: 7, minimum: 5 },
    { id: 'plato-olivo', name: 'Plato Olivo', centro: 14, norte: 3, sur: 11, minimum: 6 },
    { id: 'vaso-ambar', name: 'Vaso Ámbar', centro: 8, norte: 12, sur: 9, minimum: 5 },
  ] satisfies Product[],
};

const string = { type: 'string' } as const;
const boolean = { type: 'boolean' } as const;

const inventoryProps = {
  branch: string,
  onlyLow: boolean,
};
const displayProps = {
  ...inventoryProps, title: string, lowFirst: boolean, showMinimum: boolean, showSource: boolean,
};

// Archive reader for the catalogs used by existing Casa Nopal chats.
export const casaNopalLegacyCatalog = {
  version: 'casa-nopal/1',
  components: {
    Stack: { acceptsChildren: true },
    Grid: { acceptsChildren: true },
    Heading: { props: { text: { ...string, required: true } } },
    Text: { props: { text: { ...string, required: true } } },
    BranchSelect: { props: {
      label: { ...string, required: true }, value: { ...string, required: true, editable: true },
    } },
    StatCard: { props: {
      ...inventoryProps, label: { ...string, required: true }, metric: { ...string, required: true },
    } },
    ComparisonTable: { props: displayProps },
    ProductCards: { props: displayProps },
  },
  actions: {},
} as const;

export const casaNopalLegacyZunoNames = ['Stack', 'Grid', 'Section', 'Text', 'Badge', 'Alert'] as const;

export function withLegacyZuno<T extends Record<(typeof casaNopalLegacyZunoNames)[number], unknown>>(definitions: T) {
  const { Stack, Grid, Section, Text, Badge, Alert } = definitions;
  return {
    ...casaNopalLegacyCatalog,
    editableViews: true,
    components: { ...casaNopalLegacyCatalog.components, Stack, Grid, Section, Text, Badge, Alert },
  };
}

export const casaNopalExample = 'Compara el inventario de Casa Nopal con una tabla, un contador de productos bajo mínimo y un selector de sucursal.';
