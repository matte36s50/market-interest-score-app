// The shared page library: scored rows, names, noise floor, confidence, and the
// Market MII.
//
// The MII itself is NOT calculated here. data/pipelines/mii_score.js scores every
// row when the site is built, and the pages read the results from
// data/mii_scores.csv. Nothing about how the inputs are combined belongs in this
// file, because this file is public.

(function (global) {
    'use strict';

    // The MII inputs: raw column, the column holding its 0 to 1 rank, and a label.
    var COMPONENTS = [
        { raw: 'price',                  norm: 'price_normalized',                  label: 'Sale Price' },
        { raw: 'bids',                   norm: 'bids_normalized',                   label: 'Bid Activity' },
        { raw: 'views',                  norm: 'views_normalized',                  label: 'View Count' },
        { raw: 'comments',               norm: 'comments_normalized',               label: 'Comments' },
        { raw: 'social_score',           norm: 'social_score_normalized',           label: 'Social' },
        { raw: 'age',                    norm: 'age_normalized',                    label: 'Vehicle Age' },
        { raw: 'google_trends_interest', norm: 'google_trends_interest_normalized', label: 'Google Trends' },
        { raw: 'youtube_total_views',    norm: 'youtube_total_views_normalized',    label: 'YouTube' },
    ];


    function parseCsvLine(line) {
        var out = [], cur = '', inQ = false;
        for (var i = 0; i < line.length; i++) {
            var ch = line[i];
            if (inQ) {
                if (ch === '"') {
                    if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
                } else cur += ch;
            } else if (ch === '"') inQ = true;
            else if (ch === ',') { out.push(cur); cur = ''; }
            else cur += ch;
        }
        out.push(cur);
        return out;
    }

    // Index one signal CSV on "manufacturer|model" -> month -> numeric value.
    function indexSignal(text, column) {
        var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
        if (lines.length < 2) return null;
        var hdr = parseCsvLine(lines[0]);
        var iMan = hdr.indexOf('manufacturer'), iMod = hdr.indexOf('model'),
            iMonth = hdr.indexOf('month'), iVal = hdr.indexOf(column);
        if (iMan < 0 || iMod < 0 || iMonth < 0 || iVal < 0) return null;
        var out = {};
        for (var i = 1; i < lines.length; i++) {
            var c = parseCsvLine(lines[i]);
            var value = parseFloat(c[iVal]);
            if (isNaN(value)) continue;
            var key = (c[iMan] || '').trim() + '|' + (c[iMod] || '').trim();
            (out[key] = out[key] || {})[(c[iMonth] || '').trim()] = value;
        }
        return out;
    }

    // Months covered by a period label: monthly "2025-05" → itself,
    // quarterly "2025Q2" → its three months.
    function periodMonths(p) {
        if (/^\d{4}-\d{2}$/.test(p)) return [p];
        var q = /^(\d{4})Q([1-4])$/.exec(p);
        if (!q) return [];
        var first = (parseInt(q[2], 10) - 1) * 3 + 1;
        return [0, 1, 2].map(function (k) {
            var mm = first + k;
            return q[1] + '-' + (mm < 10 ? '0' + mm : mm);
        });
    }

    // ---- Our model list ------------------------------------------------------
    // data/models.csv (data/pipelines/model_list.py) maps every name the
    // upstream file uses to one name per car: "TIGUAN", "VOLKSWAGEN TIGUAN" and
    // "Volkswagen Tiguan" are one model, "MUSTANG 903" (a listing counter) is
    // "MUSTANG", "996 Turbo" is "996 911 Turbo". Without it each duplicate is
    // its own row every month and credits itself with the same lots.
    var MAKE_ALIASES = { datsun: 'nissan' };
    // The comparison key for a make/model pair: case-folded, any leading brand
    // word and trailing "(1969-1973)" removed, spaces collapsed. Mirrors
    // model_key in model_list.py; every join on a model name goes through it.
    function modelKey(make, model) {
        var mk = String(make == null ? '' : make).trim().toLowerCase();
        mk = MAKE_ALIASES[mk] || mk;
        var prefixes = [mk].concat(Object.keys(MAKE_ALIASES).filter(function (a) { return MAKE_ALIASES[a] === mk; }));
        var m = String(model == null ? '' : model).trim().replace(/\s+/g, ' ');
        for (var i = 0; i < prefixes.length; i++) {
            if (m.toLowerCase().indexOf(prefixes[i] + ' ') === 0) { m = m.slice(prefixes[i].length + 1); break; }
        }
        return mk + '|' + m.replace(/\s*\(\d{4}-\d{4}\)$/, '').trim().toLowerCase();
    }

    var modelTable = null;   // modelKey -> { model, flag }
    function indexModels(text) {
        var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
        if (lines.length < 2) return null;
        var hdr = parseCsvLine(lines[0]);
        var iMan = hdr.indexOf('manufacturer'), iSrc = hdr.indexOf('source_model'),
            iMod = hdr.indexOf('model'), iFlag = hdr.indexOf('flag');
        if (iMan < 0 || iSrc < 0 || iMod < 0) return null;
        var out = {};
        for (var i = 1; i < lines.length; i++) {
            var c = parseCsvLine(lines[i]);
            var model = (c[iMod] || '').trim();
            if (!model) continue;
            out[modelKey(c[iMan], c[iSrc])] = { model: model, flag: iFlag < 0 ? '' : (c[iFlag] || '').trim() };
        }
        return out;
    }
    // Our name for an upstream (or Bring a Trailer) model name; a name the
    // list has not seen yet passes through unchanged.
    function canonicalModel(make, model) {
        var e = modelTable && modelTable[modelKey(make, model)];
        return e ? e.model : model;
    }
    function modelFlag(make, model) {
        var e = modelTable && modelTable[modelKey(make, model)];
        return e ? e.flag : '';
    }


    // ---- Search and social: every index model, every month --------------------
    // MII exists only in a month a car sells on Bring a Trailer. This reading does
    // not wait for a sale. It is worked out when the site is built, for the makes
    // that have a HAGI index.
    var searchSocial = null;   // "manufacturer|model" -> month -> 0..100
    // A model's reading in a month ("2026-09"; a "-MTD" suffix is ignored), or
    // null where it was not measured.
    function attentionFor(make, model, month) {
        var byMonth = searchSocial && searchSocial[modelKey(make, canonicalModel(make, model))];
        var m = String(month == null ? '' : month).replace(/-MTD$/, '');
        return byMonth && byMonth[m] != null ? byMonth[m] : null;
    }

    // Loads at script start; pages `await MII.ready` before joining sales onto rows.
    // The timeout means a slow file can never block a page.
    var readyResolve;
    var ready = new Promise(function (res) { readyResolve = res; });
    function getText(url) {
        return fetch(url).then(function (r) { return r.ok ? r.text() : null; }).catch(function () { return null; });
    }
    if (typeof fetch === 'function' && typeof window !== 'undefined') {
        var guard = setTimeout(readyResolve, 4000);
        Promise.all([
            getText('data/models.csv').then(function (t) { if (t) modelTable = indexModels(t); }),
            getText('data/search_social.csv').then(function (t) { if (t) setSearchSocial(t); }),
        ]).then(function () { clearTimeout(guard); readyResolve(); });
    } else {
        readyResolve();
    }
    function setSearchSocial(text) {
        var raw = text ? indexSignal(text, 'score') : null;
        searchSocial = raw && Object.keys(raw).reduce(function (out, k) {
            var cut = k.indexOf('|');
            out[modelKey(k.slice(0, cut), k.slice(cut + 1))] = raw[k];
            return out;
        }, {});
    }

    // Data-quality assessment of the scored rows. Keyed by the raw
    // column name; status is one of:
    //   'ok'     — populated with a healthy spread of values
    //   'empty'  — no usable values anywhere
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
    // so.
    var SPARSE_COVERAGE_THRESHOLD = 0.25;


    // How well each input is measured across a set of scored rows. Pages call it
    // once after loading them.
    function assess(rows) {
        dataQuality = {};
        COMPONENTS.forEach(function (c) {
            var distinct = {}, n = 0, kinds = 0;
            rows.forEach(function (r) {
                var v = parseFloat(r[c.raw]);
                if (isNaN(v)) return;
                n++;
                if (!distinct[v]) { distinct[v] = 1; kinds++; }
            });
            var coverage = rows.length ? n / rows.length : 0;
            dataQuality[c.raw] = {
                label: c.label, coverage: coverage, distinct: kinds,
                status: !n ? 'empty'
                    : kinds < STATIC_DISTINCT_THRESHOLD ? 'static'
                    : coverage < SPARSE_COVERAGE_THRESHOLD ? 'sparse'
                    : 'ok',
            };
        });
        return rows;
    }

    // Methodology version. A score is only reproducible if the reader knows which
    // rules produced it: cite this beside any figure taken from the dashboard, and
    // bump it whenever a change moves published scores.
    var VERSION = '2026.10';

    // Measured noise floor: how far a model's monthly MII moves for no reason
    // other than which cars happened to cross the block that month.
    //
    // Derived from every consecutive month-pair in the live dataset (15,714
    // rows), bucketed by the SMALLER of the two months' auction counts, then
    // taking the median and 90th percentile of the absolute change. A move
    // below the median for its sample size is what an unchanged market looks
    // like; clearing the 90th percentile is the bar for calling a move real.
    //
    // The headline number: at one auction a month the median swing is 10.5
    // points. Most models in this dataset trade at that volume, so most
    // month-to-month movement in the UI is sampling, not market.
    var NOISE_FLOOR = [
        { minLots: 15, median: 4.0, p90: 8.8 },
        { minLots: 8,  median: 5.3, p90: 13.2 },
        { minLots: 5,  median: 5.7, p90: 15.9 },
        { minLots: 3,  median: 7.1, p90: 18.9 },
        { minLots: 2,  median: 8.2, p90: 21.4 },
        { minLots: 0,  median: 10.5, p90: 27.0 },
    ];
    function noiseFloor(auctions) {
        var n = parseFloat(auctions) || 0;
        for (var i = 0; i < NOISE_FLOOR.length; i++) {
            if (n >= NOISE_FLOOR[i].minLots) return NOISE_FLOOR[i];
        }
        return NOISE_FLOOR[NOISE_FLOOR.length - 1];
    }
    // How to read a month-over-month move of `points` MII on `auctions` lots:
    //   'noise'    — below the median swing for this sample size
    //   'weak'     — above the median but short of the 90th percentile
    //   'signal'   — clears the 90th percentile of pure sampling variation
    function moveStrength(points, auctions) {
        var f = noiseFloor(auctions), d = Math.abs(parseFloat(points) || 0);
        return d < f.median ? 'noise' : d < f.p90 ? 'weak' : 'signal';
    }

    // Confidence from sample size. One definition for every page and for both
    // grains, so a manufacturer row and a model row in the same table always
    // read the same auction count the same way. Previously model rows used their
    // own far looser scale (5 auctions = "High" at monthly grain), which put a
    // High badge on samples the manufacturer scale called Low.
    var CONFIDENCE_THRESHOLDS = {
        monthly:   { High: 15, 'Medium-High': 8,  Medium: 4  },
        quarterly: { High: 50, 'Medium-High': 20, Medium: 10 },
    };
    function confidenceFor(auctions, grain) {
        var t = CONFIDENCE_THRESHOLDS[grain] || CONFIDENCE_THRESHOLDS.monthly;
        var n = parseFloat(auctions) || 0;
        if (n >= t.High) return 'High';
        if (n >= t['Medium-High']) return 'Medium-High';
        if (n >= t.Medium) return 'Medium';
        return 'Low';
    }

    // Suffix marking an input assess() found unfit to chart, given a
    // raw column name ('youtube_total_views'). Charts append it to the axis
    // label so an unmeasured input reads as unmeasured rather than
    // as a genuine zero.
    function qualitySuffix(rawColumn) {
        var dq = dataQuality[rawColumn];
        if (!dq) return '';
        if (dq.status === 'empty') return ' (no data)';
        if (dq.status === 'static') return ' (static)';
        if (dq.status === 'sparse') return ' (sparse: ' + Math.round(dq.coverage * 100) + '% of rows)';
        return '';
    }

    function fetchCsv(url, options) {
        var small = url.replace(/\/([^\/]+)$/, '/site/$1');
        return fetch(small, options).then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response;
        }).catch(function (error) {
            if (error.name === 'AbortError') throw error;
            return fetch(url, options);
        });
    }

    // Bring a Trailer files memorabilia and hard parts under the car's own
    // make and model — wheels, seats, engines, manuals, signs — so a naive row
    // count treats a $300 steering wheel as an auction of the car. It also
    // skews unevenly: 23% of E30 M3 rows and 15% of 911 Carrera 3.2 rows are
    // parts, against 1% for the E46 M3, which distorts any comparison between
    // them and drags their price averages down.
    //
    // The test is BAT's own `category`, not the listing slug. A slug rule
    // ("a real car's URL starts with a model year") looks tempting and is
    // wrong: it drops ~900 genuine vehicles whose slug leads with something
    // else — Superformance, Backdraft, Factory Five, Kirkham and Meyers Manx
    // replicas, and listings like "supercharged-2008-bmw-m3-convertible".
    // Across every model checked, the category test flags exactly the same
    // lots as the slug rule with none of those false positives.
    //
    // A feed with no `category` column filters nothing, which keeps older
    // exports working rather than silently emptying the dataset.
    var NON_VEHICLE_CATEGORIES = { 'parts': 1, 'wheels': 1 };
    //
    // The category misses a few. Bring a Trailer files memorabilia under the
    // make "Parts and Automobilia" (signs, gas pumps, scale models, go-karts),
    // sometimes with a vehicle category; and a loose engine, a set of seats or
    // a sign can sit under a real model with no category at all ("engine 355"
    // under the E30 M3, "seats 198" under the 911SC). Those are caught by the
    // listing title, but only when it carries no model year: a real car's
    // title starts with one, and one that does not ("427-powered 1965 Pontiac
    // Tempest LeMans hardtop") is ruled out only by words that never describe
    // a car, or by a title that is nothing but a component and a counter.
    var NON_VEHICLE_MAKE = /^parts and automobilia\b/i;
    var NOT_A_CAR_WORDS = /\b(signs?|neon|gas pumps?|oil tanks?|parts|wheels|tires|seats|literature|memorabilia|automobilia|pinball|scale models?|pedal cars?)\b/;
    var BARE_COMPONENT = /^(engine|motor|transmission|gearbox|hardtop|seats?|tires?|wheels?|parts)( \d+)*$/;
    function listingTitle(row) {
        var slug = String(row.auction_url == null ? '' : row.auction_url).replace(/\/+$/, '').split('/').pop();
        return slug.replace(/-/g, ' ').toLowerCase();
    }
    function isVehicleLot(row) {
        if (!row) return false;
        var cat = String(row.category == null ? '' : row.category).trim().toLowerCase();
        if (NON_VEHICLE_CATEGORIES[cat]) return false;
        if (NON_VEHICLE_MAKE.test(String(row.make == null ? '' : row.make).trim())) return false;
        var title = listingTitle(row);
        if (title && !/^(19|20)\d{2}\b/.test(title)
            && (NOT_A_CAR_WORDS.test(title) || BARE_COMPONENT.test(title))) return false;
        return true;
    }

    // The Market MII: how much attention the typical listing draws in a
    // month, on the MII's own 0 to 100 scale.
    //
    // A car's MII ranks it against the other cars of its own month, so the
    // market's average MII sits near 50 every month by design and cannot show
    // the market as a whole drawing more or less attention. The Market MII
    // ranks against a fixed year instead. Each listing (vehicles only, sold or
    // not) gets the percentile of its views, watchers, comments and bids among
    // every listing of the reference year, June 2025 to May 2026, averaged
    // with equal weight; a month's Market MII is its typical (median)
    // listing's score. So 50 is as much attention as the typical listing of
    // the reference year, and like any MII it can never pass 100. Price is
    // left out: it is a measure of value, not attention, and has its own
    // figure.
    //
    // The reference year starts in June 2025 because capture began on 16 May
    // 2025, so June is the first full month. It never moves, so a published
    // month's score stays put as new months arrive.
    var MARKET_INPUTS = ['views', 'watchers', 'comments', 'bids'];
    var MARKET_REFERENCE = { from: '2025-06', to: '2026-05' };
    function measured(x) { return typeof x === 'number' && isFinite(x) && x >= 0; }
    function middle(values) {
        var v = values.filter(measured).sort(function (a, b) { return a - b; });
        if (!v.length) return null;
        var mid = Math.floor(v.length / 2);
        return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
    }
    // The typical listing of a set of lots: { lots, views, watchers, ... }.
    function marketMedians(lots) {
        var out = { lots: lots.length };
        MARKET_INPUTS.forEach(function (f) {
            out[f] = middle(lots.map(function (l) { return l[f]; }));
        });
        return out;
    }
    // Each input's values over the reference year's lots, sorted, for ranking.
    function marketReference(lots) {
        var ref = {};
        MARKET_INPUTS.forEach(function (f) {
            ref[f] = lots.map(function (l) { return l[f]; }).filter(measured).sort(function (a, b) { return a - b; });
        });
        return ref;
    }
    // Share of `sorted` below x, ties counted half (a mid-rank percentile).
    function rankIn(sorted, x) {
        var lo = 0, hi = sorted.length;
        while (lo < hi) { var m = (lo + hi) >> 1; if (sorted[m] < x) lo = m + 1; else hi = m; }
        var below = lo;
        hi = sorted.length;
        while (lo < hi) { var n = (lo + hi) >> 1; if (sorted[n] <= x) lo = n + 1; else hi = n; }
        return (below + lo) / 2 / sorted.length;
    }
    // One listing's score, 0 to 100, against the reference; null when none of
    // its inputs was measured.
    function listingScore(lot, ref) {
        var ps = MARKET_INPUTS.filter(function (f) { return measured(lot[f]) && ref[f] && ref[f].length; })
            .map(function (f) { return rankIn(ref[f], lot[f]); });
        return ps.length ? 100 * ps.reduce(function (s, p) { return s + p; }, 0) / ps.length : null;
    }
    // A set of lots' Market MII (its median listing's score) and typical
    // listing: { score, lots, views, watchers, comments, bids }.
    function marketScore(lots, ref) {
        var out = marketMedians(lots);
        out.score = lots.length ? middle(lots.map(function (l) { return listingScore(l, ref); })) : null;
        return out;
    }

    global.MII = {
        COMPONENTS: COMPONENTS,
        VERSION: VERSION,
        NOISE_FLOOR: NOISE_FLOOR,
        noiseFloor: noiseFloor,
        moveStrength: moveStrength,
        NON_VEHICLE_CATEGORIES: NON_VEHICLE_CATEGORIES,
        isVehicleLot: isVehicleLot,
        CONFIDENCE_THRESHOLDS: CONFIDENCE_THRESHOLDS,
        qualitySuffix: qualitySuffix,
        confidenceFor: confidenceFor,
        assess: assess,
        get dataQuality() { return dataQuality; },
        parseCsvLine: parseCsvLine,
        indexSignal: indexSignal,
        periodMonths: periodMonths,
        // Our model list (data/models.csv): the join key every page uses, and our
        // name and flag for a source name.
        modelKey: modelKey,
        canonicalModel: canonicalModel,
        modelFlag: modelFlag,
        setModels: function (text) { modelTable = text ? indexModels(text) : null; },
        get modelTable() { return modelTable; },
        attentionFor: attentionFor,
        setSearchSocial: setSearchSocial,
        // The Market MII: the typical listing, 0 to 100, against a fixed year.
        MARKET_INPUTS: MARKET_INPUTS,
        MARKET_REFERENCE: MARKET_REFERENCE,
        marketMedians: marketMedians,
        marketReference: marketReference,
        listingScore: listingScore,
        marketScore: marketScore,
        fetchCsv: fetchCsv,
        ready: ready,
    };
})(typeof window !== 'undefined' ? window : this);
