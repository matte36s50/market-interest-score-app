// MII normalization + scoring. PRIVATE: this file is never published.
// score_mii.js runs it when the site is built and publishes only the results.
//
// The upstream pipeline that produces mii_results_latest.csv normalizes each
// MII input with MIN-MAX scaling (value / dataset-max). On the heavily
// right-skewed auction data that crushes almost every car toward 0 — the typical
// car's normalized price is ~0.01 — so scores pile up in the 20s/30s and the
// published 0-100 scale is never realised.
//
// This module replaces that with PERCENTILE-RANK normalization, computed
// from the raw columns. A car's value on each input becomes its rank
// among the cars of the same month (0 = lowest, 1 = highest, ~0.5 = median),
// so models spread across the full 0-100 range and the score answers "how does
// this car rank against that month's field" rather than "what fraction of the
// single priciest car".
//
// It also joins the measured signal files collected by data/pipelines/ —
// social, Google Trends and YouTube — onto the raw columns before ranking,
// because upstream ships those three inputs empty.
//

'use strict';

const page = require('../../mii-normalize.js').MII;
const { parseCsvLine, indexSignal, periodMonths, modelKey, canonicalModel, modelFlag } = page;

// Canonical MII formula: raw source column, the normalized column it writes,
// the weight in the composite, and a display label. Weights sum to 1.0, so
// mii_score = 100 * Σ(weight × percentileRank) lands in [0, 100]. This is
// the one definition: every page reads its inputs and weights from here.
var COMPONENTS = [
    { raw: 'price',                  norm: 'price_normalized',                  weight: 0.20, label: 'Sale Price' },
    { raw: 'bids',                   norm: 'bids_normalized',                   weight: 0.20, label: 'Bid Activity' },
    { raw: 'views',                  norm: 'views_normalized',                  weight: 0.15, label: 'View Count' },
    { raw: 'comments',               norm: 'comments_normalized',               weight: 0.10, label: 'Comments' },
    { raw: 'social_score',           norm: 'social_score_normalized',           weight: 0.05, label: 'Social' },
    { raw: 'age',                    norm: 'age_normalized',                    weight: 0.05, label: 'Vehicle Age' },
    { raw: 'google_trends_interest', norm: 'google_trends_interest_normalized', weight: 0.15, label: 'Google Trends' },
    { raw: 'youtube_total_views',    norm: 'youtube_total_views_normalized',    weight: 0.10, label: 'YouTube' },
];

// Build a percentile-rank lookup over a list of numbers. The returned
// function maps a value to its mid-rank percentile in [0,1]:
//   (countBelow + countEqual/2) / N
// Mid-rank keeps ties fair (every car at the same price gets the same rank)
// and puts the median at ~0.5.
function percentileRanker(values) {
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var n = sorted.length;
    return function (x) {
        if (!n) return 0;
        // first index with sorted[i] >= x  → count strictly below
        var lo = 0, hi = n, mid;
        while (lo < hi) { mid = (lo + hi) >> 1; if (sorted[mid] < x) lo = mid + 1; else hi = mid; }
        var below = lo;
        // first index with sorted[i] > x   → count <= x
        lo = 0; hi = n;
        while (lo < hi) { mid = (lo + hi) >> 1; if (sorted[mid] <= x) lo = mid + 1; else hi = mid; }
        var equal = lo - below;
        return (below + equal / 2) / n;
    };
}

// ---- Measured signal files ---------------------------------------------
// Three MII inputs are collected in this repo rather than upstream,
// because upstream ships them empty or hand-set:
//
//   Social        data/social_signals.csv   Wikipedia attention + share of
//                                           voice + Reddit + YouTube uploads
//   Google Trends data/google_trends.csv    anchor-normalized search interest
//   YouTube       data/youtube_signals.csv  share of the trailing 12 months'
//                                           views on tracked enthusiast channels
//
// Each file is per manufacturer x model x MONTH. recompute() joins them
// onto each row's raw column before ranking, so these axes carry real,
// time-varying values. When a file is absent the weight renormalization
// below keeps every score correct without it — nothing is imputed.
var SIGNALS = [
    {
        name: 'social',
        url: 'data/social_signals.csv',
        column: 'social_score',
        target: 'social_score',
        // A score, not a count: average the months a period covers.
        agg: 'mean',
        // Upstream's own multi-signal composite always wins; this is the
        // fallback for rows it could not measure.
        overrides: function () { return false; },
    },
    {
        name: 'trends',
        url: 'data/google_trends.csv',
        column: 'trends_interest',
        target: 'google_trends_interest',
        agg: 'mean',
        // Upstream sends either nothing (google_trends_source "missing",
        // its state today) or the old hand-set per-brand estimate. A
        // measured value beats both; a genuine upstream measurement wins.
        overrides: function (row) {
            var src = String(row.google_trends_source || '').trim().toLowerCase();
            return src === '' || src === 'missing' || src === 'estimate';
        },
    },
    {
        name: 'youtube',
        url: 'data/youtube_signals.csv',
        // Percent of all views on the tracked channels' videos published
        // in the 12 months ending that month: raw views keep growing after
        // publication, so only a share of the same window compares.
        column: 'yt_view_share',
        target: 'youtube_total_views',
        // A quarter's share is its three months added up.
        agg: 'sum',
        // Always: upstream's occasional raw view count is in different
        // units and cannot be ranked alongside a share.
        overrides: function () { return true; },
    },
];

// name -> { "manufacturer|model": { "YYYY-MM": value } }
var signalTables = {};

// Fill each row's raw input column from a signal table, aggregating over
// the months the row's period covers. Fills gaps always; replaces an
// existing value only when the signal's `overrides` test says upstream's
// value is a placeholder rather than a measurement. Idempotent.
function joinSignal(rows, signal) {
    var table = canonicalSignal(signal.name);
    if (!table) return;
    rows.forEach(function (r) {
        var existing = parseFloat(r[signal.target]);
        if (!isNaN(existing) && !signal.overrides(r)) return;
        var byMonth = table[modelKey(r.manufacturer, r.model)];
        if (!byMonth) return;
        var sum = 0, n = 0;
        periodMonths(String(r.quarter || '').trim()).forEach(function (mo) {
            if (byMonth[mo] != null) { sum += byMonth[mo]; n++; }
        });
        if (!n) return;
        r[signal.target] = signal.agg === 'sum' ? sum : sum / n;
    });
}

function joinSignals(rows) {
    SIGNALS.forEach(function (signal) { joinSignal(rows, signal); });
}

// ---- Attention: every model, every month -----------------------------------
// MII exists only in a month a car sells on Bring a Trailer. Attention does
// not wait for a sale: it blends the three inputs measured for every model
// every month — search, YouTube and social — in the same proportions they
// carry inside MII (15 : 10 : 5), each ranked among all models that month.
// So a car that did not trade still has a reading, and a basket of cars
// (an index's constituents) is the same cars every month.
function miiWeight(raw) {
    return COMPONENTS.filter(function (c) { return c.raw === raw; })[0].weight;
}
var ATTENTION_INPUTS = [
    // A car the YouTube collector read but found no video for in a month's
    // trailing window has no row: that is a measured zero, not a gap.
    { signal: 'youtube', weight: miiWeight('youtube_total_views'), absentIsZero: true },
    { signal: 'trends', weight: miiWeight('google_trends_interest') },
    { signal: 'social', weight: miiWeight('social_score') },
];
// A month is scored only when every input was broadly measured in it:
// at least half as many models as that input's best month. A month with
// one input missing or half-collected (the month in progress has YouTube
// alone; Google Trends started part-way through August 2025) would score
// on a different mix of inputs from its neighbours and jump for no reason.
var ATTENTION_MIN_COVERAGE = 0.5;
var attentionCache = null;
function attentionTable() {
    var tables = ATTENTION_INPUTS.map(function (a) { return canonicalSignal(a.signal); });
    if (attentionCache && attentionCache.models === page.modelTable
        && attentionCache.tables.every(function (t, i) { return t === tables[i]; })) return attentionCache.out;
    // Models measured per month, per input. An input that records a zero
    // by omission (YouTube) counts as measured in any month it has rows.
    var monthsOf = tables.map(function (t, i) {
        var n = {};
        if (t) Object.keys(t).forEach(function (k) { Object.keys(t[k]).forEach(function (m) { n[m] = (n[m] || 0) + 1; }); });
        var best = Object.keys(n).reduce(function (b, m) { return Math.max(b, n[m]); }, 0);
        var set = {};
        Object.keys(n).forEach(function (m) {
            if (ATTENTION_INPUTS[i].absentIsZero || n[m] >= ATTENTION_MIN_COVERAGE * best) set[m] = 1;
        });
        return set;
    });
    var allMonths = {};
    monthsOf.forEach(function (s) { Object.keys(s).forEach(function (m) { allMonths[m] = (allMonths[m] || 0) + 1; }); });
    var out = {};   // modelKey -> month -> 0..100
    Object.keys(allMonths).sort().forEach(function (month) {
        if (allMonths[month] < ATTENTION_INPUTS.length) return;
        var ranks = ATTENTION_INPUTS.map(function (a, i) {
            var t = tables[i];
            if (!t || !monthsOf[i][month]) return null;
            var vals = {};
            Object.keys(t).forEach(function (k) {
                var v = t[k][month];
                if (v != null) vals[k] = v;
                else if (a.absentIsZero) vals[k] = 0;
            });
            var list = Object.keys(vals).map(function (k) { return vals[k]; });
            if (list.length < MIN_PERIOD_SAMPLE) return null;
            var rank = percentileRanker(list);
            var r = {};
            Object.keys(vals).forEach(function (k) { r[k] = rank(vals[k]); });
            return r;
        });
        var keys = {};
        ranks.forEach(function (r) { if (r) Object.keys(r).forEach(function (k) { keys[k] = 1; }); });
        Object.keys(keys).forEach(function (k) {
            var s = 0, w = 0;
            ranks.forEach(function (r, i) {
                if (r && r[k] != null) { s += ATTENTION_INPUTS[i].weight * r[k]; w += ATTENTION_INPUTS[i].weight; }
            });
            if (w) (out[k] = out[k] || {})[month] = +(100 * s / w).toFixed(2);
        });
    });
    attentionCache = { models: page.modelTable, tables: tables, out: out };
    return out;
}
// A model's attention in a month ("2026-09"; a "-MTD" suffix is ignored),
// or null where it was not measured.
function attentionFor(make, model, month) {
    var byMonth = attentionTable()[modelKey(make, canonicalModel(make, model))];
    var m = String(month == null ? '' : month).replace(/-MTD$/, '');
    return byMonth && byMonth[m] != null ? byMonth[m] : null;
}

// Rename every row to our model name and merge a month's duplicates into
// one row: lots and sales add up, the per-lot averages (price, views,
// bids, comments, year, age) are weighted by each row's lots. Works in
// place and is idempotent, so a page may call it before injecting
// Bring a Trailer lot counts and recompute() calls it again harmlessly.
var MERGE_MEANS = ['price', 'views', 'bids', 'comments', 'year', 'age'];
var MERGE_SUMS = ['auction_count', 'sold'];
function canonicalize(rows) {
    if (!Array.isArray(rows) || !page.modelTable) return rows;
    var out = [], at = {};
    rows.forEach(function (r) {
        if (!r._canonical) {
            var name = canonicalModel(r.manufacturer, r.model);
            if (name !== r.model) { r.source_model = r.model; r.model = name; }
            r.model_flag = modelFlag(r.manufacturer, r.model);
            r._canonical = true;
        }
        var k = modelKey(r.manufacturer, r.model) + '|' + String(r.quarter == null ? '' : r.quarter).trim();
        if (at[k] == null) { at[k] = out.length; out.push(r); return; }
        var a = out[at[k]];
        var wa = parseFloat(a.auction_count) || 1, wb = parseFloat(r.auction_count) || 1;
        MERGE_MEANS.forEach(function (col) {
            var x = parseFloat(a[col]), y = parseFloat(r[col]);
            if (isNaN(y)) return;
            a[col] = isNaN(x) ? y : (x * wa + y * wb) / (wa + wb);
        });
        MERGE_SUMS.forEach(function (col) {
            var x = parseFloat(a[col]), y = parseFloat(r[col]);
            if (!isNaN(y)) a[col] = (isNaN(x) ? 0 : x) + y;
        });
        // Anything else (a measured signal, the class) fills a gap only.
        Object.keys(r).forEach(function (col) {
            if ((a[col] == null || a[col] === '') && r[col] != null && r[col] !== '') a[col] = r[col];
        });
    });
    if (out.length !== rows.length) {
        rows.length = 0;
        for (var i = 0; i < out.length; i++) rows.push(out[i]);
    }
    return rows;
}

// A signal table re-keyed on our model names. The collectors write our
// names from now on, but older rows (and any written under a duplicate's
// name) are folded in: where two names hold the same month, the values
// are averaged.
var canonicalCache = {};
function canonicalSignal(name) {
    var table = signalTables[name];
    if (!table) return null;
    var cached = canonicalCache[name];
    if (cached && cached.table === table && cached.models === page.modelTable) return cached.out;
    var acc = {};
    Object.keys(table).forEach(function (raw) {
        var cut = raw.indexOf('|');
        var make = raw.slice(0, cut), model = raw.slice(cut + 1);
        var key = modelKey(make, canonicalModel(make, model));
        var dst = acc[key] = acc[key] || {};
        Object.keys(table[raw]).forEach(function (mo) {
            var cell = dst[mo] = dst[mo] || [0, 0];
            cell[0] += table[raw][mo]; cell[1]++;
        });
    });
    var out = {};
    Object.keys(acc).forEach(function (key) {
        out[key] = {};
        Object.keys(acc[key]).forEach(function (mo) { out[key][mo] = acc[key][mo][0] / acc[key][mo][1]; });
    });
    canonicalCache[name] = { table: table, models: page.modelTable, out: out };
    return out;
}

// Data-quality assessment of the most recent recompute(). Keyed by the raw
// column name; status is one of:
//   'ok'     — populated with a healthy spread of values
//   'empty'  — no usable values anywhere (weight is redistributed)
//   'static' — populated but with so few distinct values it behaves like a
//              lookup table, not a measurement (e.g. a per-brand constant)
//   'sparse' — well-spread values, but present on too few rows to rank the
//              field against (every other row charts as a bare zero)
var dataQuality = {};
var STATIC_DISTINCT_THRESHOLD = 50;
// An input present on only a sliver of the dataset is not a usable axis even
// when the handful of values it does carry are well spread. Percentile-ranking
// it ranks those few rows against each other rather than against the field,
// and every other row charts at zero — which reads as "measured, and it's
// nothing" rather than "not measured here". Flagged 'sparse' so labels can say
// so; scoring already drops the input per-row via weight renormalization.
var SPARSE_COVERAGE_THRESHOLD = 0.25;

// Rank one raw column into its normalized column, each row against the
// other cars of its own period. A period with too few measurements of
// the column to rank within falls back to the whole field rather than
// ranking a handful of cars against each other. Records the column's
// data quality when given a label.
function rankColumn(rows, raw, norm, label) {
    var vals = [], byPeriod = {}, distinct = {}, distinctCount = 0;
    for (var i = 0; i < rows.length; i++) {
        var v = parseFloat(rows[i][raw]);
        if (!isNaN(v)) {
            vals.push(v);
            (byPeriod[periodKey(rows[i])] = byPeriod[periodKey(rows[i])] || []).push(v);
            if (!distinct[v]) { distinct[v] = 1; distinctCount++; }
        }
    }
    if (label) {
        dataQuality[raw] = {
            label: label,
            coverage: vals.length / rows.length,
            distinct: distinctCount,
            status: !vals.length ? 'empty'
                : distinctCount < STATIC_DISTINCT_THRESHOLD ? 'static'
                : (vals.length / rows.length) < SPARSE_COVERAGE_THRESHOLD ? 'sparse'
                : 'ok',
        };
    }
    if (!vals.length) {
        rows.forEach(function (r) { r[norm] = 0; });
        return;
    }
    var pooled = percentileRanker(vals);
    var rankers = {};
    Object.keys(byPeriod).forEach(function (p) {
        rankers[p] = byPeriod[p].length >= MIN_PERIOD_SAMPLE ? percentileRanker(byPeriod[p]) : pooled;
    });
    rows.forEach(function (r) {
        var v = parseFloat(r[raw]);
        r[norm] = isNaN(v) ? 0 : +rankers[periodKey(r)](v).toFixed(6);
    });
}

// Scores rank each car against the other cars of the SAME period (month,
// or quarter for quarterly rows), not against the whole file. Ranking the
// whole file at once let three things leak into a car's score that have
// nothing to do with the car: every new month re-ranked all the old ones,
// so history kept revising; Bring a Trailer's traffic growth pushed later
// months' views and bids up the ranks; and the rolling window shifted
// every score again as old months dropped out. Within a period, the
// median car scores about 50 every month.
function periodKey(row) { return String(row.quarter == null ? '' : row.quarter).trim(); }
// Below this many measured values in a period, an input is ranked against
// the whole field instead (a brand-new signal, or a near-empty month).
var MIN_PERIOD_SAMPLE = 30;

// Overwrite each *_normalized column with a percentile rank and recompute
// mii_score. Reads only the raw columns, so it is safe to call more than once
// on the same rows. Mutates rows in place and returns them.
//
// Inputs a row has no value for are dropped from that row's blend and the
// remaining weights renormalized (docs/social-score-methodology.md) — so
// a dataset-wide dead column no longer caps every score below 100, and a
// model missing one input (e.g. no social signal yet) isn't ranked as if it
// scored zero on it. The *_normalized column still reads 0 for display.
function recompute(rows) {
    if (!Array.isArray(rows) || !rows.length) return rows;

    canonicalize(rows);
    joinSignals(rows);

    dataQuality = {};

    COMPONENTS.forEach(function (c) { rankColumn(rows, c.raw, c.norm, c.label); });

    rows.forEach(function (r) {
        var s = 0, w = 0;
        COMPONENTS.forEach(function (c) {
            if (dataQuality[c.raw].status === 'empty') return;
            if (isNaN(parseFloat(r[c.raw]))) return; // row lacks this input
            var v = parseFloat(r[c.norm]);
            if (isNaN(v)) return;
            s += c.weight * v;
            w += c.weight;
        });
        r.mii_score = w > 0 ? +(s / w * 100).toFixed(2) : 0;
    });

    computeEffectiveWeights(rows);

    return rows;
}

// Mean EFFECTIVE weight of each input over the rows last scored.
//
// The published weights are nominal. Because a row missing an input has
// that input dropped and the remaining weights renormalized, the weight an
// input actually carries depends on how widely it is measured — an input
// present on 0.5% of rows contributes 0.5% of the weight its formula
// advertises, spread over the rest. Reporting only the nominal column
// overstates the sparse inputs and understates the dense ones, so the
// methodology panel shows both.
var effectiveWeights = [];
function computeEffectiveWeights(rows) {
    var totals = {}, present = {};
    COMPONENTS.forEach(function (c) { totals[c.raw] = 0; present[c.raw] = 0; });
    rows.forEach(function (r) {
        var live = COMPONENTS.filter(function (c) {
            return dataQuality[c.raw] && dataQuality[c.raw].status !== 'empty'
                && !isNaN(parseFloat(r[c.raw]));
        });
        var w = live.reduce(function (s, c) { return s + c.weight; }, 0);
        if (!w) return;
        live.forEach(function (c) { totals[c.raw] += c.weight / w; present[c.raw]++; });
    });
    var n = rows.length || 1;
    effectiveWeights = COMPONENTS.map(function (c) {
        return {
            raw: c.raw,
            label: c.label,
            nominal: c.weight,
            effective: totals[c.raw] / n,
            coverage: present[c.raw] / n,
            status: (dataQuality[c.raw] || {}).status || 'unknown',
        };
    });
    return effectiveWeights;
}

// Everything the page library has, plus the scoring.
const MII = Object.defineProperties({}, Object.getOwnPropertyDescriptors(page));
Object.defineProperties(MII, Object.getOwnPropertyDescriptors({
    COMPONENTS, SIGNALS, ATTENTION_INPUTS,
    percentileRanker, canonicalize, recompute, attentionFor, attentionTable,
    get effectiveWeights() { return effectiveWeights; },
    get dataQuality() { return dataQuality; },
    setSignal(name, text) {
        const signal = SIGNALS.filter(s => s.name === name)[0];
        if (!signal) throw new Error('unknown signal: ' + name);
        signalTables[name] = indexSignal(text, signal.column);
    },
    setSocialSignals(text) { this.setSignal('social', text); },
}));
module.exports = { MII };
