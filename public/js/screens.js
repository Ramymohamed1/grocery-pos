// ============================================================================
//  تجميع الشاشات: التهيئة وتحديث كل تاب
// ============================================================================
import { initReturns, loadReturns } from './returns.js';
import { initCredit, loadCredit } from './credit.js';
import { initShift, loadShift, initReport, loadReport, initProducts, loadProducts } from './ops.js';
import { renderLastSales } from './sale.js';
import { initInvoices, loadInvoices } from './invoices.js';
import { initInventory, loadInventory } from './inventory.js';

export function initScreens() {
  initReturns();
  initCredit();
  initShift();
  initReport();
  initProducts();
  initInvoices();
  initInventory();
}

export function refreshView(view) {
  switch (view) {
    case 'sale': renderLastSales(); break;
    case 'returns': loadReturns(); break;
    case 'credit': loadCredit(); break;
    case 'shift': loadShift(); break;
    case 'invoices': loadInvoices(); break;
    case 'report': loadReport(); break;
    case 'products': loadProducts(); break;
    case 'inventory': loadInventory(); break;
    default: break;
  }
}
