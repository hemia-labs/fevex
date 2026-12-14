import type { ComponentType, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  branchNames, casaNopalLegacyCatalog, casaNopalData, casaNopalLegacyZunoNames, isBranchSelection, type Branch, type BranchSelection, type Product,
} from '../../../unfol/casa-nopal';
import { inventoryData, inventoryFilterState, replenishment, type InventoryFilters } from '../../../unfol/casa-nopal-inventory';
import { Card } from './zuno/card';
import { ComparisonTable } from './zuno/comparison-table';
import { Empty, EmptyTitle } from './zuno/empty';
import { ResponsiveGrid } from './zuno/responsive-grid';
import { StatusBadge } from './zuno/status-badge';

type Props = Record<string, unknown>;
type RenderContext = {
  props: Props;
  children: ReactNode;
  writeBinding(prop: string, value: unknown): void;
  emit(event: string): void;
};
type Renderer = { render(context: RenderContext): ReactNode };
type ZunoComponents = Record<(typeof casaNopalLegacyZunoNames)[number] | 'Select' | 'Metric', Renderer>;
type InventoryCatalog = { version: string; components: Record<string, unknown> };
type RememberedFilters = Partial<Pick<InventoryFilters, 'branch' | 'product'>>;
const branches = Object.keys(branchNames) as Branch[];
const branchOptions = [
  { value: 'all', label: 'Todas las sucursales' },
  ...branches.map((value) => ({ value, label: branchNames[value] })),
];

function inventory(props: Props) {
  const branch = branches.find((key) => key === props.branch);
  const visible = branch ? [branch] : branches;
  const needsStock = (row: Product) => visible.some((key) => row[key] < row.minimum);
  const products = casaNopalData.products;
  const rows = props.onlyLow ? products.filter(needsStock) : [...products];
  if (props.lowFirst) rows.sort((a, b) => Number(needsStock(b)) - Number(needsStock(a)));
  return { branch, visible, rows, needsStock };
}

function Stock({ row, branch }: { row: Product; branch: Branch }) {
  const units = row[branch];
  return units < row.minimum
    ? <StatusBadge status="warning" className="tabular-nums">{units} · Bajo mínimo</StatusBadge>
    : <span className="tabular-nums">{units}</span>;
}

function EmptyInventory() {
  return <Empty><EmptyTitle>No hay productos para esta selección.</EmptyTitle></Empty>;
}

const renderers = {
  Heading: ({ props }: RenderContext) => <h2 className="text-lg font-semibold tracking-tight">{String(props.text)}</h2>,
  ComparisonTable: ({ props }: RenderContext) => {
    const { rows, visible, branch } = inventory(props);
    if (!rows.length) return <EmptyInventory />;
    const columns: { key: string; label: string }[] = visible.map((key) => ({ key, label: branchNames[key] }));
    if (props.showMinimum !== false) columns.push({ key: 'minimum', label: 'Mínimo' });
    if (props.showSource) columns.push({ key: 'source', label: 'Posible origen' });
    return (
      <ComparisonTable caption={String(props.title ?? 'Existencias por sucursal')} columns={columns}
        dimensionLabel="Producto" density="compact" highlight={branch} rows={rows.map((row) => ({
          label: row.name,
          values: {
            ...Object.fromEntries(visible.map((key) => [key, <Stock row={row} branch={key} />])),
            minimum: <span className="tabular-nums">{row.minimum}</span>, source: replenishment(row, visible),
          },
        }))} />
    );
  },
  ProductCards: ({ props }: RenderContext) => {
    const { rows, visible } = inventory(props);
    if (!rows.length) return <EmptyInventory />;
    return (
      <div className="grid gap-3">
        {typeof props.title === 'string' && <h3 className="text-sm font-semibold">{props.title}</h3>}
        <ResponsiveGrid min="13rem" gap="4">
          {rows.map((row) => (
            <Card key={row.name} className="grid gap-3 p-4">
              <h4 className="text-sm font-semibold">{row.name}</h4>
              <dl className="grid gap-2 text-sm">
                {visible.map((branch) => (
                  <div className="flex items-center justify-between gap-2" key={branch}>
                    <dt className="text-muted-foreground">{branchNames[branch]}</dt><dd><Stock row={row} branch={branch} /></dd>
                  </div>
                ))}
                {props.showMinimum !== false && <div className="flex justify-between gap-2"><dt className="text-muted-foreground">Mínimo</dt><dd className="tabular-nums">{row.minimum}</dd></div>}
                {Boolean(props.showSource) && <div><dt className="text-muted-foreground">Posible origen</dt><dd>{replenishment(row, visible)}</dd></div>}
              </dl>
            </Card>
          ))}
        </ResponsiveGrid>
      </div>
    );
  },
};

function legacyComponents(zuno: ZunoComponents, onBranchChange: (branch: BranchSelection) => void) {
  const { Stack, Grid, Section, Text, Badge, Alert } = zuno;
  return {
    Stack, Grid, Section, Badge, Alert,
    Text: {
      ...Text,
      render: (context: RenderContext) => Text.render({ ...context, props: { variant: 'muted', ...context.props } }),
    },
    Heading: { ...casaNopalLegacyCatalog.components.Heading, render: renderers.Heading },
    BranchSelect: {
      ...casaNopalLegacyCatalog.components.BranchSelect,
      render: (context: RenderContext) => zuno.Select.render({
        ...context,
        props: { ...context.props, options: branchOptions },
        writeBinding(prop, value) {
          if (!isBranchSelection(value)) return;
          context.writeBinding(prop, value);
          onBranchChange(value);
        },
        emit() {},
      }),
    },
    StatCard: {
      ...casaNopalLegacyCatalog.components.StatCard,
      render(context: RenderContext) {
        const { props } = context;
        const { rows, visible, needsStock } = inventory(props);
        const value = props.metric === 'lowStock' ? rows.filter(needsStock).length
          : props.metric === 'units' ? rows.reduce((sum, row) => sum + visible.reduce((n, key) => n + row[key], 0), 0)
          : rows.length;
        return zuno.Metric.render({ ...context, props: { label: props.label, value } });
      },
    },
    ComparisonTable: { ...casaNopalLegacyCatalog.components.ComparisonTable, render: renderers.ComparisonTable },
    ProductCards: { ...casaNopalLegacyCatalog.components.ProductCards, render: renderers.ProductCards },
  };
}

type ViewProps = {
  components: Record<string, Renderer>;
  catalog: InventoryCatalog;
  actions?: Record<string, (args: Props) => void>;
  data?: ReturnType<typeof inventoryData>;
  initialState?: RememberedFilters;
  spec: unknown;
  onInvalidSpec(error: unknown): void;
  onError?(error: unknown): void;
};

// This bundle uses one React instance for the adapter and its components.
export function createInventoryMount(
  UnfolView: ComponentType<ViewProps>,
  { catalog, components, legacyCatalog, zuno }: {
    catalog: InventoryCatalog;
    components: Record<string, Renderer>;
    legacyCatalog: InventoryCatalog;
    zuno: ZunoComponents;
  },
) {
  return (element: HTMLElement, onError: ViewProps['onInvalidSpec'], options?: {
    remembered?: RememberedFilters;
    onFiltersChange(filters: RememberedFilters): void;
  }) => {
    const root = createRoot(element, { onUncaughtError: onError });
    const remembered = options?.remembered;
    const legacy = legacyComponents(zuno, (branch) => options?.onFiltersChange({ branch }));
    const legacyState = remembered?.branch ? { branch: remembered.branch } : undefined;
    let spec: { state?: unknown; catalogVersion?: string };
    let filters: Partial<InventoryFilters> = {};

    function render() {
      const current = spec.catalogVersion === catalog.version;
      root.render(<UnfolView key={current ? catalog.version : legacyCatalog.version}
        catalog={current ? catalog : legacyCatalog} components={current ? components : legacy}
        initialState={current ? remembered : legacyState} spec={spec} onInvalidSpec={onError} onError={onError}
        actions={current ? actions : undefined} data={current ? inventoryData(filters) : undefined} />);
    }

    function apply(update: Props) {
      const patch = inventoryFilterState(update);
      filters = { ...filters, ...patch };
      const { branch, product } = patch;
      if (branch || product) options?.onFiltersChange({ branch, product });
      render();
    }

    const actions = {
      'inventory.setBranch': ({ branch }: Props) => apply({ branch }),
      'inventory.setProduct': ({ product }: Props) => apply({ product }),
      'inventory.setOnlyLow': ({ onlyLow }: Props) => apply({ onlyLow }),
    };
    return {
      update(input: unknown) {
        spec = input as typeof spec;
        filters = { ...inventoryFilterState(spec.state), ...remembered };
        render();
      },
      unmount: () => root.unmount(),
    };
  };
}
