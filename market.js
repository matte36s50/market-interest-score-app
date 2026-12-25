// The data layer shared by the overview, the HAGI indexes page and the MII page:
// loading, monthly and year-to-date datasets, formatting and derived figures.
// Each page's own script comes after it.

// S3 CSV URLs
// Every model month, already scored (data/pipelines/score_mii.js).
const CSV_URL = "data/mii_scores.csv";
const BAT_CSV_URL = "https://my-mii-reports.s3.us-east-2.amazonaws.com/bat.csv";

// Lot-level index from bat.csv: "make|normalizedModel" -> array of individual auction records.
// Lets the dashboard drill down from a monthly model average to the individual sales behind it.
let batLots = {};

// Some manufacturers appear under more than one brand name across the two data
// sources: MII files Datsun-era cars under "Nissan" (keeping "Datsun" in the
// model name), while bat.csv files them under make "Datsun". MAKE_ALIASES maps
// every such brand to a single canonical make so the two datasets join up.
const MAKE_ALIASES = {
    'Datsun': 'Nissan',
};

// Canonical make for a raw make/manufacturer value (alias -> canonical).
function canonicalMake(make) {
    return MAKE_ALIASES[make] || make;
}

// Every brand name a canonical make can appear under (itself + its aliases),
// used to strip a leading brand word from model names on both sides.
const MAKE_PREFIXES = (() => {
    const map = {};
    Object.entries(MAKE_ALIASES).forEach(([alias, canon]) => {
        if (!map[canon]) map[canon] = [canon];
        map[canon].push(alias);
    });
    return map;
})();

// Normalize a model name so MII and bat.csv keys line up: canonicalize the make,
// strip any leading brand word it may carry (e.g. "Datsun 240Z" -> "240Z",
// "Porsche LWB 911T" -> "LWB 911T"), and drop year-range suffixes (e.g.
// "(1969-1973)"). Applied identically to both datasets, so case differences and
// alias brands resolve to the same key.
function normalizeModelKey(make, rawModel) {
    const canon = canonicalMake(make);
    let model = rawModel || '';
    const prefixes = MAKE_PREFIXES[canon] || [canon];
    for (const prefix of prefixes) {
        if (model.toLowerCase().startsWith(prefix.toLowerCase() + ' ')) {
            model = model.slice(prefix.length + 1);
            break;
        }
    }
    return model.replace(/\s*\(\d{4}-\d{4}\)$/, '').trim();
}

// The join key for a make/model pair. Case-folded on BOTH halves: the MII
// pipeline title-cases its manufacturer column ("Detomaso", "Amc", "Bsa")
// while bat.csv keeps the source spelling ("DeTomaso", "AMC", "BSA"), and
// bat.csv itself carries the same model under several casings
// ("DeTomaso Vallelunga" and "DETOMASO VALLELUNGA"). Keying on the raw
// strings split those apart, so ~100 models showed "no auction records"
// while their lots sat in a differently-cased bucket. Display names always
// come from the row itself, never from this key.
function modelJoinKey(make, model) {
    // Through our model list when it is loaded, so a Bring a Trailer lot filed
    // under a duplicate name ("996 Turbo", "TIGUAN") joins the model it is.
    if (window.MII && MII.modelKey) return MII.modelKey(make, MII.canonicalModel(make, model));
    return `${canonicalMake(make).toLowerCase()}|${normalizeModelKey(make, model).toLowerCase()}`;
}

// Parse a bat.csv sale_amount string like "USD $56,000" or "EUR €75,000".
// Returns { amount: Number|null, currency: String }.
function parseSaleAmount(raw) {
    const s = (raw || '').trim();
    const currencyMatch = s.match(/^([A-Z]{3})/);
    const currency = currencyMatch ? currencyMatch[1] : (s.includes('€') ? 'EUR' : (s.includes('£') ? 'GBP' : 'USD'));
    const numMatch = s.match(/([\d,]+(?:\.\d+)?)/);
    const amount = numMatch ? parseFloat(numMatch[1].replace(/,/g, '')) : null;
    return { amount: (amount && amount > 0) ? amount : null, currency };
}

// Parse a bat.csv "views"/"watchers"/numeric field like "6,856 views" -> 6856.
function parseBatNumber(raw) {
    const m = (raw || '').toString().match(/([\d,]+(?:\.\d+)?)/);
    return m ? parseFloat(m[1].replace(/,/g, '')) : null;
}

// A sale_date is valid only if it parses to a plausible recent year. This silently
// drops the epoch-sentinel "12/31/69" rows (null source dates) and other corrupt dates
// so they never pollute counts or charts. parseSaleDate returns null for those.
function parseSaleDate(saleDate) {
    const parts = (saleDate || '').trim().split('/');
    if (parts.length !== 3) return null;
    const monthNum = parseInt(parts[0], 10);
    const dayNum = parseInt(parts[1], 10);
    const yearPart = parts[2].trim();
    const year = parseInt(yearPart.length === 2 ? '20' + yearPart : yearPart, 10);
    if (isNaN(monthNum) || isNaN(dayNum) || isNaN(year)) return null;
    if (year < 2020 || year > new Date().getFullYear() + 1) return null;
    const month = String(monthNum).padStart(2, '0');
    const day = String(dayNum).padStart(2, '0');
    return { year: String(year), month, day, period: `${year}-${month}`, dayKey: `${year}-${month}-${day}` };
}

// Build the auction-count map AND the lot-level index from bat.csv in a single pass.
// Returns the counts map ("make|normalizedModel|YYYY-MM" -> count); the lot index is
// stored on the module-global `batLots`.
async function loadBatAuctionCounts() {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        const response = await MII.fetchCsv(BAT_CSV_URL, { mode: 'cors', signal: controller.signal, headers: { 'Accept': 'text/csv' } });
        clearTimeout(timeoutId);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        // The join keys go through our model list, which loads with the signals.
        if (window.MII) await MII.ready;

        return new Promise(resolve => {
            Papa.parse(text, {
                header: true,
                skipEmptyLines: true,
                complete: results => {
                    const counts = {};
                    const lots = {};
                    results.data.forEach(row => {
                        const make = (row.make || '').trim();
                        const rawModel = (row.model || '').trim();
                        // Memorabilia and hard parts are filed under the car's own
                        // make/model; they are not auctions of the car.
                        if (window.MII && !MII.isVehicleLot(row)) return;
                        if (!make || !rawModel) return;

                        const parsed = parseSaleDate(row.sale_date);
                        if (!parsed) return; // drops corrupt/sentinel dates

                        const key = modelJoinKey(make, rawModel);
                        const period = parsed.period;

                        const countKey = `${key}|${period}`;
                        counts[countKey] = (counts[countKey] || 0) + 1;

                        const { amount, currency } = parseSaleAmount(row.sale_amount);
                        const saleType = (row.sale_type || '').trim().toLowerCase();
                        const lotKey = key;
                        (lots[lotKey] = lots[lotKey] || []).push({
                            date: parsed.dayKey,
                            period,
                            amount,
                            currency,
                            sold: saleType === 'sold',
                            saleType: (row.sale_type || '').trim() || 'unknown',
                            url: (row.auction_url || '').trim(),
                            year: parseBatNumber(row.year),
                            views: parseBatNumber(row.views),
                            watchers: parseBatNumber(row.watchers),
                            bids: parseBatNumber(row.bids),
                            comments: parseBatNumber(row.comments),
                            category: (row.category || '').trim()
                        });
                    });
                    // Sort each model's lots chronologically for the scatter/table.
                    Object.values(lots).forEach(arr => arr.sort((a, b) => a.date.localeCompare(b.date)));
                    batLots = lots;
                    resolve(counts);
                },
                error: () => resolve({})
            });
        });
    } catch (e) {
        console.warn('Could not load bat.csv auction counts:', e.message);
        return {};
    }
}

// Inject auction_count into MII rows from bat.csv counts map. The map is
// keyed by month, so sum the months the row's period covers — works for both
// monthly ('2025-05') and quarterly ('2025Q2') MII files. When bat.csv has no
// match, keep the pipeline's own auction_count instead of zeroing the row
// (a key-format mismatch here once blanked the whole leaderboard).
function injectAuctionCounts(rows, batCounts) {
    rows.forEach(row => {
        const prefix = `${modelJoinKey(row.manufacturer, row.model)}|`;
        const period = String(row.quarter || '').trim();
        const months = (window.MII && MII.periodMonths) ? MII.periodMonths(period) : [period];
        let sum = 0, found = false;
        months.forEach(m => {
            const c = batCounts[prefix + m];
            if (c != null) { sum += c; found = true; }
        });
        if (found) row.auction_count = String(sum);
    });
}

// Load and parse the MII results CSV from S3.
async function loadCSVData() {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        const response = await fetch(CSV_URL, { mode: 'cors', signal: controller.signal, headers: { 'Accept': 'text/csv' } });
        clearTimeout(timeoutId);

        if (!response.ok) {
            let errorMessage = `HTTP error! status: ${response.status}`;
            if (response.status === 403) {
                errorMessage += ' - Access Denied. Check S3 bucket permissions and CORS configuration.';
            } else if (response.status === 404) {
                errorMessage += ' - File not found. Verify the CSV file exists at the specified URL.';
            }
            throw new Error(errorMessage);
        }

        const csvText = await response.text();
        return new Promise((resolve, reject) => {
            Papa.parse(csvText, {
                header: true,
                skipEmptyLines: true,
                complete: (results) => {
                    if (results.errors.length > 0) {
                        console.warn('CSV parsing errors:', results.errors);
                        if (results.data.length === 0) {
                            reject(new Error('CSV parsing failed: ' + results.errors[0].message));
                            return;
                        }
                    }
                    resolve(results.data);
                },
                error: (error) => reject(new Error('CSV parsing error: ' + error.message))
            });
        });
    } catch (error) {
        if (error.name === 'AbortError') {
            throw new Error('Request timeout - S3 server did not respond within 15 seconds');
        } else if (error.message.includes('Failed to fetch')) {
            throw new Error('Network error - Unable to reach S3. Check your internet connection or S3 CORS settings.');
        }
        throw error;
    }
}

// ---------------------------------------------------------------------------
// Dataset: MII rows aggregated per month (and year to date) into makes and
// models. One dataset is built per vehicle class, from rows already scored
// against every car of their month (all classes), so a car's MII is the same
// in every view.
// ---------------------------------------------------------------------------

function groupBy(list, keyFn) {
    const map = new Map();
    list.forEach(item => {
        const k = keyFn(item);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(item);
    });
    return map;
}

function mean(values) {
    const v = values.filter(x => x != null && isFinite(x));
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}

function median(values) {
    const v = values.filter(x => x != null && isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const num = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };

// Makes and models for one period's rows. Trends are applied afterwards,
// once the period they compare against has been built.
function summarizePeriod(rows, grain) {
    const manufacturers = [...groupBy(rows, r => r.manufacturer)].map(([make, mRows]) => {
        const auctions = mRows.reduce((s, r) => s + (num(r.auction_count) || 0), 0);
        const sold = mRows.reduce((s, r) => s + (num(r.sold) || 0), 0);
        const prices = mRows.map(r => num(r.price)).filter(p => p > 0);

        const models = [...groupBy(mRows, r => r.model)].map(([model, rs]) => {
            const mAuctions = rs.reduce((s, r) => s + (num(r.auction_count) || 0), 0);
            const mSold = rs.reduce((s, r) => s + (num(r.sold) || 0), 0);
            const mPrices = rs.map(r => num(r.price)).filter(p => p > 0);
            return {
                make, model,
                months: rs.length,
                auctions: mAuctions,
                sold: mSold,
                // mii_score is already a per-model-month figure, so the period
                // average divides by months, never by the auction count.
                mii: mean(rs.map(r => num(r.mii_score))) || 0,
                avgPrice: mean(mPrices) || 0,
                sellThrough: mAuctions > 0 ? Math.round((mSold / mAuctions) * 100) : 0,
                avgBids: mean(rs.map(r => num(r.bids))),
                avgViews: mean(rs.map(r => num(r.views))),
                avgComments: mean(rs.map(r => num(r.comments))),
                decade: num(rs.find(r => num(r.decade) != null)?.decade),
                confidence: MII.confidenceFor(mAuctions, grain),
                ci: window.HAGI_INDEXES ? HAGI_INDEXES.constituentFor(make, model) : null,
                trend: null, trendPoints: null, trendAuctions: null
            };
        }).sort((a, b) => b.mii - a.mii);

        return {
            make,
            auctions,
            sold,
            miiScore: mean(mRows.map(r => num(r.mii_score))) || 0,
            avgPrice: mean(prices) || 0,
            sellThrough: auctions > 0 ? Math.round((sold / auctions) * 100) : 0,
            confidence: MII.confidenceFor(auctions, grain),
            models,
            modelMap: new Map(models.map(m => [m.model, m])),
            rows: mRows,
            trend: null, trendPoints: null, trendAuctions: null
        };
    }).sort((a, b) => b.miiScore - a.miiScore);

    return { manufacturers, makeMap: new Map(manufacturers.map(m => [m.make, m])), rows };
}

// Change from `fromP` to `toP`, written onto `target`'s makes and models.
// The sample a move is judged on is the thinner of the two months, so a jump
// from one lucky sale is tested against the noise floor of one sale.
function applyTrends(target, fromP, toP) {
    if (!fromP || !toP) return;
    const setTrend = (obj, a, b, score) => {
        if (!a || !b || !(a[score] > 0)) return;
        obj.trendPoints = b[score] - a[score];
        obj.trend = (obj.trendPoints / a[score]) * 100;
        obj.trendAuctions = Math.min(a.auctions, b.auctions);
    };
    target.manufacturers.forEach(m => {
        const a = fromP.makeMap.get(m.make);
        const b = toP.makeMap.get(m.make);
        setTrend(m, a, b, 'miiScore');
        m.models.forEach(md => setTrend(md, a?.modelMap.get(md.model), b?.modelMap.get(md.model), 'mii'));
    });
}

// The class a lot belongs to: its model's, from the MII rows, or for a model
// that never sold (so has no row), Bring a Trailer's own category.
let KEY_CLASS = null;
function lotClass(key, lot) {
    if (!KEY_CLASS) {
        KEY_CLASS = new Map();
        RAW_ROWS.forEach(r => {
            const c = (r.vehicle_class || '').trim();
            if (c) KEY_CLASS.set(modelJoinKey(r.manufacturer, r.model), c);
        });
    }
    return KEY_CLASS.get(key) || (lot.category === 'Motorcycles' ? 'motorcycle' : 'car');
}

// The Market MII for each month and the year to date (see MII.marketScore):
// every vehicle listing in the class, sold or not, ranked against every
// listing of the reference year. Keyed like the dataset's months. When the
// data does not reach back to most of the reference year, the first twelve
// complete months stand in for it.
function marketLevels(ds, vclass, rawMonths, keyOf) {
    const out = { levels: {}, ref: null };
    if (!window.MII?.marketScore) return out;
    const byMonth = new Map(rawMonths.map(m => [m, []]));
    Object.entries(batLots).forEach(([key, lots]) => lots.forEach(l => {
        const bucket = byMonth.get(l.period);
        if (bucket && (vclass === 'all' || lotClass(key, l) === vclass)) bucket.push(l);
    }));
    const latest = rawMonths[rawMonths.length - 1];
    const { from, to } = MII.MARKET_REFERENCE;
    let refMonths = rawMonths.filter(m => m >= from && m <= to && m !== latest);
    if (refMonths.length < 6) refMonths = rawMonths.filter(m => m !== latest).slice(0, 12);
    const refLots = refMonths.flatMap(m => byMonth.get(m));
    if (!refLots.length) return out;
    const ref = MII.marketReference(refLots);
    rawMonths.forEach(m => { out.levels[keyOf(m)] = MII.marketScore(byMonth.get(m), ref); });
    if (ds.ytdMonths) {
        const ytd = rawMonths.filter(m => ds.ytdMonths.includes(keyOf(m)));
        out.levels.YTD = MII.marketScore(ytd.flatMap(m => byMonth.get(m)), ref);
    }
    out.ref = { from: refMonths[0], to: refMonths[refMonths.length - 1] };
    return out;
}

function buildDataset(rows, vclass = 'all') {
    // Only well-formed periods: some upstream rows carry a model name (R60, K100)
    // in the quarter column, which would otherwise become a bogus month.
    const valid = rows.filter(r => /^\d{4}(-\d{2}|Q[1-4])$/.test(String(r.quarter || '').trim()) && r.manufacturer && r.model && isFinite(parseFloat(r.mii_score)));
    const rawMonths = [...new Set(valid.map(r => r.quarter))].sort();
    if (!rawMonths.length) return null;

    // The newest month is always partial: it is labelled month to date.
    const latest = rawMonths[rawMonths.length - 1];
    const keyOf = m => (m === latest ? `${m}-MTD` : m);
    const byMonth = groupBy(valid, r => r.quarter);

    const ds = { months: rawMonths.map(keyOf), quarterData: {}, cache: {} };

    // Months the upstream capture largely missed: under half the typical
    // month's lots (January 2026 has about a third). Each car's MII still
    // ranks fairly within such a month, but the market-level figures rest on
    // a fraction of the market, so none is ever used as a comparison point.
    const lots = rawMonths.map(m => byMonth.get(m).reduce((s, r) => s + (num(r.auction_count) || 0), 0));
    const typical = median(lots.filter((_, i) => rawMonths[i] !== latest));
    ds.thin = new Set(rawMonths.filter((m, i) => m !== latest && typical > 0 && lots[i] < typical / 2).map(keyOf));
    rawMonths.forEach((m, i) => {
        const key = keyOf(m);
        ds.quarterData[key] = summarizePeriod(byMonth.get(m), 'monthly');
        if (i > 0) applyTrends(ds.quarterData[key], ds.quarterData[keyOf(rawMonths[i - 1])], ds.quarterData[key]);
    });

    // Year to date: every month of the latest year, with change measured from
    // January to the last complete month (the partial month would make it
    // noise), skipping an incomplete month at either end.
    const year = latest.slice(0, 4);
    const ytdRaw = rawMonths.filter(m => m.startsWith(year));
    if (ytdRaw.length) {
        ds.quarterData.YTD = summarizePeriod(ytdRaw.flatMap(m => byMonth.get(m)), 'quarterly');
        ds.ytdMonths = ytdRaw.map(keyOf);
        const full = ds.ytdMonths.filter(k => !k.endsWith('-MTD') && !ds.thin.has(k));
        if (full.length >= 2) {
            ds.ytdFrom = full[0];
            ds.ytdTo = full[full.length - 1];
            applyTrends(ds.quarterData.YTD, ds.quarterData[ds.ytdFrom], ds.quarterData[ds.ytdTo]);
        }
    }
    ds.periods = ds.quarterData.YTD ? [...ds.months, 'YTD'] : [...ds.months];
    const market = marketLevels(ds, vclass, rawMonths, keyOf);
    ds.levels = market.levels;
    ds.levelRef = market.ref;
    return ds;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const STATE = {
    period: null,
    vclass: 'all',
    minAuctions: 10,
    sortBy: 'miiScore',
    sortOrder: 'desc',
    makeSearch: '',
    modelSearch: '',
    ciOnly: false,
    ciIndex: 'bmw-ci',
    makeView: 'table',
    mapMode: 'ci',
    showAllMakes: false,
    make: null
};

let RAW_ROWS = [];
const DATASETS = {};
let DS = null;
const charts = {};

const LEADERBOARD_ROWS = 20;
// A model needs this many auctions in the period to rank; below it single
// lucky sales crowd out everything else. Search and the BMW CI view ignore it.
const MIN_MODEL_AUCTIONS = 3;
const HEATMAP_ROWS = 16;
const PRICE_TICKS = [1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6];

function datasetFor(vclass) {
    if (!DATASETS[vclass]) {
        const rows = vclass === 'all' ? RAW_ROWS : RAW_ROWS.filter(r => (r.vehicle_class || '').trim() === vclass);
        DATASETS[vclass] = buildDataset(rows, vclass);
    }
    return DATASETS[vclass];
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Display names. The MII pipeline title-cases makes ("Detomaso", "Amc"),
// and a few BaT model groups arrive in capitals ("MUSTANG"). These only change
// what is shown; every join and lookup keeps the raw value.
const MAKE_LABELS = {
    'Ac': 'AC', 'Ajs': 'AJS', 'Am General': 'AM General', 'Amc': 'AMC', 'American Lafrance': 'American LaFrance',
    'Bac': 'BAC', 'Bsa': 'BSA', 'Cz': 'CZ', 'Desoto': 'DeSoto', 'Detomaso': 'De Tomaso', 'Dkw': 'DKW', 'Ebr': 'EBR',
    'Gaz': 'GAZ', 'Ineos': 'INEOS', 'Ktm': 'KTM', 'Lasalle': 'LaSalle', 'Lti': 'LTI', 'Mccormick': 'McCormick',
    'Mv Agusta': 'MV Agusta', 'Nsu': 'NSU', 'Osca': 'OSCA', 'Reo': 'REO', 'Ruf': 'RUF', 'Speed Utv': 'Speed UTV'
};
const mk = make => MAKE_LABELS[make] || make;
// All-capital model names get words of four or more letters title-cased;
// short tokens (AMG, GT, SS) and anything with a digit are left alone.
const md = model => (/[a-z]/.test(model) || !/[A-Z]{4}/.test(model)) ? model
    : model.replace(/\b[A-Z]{4,}\b/g, w => w[0] + w.slice(1).toLowerCase());

// "Make Model" for titles, without doubling a make the model name already
// starts with ("Volkswagen Bay-Window Bus", "DeTomaso Pantera").
function fullName(make, model) {
    const squash = t => t.toLowerCase().replace(/[^a-z0-9]/g, '');
    const label = md(model);
    return squash(label).startsWith(squash(mk(make))) || squash(label).startsWith(squash(make)) ? label : `${mk(make)} ${label}`;
}

// "$171K" under a million, "$1.66M" above.
function formatPrice(amount) {
    if (amount == null || !isFinite(amount) || amount <= 0) return '—';
    if (amount >= 1e6) return `$${(amount / 1e6).toFixed(2)}M`;
    return `$${(amount / 1000).toFixed(0)}K`;
}

function formatCurrency(amount, currency) {
    if (amount == null) return '—';
    const symbol = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : '$';
    const prefix = (currency && currency !== 'USD') ? `${currency} ${symbol}` : symbol;
    return `${prefix}${Math.round(amount).toLocaleString()}`;
}

const fmt1 = v => (v == null || !isFinite(v) ? '—' : v.toFixed(1));
const fmtInt = v => (v == null || !isFinite(v) ? '—' : Math.round(v).toLocaleString());
const signed = (v, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;

function monthDate(key) {
    const m = String(key).replace('-MTD', '').match(/^(\d{4})-(\d{2})$/);
    return m ? new Date(+m[1], +m[2] - 1, 1) : null;
}

// "Sep 2026", "Oct 2026 (MTD)", "YTD".
function shortPeriod(key) {
    if (key === 'YTD') return 'YTD';
    const d = monthDate(key);
    if (!d) return key;
    const label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    return key.endsWith('-MTD') ? `${label} (MTD)` : label;
}

// "September 2026", "October 2026, to date", "2026 to date".
function longPeriod(key) {
    if (key === 'YTD') return `${DS?.ytdMonths?.[0]?.slice(0, 4) || ''} to date`.trim();
    const d = monthDate(key);
    if (!d) return key;
    const label = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return key.endsWith('-MTD') ? `${label}, to date` : label;
}

const monthName = key => monthDate(key)?.toLocaleDateString('en-US', { month: 'long' }) || key;
const axisMonth = key => `${monthDate(key)?.toLocaleDateString('en-US', { month: 'short' })} ’${key.slice(2, 4)}`;

// The period a selected period's changes are measured from, and how to say it.
function baselineKey(key) {
    if (key === 'YTD') return DS.ytdFrom || null;
    const i = DS.months.indexOf(key);
    return i > 0 ? DS.months[i - 1] : null;
}
// The month a market-level figure compares against: the previous month, or
// the one before it when that month's capture was incomplete.
function solidBaseline(key) {
    let b = baselineKey(key);
    while (b && key !== 'YTD' && DS.thin?.has(b)) b = baselineKey(b);
    return b;
}
function baselinePhrase(key) {
    if (key === 'YTD') return DS.ytdFrom ? `${monthName(DS.ytdFrom)} to ${monthName(DS.ytdTo)}` : '';
    const b = baselineKey(key);
    return b ? `vs ${shortPeriod(b)}` : '';
}

// A change in MII points, coloured only when it clears the noise floor for
// the sample behind it. Below the floor it is greyed with a dotted underline:
// at one auction a month the median swing is 10.5 points, so small moves are
// usually which cars crossed the block, not the market moving.
function deltaHTML(points, auctions, opts = {}) {
    if (points == null || !isFinite(points)) return `<span class="muted">—</span>`;
    const label = `${signed(points)}${opts.unit || ''}`;
    if (Math.abs(points) < 0.05) return `<span class="muted">${label}</span>`;
    if (auctions != null && MII.moveStrength(points, auctions) === 'noise') {
        const floor = MII.noiseFloor(auctions);
        return `<span class="noise" title="${Math.abs(points).toFixed(1)} points on ${auctions} auction(s): under the ${floor.median}-point median swing at this sample size, so within normal sampling noise">${label}</span>`;
    }
    const arrow = points > 0 ? '▲' : '▼';
    return `<span class="${points > 0 ? 'up' : 'down'}" title="MII points ${esc(baselinePhrase(STATE.period))}"><span aria-hidden="true" style="font-size:.72em;margin-right:3px">${arrow}</span>${label}</span>`;
}

// Three-step signal meter plus the level's name; filled steps carry it, so
// it reads the same without colour.
function confidenceHTML(level) {
    const filled = { High: 3, 'Medium-High': 2, Medium: 1, Low: 0 }[level] ?? 1;
    const bars = [0, 1, 2].map(i =>
        `<span style="display:block;width:4px;border-radius:1px;height:${6 + i * 3}px;background:${i < filled ? 'var(--ink)' : 'var(--line)'}"></span>`
    ).join('');
    return `<span style="display:inline-flex;align-items:center;gap:8px" title="${esc(level)} confidence">
        <span style="display:inline-flex;align-items:flex-end;gap:2px;height:12px" aria-hidden="true">${bars}</span>
        <span class="muted" style="font-size:13px">${esc(level)}</span></span>`;
}

function sparkline(values, opts = {}) {
    const w = opts.w || 84, h = opts.h || 24, pad = 3;
    const pts = values.map((v, i) => ({ v, i })).filter(p => p.v != null && isFinite(p.v));
    if (pts.length < 2) return `<span class="muted">—</span>`;
    const min = Math.min(...pts.map(p => p.v)), max = Math.max(...pts.map(p => p.v));
    const range = max - min || 1;
    const x = i => pad + (i / Math.max(1, values.length - 1)) * (w - pad * 2);
    const y = v => pad + (1 - (v - min) / range) * (h - pad * 2);
    const d = pts.map((p, j) => `${j ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    const last = pts[pts.length - 1];
    const stroke = opts.stroke || 'var(--dot)';
    const dot = opts.dot || 'var(--accent)';
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true" style="display:block;overflow:visible">
        <path d="${d}" fill="none" style="stroke:${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="${x(last.i).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="2.6" style="fill:${dot}"/></svg>`;
}

// ---------------------------------------------------------------------------
// Derived figures
// ---------------------------------------------------------------------------

function period(key = STATE.period) { return DS?.quarterData[key] || null; }

// A move worth reporting: it clears the 90th-percentile noise floor for its
// sample, and both ends of the comparison rest on at least three auctions.
function isRealMove(x) {
    return x.trendPoints != null && x.trendAuctions >= MIN_MODEL_AUCTIONS
        && MII.moveStrength(x.trendPoints, x.trendAuctions) === 'signal';
}

function marketStats(key) {
    const cacheKey = `ms|${STATE.minAuctions}|${key}`;
    if (DS.cache[cacheKey] !== undefined) return DS.cache[cacheKey];
    const p = period(key);
    let out = null;
    if (p) {
        const q = p.manufacturers.filter(m => m.auctions >= STATE.minAuctions);
        const models = q.flatMap(m => m.models).filter(m => m.auctions > 0);
        const tradedModels = p.manufacturers.reduce((s, m) => s + m.models.filter(x => x.auctions > 0).length, 0);
        const auctions = q.reduce((s, m) => s + m.auctions, 0);
        const sold = q.reduce((s, m) => s + m.sold, 0);
        // The Market MII. A car's MII ranks it against its own month, so the
        // market's average MII sits near 50 by design and cannot show whether
        // the market as a whole is drawing more attention. The Market MII
        // can: the typical listing's views, watchers, comments and bids,
        // ranked against a fixed reference year, across every make in view,
        // qualifying or not (see marketLevels).
        const typical = DS.levels?.[key] || null;
        out = {
            makes: q.length,
            allMakes: p.manufacturers.length,
            mii: q.length ? mean(q.map(m => m.miiScore)) : null,
            level: typical?.score ?? null,
            typical,
            auctions,
            sellThrough: auctions > 0 ? (sold / auctions) * 100 : null,
            medianPrice: median(models.map(m => m.avgPrice).filter(v => v > 0)),
            models: tradedModels
        };
    }
    DS.cache[cacheKey] = out;
    return out;
}

function allModels(key = STATE.period) {
    const p = period(key);
    return p ? p.manufacturers.flatMap(m => m.models) : [];
}

// "Unknown" is BaT's bucket for lots it could not attribute to a make. It
// stays in the tables but is never ranked or reported as a finding.
const isNamedMake = make => make !== 'Unknown';

function rankedModels(key = STATE.period) {
    return allModels(key).filter(m => m.auctions >= MIN_MODEL_AUCTIONS && isNamedMake(m.make));
}

// Months to draw for a series ending at the selected period.
function seriesMonths(count = 12) {
    const end = STATE.period === 'YTD' ? DS.months.length - 1 : DS.months.indexOf(STATE.period);
    return DS.months.slice(Math.max(0, end - count + 1), end + 1);
}

function makeSeries(make, months = DS.months) {
    return months.map(k => DS.quarterData[k]?.makeMap.get(make)?.miiScore ?? null);
}

// Ordinary least squares of MII on log10(price) across ranked models: the
// interest a model's price alone predicts. A model's residual is how far its
// attention runs above (or below) that.
function priceFit(models) {
    const pts = models.filter(m => m.avgPrice > 0).map(m => ({ m, x: Math.log10(m.avgPrice), y: m.mii }));
    if (pts.length < 8) return null;
    const mx = mean(pts.map(p => p.x)), my = mean(pts.map(p => p.y));
    let sxy = 0, sxx = 0;
    pts.forEach(p => { sxy += (p.x - mx) * (p.y - my); sxx += (p.x - mx) ** 2; });
    const b = sxx ? sxy / sxx : 0;
    const a = my - b * mx;
    pts.forEach(p => { p.m.residual = p.y - (a + b * p.x); });
    return { a, b, predict: price => a + b * Math.log10(price) };
}

// --- HAGI indexes ---------------------------------------------------------

// The index the spotlight shows (BMW CI, MBCI or MBCI Emerging Classics).
function activeIndex() {
    return HAGI_INDEXES.byId(STATE.ciIndex) || HAGI_INDEXES.INDEXES[0];
}

// The badge naming the index a model's constituent belongs to, or ''.
function ciBadge(m) {
    return m?.ci ? `<span class="ci-badge" title="${esc(m.ci.index.name)} constituent">${esc(m.ci.index.short)}</span>` : '';
}

// One constituent's figures for a period: its matched model groups combined,
// MII weighted by auctions so a one-sale variant cannot swamp the main one.
function ciConstituentStats(c, key) {
    const make = period(key)?.makeMap.get(c.index.make);
    if (!make || !c.models.length) return null;
    const wanted = new Set(c.models.map(m => m.toLowerCase()));
    const models = make.models.filter(m => wanted.has(m.model.toLowerCase()));
    if (!models.length) return null;
    const auctions = models.reduce((s, m) => s + m.auctions, 0);
    const weights = models.map(m => (auctions > 0 ? m.auctions : 1));
    const wsum = weights.reduce((s, w) => s + w, 0);
    const mii = models.reduce((s, m, i) => s + m.mii * weights[i], 0) / wsum;
    const priced = models.filter(m => m.avgPrice > 0);
    const pw = priced.reduce((s, m) => s + Math.max(1, m.auctions), 0);
    const sold = models.reduce((s, m) => s + m.sold, 0);
    return {
        mii, auctions, models,
        avgPrice: pw ? priced.reduce((s, m) => s + m.avgPrice * Math.max(1, m.auctions), 0) / pw : 0,
        sellThrough: auctions > 0 ? Math.round((sold / auctions) * 100) : null
    };
}

// A constituent's attention (search, YouTube and social; see MII.attentionFor)
// for a period: the mean over its model groups and, for the year to date, the
// months measured so far. Null where none was measured.
function ciAttention(c, key) {
    if (!window.MII?.attentionFor) return null;
    const months = key === 'YTD' ? (DS.ytdMonths || []) : [key];
    return mean(c.models.flatMap(m => months.map(k => MII.attentionFor(c.index.make, m, k))));
}

// An index's figures for a period. The basket averages the cards, so a model
// group that stands for several of the index's cars counts once; the counts
// of cars traded and measured are of the index's own list.
//
// A basket of fewer than CI_MIN_CARS cars is thin: one sale can move it ten
// points or more (two baskets of different cars once landed on the same
// 60.2). It is shown greyed with its car count, hollow on the chart, and
// never made an insight. MBCI Emerging is always thin: only three of its six
// cars can be measured on Bring a Trailer.
const CI_MIN_CARS = 4;
function ciPeriod(key, idx = activeIndex()) {
    const cacheKey = `ci|${idx.id}|${key}`;
    if (DS.cache[cacheKey]) return DS.cache[cacheKey];
    const items = idx.constituents.map(c => ({ c, s: ciConstituentStats(c, key), a: ciAttention(c, key) }));
    const present = items.filter(i => i.s);
    const attended = items.filter(i => i.a != null);
    const cars = list => list.reduce((s, i) => s + i.c.count, 0);
    const out = {
        idx,
        items,
        present: cars(present),
        total: idx.size,
        basket: present.length ? mean(present.map(i => i.s.mii)) : null,
        cars: present.length,
        thin: present.length > 0 && present.length < CI_MIN_CARS,
        // The same constituents every month, traded or not.
        attention: attended.length ? mean(attended.map(i => i.a)) : null,
        attended: cars(attended),
        auctions: present.reduce((s, i) => s + i.s.auctions, 0)
    };
    DS.cache[cacheKey] = out;
    return out;
}

// "Top 4%": the share of all models in the period scoring at or above this.
function topShare(mii, key = STATE.period) {
    const all = allModels(key).filter(m => m.auctions > 0);
    if (!all.length) return null;
    const above = all.filter(m => m.mii > mii).length;
    return Math.max(1, Math.ceil(((above + 1) / all.length) * 100));
}
