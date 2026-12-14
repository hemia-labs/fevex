import { dataCollections } from '../../unfol/data-views';

type Row = Record<string, string | number | boolean>;

const products = ['Mesa', 'Silla', 'Lámpara', 'Repisa', 'Banco', 'Espejo'];
const sales = dataCollections.sales.fields.branch.values!.flatMap((branch, branchIndex) =>
  dataCollections.sales.fields.month.values!.flatMap((month, monthIndex) =>
    products.map((product, productIndex) => ({
      branch, month, product,
      amount: (branchIndex === 1 ? 6 - productIndex : productIndex + 1) * (monthIndex + 2) * 100 + (branchIndex === 0 ? 50 : 0),
    })),
  ),
);
const items = [
  { sku: 'LU-01', category: 'Iluminación', onHand: 30, reserved: 8 },
  { sku: 'LU-02', category: 'Iluminación', onHand: 12, reserved: 3 },
  { sku: 'MU-01', category: 'Muebles', onHand: 16, reserved: 7 },
  { sku: 'MU-02', category: 'Muebles', onHand: 28, reserved: 10 },
  { sku: 'TX-01', category: 'Textiles', onHand: 48, reserved: 9 },
  { sku: 'TX-02', category: 'Textiles', onHand: 35, reserved: 5 },
];
const inventory = dataCollections.inventory.fields.warehouse.values!.flatMap((warehouse, index) =>
  items.map(({ onHand, reserved, ...item }, itemIndex) => ({
    ...item, warehouse, onHand: onHand + index * (itemIndex + 3), reserved: reserved + index * 2,
  })),
);
const ticketFields = dataCollections.tickets.fields;
const tickets = ticketFields.team.values!.flatMap((team, teamIndex) =>
  ticketFields.priority.values!.flatMap((priority, priorityIndex) =>
    ticketFields.status.values!.flatMap((status, statusIndex) =>
      Array.from({ length: 1 + ((teamIndex + priorityIndex * 2 + statusIndex) % 5) }, (_, index) => ({
        team, priority, status, channel: ticketFields.channel.values![(index + statusIndex) % 3]!,
        ageDays: index + priorityIndex + statusIndex + 1,
      })),
    ),
  ),
);

export const sampleRows: Record<keyof typeof dataCollections, readonly Row[]> = { sales, inventory, tickets };
