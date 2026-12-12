import assert from 'node:assert/strict';
import { test } from 'node:test';

const storage = new Map([
  ['initialized', 'true'],
  ['products', JSON.stringify([
    { id: 'single', name: 'Sample Mug', sku: 'MUG', units: 5, variants: [] },
    { id: 'var', name: 'Sample Tee', sku: 'TEE', units: 7, variants: [
      { id: 'red', variant_name: 'Red', sku: 'TEE-R', units: 3 },
      { id: 'blue', variant_name: 'Blue', sku: 'TEE-B', units: 4 },
    ] },
  ])],
  ...['customers', 'orders', 'movements', 'invoices', 'documents', 'audit_logs'].map(
    key => [key, '[]'],
  ),
].map(([key, value]) => ['erp_storage_v1_' + key, value]));
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});
const { db } = await import('../src/services/database.ts');

const item = (product_id: string, quantity: number, variant_id?: string) => ({
  product_id, quantity, variant_id, rate: 10, discount: 10,
});
const order = (items: ReturnType<typeof item>[]) => db.createOrder({
  customer_name: 'Synthetic Test Customer',
  order_date: '2026-12-11',
  payment_method: 'Cash',
  sales_channel_id: 'sc-1',
  items,
});

test('repeated ordinary and variant lines cannot oversell or write movements', () => {
  // Preload the getters so initialization-only storage writes are excluded.
  db.getSettings();
  db.getCurrencies();
  db.getSalesChannels();
  const before = [...storage];
  assert.match(order([item('single', 3), item('single', 3)]).error ?? '', /Available: 5, Requested: 6/);
  assert.match(order([item('var', 2, 'red'), item('var', 2, 'red')]).error ?? '', /Available: 3, Requested: 4/);
  assert.deepEqual([...storage], before);
});

test('invalid quantities and variant selections do not change inventory', () => {
  const before = [...storage];
  for (const quantity of [-1, 0, 1.5, NaN, Infinity]) {
    assert.equal(order([item('single', quantity)]).success, false);
  }
  assert.equal(order([item('single', 1, 'missing')]).success, false);
  assert.equal(order([item('var', 1)]).success, false);
  assert.deepEqual([...storage], before);
});

test('valid repeated lines and different variants reconcile stock, movements and invoice', () => {
  const result = order([item('single', 2), item('single', 3), item('var', 3, 'red'), item('var', 4, 'blue')]);
  assert.equal(result.success, true, result.error);
  assert.equal(db.getProductById('single')?.units, 0);
  assert.equal(db.getProductById('var')?.units, 0);
  assert.deepEqual(db.getInventoryMovements().map(m => m.quantity_changed).sort((a, b) => a - b), [-4, -3, -3, -2]);
  assert.equal(result.order?.subtotal, 120);
  assert.equal(result.order?.total_amount, 108);
  const invoice = db.createInvoiceFromOrder(result.order!.id);
  assert.equal(invoice.success, true, invoice.error);
  assert.equal(invoice.invoice?.total_amount, 108);
});

test('the explicit negative-stock setting still permits backorders', () => {
  db.updateSettings({ allow_negative_stock: true });
  assert.equal(order([item('single', 1)]).success, true);
  assert.equal(db.getProductById('single')?.units, -1);
});
