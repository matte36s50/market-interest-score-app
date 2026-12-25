// What the overview and the HAGI indexes page share: loading the scored market
// for the year to date, and one HAGI index's cars ready to draw.
const LOOK = {
    'bmw-ci': { full: 'HAGI BMW Classic Index', color: '#0068D6' },
    'mbci': { full: 'HAGI Mercedes-Benz Classic Index', color: '#3F3A82' },
    'mbci-emerging': { full: 'HAGI MBCI Emerging Classics', color: '#3F3A82' },
};
const el = id => document.getElementById(id);
const day = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const list = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
const share = v => `${(v * 100).toFixed(1)}%`;

const thisYear = () => DS.ytdMonths[0].slice(0, 4);

// Short names for the longer entries; the rest lose only their chassis code
// ("Z4 M Coupé (E86)"), which the years beside them make plain.
const SHORT = {
    '503': '503', '2002': '2002 ti, tii, Turbo', e9: 'E9 CS, CSi, CSL', e24: '635CSi, M635CSi', z3m: 'Z3 M',
    '320': '290, 320', '500k': '500K, 540K', '170v': '170V', 's-ssk': 'S, SS, SSK', '300-open': '300 open cars, 300S, 300Sc', 'ponton-cab': '220S, 220SE Cabriolet',
    '300sl': '300SL', w113: '230SL, 250SL, 280SL', '600': '600, Pullman', '280se35': '280SE 3.5', e500: '500E, E500',
};
const carName = c => SHORT[c.id] || c.name.replace(/ \([^)]*\)$/, '');

async function loadCsv(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return Papa.parse(await r.text(), { header: true, skipEmptyLines: true }).data;
}

// Scored rows into the shared dataset, read as the year to date.
async function loadMarket() {
    const [rows, meta] = await Promise.all([loadCSVData(), fetch('data/market_meta.json').then(r => (r.ok ? r.json() : {})).catch(() => ({})), MII.ready]);
    RAW_ROWS = rows;
    DS = datasetFor('all');
    if (!DS || !DS.quarterData.YTD) throw new Error('no scored rows for this year');
    STATE.period = 'YTD';
    if (meta.sales_to) el('fresh').textContent = `Online sales to ${day(meta.sales_to)}`;
    el('foot').innerHTML = `<p>${fmtInt(marketStats('YTD').auctions)} Bring a Trailer auctions in ${thisYear()} so far.` +
        (meta.no_bids_from ? ` Most sales from ${day(meta.no_bids_from)} to ${day(meta.no_bids_to)} have no bid count, so those scores rest on the other signals.` : '') + '</p><p><a href="analyze.html">Data analysis</a></p>';
    return meta;
}

// One index for the year to date: its score, and each car with sales, best first.
function indexView(id) {
    const idx = HAGI_INDEXES.byId(id), ci = ciPeriod('YTD', idx);
    const cars = ci.items.filter(i => i.s).map(({ c, s }) => {
        const a = DS.ytdFrom && ciConstituentStats(c, DS.ytdFrom), b = DS.ytdTo && ciConstituentStats(c, DS.ytdTo);
        const move = a && b ? { points: b.mii - a.mii, real: MII.moveStrength(b.mii - a.mii, Math.min(a.auctions, b.auctions)) !== 'noise' } : null;
        return { c, name: carName(c), mii: s.mii, auctions: s.auctions, price: s.avgPrice, top: topShare(s.mii, 'YTD'), move };
    }).sort((x, y) => y.mii - x.mii);
    const market = marketStats('YTD').mii, make = period('YTD').makeMap.get(idx.make);
    return { id, idx, ci, cars, market, make: make ? make.miiScore : null, gap: ci.basket == null ? null : ci.basket - market, ...LOOK[id] };
}

// A scale wide enough for every car given, with the market line somewhere on it.
function scaleFor(cars, market) {
    // Room on the left for a score printed beside a car below the market.
    const v = cars.map(c => c.mii).concat(market), min = Math.min(...v), hi = Math.max(...v) + 3, lo = min - (min < market - 1 ? (hi - min) * .24 : 4);
    return x => (x - lo) / (hi - lo) * 100;
}
// The bar from the market line to the car's score.
function track(mii, market, at, color, value) {
    const up = mii >= market, a = at(Math.min(mii, market)), w = Math.abs(at(mii) - at(market));
    return `<span class="trk${up ? '' : ' below'}"><span class="b" style="left:${a.toFixed(2)}%;width:${w.toFixed(2)}%;background:${color}"></span><span class="d" style="left:${at(mii).toFixed(2)}%;background:${color}"></span>${value
        ? `<span class="v" style="${up ? `left:calc(${at(mii).toFixed(2)}% + 14px)` : `right:calc(${(100 - at(mii)).toFixed(2)}% + 14px)`}">${fmt1(mii)}</span>` : ''}</span>`;
}

function start(render) {
    document.addEventListener('DOMContentLoaded', async () => {
        try {
            const meta = await loadMarket();
            await render(meta);
            el('status').hidden = true;
            el('content').hidden = false;
        } catch (e) {
            console.error(e);
            el('status').textContent = 'The market data could not be loaded. Reload the page to try again.';
        }
    });
}
