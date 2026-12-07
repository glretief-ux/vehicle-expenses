import { parseExpense } from '../src/worker.js';
import assert from 'node:assert/strict';

const cases = [
  ['add 1200 in petrol', { amount: 1200, category: 'Fuel' }],
  ['Add R1,200 in petrol', { amount: 1200, category: 'Fuel' }],
  ['add 1 200 petrol', { amount: 1200, category: 'Fuel' }],
  ['add 850.50 diesel 40 litres at 85,000 km', { amount: 850.5, category: 'Fuel', litres: 40, odometer: 85000 }],
  ['add 3500 for the service', { amount: 3500, category: 'Service' }],
  ['spent 4200 on two new tyres', { amount: 4200, category: 'Tyres' }],
  ['add 12,50 parking', { amount: 12.5, category: 'Tolls & Parking' }],
  ['add 95 car wash', { amount: 95, category: 'Washing' }],
  ['add 2300 brake pads', { amount: 2300, category: 'Repairs' }],
  ['add 600 insurance', { amount: 600, category: 'Insurance' }],
  ['add 300 something odd', { amount: 300, category: 'Other' }],
  ['add 500 petrol yesterday', { amount: 500, category: 'Fuel', daysAgo: 1 }],
  ['add one 200 in petrol', { amount: 1200, category: 'Fuel' }],
  ['add one and 200 in petrol', { amount: 1200, category: 'Fuel' }],
  ['add twelve hundred petrol', { amount: 1200, category: 'Fuel' }],
  ['add one thousand two hundred in petrol', { amount: 1200, category: 'Fuel' }],
  ['add fifty petrol', { amount: 50, category: 'Fuel' }],
  ['At One twee hundred liters of viel', { amount: 1200, category: 'Fuel' }],
  ['add one two hundred rand fuel', { amount: 1200, category: 'Fuel' }],
  ['add een twee honderd diesel', { category: 'Fuel' }],
  ['add 850 diesel 40 litres', { amount: 850, category: 'Fuel', litres: 40 }],
  ['€45 fuel', { amount: 45, category: 'Fuel' }],
];
for (const [text, want] of cases) {
  const got = parseExpense(text);
  for (const k of Object.keys(want)) assert.equal(got[k], want[k], `"${text}" -> ${k}: got ${got[k]}, want ${want[k]} (${JSON.stringify(got)})`);
}
assert.equal(parseExpense('undo').action, 'undo');
assert.equal(parseExpense('delete last').action, 'undo');
assert.ok(parseExpense('add petrol').error);
assert.ok(parseExpense('').error);
console.log('parser OK (' + cases.length + ' cases + undo/error checks)');
