// Bidding heat page: every lot of every livestreamed sale, in the order sold.
// Reads data/lot_heat.csv (one row per lot, from export_heat.py) and
// data/index_lots.csv, which says which live lots are HAGI index cars.
(function (root) {
    'use strict';

    var COLORS = ['#DCDCDF', '#B4B4BA', '#F2A766', '#DD6420', '#8C2D04'];
    var LEVELS = ['Stopped well short of the low estimate', 'Stopped just short', 'Reached it', 'Fought over', 'Hottest'];
    var INDEX = {
        'bmw-ci': { name: 'BMW CI', color: '#0068D6' },
        'mbci': { name: 'MBCI', color: '#3F3A82' },
        'mbci-emerging': { name: 'MBCI Emerging', color: '#3F3A82' },
    };
    var SYMBOL = { USD: '$', EUR: '€', GBP: '£' };
    var MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

    function num(v) { return v === '' || v == null || isNaN(v) ? null : Number(v); }
    function plain(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
    function reached(lot) { return lot.multiple >= 1; }
    function rate(lots) { return { hit: lots.filter(reached).length, of: lots.length }; }
    function money(v, currency) {
        return v == null ? 'Not published' : (SYMBOL[currency] || currency + ' ') + Math.round(v).toLocaleString('en-US');
    }

    // 0 and 1 stopped short of the low estimate; 2 to 4 reached it.
    function level(multiple, heat) {
        if (multiple < 1) return multiple < 0.8 ? 0 : 1;
        return heat < 75 ? 2 : heat < 85 ? 3 : 4;
    }

    // "RM Monterey Thursday": the auction house, the sale, then the session.
    var HOUSE = { "RM Sotheby's": 'RM', "Gooding Christie's": 'Gooding Christie’s' };
    function saleName(event, session, house) {
        var name = event.replace(/ 20\d\d$/, '').replace(/^The /, '').replace(/ Auction$/, '').replace(/ Concours$/, '').replace(/^RM /, '');
        session = String(session || '').replace(/^Day \d+ · /, '').replace(/^cars$/, '');
        return [HOUSE[house] || house, name, session].filter(Boolean).join(' ');
    }

    // A session's own date when it has one, otherwise the month of the sale: a
    // sale over several nights has one event_date for all of them.
    function dateLabel(sessionDate, eventDate) {
        var d = sessionDate || eventDate || '';
        var month = MONTHS[Number(d.slice(5, 7)) - 1] || '';
        return sessionDate ? Number(d.slice(8, 10)) + ' ' + month : month;
    }

    // index_lots.csv carries no lot numbers, so a live lot is matched to its
    // index car by sale, make, year and model name.
    function indexLookup(rows) {
        var byKey = {};
        rows.forEach(function (r) {
            if (r.source !== 'live' || r.race === 'true') return;
            var id = String(r.indexes || '').split(';').filter(function (x) { return INDEX[x]; })[0];
            if (!id) return;
            var key = [r.event, r.manufacturer, r.year_of_car].join('|');
            (byKey[key] = byKey[key] || []).push({ id: id, model: plain(r.model) });
        });
        return function (row) {
            var model = plain(row.model);
            var hit = (byKey[[row.event, row.manufacturer, row.year_of_car].join('|')] || []).filter(function (c) {
                return model && c.model && (c.model.indexOf(model) >= 0 || model.indexOf(c.model) >= 0);
            })[0];
            return hit ? hit.id : null;
        };
    }

    // roomRows (room_heat.csv) only supplies the reason a session is flagged.
    function build(heatRows, indexRows, roomRows) {
        var reasons = {};
        (roomRows || []).forEach(function (r) { reasons[r.event + '|' + r.session] = String(r.flags || '').replace(/^\w+:\s*/, ''); });
        var find = indexLookup(indexRows), sales = [], byKey = {};
        heatRows.forEach(function (r) {
            var multiple = num(r.multiple_of_low);
            if (multiple == null) return;
            var heat = num(r.heat_across_sales) || 0, key = r.event + '|' + r.session;
            var sale = byKey[key];
            if (!sale) {
                sale = byKey[key] = { name: saleName(r.event, r.session, r.auction_house), date: dateLabel(r.session_date, r.event_date), sort: r.session_date || r.event_date, lots: [],
                    // A celebrity collection sold without reserve: shown as a sale
                    // of its own, but kept out of every comparison.
                    apart: r.session_flagged === 'true', why: reasons[key] || '' };
                sales.push(sale);
            }
            sale.lots.push({
                number: r.lot_number, title: [r.year_of_car, r.manufacturer, r.model].filter(Boolean).join(' '),
                short: [r.year_of_car, r.model].filter(Boolean).join(' '),
                low: num(r.low_estimate), high: num(r.high_estimate), bid: num(r.last_bid), currency: r.currency,
                multiple: multiple, past: num(r.bids_past_low) || 0, heat: heat, sold: r.result_in_room === 'sold',
                level: level(multiple, heat), index: find(r),
            });
        });
        sales.forEach(function (s) { s.rate = rate(s.lots); });
        sales.sort(function (a, b) { return b.rate.hit / b.rate.of - a.rate.hit / a.rate.of; });
        return sales;
    }

    // The lots every comparison is made on.
    function compared(sales) {
        return [].concat.apply([], sales.filter(function (s) { return !s.apart; }).map(function (s) { return s.lots; }));
    }

    function headline(r) {
        var share = r.hit / r.of;
        if (share > 0.29 && share < 0.38) return 'Only one lot in three reaches its low estimate';
        if (share > 0.45 && share < 0.55) return 'Half of all lots reach their low estimate';
        return Math.round(share * 100) + '% of lots reach their low estimate';
    }

    root.MII_HEAT = { build: build, compared: compared, rate: rate, headline: headline, level: level, saleName: saleName, dateLabel: dateLabel };
    if (typeof document === 'undefined') return;

    // ---- drawing ----
    var $ = function (id) { return document.getElementById(id); };
    function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
    var sales, sale, picked;

    function strip(lots) {
        var w = 1000 / lots.length;
        return '<svg viewBox="0 0 1000 43" preserveAspectRatio="none" aria-hidden="true">' + lots.map(function (l, i) {
            var box = ' x="' + (i * w).toFixed(2) + '" width="' + Math.max(w - 1.4, 1).toFixed(2) + '"';
            return '<rect' + box + ' y="0" height="34" fill="' + COLORS[l.level] + '"' + (l.index ? '' : ' class="oth"') + '/>' +
                (l.index ? '<rect' + box + ' y="37" height="6" fill="' + INDEX[l.index].color + '"/>' : '');
        }).join('') + '</svg>';
    }

    function drawSales() {
        $('sales').innerHTML = sales.map(function (s, i) {
            return '<button type="button" class="row" data-sale="' + i + '" aria-pressed="' + (s === sale) + '"><span><b>' + esc(s.name) + '</b> <small>' + s.date +
                (s.apart ? ', set apart' : '') + '</small></span>' + strip(s.lots) + '<b class="r">' + Math.round(s.rate.hit / s.rate.of * 100) + '%</b></button>';
        }).join('');
    }

    function choose(s) {
        sale = s;
        picked = s.lots.reduce(function (best, l) { return l.heat > best.heat || (l.heat === best.heat && l.multiple > best.multiple) ? l : best; });
        Array.prototype.forEach.call($('sales').children, function (row, i) { row.setAttribute('aria-pressed', sales[i] === s); });
        $('saleName').textContent = s.name + ', ' + s.date;
        $('saleSub').textContent = s.rate.hit + ' of ' + s.rate.of + ' lots reached the low estimate. ' + (s.apart ? (s.why ? s.why + '. ' : '') + 'Not counted in the comparisons on this page. ' : '') + 'Select a lot for its bidding.';
        // The scale tops out at three times the estimate, or higher if a lot went higher.
        var top = Math.log(Math.max.apply(null, [3].concat(s.lots.map(function (l) { return l.multiple; }))));
        $('bars').innerHTML = s.lots.map(function (l, i) {
            var px = l.multiple >= 1 ? Math.min(204, Math.log(l.multiple) / top * 210) : Math.min(114, -Math.log(Math.max(l.multiple, 0.1)) / Math.log(4) * 120);
            var label = esc('Lot ' + l.number + ', ' + l.title + ', ' + l.multiple + ' times the low estimate' + (l.index ? ', ' + INDEX[l.index].name : ''));
            return '<button type="button" data-lot="' + i + '" class="' + (l.index ? '' : 'oth') + '" aria-label="' + label + '" title="' + label + '"><span class="' + (l.multiple >= 1 ? 'up' : 'dn') +
                '" style="height:' + Math.max(3, Math.round(px)) + 'px;background:' + COLORS[l.level] + '"></span>' + (l.index ? '<span class="ix" style="background:' + INDEX[l.index].color + '"></span>' : '') + '</button>';
        }).join('');
        drawLot();
    }

    function drawLot() {
        var l = picked;
        Array.prototype.forEach.call($('bars').children, function (b, i) { b.setAttribute('aria-pressed', sale.lots[i] === l); });
        $('lot').innerHTML = '<div><strong>' + esc(l.title) + '</strong>Lot ' + esc(l.number) + ', estimate ' + money(l.low, l.currency) + ' to ' + money(l.high, l.currency) +
            (l.index ? ', in the ' + INDEX[l.index].name : '') + '</div><div><strong class="bid">' + money(l.bid, l.currency) + '</strong>last bid, ' + (l.sold ? 'sold' : 'not sold') +
            '</div><div><strong>' + l.multiple.toFixed(2) + '×</strong>the low estimate</div><div><strong>' + l.past + '</strong>bids past it</div><div><strong>' + l.heat + '</strong>heat, out of 100</div>';
    }

    function drawIndexes(all) {
        var groups = [{ name: 'All lots', color: '#3A3A3D', r: rate(all) }].concat(Object.keys(INDEX).map(function (id) {
            return { id: id, name: INDEX[id].name, color: INDEX[id].color, r: rate(all.filter(function (l) { return l.index === id; })) };
        })).filter(function (g) { return g.r.of; });
        $('rates').innerHTML = groups.map(function (g) {
            return '<div><b>' + g.name + '</b><span class="bar"><span style="width:' + (g.r.hit / g.r.of * 100).toFixed(1) + '%;background:' + g.color + '"></span></span><span><b>' + g.r.hit + '</b> of ' + g.r.of + '</span></div>';
        }).join('');
        var main = rate(all.filter(function (l) { return l.index === 'bmw-ci' || l.index === 'mbci'; })), every = groups[0].r;
        var gap = main.of ? main.hit / main.of - every.hit / every.of : 0;
        $('ixHead').textContent = main.of < 20 || Math.abs(gap) < 0.05 ? 'HAGI index cars in the room' : gap < 0 ? 'HAGI index cars run cooler than the room' : 'HAGI index cars run hotter than the room';
        var thin = groups.filter(function (g) { return g.r.of < 10; }).map(function (g) { return g.name + ' has only ' + g.r.of + ' lots'; });
        $('ixNote').textContent = 'The index samples are small, so this is an early reading.' + (thin.length ? ' ' + thin.join('; ') + '.' : '');
        $('best').innerHTML = all.filter(function (l) { return l.index && reached(l); }).sort(function (a, b) { return b.multiple - a.multiple; }).slice(0, 6).map(function (l) {
            return '<tr><th scope="row"><i style="background:' + INDEX[l.index].color + '"></i>' + esc(l.short) + '</th><td>' + money(l.bid, l.currency) + '</td><td>' + l.multiple.toFixed(2) + '×</td></tr>';
        }).join('');
    }

    function load(url) {
        return fetch(url, { cache: 'no-cache' }).then(function (r) {
            if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
            return r.text();
        }).then(function (t) { return Papa.parse(t, { header: true, skipEmptyLines: true }).data; });
    }

    document.addEventListener('DOMContentLoaded', function () {
        Promise.all([load('data/lot_heat.csv'), load('data/index_lots.csv'), load('data/room_heat.csv').catch(function () { return []; })]).then(function (data) {
            sales = build(data[0], data[1], data[2]);
            if (!sales.length) throw new Error('no sales in lot_heat.csv');
            var all = compared(sales), apart = sales.filter(function (s) { return s.apart; });
            var last = data[0].map(function (r) { return r.session_date || r.event_date; }).sort().pop();
            $('headline').textContent = headline(rate(all));
            $('fresh').textContent = 'Live sales to ' + Number(last.slice(8, 10)) + ' ' + MONTHS[Number(last.slice(5, 7)) - 1] + ' ' + last.slice(0, 4);
            $('legend').innerHTML = LEVELS.map(function (t, i) { return '<span><i style="background:' + COLORS[i] + '"></i>' + t + '</span>'; }).join('');
            $('foot').textContent = 'Bids are read from the auction houses’ livestreams: ' + all.length.toLocaleString('en-US') + ' lots in ' + (sales.length - apart.length) + ' sessions. Last bids exclude the buyer’s premium.' +
                (apart.length ? ' ' + apart.map(function (s) { return s.name; }).join(' and ') + ' is shown but not counted in the headline or the index comparison.' : '');
            $('status').textContent = ''; $('content').hidden = false;
            drawSales(); drawIndexes(all);
            // Open on the latest sale.
            choose(sales.slice().sort(function (a, b) { return a.sort < b.sort ? 1 : -1; })[0]);
        }).catch(function (e) {
            console.error(e);
            $('status').textContent = 'The sales could not be loaded. Reload the page to try again.';
        });
        $('sales').addEventListener('click', function (e) { var b = e.target.closest('[data-sale]'); if (b) choose(sales[b.dataset.sale]); });
        $('bars').addEventListener('click', function (e) { var b = e.target.closest('[data-lot]'); if (b) { picked = sale.lots[b.dataset.lot]; drawLot(); } });
        $('only').addEventListener('click', function () { this.setAttribute('aria-pressed', $('content').classList.toggle('only')); });
    });
})(typeof window !== 'undefined' ? window : globalThis);
