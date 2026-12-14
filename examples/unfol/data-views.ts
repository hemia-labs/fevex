export const dataViewsAgentName = 'data-views';
export const composeViewToolName = 'compose_view';
export const dataViewFilename = 'data-view.unfol.json';

export const dataViewExamples = [
  'Muéstrame los cinco productos con más ventas en Norte, con gráfica, tabla y selector de sucursal.',
  'Crea una tabla de existencias por categoría con selector de almacén, empezando en Central.',
  'Grafica los tickets abiertos por prioridad. Déjame cambiar de equipo, empezando en Soporte.',
];

type FieldOperation = 'filter' | 'group' | 'sum';
const category = (description: string, values?: readonly string[]) => ({
  type: 'string' as const, description, ...(values && { values }), operations: ['filter', 'group'] as readonly FieldOperation[],
});
const amount = (description: string, unit: string) => ({
  type: 'number' as const, description, unit, operations: ['filter', 'sum'] as readonly FieldOperation[],
});
const operations = ['count', 'sort', 'limit'] as const;

export const dataCollections = {
  sales: {
    description: 'Ventas de una tienda en MXN.',
    row: 'Una línea de venta de un producto en una sucursal.',
    operations,
    fields: {
      product: category('Nombre del producto.'),
      branch: category('Sucursal.', ['Centro', 'Norte']),
      month: category('Mes en formato AAAA-MM.', ['2026-10', '2026-11', '2026-12']),
      amount: amount('Importe de la línea en MXN.', 'MXN'),
    },
  },
  inventory: {
    description: 'Existencias y piezas reservadas de un catálogo de artículos.',
    row: 'Un SKU en un almacén. Cada almacén tiene su propio saldo por SKU.',
    operations,
    fields: {
      sku: category('Clave del artículo.'),
      category: category('Categoría del artículo.', ['Iluminación', 'Muebles', 'Textiles']),
      warehouse: category('Almacén.', ['Central', 'Poniente']),
      onHand: amount('Existencias físicas en piezas.', 'piezas'),
      reserved: amount('Piezas reservadas del mismo saldo.', 'piezas'),
    },
  },
  tickets: {
    description: 'Solicitudes de soporte y operaciones.',
    row: 'Un ticket. Los conteos representan tickets.',
    operations,
    fields: {
      team: category('Equipo asignado.', ['Soporte', 'Operaciones']),
      priority: category('Prioridad.', ['Alta', 'Media', 'Baja']),
      status: category('Estado.', ['Abierto', 'En curso', 'Resuelto']),
      channel: category('Canal de entrada.', ['Correo', 'Chat', 'Web']),
      ageDays: amount('Días transcurridos desde el alta.', 'días'),
    },
  },
};
