// node scripts/test-heat-page.js - the heat page's data step, over the committed files.
const assert = require('assert'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
require(path.join(root, 'heat.js'));
const H = globalThis.MII_HEAT;
function csv(file) {
    const rows = []; let row = [], cell = '', quoted = false;
    const text = fs.readFileSync(path.join(root, 'data', file), 'utf8');
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += c; i++; } else quoted = false; } else cell += c; }
        else if (c === '"') quoted = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
        else cell += c;
    }
    const head = rows.shift();
    return rows.map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const heat = csv('lot_heat.csv'), sales = H.build(heat, csv('index_lots.csv'), csv('room_heat.csv')), all = H.compared(sales);
assert.strictEqual(all.length, heat.filter(r => r.session_flagged !== 'true' && r.multiple_of_low !== '').length);
assert.strictEqual(sales.flatMap(s => s.lots).length, heat.filter(r => r.multiple_of_low !== '').length); // every sale is shown
const bikes = sales.find(s => s.name === 'Gooding Christie’s Rétromobile New York motorcycles');
assert(bikes && bikes.apart && bikes.lots.length === 69 && /Billy Joel/.test(bikes.why));
sales.forEach(s => { assert(s.name && s.date, JSON.stringify(s.name)); assert(s.rate.hit <= s.rate.of); });
all.forEach(l => assert.strictEqual(l.level >= 2, l.multiple >= 1));
const MAKE = { 'bmw-ci': /BMW/, 'mbci': /Mercedes/, 'mbci-emerging': /Mercedes/, 'hagi-f': /Ferrari/, 'hagi-p': /Porsche/, 'hagi-lps': /Lamborghini/ };
Object.keys(MAKE).forEach(id => {
    const cars = all.filter(l => H.inIndex(l, id));
    assert(cars.length, id);
    cars.forEach(l => assert(MAKE[id].test(l.title), id + ' ' + l.title));
});
// HAGI Top takes in every HAGI F and HAGI P car; an M1 is in it and in the BMW CI.
all.filter(l => H.inIndex(l, 'hagi-f') || H.inIndex(l, 'hagi-p')).forEach(l => assert(H.inIndex(l, 'hagi-top')));
all.filter(l => /BMW M1$/.test(l.title)).forEach(l => assert.deepStrictEqual(l.indexes, ['bmw-ci', 'hagi-top']));
// Hershey's two 1937 Cord 812s: only the Phaeton is in the index.
assert.strictEqual(all.filter(l => /1937 Cord 812/.test(l.title) && l.indexes.length).map(l => l.number).join(), '186');
assert(!all.some(l => /Diablo|Murci/.test(l.title) && l.indexes.length));
assert.strictEqual(H.saleName('The Zoute Concours Auction 2026', '', 'Broad Arrow'), 'Broad Arrow Zoute');
assert.strictEqual(H.saleName('RM Monterey Auction 2026', 'Thursday', "RM Sotheby's"), 'RM Monterey Thursday');
assert.strictEqual(H.saleName('Rétromobile New York 2026', 'Day 1 · cars', "Gooding Christie's"), 'Gooding Christie’s Rétromobile New York');
assert.strictEqual(H.dateLabel('2026-08-13', '2026-08-15'), '13 Aug');
assert.strictEqual(H.dateLabel('', '2026-10-07'), 'Oct');
assert.strictEqual(H.headline({ hit: 265, of: 827 }), 'Only one lot in three reaches its low estimate');
assert.strictEqual(H.headline({ hit: 40, of: 100 }), '40% of lots reach their low estimate');
const g = id => { const r = H.rate(all.filter(l => H.inIndex(l, id))); return id + ' ' + r.hit + '/' + r.of; };
console.log(sales.length, 'sales', H.rate(all), ['hagi-top', ...Object.keys(MAKE)].map(g).join(', '));
console.log('All tests passed');
