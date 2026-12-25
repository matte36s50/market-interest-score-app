// The MII page. The figures come from market.js, which loads first.

// ---------------------------------------------------------------------------
// Chart plumbing
// ---------------------------------------------------------------------------

function token(name, el = document.documentElement) {
    return getComputedStyle(el).getPropertyValue(name).trim();
}

function palette(el) {
    return {
        ink: token('--ink', el), ink2: token('--ink-2', el), muted: token('--muted', el),
        grid: token('--grid', el), axis: token('--axis', el), surface: token('--surface', el),
        accent: token('--accent', el), market: token('--market', el), ci: token('--ci', el),
        bmw: token('--bmw', el), dot: token('--dot', el), page: token('--page', el)
    };
}

function withAlpha(hex, a) {
    const h = hex.replace('#', '');
    if (h.length !== 6) return hex;
    return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
}

function tooltipStyle() {
    return {
        backgroundColor: '#111216', titleColor: '#f4f3ef', bodyColor: '#d6d5ce', borderWidth: 0,
        padding: 10, cornerRadius: 8, displayColors: false, titleFont: { weight: '600' },
        footerColor: '#a9abb1', footerFont: { weight: '400', size: 11 }
    };
}

function axis(p, extra = {}) {
    return {
        grid: { color: p.grid, drawTicks: false },
        border: { display: false },
        ...extra,
        ticks: { color: p.muted, font: { size: 11 }, padding: 8, ...(extra.ticks || {}) }
    };
}

// Vertical hairline at the hovered index on line charts.
const crosshairPlugin = {
    id: 'crosshair',
    afterDatasetsDraw(chart, _args, opts) {
        if (!opts || !opts.color) return;
        const active = chart.tooltip?.getActiveElements?.() || [];
        if (!active.length) return;
        const x = active[0].element.x;
        const { top, bottom } = chart.chartArea;
        const ctx = chart.ctx;
        ctx.save();
        ctx.strokeStyle = opts.color;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
        ctx.restore();
    }
};

// Series names at the end of their lines, nudged apart so they never collide.
// The text stays in ink; the dot beside it carries the series colour.
const endLabelPlugin = {
    id: 'endLabels',
    afterDatasetsDraw(chart, _args, opts) {
        if (!opts || !opts.color) return;
        const ctx = chart.ctx;
        const labels = [];
        chart.data.datasets.forEach((ds, i) => {
            if (!ds.endLabel || chart.getDatasetMeta(i).hidden) return;
            const meta = chart.getDatasetMeta(i);
            for (let j = ds.data.length - 1; j >= 0; j--) {
                if (ds.data[j] == null) continue;
                labels.push({ text: ds.endLabel, x: meta.data[j].x, y: meta.data[j].y, color: ds.borderColor });
                break;
            }
        });
        labels.sort((a, b) => a.y - b.y);
        for (let i = 1; i < labels.length; i++) {
            if (labels[i].y - labels[i - 1].y < 15) labels[i].y = labels[i - 1].y + 15;
        }
        ctx.save();
        ctx.font = '600 12px "Hanken Grotesk", system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        labels.forEach(l => {
            ctx.fillStyle = l.color;
            ctx.beginPath(); ctx.arc(l.x + 10, l.y, 3.5, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = opts.color;
            ctx.fillText(l.text, l.x + 18, l.y);
        });
        ctx.restore();
    }
};

// Labels on a few chosen scatter points, skipping any that would overlap.
const pointLabelPlugin = {
    id: 'pointLabels',
    afterDatasetsDraw(chart, _args, opts) {
        if (!opts || !opts.color) return;
        const ctx = chart.ctx;
        const placed = [];
        const { left, right, top, bottom } = chart.chartArea;
        ctx.save();
        ctx.font = '600 11.5px "Hanken Grotesk", system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        chart.data.datasets.forEach((ds, i) => {
            const meta = chart.getDatasetMeta(i);
            ds.data.forEach((pt, j) => {
                if (!pt || !pt.label) return;
                const el = meta.data[j];
                const w = ctx.measureText(pt.label).width;
                const r = (el.options?.radius || 4) + 4;
                let x = el.x + r, align = 'left';
                if (x + w > right) { x = el.x - r; align = 'right'; }
                const box = { x0: align === 'left' ? x : x - w, x1: align === 'left' ? x + w : x, y0: el.y - 8, y1: el.y + 8 };
                if (box.y0 < top || box.y1 > bottom || box.x0 < left) return;
                if (placed.some(b => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) return;
                placed.push(box);
                ctx.textAlign = align;
                ctx.lineWidth = 3;
                ctx.strokeStyle = opts.halo;
                ctx.strokeText(pt.label, x, el.y);
                ctx.fillStyle = opts.color;
                ctx.fillText(pt.label, x, el.y);
            });
        });
        ctx.restore();
    }
};

function makeChart(id, config) {
    if (charts[id]) charts[id].destroy();
    const canvas = document.getElementById(id);
    if (!canvas) return null;
    charts[id] = new Chart(canvas.getContext('2d'), config);
    return charts[id];
}

// ---------------------------------------------------------------------------
// Hero
// ---------------------------------------------------------------------------

function renderHero() {
    const key = STATE.period;
    const ms = marketStats(key);
    const base = solidBaseline(key);
    const isYTD = key === 'YTD';
    const thin = DS.thin?.has(key);

    document.getElementById('periodTitle').textContent = isYTD ? `· ${longPeriod(key)}` : `· ${longPeriod(key)}`;
    document.getElementById('marketLevel').textContent = ms?.level != null ? fmt1(ms.level) : '–';
    const ref = DS.levelRef;
    document.getElementById('marketNote').textContent = ref
        ? `0 to 100: where the typical listing ranks on its views, watchers, comments and bids among every listing from ${longPeriod(ref.from)} to ${longPeriod(ref.to)}. 50 is as much interest as the typical listing of that year.`
        : '';

    // Headline change, in points. Month view: vs the month before (skipping
    // an incomplete one). YTD: the year's first complete month to its last,
    // on monthly figures so both ends are like for like.
    const deltaEl = document.getElementById('marketDelta');
    let diff = null;
    if (isYTD && DS.ytdFrom) {
        const a = marketStats(DS.ytdFrom)?.level, b = marketStats(DS.ytdTo)?.level;
        if (a != null && b != null) diff = b - a;
    } else if (base && !thin) {
        const a = marketStats(base)?.level;
        if (a != null && ms?.level != null) diff = ms.level - a;
    }
    if (thin) {
        deltaEl.style.display = '';
        deltaEl.innerHTML = `<span class="muted">Incomplete month: only ${fmtInt(ms?.auctions)} auctions captured</span>`;
    } else if (diff == null) {
        deltaEl.style.display = 'none';
    } else {
        deltaEl.style.display = '';
        const cls = Math.abs(diff) < 0.5 ? 'muted' : diff > 0 ? 'up' : 'down';
        deltaEl.innerHTML = `<span class="${cls}">${diff > 0 ? '▲' : diff < 0 ? '▼' : ''} ${signed(diff)} pts</span><span class="muted">${esc(isYTD ? baselinePhrase(key) : `vs ${shortPeriod(base)}`)}</span>`;
    }

    renderLede(ms, diff);
    renderKPIs(ms);
    renderMarketChart();
}

function renderLede(ms, diff) {
    const key = STATE.period;
    const lede = document.getElementById('lede');
    if (!ms || !ms.makes) {
        lede.textContent = `No make reached ${STATE.minAuctions} auctions in this period yet.`;
        return;
    }
    const p = period(key);
    const leader = p.manufacturers.filter(m => m.auctions >= STATE.minAuctions && isNamedMake(m.make))[0];
    // `diff` is the change in the Market MII, in points (see renderHero).
    const parts = [];
    const t = ms.typical;
    const drew = t?.views != null
        ? `<strong>${fmtInt(t.views)}</strong> views, <strong>${fmtInt(t.watchers)}</strong> watchers and <strong>${fmtInt(t.comments)}</strong> comments`
        : 'an unknown amount of interest';
    const move = (d, on) => (Math.abs(d) < 0.5 ? `flat ${on}` : `${d > 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(1)} points ${on}`);
    if (key === 'YTD') {
        parts.push(`So far this year the typical listing has drawn ${drew}, across <strong>${fmtInt(ms.auctions)}</strong> auctions`);
        if (diff != null) parts[0] += `, with the Market MII ${move(diff, 'from')} ${monthName(DS.ytdFrom)} to ${monthName(DS.ytdTo)}`;
    } else {
        parts.push(`The typical listing ${key.endsWith('-MTD') ? 'is drawing' : 'drew'} ${drew}, across <strong>${fmtInt(ms.auctions)}</strong> auctions`);
        const b = solidBaseline(key);
        if (DS.thin?.has(key)) parts[0] += ', in a month the source data only partly captured';
        else if (diff != null && b) parts[0] += `, with the Market MII ${move(diff, 'on')} ${monthName(b)}`;
    }
    parts[0] += '.';
    if (leader) parts.push(`<strong>${esc(mk(leader.make))}</strong> leads ${ms.makes} qualifying makes.`);
    if (STATE.vclass !== 'motorcycle') {
        const ci = ciPeriod(key);
        if (ci.basket != null && ms.mii != null) {
            const gap = ci.basket - ms.mii;
            parts.push(`The <span class="ci-word">${esc(ci.idx.short)}</span> cars${ci.thin ? ` (only ${ci.cars} sold)` : ''} are running ${Math.abs(gap).toFixed(1)} points ${gap >= 0 ? 'above' : 'below'} the market.`);
        }
    }
    lede.innerHTML = parts.join(' ');
}

function renderKPIs(ms) {
    const months = seriesMonths(12);
    const series = f => months.map(k => { const s = marketStats(k); return s ? f(s) : null; });
    const tiles = [
        { label: 'Auctions', value: fmtInt(ms?.auctions), sub: `from ${ms?.makes ?? 0} makes with ${STATE.minAuctions}+`, spark: series(s => s.auctions) },
        { label: 'Sell-through', value: ms?.sellThrough != null ? `${ms.sellThrough.toFixed(0)}%` : '—', sub: 'lots that met reserve', spark: series(s => s.sellThrough) },
        { label: 'Median model price', value: formatPrice(ms?.medianPrice), sub: 'middle of the model averages', spark: series(s => s.medianPrice) },
        { label: 'Models traded', value: fmtInt(ms?.models), sub: `across all ${ms?.allMakes ?? 0} makes`, spark: series(s => s.models) }
    ];
    document.getElementById('kpis').innerHTML = tiles.map(t => `
        <div class="kpi">
            <span class="k-label">${t.label}</span>
            <div class="k-row">
                <span class="k-value">${t.value}</span>
                ${sparkline(t.spark, { w: 76, h: 26, stroke: 'rgba(255,255,255,.32)', dot: 'var(--accent)' })}
            </div>
            <span class="k-sub">${esc(t.sub)}</span>
        </div>`).join('');
}

function renderMarketChart() {
    const hero = document.querySelector('.hero');
    const p = palette(hero);
    const months = DS.months;
    const values = months.map(k => marketStats(k)?.level ?? null);
    const selIdx = STATE.period === 'YTD' ? -1 : months.indexOf(STATE.period);
    const last = months.length - 1;
    const partial = months[last]?.endsWith('-MTD');
    const anyThin = months.some(k => DS.thin?.has(k));
    document.getElementById('marketChartNote').textContent = `Dotted: 50. ${partial ? 'Dashed: month in progress. ' : ''}${anyThin ? 'Hollow: month only partly captured. ' : ''}Select a month to open it`;

    const chart = makeChart('marketChart', {
        type: 'line',
        data: {
            labels: months.map(axisMonth),
            datasets: [{
                data: values,
                borderColor: p.market,
                borderWidth: 2.25,
                tension: 0.35,
                fill: true,
                backgroundColor: ctx => {
                    const { chartArea, ctx: c } = ctx.chart;
                    if (!chartArea) return 'transparent';
                    const g = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                    g.addColorStop(0, withAlpha(p.market, 0.28));
                    g.addColorStop(1, withAlpha(p.market, 0));
                    return g;
                },
                pointRadius: months.map((k, i) => (i === selIdx ? 5.5 : DS.thin?.has(k) ? 3.5 : 0)),
                pointHoverRadius: 5.5,
                pointBackgroundColor: months.map(k => (DS.thin?.has(k) ? '#0d0e10' : p.market)),
                pointBorderColor: months.map(k => (DS.thin?.has(k) ? p.market : '#0d0e10')),
                pointBorderWidth: 2,
                spanGaps: true,
                // Dashed into the month in progress, and on either side of an
                // incomplete month so a capture gap does not read as a move.
                segment: { borderDash: c => ((partial && c.p1DataIndex === last) || DS.thin?.has(months[c.p0DataIndex]) || DS.thin?.has(months[c.p1DataIndex]) ? [5, 5] : undefined) }
            }, {
                // 50: the typical listing of the reference year.
                data: months.map(() => 50),
                borderColor: 'rgba(255,255,255,.22)',
                borderWidth: 1,
                borderDash: [2, 4],
                pointRadius: 0,
                pointHoverRadius: 0,
                fill: false
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            layout: { padding: { top: 6, right: 4 } },
            onClick: (evt) => {
                const hit = chart.getElementsAtEventForMode(evt, 'index', { intersect: false }, false);
                if (hit.length) setPeriod(months[hit[0].index]);
            },
            onHover: (evt, els) => { evt.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
            plugins: {
                legend: { display: false },
                crosshair: { color: 'rgba(255,255,255,.25)' },
                tooltip: {
                    ...tooltipStyle(),
                    filter: item => item.datasetIndex === 0,
                    callbacks: {
                        title: items => longPeriod(months[items[0].dataIndex]),
                        label: ctx => `Market MII ${fmt1(ctx.parsed.y)}`,
                        footer: items => {
                            const k = months[items[0].dataIndex], s = marketStats(k);
                            if (!s) return '';
                            const t = s.typical;
                            const typical = t?.views != null ? `Typical listing: ${fmtInt(t.views)} views · ${fmtInt(t.watchers)} watchers\n${fmtInt(t.comments)} comments · ${fmtInt(t.bids)} bids\n` : '';
                            return typical + `${fmtInt(s.auctions)} auctions · ${s.makes} makes` + (DS.thin?.has(k) ? '\nIncomplete month: most auctions were not captured' : '');
                        }
                    }
                }
            },
            scales: {
                x: axis(p, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 9 } }),
                y: axis(p, { grace: '12%', ticks: { maxTicksLimit: 4, callback: v => Math.round(Number(v)) } })
            }
        },
        plugins: [crosshairPlugin]
    });
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

const ICONS = {
    crown: '<path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 12H5L3 7Z"/>',
    rise: '<path d="M3 17l6-6 4 4 8-8M14 7h7v7"/>',
    fall: '<path d="M3 7l6 6 4-4 8 8M14 17h7v-7"/>',
    flame: '<path d="M12 22c4 0 7-3 7-7 0-4-3-6-4-9-1 2-2 3-4 3 0-2 0-4-2-6-1 4-6 7-6 12 0 4 3 7 7 7Z"/>',
    tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    gavel: '<path d="m14 13-7.5 7.5a2.1 2.1 0 0 1-3-3L11 10M16 16l6-6M8 8l6-6M9 7l8 8M21 11l-8-8"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    pause: '<path d="M8 5v14M16 5v14"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

function buildInsights() {
    const key = STATE.period;
    const p = period(key);
    if (!p) return [];
    const ms = marketStats(key);
    const qualifying = p.manufacturers.filter(m => m.auctions >= STATE.minAuctions && isNamedMake(m.make));
    const models = rankedModels(key);
    const phrase = baselinePhrase(key);
    const cards = [];

    const leader = qualifying[0];
    if (leader) {
        cards.push({
            kicker: 'Highest-interest make', icon: 'crown', subject: esc(mk(leader.make)),
            body: `Tops ${ms.makes} qualifying makes, ${(leader.miiScore - ms.mii).toFixed(1)} points above the market average, on ${fmtInt(leader.auctions)} auctions with ${leader.sellThrough}% sold.`,
            stat: fmt1(leader.miiScore), foot: 'MII', action: { type: 'make', make: leader.make }
        });
    }

    // Biggest real move among qualifying makes; if nothing clears the noise
    // floor, say so rather than promote a random wobble.
    const moves = qualifying.filter(isRealMove);
    const riser = moves.filter(m => m.trendPoints > 0).sort((a, b) => b.trendPoints - a.trendPoints)[0];
    const faller = moves.filter(m => m.trendPoints < 0).sort((a, b) => a.trendPoints - b.trendPoints)[0];
    if (riser) {
        cards.push({
            kicker: 'Biggest riser', icon: 'rise', subject: esc(mk(riser.make)),
            body: `Gained ${riser.trendPoints.toFixed(1)} MII points ${esc(phrase)}, well beyond what sampling noise explains on ${fmtInt(riser.trendAuctions)}+ auctions a month.`,
            stat: `<span class="up">${signed(riser.trendPoints)}</span>`, foot: 'points', action: { type: 'make', make: riser.make }
        });
    } else if (faller) {
        cards.push({
            kicker: 'Biggest faller', icon: 'fall', subject: esc(mk(faller.make)),
            body: `Lost ${Math.abs(faller.trendPoints).toFixed(1)} MII points ${esc(phrase)}, beyond normal sampling noise.`,
            stat: `<span class="down">${signed(faller.trendPoints)}</span>`, foot: 'points', action: { type: 'make', make: faller.make }
        });
    } else if (phrase) {
        cards.push({
            kicker: 'Steady market', icon: 'pause', subject: 'No real movers',
            body: `No qualifying make moved ${esc(phrase)} by more than its sample size makes normal. Treat small changes in the table as noise.`,
            stat: '', foot: ''
        });
    }

    const hottest = models[0];
    if (hottest) {
        cards.push({
            kicker: 'Highest-interest model', icon: 'flame', ci: hottest.ci?.index.short,
            subject: `${esc(md(hottest.model))} <span class="make">${esc(mk(hottest.make))}</span>`,
            body: `The highest MII of any model with ${MIN_MODEL_AUCTIONS}+ auctions: ${fmtInt(hottest.auctions)} sold through ${hottest.sellThrough}% at an average ${formatPrice(hottest.avgPrice)}.`,
            stat: fmt1(hottest.mii), foot: 'MII', action: { type: 'lots', make: hottest.make, models: [hottest.model], title: fullName(hottest.make, hottest.model) }
        });
    }

    const fit = priceFit(models);
    const value = fit ? models.filter(m => m.residual != null).sort((a, b) => b.residual - a.residual)[0] : null;
    if (value) {
        cards.push({
            kicker: 'Interest outruns price', icon: 'tag', ci: value.ci?.index.short,
            subject: `${esc(md(value.model))} <span class="make">${esc(mk(value.make))}</span>`,
            body: `Draws ${value.residual.toFixed(1)} points more interest than a car at ${formatPrice(value.avgPrice)} usually gets. The strongest interest for the money in this period.`,
            stat: `+${value.residual.toFixed(1)}`, foot: 'pts above price line', action: { type: 'lots', make: value.make, models: [value.model], title: fullName(value.make, value.model) }
        });
    }

    const contested = models.filter(m => m.avgBids != null).sort((a, b) => b.avgBids - a.avgBids)[0];
    if (contested) {
        cards.push({
            kicker: 'Most fought-over', icon: 'gavel', ci: contested.ci?.index.short,
            subject: `${esc(md(contested.model))} <span class="make">${esc(mk(contested.make))}</span>`,
            body: `Averages ${Math.round(contested.avgBids)} bids${contested.avgComments != null ? ` and ${Math.round(contested.avgComments)} comments` : ''} a listing across ${fmtInt(contested.auctions)} auctions, the most bidding of any ranked model.`,
            stat: Math.round(contested.avgBids), foot: 'bids per auction', action: { type: 'lots', make: contested.make, models: [contested.model], title: fullName(contested.make, contested.model) }
        });
    }

    if (STATE.vclass !== 'motorcycle') {
        const ci = ciPeriod(key);
        if (ci.basket != null && !ci.thin && ms?.mii != null) {
            const gap = ci.basket - ms.mii;
            cards.push({
                kicker: ci.idx.name, icon: 'target', ci: ci.idx.short, isIndex: true,
                subject: `${esc(ci.idx.short)} ${gap >= 0 ? 'outdraws' : 'trails'} the market`,
                body: `${ci.present} of ${ci.total} constituents had sales, averaging MII ${fmt1(ci.basket)} against ${fmt1(ms.mii)} for the market.`,
                stat: `${signed(gap)}`, foot: 'points vs market', action: { type: 'scroll', target: 'ciTitle' }
            });
        }
    }
    return cards.slice(0, 6);
}

function renderInsights() {
    const cards = buildInsights();
    document.getElementById('insightsSub').textContent =
        `Generated from the data for ${longPeriod(STATE.period)}. Moves smaller than normal sampling noise are never called out.`;
    const el = document.getElementById('insights');
    el.innerHTML = cards.map((c, i) => {
        const tag = c.action ? 'button' : 'div';
        return `<${tag} class="card insight ${c.ci ? 'is-ci' : ''}" data-i="${i}">
            <span class="i-kicker"><span class="i-icon">${icon(c.icon)}</span>${esc(c.kicker)}${c.ci && !c.isIndex ? ` <span class="ci-badge">${esc(c.ci)}</span>` : ''}</span>
            <span class="i-subject">${c.subject}</span>
            <span class="i-body">${c.body}</span>
            <span class="i-foot"><span class="i-stat">${c.stat}</span><span>${esc(c.foot)}</span></span>
        </${tag}>`;
    }).join('');
    el.querySelectorAll('button.insight').forEach(btn => {
        btn.addEventListener('click', () => runAction(cards[+btn.dataset.i].action, btn));
    });
}

function runAction(action, opener) {
    if (!action) return;
    if (action.type === 'make') openDrawer(action.make, opener);
    if (action.type === 'lots') showLots(action.make, action.models, action.title, opener);
    if (action.type === 'scroll') document.getElementById(action.target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------------------
// BMW CI spotlight
// ---------------------------------------------------------------------------

function renderCI() {
    const band = document.querySelector('.ci-band');
    const key = STATE.period;
    const grid = document.getElementById('ciGrid');
    const stats = document.getElementById('ciStats');
    const idx = activeIndex();
    const makeName = mk(idx.make);
    document.getElementById('ciTitle').textContent = idx.name;
    document.getElementById('ciSub').textContent = `How much interest the ${idx.size} cars in the ${idx.short} draw on Bring a Trailer, against every ${makeName} and the whole market.`;
    document.querySelectorAll('#ciSeg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.index === idx.id)));
    document.getElementById('ciChart').setAttribute('aria-label', `${idx.short}, all ${makeName} and market MII by month`);

    if (STATE.vclass === 'motorcycle') {
        stats.innerHTML = `<div class="ci-stat"><span class="s-label">The ${esc(idx.short)} is an index of cars. Switch the view to All or Cars to see it.</span></div>`;
        grid.innerHTML = '';
        document.getElementById('ciFootnote').textContent = '';
        if (charts.ciChart) { charts.ciChart.destroy(); delete charts.ciChart; }
        document.getElementById('ciLegend').innerHTML = '';
        return;
    }
    band.hidden = false;

    const ci = ciPeriod(key);
    const ms = marketStats(key);
    const makeRow = period(key)?.makeMap.get(idx.make);
    const priced = ci.items.filter(i => i.s && i.s.avgPrice > 0);
    const gapMarket = ci.basket != null && ms?.mii != null ? ci.basket - ms.mii : null;
    const gapMake = ci.basket != null && makeRow ? ci.basket - makeRow.miiScore : null;
    const gapCls = g => (g == null ? 'muted' : g >= 0 ? 'up' : 'down');

    stats.innerHTML = `
        <div class="ci-stat"><div><div class="s-label">${esc(idx.short)} interest</div><div class="s-note" style="text-align:left">${ci.thin
            ? `<span class="thin-note">Thin: only ${ci.cars} of its cars sold, so one sale moves this a lot</span>`
            : 'average MII of traded constituents'}</div></div><span class="s-value big${ci.thin ? ' is-thin' : ''}" ${ci.thin ? 'title="Fewer than 4 of the index\'s cars sold: indicative only"' : ''}>${fmt1(ci.basket)}</span></div>
        <div class="ci-stat"><span class="s-label">vs the market</span><span class="s-value ${gapCls(gapMarket)}">${gapMarket == null ? '—' : signed(gapMarket)}</span></div>
        <div class="ci-stat"><span class="s-label">vs all ${esc(makeName)}</span><span class="s-value ${gapCls(gapMake)}">${gapMake == null ? '—' : signed(gapMake)}</span></div>
        <div class="ci-stat"><div><div class="s-label">${esc(idx.short)} search and social</div><div class="s-note" style="text-align:left">Google, YouTube and social media · ${ci.attended} of ${ci.total}, traded or not</div></div><span class="s-value">${ci.attention == null ? '—' : fmt1(ci.attention)}</span></div>
        <div class="ci-stat"><div><div class="s-label">Constituents with sales</div>${idx.constituents.some(c => c.count > 1) ? '<div class="s-note" style="text-align:left">a group shared by several cars counts for each</div>' : ''}</div><span class="s-value">${ci.present}<span class="muted" style="font-size:15px;font-weight:500"> / ${ci.total}</span></span></div>
        <div class="ci-stat"><span class="s-label">Auctions</span><span class="s-value">${fmtInt(ci.auctions)}</span></div>
        <div class="ci-stat"><span class="s-label">Median constituent price</span><span class="s-value">${formatPrice(median(priced.map(i => i.s.avgPrice)))}</span></div>`;

    // Constituent cards, strongest first; ones with no sales this period last.
    const base = baselineKey(key);
    const baseTo = key === 'YTD' ? DS.ytdTo : key;
    const items = ci.items.slice().sort((a, b) => (b.s?.mii ?? -1) - (a.s?.mii ?? -1) || (b.a ?? -1) - (a.a ?? -1));
    grid.innerHTML = items.map(({ c, s, a }) => {
        const att = a != null ? `<span title="Search, YouTube and social, ranked among all models that month">Search and social ${fmt1(a)}</span>` : '';
        const tags = [
            c.added ? `<span class="tag new">Added ${esc(c.added)}</span>` : '',
            c.approx ? `<span class="tag" title="${esc(c.approx)}">≈ group match</span>` : ''
        ].join('');
        if (!s) {
            const lotsAvailable = c.models.some(m => (batLots[modelJoinKey(idx.make, m)] || []).length);
            const tagName = lotsAvailable ? 'button' : 'div';
            return `<${tagName} class="card ci-card is-empty" data-ci="${esc(c.id)}">
                <div class="c-head"><div><div class="c-name">${esc(c.name)}</div><div class="c-years">${esc(c.years)}</div></div></div>
                <div class="c-mii">${esc(c.note || 'No Bring a Trailer sales this period')}</div>
                <div class="c-tags">${tags}</div>
                <div class="c-foot"><span>${lotsAvailable ? 'See its listings' : 'No MII this period'}</span>${att}</div>
            </${tagName}>`;
        }
        let dPts = null, dAuc = null;
        if (base) {
            const a = ciConstituentStats(c, base), b = ciConstituentStats(c, baseTo);
            if (a && b) { dPts = b.mii - a.mii; dAuc = Math.min(a.auctions, b.auctions); }
        }
        const series = DS.months.map(k => ciConstituentStats(c, k)?.mii ?? null);
        const top = topShare(s.mii, key);
        return `<button class="card ci-card" data-ci="${esc(c.id)}" title="Open the individual sales">
            <div class="c-head">
                <div><div class="c-name">${esc(c.name)}</div><div class="c-years">${esc(c.years)}</div></div>
                ${top != null ? `<span class="c-rank" title="Share of all models scoring at or above this">Top ${top}%</span>` : ''}
            </div>
            <div class="c-mid">
                <div><div class="c-mii">${fmt1(s.mii)}</div><div class="c-delta">${deltaHTML(dPts, dAuc)}</div></div>
                ${sparkline(series, { w: 92, h: 32, stroke: 'var(--ci-line)', dot: 'var(--ci)' })}
            </div>
            ${tags ? `<div class="c-tags">${tags}</div>` : ''}
            <div class="c-foot"><span>${fmtInt(s.auctions)} auction${s.auctions === 1 ? '' : 's'} · ${formatPrice(s.avgPrice)}</span>${att}</div>
        </button>`;
    }).join('');
    grid.querySelectorAll('button[data-ci]').forEach(btn => {
        btn.addEventListener('click', () => {
            const c = idx.constituents.find(x => x.id === btn.dataset.ci);
            showLots(idx.make, c.models, `${makeName} ${c.name}`, btn, `${idx.short} constituent`);
        });
    });

    document.getElementById('ciFootnote').textContent =
        `${idx.source} Bring a Trailer groups some trims with their chassis family. A constituent is matched to a wider group, marked "≈ group match", only when at least a third of that group's listings are the constituent; below that it is not measured separately. ` +
        `A period in which fewer than ${CI_MIN_CARS} of the index's cars sold is thin: its score is greyed, hollow on the chart and never reported as an insight. ` +
        `Rank chips compare each car with every model sold in the period. Changes are ${baselinePhrase(key) || 'not available for the first month'}.`;

    renderCIChart();
}

function renderCIChart() {
    const p = palette();
    const months = DS.months;
    const idx = activeIndex();
    const basket = months.map(k => ciPeriod(k).basket);
    const thin = months.map(k => ciPeriod(k).thin);
    const attention = months.map(k => ciPeriod(k).attention);
    const makeLine = makeSeries(idx.make, months);
    const market = months.map(k => marketStats(k)?.mii ?? null);
    const selIdx = STATE.period === 'YTD' ? -1 : months.indexOf(STATE.period);
    const series = [
        { label: idx.short, data: basket, color: p.ci, width: 2.75, thin },
        ...(attention.some(v => v != null) ? [{ label: 'Search and social', data: attention, color: p.ci, width: 2, dash: [5, 4] }] : []),
        { label: `All ${mk(idx.make)}`, data: makeLine, color: p.bmw, width: 2 },
        { label: 'Market', data: market, color: p.market, width: 2 }
    ];
    document.getElementById('ciLegend').innerHTML = series.map(s => `<span><i${s.dash ? ' class="dash"' : ''} style="color:${s.color}"></i>${s.label}</span>`).join('');

    makeChart('ciChart', {
        type: 'line',
        data: {
            labels: months.map(axisMonth),
            datasets: series.map(s => ({
                label: s.label, endLabel: s.label, data: s.data, borderColor: s.color, backgroundColor: s.color,
                borderWidth: s.width, borderDash: s.dash, tension: 0.35, spanGaps: true,
                // Thin months hollow on the index's own line.
                pointRadius: months.map((_, i) => (i === selIdx ? 4.5 : s.thin?.[i] ? 3.5 : 0)), pointHoverRadius: 4.5,
                pointBackgroundColor: months.map((_, i) => (s.thin?.[i] ? p.surface : s.color)),
                pointBorderColor: months.map((_, i) => (s.thin?.[i] ? s.color : p.surface)), pointBorderWidth: 2
            }))
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            // Room for the longest end label ("All Mercedes-Benz").
            layout: { padding: { right: Math.max(78, 16 + 6.6 * Math.max(...series.map(s => s.label.length))), top: 8 } },
            plugins: {
                legend: { display: false },
                crosshair: { color: p.axis },
                endLabels: { color: p.ink2 },
                tooltip: {
                    ...tooltipStyle(), displayColors: true, boxWidth: 8, boxHeight: 8, usePointStyle: true,
                    callbacks: {
                        title: items => longPeriod(months[items[0].dataIndex]),
                        label: ctx => ` ${ctx.dataset.label}  ${fmt1(ctx.parsed.y)}`,
                        footer: items => {
                            const ci = ciPeriod(months[items[0].dataIndex]);
                            return `${ci.present} of ${ci.total} constituents had sales` + (ci.attention != null ? ` · search and social covers ${ci.attended}` : '') +
                                (ci.thin ? `\nThin: only ${ci.cars} of the index's cars sold` : '');
                        }
                    }
                }
            },
            scales: {
                x: axis(p, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 9 } }),
                y: axis(p, { grace: '8%', ticks: { maxTicksLimit: 5, callback: v => Number(v).toFixed(0) } })
            }
        },
        plugins: [crosshairPlugin, endLabelPlugin]
    });
}

// ---------------------------------------------------------------------------
// Value map (interest vs price)
// ---------------------------------------------------------------------------

function renderMap() {
    const p = palette();
    const models = rankedModels().filter(m => m.avgPrice > 0);
    const fit = priceFit(models);
    const ciMode = STATE.mapMode === 'ci' && STATE.vclass !== 'motorcycle';
    const idx = activeIndex();
    const inIndex = m => m.ci?.index === idx;
    document.querySelector('#mapSeg [data-map="ci"]').textContent = `Highlight ${idx.short}`;
    const maxAuc = Math.max(1, ...models.map(m => m.auctions));
    const radius = m => 3 + 9 * Math.sqrt(m.auctions / maxAuc);
    const top = models.filter(m => m.residual != null).sort((a, b) => b.residual - a.residual);
    const labelled = new Set(top.slice(0, 5));
    const toPoint = m => ({
        x: m.avgPrice, y: m.mii, m, r: radius(m),
        label: ciMode ? (inIndex(m) ? m.model : null) : (labelled.has(m) ? m.model : null)
    });

    const ci = models.filter(inIndex);
    const rest = ciMode ? models.filter(m => !inIndex(m)) : models;
    const datasets = [];
    if (fit) {
        const xs = models.map(m => m.avgPrice);
        const lo = Math.min(...xs), hi = Math.max(...xs);
        datasets.push({
            type: 'line', label: 'Price line', data: [{ x: lo, y: fit.predict(lo) }, { x: hi, y: fit.predict(hi) }],
            borderColor: p.muted, borderWidth: 1.5, borderDash: [6, 5], pointRadius: 0, pointHoverRadius: 0, order: 3
        });
    }
    datasets.push({
        label: ciMode ? 'Other models' : 'Models', data: rest.map(toPoint),
        backgroundColor: ciMode ? withAlpha(p.dot, 0.55) : withAlpha(p.accent, 0.5),
        borderColor: p.surface, borderWidth: 1, pointRadius: c => c.raw?.r || 4, pointHoverRadius: c => (c.raw?.r || 4) + 2, order: 2
    });
    if (ciMode) {
        datasets.push({
            label: idx.short, data: ci.map(toPoint), backgroundColor: p.ci, borderColor: p.surface, borderWidth: 2,
            pointRadius: c => Math.max(5, c.raw?.r || 5), pointHoverRadius: c => Math.max(5, c.raw?.r || 5) + 2, order: 1
        });
    }

    const chart = makeChart('mapChart', {
        type: 'scatter',
        data: { datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'nearest', intersect: false, axis: 'xy' },
            onClick: (evt) => {
                const hit = chart.getElementsAtEventForMode(evt, 'nearest', { intersect: false, axis: 'xy' }, false)
                    .filter(e => chart.data.datasets[e.datasetIndex].type !== 'line');
                if (!hit.length) return;
                const m = chart.data.datasets[hit[0].datasetIndex].data[hit[0].index].m;
                showLots(m.make, [m.model], fullName(m.make, m.model), null);
            },
            onHover: (evt, els) => { evt.native.target.style.cursor = els.some(e => chart.data.datasets[e.datasetIndex].type !== 'line') ? 'pointer' : 'default'; },
            plugins: {
                legend: { display: false },
                pointLabels: { color: p.ink, halo: p.surface },
                tooltip: {
                    ...tooltipStyle(),
                    filter: item => item.dataset.type !== 'line',
                    callbacks: {
                        title: items => { const m = items[0].raw.m; return `${fullName(m.make, m.model)}${m.ci ? `  ·  ${m.ci.index.short}` : ''}`; },
                        label: item => { const m = item.raw.m; return [`MII ${fmt1(m.mii)}   ·   ${formatPrice(m.avgPrice)} average`, `${fmtInt(m.auctions)} auctions, ${m.sellThrough}% sold`]; },
                        footer: items => { const r = items[0].raw.m.residual; return r == null ? '' : `${signed(r)} points vs what its price predicts`; }
                    }
                }
            },
            scales: {
                x: axis(p, {
                    type: 'logarithmic',
                    grid: { color: c => (PRICE_TICKS.includes(c.tick?.value) ? p.grid : 'transparent'), drawTicks: false },
                    title: { display: true, text: 'Average sale price (log scale)', color: p.muted, font: { size: 11.5 } },
                    ticks: {
                        maxRotation: 0, autoSkip: false,
                        callback: v => (PRICE_TICKS.includes(v) ? formatPrice(v) : '')
                    }
                }),
                y: axis(p, { title: { display: true, text: 'MII', color: p.muted, font: { size: 11.5 } }, ticks: { maxTicksLimit: 6 } })
            }
        },
        plugins: [pointLabelPlugin]
    });

    const list = document.getElementById('valueList');
    list.innerHTML = top.slice(0, 7).map((m, i) => `
        <li><button data-i="${i}">
            <span style="min-width:0">
                <span class="rl-name" style="display:block">${esc(md(m.model))} ${ciBadge(m)}</span>
                <span class="rl-sub">${esc(mk(m.make))} · ${formatPrice(m.avgPrice)}</span>
            </span>
            <span class="rl-val up">+${m.residual.toFixed(1)}</span>
        </button></li>`).join('') || `<li class="empty-note">Not enough ranked models in this period.</li>`;
    list.querySelectorAll('button').forEach(btn => {
        const m = top[+btn.dataset.i];
        btn.addEventListener('click', () => showLots(m.make, [m.model], fullName(m.make, m.model), btn));
    });
}

// ---------------------------------------------------------------------------
// Manufacturers: table and heatmap
// ---------------------------------------------------------------------------

function filteredMakes() {
    const p = period();
    if (!p) return [];
    const dir = STATE.sortOrder === 'desc' ? -1 : 1;
    const q = STATE.makeSearch.trim().toLowerCase();
    return p.manufacturers
        .filter(m => m.auctions >= STATE.minAuctions)
        .filter(m => !q || m.make.toLowerCase().includes(q))
        .sort((a, b) => {
            const av = a[STATE.sortBy], bv = b[STATE.sortBy];
            if (typeof av === 'string' || typeof bv === 'string') return String(av ?? '').localeCompare(String(bv ?? '')) * dir;
            const am = av == null || !isFinite(av), bm = bv == null || !isFinite(bv);
            if (am || bm) return am === bm ? 0 : am ? 1 : -1;
            return (av - bv) * dir;
        });
}

function renderMakes() {
    const makes = filteredMakes();
    const p = period();
    document.getElementById('makesSub').textContent =
        `${makes.length} of ${p?.manufacturers.length ?? 0} makes had ${STATE.minAuctions}+ auctions in ${longPeriod(STATE.period)}. Select one for its models, signals and history.`;
    updateSortHeaders();
    renderMakeTable(makes);
    renderHeatmap(makes);
}

function renderMakeTable(makes) {
    const body = document.getElementById('makeRows');
    if (!makes.length) {
        body.innerHTML = `<tr><td colspan="9" class="muted" style="text-align:center;padding:40px">No makes match these filters</td></tr>`;
        return;
    }
    const max = Math.max(1, ...makes.map(m => m.miiScore));
    const months = seriesMonths(12);
    const visible = STATE.showAllMakes ? makes : makes.slice(0, LEADERBOARD_ROWS);
    body.innerHTML = visible.map((m, i) => `
        <tr class="clickable" data-make="${esc(m.make)}" tabindex="0">
            <td class="rank">${String(i + 1).padStart(2, '0')}</td>
            <td><span class="make-name">${esc(mk(m.make))}</span></td>
            <td><div class="mii-cell"><span class="v">${fmt1(m.miiScore)}</span><span class="bar"><span style="width:${Math.max(2, (m.miiScore / max) * 100).toFixed(0)}%"></span></span></div></td>
            <td class="r">${deltaHTML(m.trendPoints, m.trendAuctions)}</td>
            <td>${sparkline(makeSeries(m.make, months))}</td>
            <td class="r">${fmtInt(m.auctions)}</td>
            <td class="r">${formatPrice(m.avgPrice)}</td>
            <td class="r">${m.sellThrough}%</td>
            <td>${confidenceHTML(m.confidence)}</td>
        </tr>`).join('') + (makes.length > LEADERBOARD_ROWS ? `
        <tr class="more-row"><td colspan="9"><button class="link-btn" id="toggleAllMakes">${STATE.showAllMakes ? `Show the top ${LEADERBOARD_ROWS}` : `Show all ${makes.length} makes`}</button></td></tr>` : '');

    document.getElementById('toggleAllMakes')?.addEventListener('click', () => {
        STATE.showAllMakes = !STATE.showAllMakes;
        renderMakes();
    });
    body.querySelectorAll('tr[data-make]').forEach(tr => {
        tr.addEventListener('click', () => openDrawer(tr.dataset.make, tr));
        tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrawer(tr.dataset.make, tr); } });
    });
}

function updateSortHeaders() {
    document.querySelectorAll('.sort-btn').forEach(btn => {
        const th = btn.closest('th');
        btn.querySelector('.sort-arrow')?.remove();
        if (btn.dataset.sort === STATE.sortBy) {
            th.setAttribute('aria-sort', STATE.sortOrder === 'desc' ? 'descending' : 'ascending');
            btn.insertAdjacentHTML('beforeend', `<span class="sort-arrow" aria-hidden="true">${STATE.sortOrder === 'desc' ? '↓' : '↑'}</span>`);
        } else {
            th.removeAttribute('aria-sort');
        }
    });
}

// Make × month grid in the table's own order, so the search and sort above
// it scope both views. Colour is a single-hue ramp binned over the cells shown.
function renderHeatmap(makes) {
    const grid = document.getElementById('heatGrid');
    const months = DS.months;
    const rows = makes.slice(0, HEATMAP_ROWS);
    const values = rows.flatMap(m => makeSeries(m.make, months)).filter(v => v != null);
    if (!rows.length || !values.length) {
        grid.innerHTML = `<p class="muted">No makes match these filters.</p>`;
        document.getElementById('heatLegend').innerHTML = '';
        return;
    }
    const lo = Math.floor(Math.min(...values)), hi = Math.ceil(Math.max(...values));
    const bins = 8;
    const bin = v => Math.min(bins - 1, Math.floor(((v - lo) / Math.max(1, hi - lo)) * bins));
    const sel = STATE.period;
    grid.style.gridTemplateColumns = `minmax(110px, 160px) repeat(${months.length}, minmax(30px, 1fr))`;
    const isSel = k => sel === k || (sel === 'YTD' && DS.ytdMonths?.includes(k));
    grid.innerHTML = `<span></span>` + months.map(k => `<span class="hm-col ${isSel(k) ? 'is-sel' : ''}">${esc(axisMonth(k))}</span>`).join('') +
        rows.map(m => {
            const series = makeSeries(m.make, months);
            return `<button class="hm-label" data-make="${esc(m.make)}" title="Open ${esc(mk(m.make))}">${esc(mk(m.make))}</button>` +
                series.map((v, i) => {
                    const k = months[i];
                    if (v == null) return `<span class="hm-cell empty" data-tip="${esc(mk(m.make))}|${esc(longPeriod(k))}|no data"></span>`;
                    const a = DS.quarterData[k].makeMap.get(m.make).auctions;
                    return `<span class="hm-cell" tabindex="0" style="background:var(--heat-${bin(v)})"
                        data-tip="${esc(mk(m.make))}|${esc(longPeriod(k))}|MII ${v.toFixed(1)} · ${fmtInt(a)} auction${a === 1 ? '' : 's'}" aria-label="${esc(mk(m.make))}, ${esc(longPeriod(k))}: MII ${v.toFixed(1)}"></span>`;
                }).join('');
        }).join('');
    grid.querySelectorAll('.hm-label').forEach(b => b.addEventListener('click', () => openDrawer(b.dataset.make, b)));
    bindTips(grid);
    document.getElementById('heatLegend').innerHTML =
        `<span>MII ${lo}</span><span class="ramp">${Array.from({ length: bins }, (_, i) => `<span style="background:var(--heat-${i})"></span>`).join('')}</span><span>${hi}</span>
         <span style="margin-left:12px">Bold month: selected period · Hatched: no auctions</span>`;
}

function bindTips(root) {
    const tip = document.getElementById('tip');
    const show = el => {
        const [a, b, c] = el.dataset.tip.split('|');
        tip.innerHTML = `<b>${a}</b><br><span class="t-sub">${b}</span><br>${c}`;
        const r = el.getBoundingClientRect();
        tip.classList.add('show');
        const tw = tip.offsetWidth, th = tip.offsetHeight;
        tip.style.left = `${Math.min(window.innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2))}px`;
        tip.style.top = `${r.top - th - 8 < 8 ? r.bottom + 8 : r.top - th - 8}px`;
    };
    const hide = () => tip.classList.remove('show');
    root.querySelectorAll('[data-tip]').forEach(el => {
        el.addEventListener('mouseenter', () => show(el));
        el.addEventListener('focus', () => show(el));
        el.addEventListener('mouseleave', hide);
        el.addEventListener('blur', hide);
    });
}

// ---------------------------------------------------------------------------
// Models table
// ---------------------------------------------------------------------------

function renderModels() {
    const q = STATE.modelSearch.trim().toLowerCase();
    const sub = document.getElementById('modelsSub');
    let list;
    if (STATE.ciOnly) {
        list = allModels().filter(m => m.ci && (!q || m.model.toLowerCase().includes(q))).sort((a, b) => b.mii - a.mii);
        sub.textContent = `Every HAGI index constituent (BMW CI, MBCI, MBCI Emerging) that traded in ${longPeriod(STATE.period)}, with no minimum auction count.`;
    } else if (q) {
        list = allModels().filter(m => m.model.toLowerCase().includes(q) || m.make.toLowerCase().includes(q)).sort((a, b) => b.mii - a.mii).slice(0, 60);
        sub.textContent = `${list.length} model${list.length === 1 ? '' : 's'} matching "${STATE.modelSearch.trim()}".`;
    } else {
        list = rankedModels().sort((a, b) => b.mii - a.mii).slice(0, 25);
        sub.textContent = `Top 25 models with ${MIN_MODEL_AUCTIONS}+ auctions in ${longPeriod(STATE.period)}. HAGI index constituents are marked in blue.`;
    }
    const body = document.getElementById('modelRows');
    if (!list.length) {
        body.innerHTML = `<tr><td colspan="8" class="muted" style="text-align:center;padding:40px">No models match</td></tr>`;
        return;
    }
    const max = Math.max(1, ...list.map(m => m.mii));
    body.innerHTML = list.map((m, i) => `
        <tr class="clickable ${m.ci ? 'is-ci' : ''}" data-i="${i}" tabindex="0">
            <td class="rank">${String(i + 1).padStart(2, '0')}</td>
            <td><span class="make-name">${esc(md(m.model))}</span> <span class="muted">${esc(mk(m.make))}</span> ${ciBadge(m)}</td>
            <td><div class="mii-cell"><span class="v">${fmt1(m.mii)}</span><span class="bar ${m.ci ? 'ci' : ''}"><span style="width:${Math.max(2, (m.mii / max) * 100).toFixed(0)}%"></span></span></div></td>
            <td class="r">${deltaHTML(m.trendPoints, m.trendAuctions)}</td>
            <td class="r">${fmtInt(m.auctions)}</td>
            <td class="r">${formatPrice(m.avgPrice)}</td>
            <td class="r">${m.sellThrough}%</td>
            <td>${confidenceHTML(m.confidence)}</td>
        </tr>`).join('');
    body.querySelectorAll('tr[data-i]').forEach(tr => {
        const m = list[+tr.dataset.i];
        const open = () => showLots(m.make, [m.model], fullName(m.make, m.model), tr, m.ci ? `${m.ci.index.short} constituent` : undefined);
        tr.addEventListener('click', open);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
}

// ---------------------------------------------------------------------------
// Movers and eras
// ---------------------------------------------------------------------------

function renderMovers() {
    const phrase = baselinePhrase(STATE.period);
    document.getElementById('moversSub').textContent = phrase
        ? `Models whose MII moved ${phrase} by more than sampling noise allows, on ${MIN_MODEL_AUCTIONS}+ auctions at each end`
        : 'Changes start from the second month of data';
    const real = rankedModels().filter(isRealMove);
    const up = real.filter(m => m.trendPoints > 0).sort((a, b) => b.trendPoints - a.trendPoints).slice(0, 5);
    const down = real.filter(m => m.trendPoints < 0).sort((a, b) => a.trendPoints - b.trendPoints).slice(0, 5);
    const col = (title, list, dir) => `<div><h3><span class="${dir}" aria-hidden="true">${dir === 'up' ? '▲' : '▼'}</span>${title}</h3>
        ${list.length ? list.map(m => `<button class="mover" data-make="${esc(m.make)}" data-model="${esc(m.model)}">
            <span class="m-name" title="${esc(md(m.model))}">${esc(md(m.model))} ${ciBadge(m)}</span>
            <span class="m-val ${dir}">${signed(m.trendPoints)}</span>
            <span class="m-sub">${esc(mk(m.make))} · MII ${fmt1(m.mii)}</span>
        </button>`).join('') : `<p class="empty-note">Nothing beyond normal noise.</p>`}</div>`;
    const el = document.getElementById('movers');
    el.innerHTML = col('Rising', up, 'up') + col('Cooling', down, 'down');
    el.querySelectorAll('.mover').forEach(b => b.addEventListener('click', () =>
        showLots(b.dataset.make, [b.dataset.model], fullName(b.dataset.make, b.dataset.model), b)));
}

function renderEra() {
    const rows = period()?.rows || [];
    const byDecade = [...groupBy(rows.filter(r => num(r.decade) != null), r => num(r.decade))]
        .map(([d, rs]) => ({ d, mii: mean(rs.map(r => num(r.mii_score))), n: rs.reduce((s, r) => s + (num(r.auction_count) || 0), 0), rows: rs.length }))
        .filter(e => e.n >= 50 && e.d >= 1900)
        .sort((a, b) => a.d - b.d);
    const el = document.getElementById('eraList');
    if (!byDecade.length) { el.innerHTML = `<li class="empty-note">No data for this period.</li>`; return; }
    const max = Math.max(...byDecade.map(e => e.mii));
    const topD = byDecade.reduce((a, b) => (b.mii > a.mii ? b : a)).d;
    el.innerHTML = byDecade.map(e => `
        <li class="era-row ${e.d === topD ? 'is-top' : ''}">
            <span class="e-label">${e.d}s</span>
            <span class="e-track"><span class="e-fill" style="width:${((e.mii / max) * 78).toFixed(1)}%"></span>
                <span class="e-n" style="left:${((e.mii / max) * 78).toFixed(1)}%">${fmtInt(e.n)} auctions</span></span>
            <span class="e-val">${fmt1(e.mii)}</span>
        </li>`).join('');
}

// ---------------------------------------------------------------------------
// Make drawer
// ---------------------------------------------------------------------------

let drawerOpener = null;

function openDrawer(make, opener) {
    STATE.make = make;
    drawerOpener = opener || document.activeElement;
    renderDrawer();
    document.getElementById('scrim').classList.add('open');
    const d = document.getElementById('drawer');
    d.classList.add('open');
    d.setAttribute('aria-hidden', 'false');
    setTimeout(() => document.getElementById('drawerClose').focus(), 50);
    syncURL();
}

function closeDrawer() {
    if (!STATE.make) return;
    STATE.make = null;
    document.getElementById('scrim').classList.remove('open');
    const d = document.getElementById('drawer');
    d.classList.remove('open');
    d.setAttribute('aria-hidden', 'true');
    if (drawerOpener && document.contains(drawerOpener)) drawerOpener.focus();
    syncURL();
}

function renderDrawer() {
    const make = STATE.make;
    if (!make) return;
    const m = period()?.makeMap.get(make);
    document.getElementById('drawerTitle').textContent = mk(make);
    document.getElementById('drawerKicker').textContent = `Manufacturer · ${longPeriod(STATE.period)}`;
    const body = document.getElementById('drawerBody');
    if (!m) {
        body.innerHTML = `<p class="muted">${esc(mk(make))} has no auctions in ${esc(longPeriod(STATE.period))}.</p>`;
        return;
    }
    const ms = marketStats(STATE.period);

    // Signal mix: the make's average percentile on each MII input. 50 is the
    // median car; inputs with no measurement for this make are listed as such.
    // An input measured on only a sliver of the make's rows says little about
    // the make, so it is flagged and sorted after the well-measured ones.
    const signals = MII.COMPONENTS.map(c => {
        const rs = m.rows.filter(r => isFinite(parseFloat(r[c.raw])));
        const coverage = m.rows.length ? rs.length / m.rows.length : 0;
        return { label: c.label, coverage, thin: coverage < 0.25, v: rs.length ? mean(rs.map(r => num(r[c.norm]))) * 100 : null };
    }).sort((a, b) => (a.thin - b.thin) || ((b.v ?? -1) - (a.v ?? -1)));

    const ciCount = m.models.filter(x => x.ci).length;
    body.innerHTML = `
        <div class="stat-row">
            <div class="s"><div class="s-l">MII</div><div class="s-v">${fmt1(m.miiScore)}</div><div class="s-d">${deltaHTML(m.trendPoints, m.trendAuctions)} <span class="muted">${esc(baselinePhrase(STATE.period))}</span></div></div>
            <div class="s"><div class="s-l">Auctions</div><div class="s-v">${fmtInt(m.auctions)}</div><div class="s-d muted">${m.sellThrough}% sold</div></div>
            <div class="s"><div class="s-l">Avg price</div><div class="s-v">${formatPrice(m.avgPrice)}</div><div class="s-d muted">${ms?.mii != null ? `${signed(m.miiScore - ms.mii)} vs market` : ''}</div></div>
        </div>
        <div>
            <div class="block-title">MII by month <span class="legend" style="font-size:12px"><span><i style="color:var(--bmw)"></i>${esc(mk(make))}</span><span><i style="color:var(--market)"></i>Market</span></span></div>
            <div class="drawer-chart"><canvas id="drawerChart" role="img" aria-label="${esc(mk(make))} MII by month against the market"></canvas></div>
        </div>
        <div>
            <div class="block-title">What drives the score <span class="muted">percentile vs every car · line = median</span></div>
            <div class="signal-list">${signals.map(s => `
                <div class="signal ${s.v == null || s.thin ? 'is-missing' : ''}" title="Measured on ${Math.round(s.coverage * 100)}% of this make's model-months">
                    <span>${esc(s.label)}${s.thin && s.v != null ? ' <span style="font-size:11px">· limited data</span>' : ''}</span>
                    <span class="sg-track">${s.v != null ? `<span class="sg-fill" style="width:${s.v.toFixed(0)}%;${s.thin ? 'opacity:.35' : ''}"></span>` : ''}</span>
                    <span class="sg-v">${s.v != null ? s.v.toFixed(0) : '<span class="muted" style="font-weight:400;font-size:12px">n/a</span>'}</span>
                </div>`).join('')}
            </div>
        </div>
        <div>
            <div class="block-title">Models <span class="muted">${m.models.length}${ciCount ? ` · ${ciCount} HAGI index model group${ciCount === 1 ? '' : 's'}` : ''} · select for sales</span></div>
            <ul class="model-list">${m.models.map((x, i) => `
                <li><button data-i="${i}">
                    <span style="min-width:0"><span class="ml-name">${esc(md(x.model))}</span> ${ciBadge(x)}
                        <span class="ml-sub" style="display:block">${x.auctions === 1 ? '1 auction' : `${fmtInt(x.auctions)} auctions`} · ${formatPrice(x.avgPrice)} · ${x.sellThrough}% sold</span></span>
                    <span class="ml-right"><span class="ml-mii">${fmt1(x.mii)}</span><span class="ml-d">${deltaHTML(x.trendPoints, x.trendAuctions)}</span></span>
                </button></li>`).join('')}
            </ul>
        </div>`;
    body.querySelectorAll('.model-list button').forEach(b => {
        const x = m.models[+b.dataset.i];
        b.addEventListener('click', () => showLots(make, [x.model], fullName(make, x.model), b, x.ci ? `${x.ci.index.short} constituent` : undefined));
    });

    const p = palette();
    const months = DS.months;
    makeChart('drawerChart', {
        type: 'line',
        data: {
            labels: months.map(axisMonth),
            datasets: [
                { label: mk(make), endLabel: mk(make).length > 12 ? 'Make' : mk(make), data: makeSeries(make, months), borderColor: p.bmw, backgroundColor: p.bmw, borderWidth: 2.5, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, spanGaps: true },
                { label: 'Market', endLabel: 'Market', data: months.map(k => marketStats(k)?.mii ?? null), borderColor: p.market, backgroundColor: p.market, borderWidth: 2, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, spanGaps: true }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            layout: { padding: { right: 70, top: 6 } },
            plugins: {
                legend: { display: false },
                crosshair: { color: p.axis },
                endLabels: { color: p.ink2 },
                tooltip: { ...tooltipStyle(), displayColors: true, boxWidth: 8, boxHeight: 8, usePointStyle: true,
                    callbacks: { title: items => longPeriod(months[items[0].dataIndex]), label: ctx => ` ${ctx.dataset.label}  ${fmt1(ctx.parsed.y)}` } }
            },
            scales: {
                x: axis(p, { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 6 } }),
                y: axis(p, { grace: '10%', ticks: { maxTicksLimit: 4, callback: v => Number(v).toFixed(0) } })
            }
        },
        plugins: [crosshairPlugin, endLabelPlugin]
    });
}

// ---------------------------------------------------------------------------
// Lot modal: the individual sales behind a model's average
// ---------------------------------------------------------------------------

let lotOpener = null;

function showLots(make, models, title, opener, kicker) {
    lotOpener = opener || document.activeElement;
    const lots = models.flatMap(model => (batLots[modelJoinKey(make, model)] || []).map(l => ({ ...l, model })))
        .sort((a, b) => b.date.localeCompare(a.date));
    document.getElementById('lotTitle').textContent = title;
    document.getElementById('lotKicker').innerHTML = kicker
        ? `<span class="ci-badge">BMW CI</span> <span>${esc(kicker === 'BMW CI constituent' ? 'Constituent · individual sales' : kicker)}</span>`
        : 'Individual sales';

    const usdSold = lots.filter(l => l.sold && l.currency === 'USD' && l.amount != null);
    const soldCount = lots.filter(l => l.sold).length;
    const avg = usdSold.length ? mean(usdSold.map(l => l.amount)) : null;
    document.getElementById('lotStats').innerHTML = `
        <div class="s"><div class="s-l">Listings</div><div class="s-v">${fmtInt(lots.length)}</div></div>
        <div class="s"><div class="s-l">Sold</div><div class="s-v">${fmtInt(soldCount)}</div><div class="s-d muted">${lots.length ? Math.round((soldCount / lots.length) * 100) : 0}% sell-through</div></div>
        <div class="s"><div class="s-l">Average sold</div><div class="s-v">${avg != null ? formatPrice(avg) : '—'}</div><div class="s-d muted">USD sales</div></div>
        <div class="s"><div class="s-l">Range</div><div class="s-v" style="font-size:18px">${usdSold.length ? `${formatPrice(Math.min(...usdSold.map(l => l.amount)))}–${formatPrice(Math.max(...usdSold.map(l => l.amount)))}` : '—'}</div></div>`;

    const multi = models.length > 1;
    document.getElementById('lotRows').innerHTML = lots.length ? lots.map(l => `
        <tr>
            <td class="mono" style="font-size:13px">${esc(l.date)}</td>
            <td>${multi ? esc(l.model) : `<span class="muted">${esc(md(l.model))}</span>`}</td>
            <td class="r">${l.year ? Math.round(l.year) : '—'}</td>
            <td class="r" style="font-weight:600">${formatCurrency(l.amount, l.currency)}</td>
            <td class="${l.sold ? 'status-sold' : 'muted'}">${l.sold ? 'Sold' : esc(l.saleType || 'Unsold')}</td>
            <td class="r">${l.bids ?? '—'}</td>
            <td class="r">${l.comments ?? '—'}</td>
            <td>${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener" class="link-btn">View</a>` : '—'}</td>
        </tr>`).join('') : `<tr><td colspan="8" class="muted" style="text-align:center;padding:28px">No individual auction records found for this model.</td></tr>`;

    const modal = document.getElementById('lotModal');
    modal.classList.add('open');
    document.getElementById('lotClose').focus();
    setTimeout(() => renderLotChart(lots), 0);
}

function hideLots() {
    const modal = document.getElementById('lotModal');
    if (!modal.classList.contains('open')) return false;
    modal.classList.remove('open');
    if (charts.lotChart) { charts.lotChart.destroy(); delete charts.lotChart; }
    if (lotOpener && document.contains(lotOpener)) lotOpener.focus();
    return true;
}

function renderLotChart(lots) {
    const p = palette();
    const usd = lots.filter(l => l.currency === 'USD' && l.amount != null && !isNaN(Date.parse(l.date)))
        .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const toPoint = l => ({ x: Date.parse(l.date), y: l.amount, url: l.url, date: l.date, model: l.model, year: l.year });
    const DAY = 864e5;
    const xs = usd.map(l => Date.parse(l.date));
    const span = xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
    const padX = Math.max(30 * DAY, span * 0.05);
    const xRange = xs.length ? { min: Math.min(...xs) - padX, max: Math.max(...xs) + padX } : {};
    const chart = makeChart('lotChart', {
        type: 'scatter',
        data: {
            datasets: [
                { label: 'Sold', data: usd.filter(l => l.sold).map(toPoint), backgroundColor: p.accent, borderColor: p.surface, borderWidth: 2, pointRadius: 5.5, pointHoverRadius: 7.5 },
                { label: 'Not sold (high bid)', data: usd.filter(l => !l.sold).map(toPoint), backgroundColor: p.surface, borderColor: p.muted, borderWidth: 1.5, pointRadius: 4.5, pointHoverRadius: 6.5 }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'nearest', intersect: false },
            onClick: (evt) => {
                const hit = chart.getElementsAtEventForMode(evt, 'nearest', { intersect: false }, false);
                if (!hit.length) return;
                const pt = chart.data.datasets[hit[0].datasetIndex].data[hit[0].index];
                if (pt?.url) window.open(pt.url, '_blank', 'noopener');
            },
            plugins: {
                legend: { position: 'top', align: 'end', labels: { color: p.ink2, usePointStyle: true, boxWidth: 8, boxHeight: 8, font: { size: 12 } } },
                tooltip: { ...tooltipStyle(), callbacks: {
                    title: items => items[0].raw.date,
                    label: item => `${item.dataset.label}: $${Math.round(item.parsed.y).toLocaleString()}`,
                    footer: items => [items[0].raw.year ? `${Math.round(items[0].raw.year)} ${items[0].raw.model}` : items[0].raw.model, 'Select to open the listing'] } }
            },
            scales: {
                x: axis(p, { type: 'linear', ...xRange, grid: { display: false }, ticks: { maxRotation: 0, maxTicksLimit: 8, callback: v => (span < 120 * DAY
                    ? new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                    : `${new Date(v).toLocaleDateString('en-US', { month: 'short' })} ’${String(new Date(v).getFullYear()).slice(2)}`) } }),
                y: axis(p, { ticks: { maxTicksLimit: 5, callback: v => formatPrice(v) } })
            }
        }
    });
}

// ---------------------------------------------------------------------------
// URL state, sharing, theme
// ---------------------------------------------------------------------------

function syncURL() {
    const params = new URLSearchParams();
    const latest = DS.periods[DS.periods.length - 1];
    if (STATE.period !== latest) params.set('period', STATE.period.replace('-MTD', ''));
    if (STATE.vclass !== 'all') params.set('class', STATE.vclass);
    if (STATE.minAuctions !== 10) params.set('min', STATE.minAuctions);
    if (STATE.make) params.set('make', STATE.make);
    if (STATE.ciIndex !== 'bmw-ci') params.set('index', STATE.ciIndex);
    const hash = params.toString();
    history.replaceState(null, '', hash ? `#${hash}` : location.pathname + location.search);
}

function readURL() {
    const params = new URLSearchParams(location.hash.slice(1));
    const cls = params.get('class');
    if (['all', 'car', 'motorcycle'].includes(cls)) STATE.vclass = cls;
    const min = parseInt(params.get('min'), 10);
    if ([5, 10, 20, 50].includes(min)) STATE.minAuctions = min;
    if (HAGI_INDEXES.byId(params.get('index'))) STATE.ciIndex = params.get('index');
    return { period: params.get('period'), make: params.get('make') };
}

function resolvePeriod(wanted) {
    if (!wanted) return DS.periods[DS.periods.length - 1];
    return DS.periods.find(k => k === wanted || k.replace('-MTD', '') === wanted) || DS.periods[DS.periods.length - 1];
}

function toast(message) {
    const t = document.getElementById('toast');
    t.textContent = message;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 2200);
}

async function share() {
    syncURL();
    const url = location.href;
    const text = document.getElementById('lede').textContent;
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        try { await navigator.share({ title: document.title, text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    try {
        await navigator.clipboard.writeText(url);
        toast('Link to this view copied');
    } catch (e) {
        window.prompt('Copy this link', url);
    }
}

function effectiveTheme() {
    const set = document.documentElement.dataset.theme;
    if (set) return set;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function toggleTheme() {
    const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('mii-theme', next); } catch (e) {}
    renderCharts();
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

function populatePeriods() {
    const sel = document.getElementById('periodSelect');
    sel.innerHTML = DS.periods.slice().reverse().map(k =>
        `<option value="${esc(k)}" ${k === STATE.period ? 'selected' : ''}>${esc(k === 'YTD' ? `${longPeriod(k)} (YTD)` : longPeriod(k))}</option>`).join('');
}

function setPeriod(key) {
    if (!DS.quarterData[key]) return;
    STATE.period = key;
    document.getElementById('periodSelect').value = key;
    renderAll();
}

function setClass(vclass) {
    const prev = STATE.period;
    STATE.vclass = vclass;
    DS = datasetFor(vclass);
    STATE.period = resolvePeriod(prev?.replace('-MTD', ''));
    document.querySelectorAll('#classSeg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.class === vclass)));
    populatePeriods();
    renderAll();
}

// Charts read their colours from CSS tokens, so a theme switch redraws them.
function renderCharts() {
    renderMarketChart();
    if (STATE.vclass !== 'motorcycle') renderCIChart();
    renderMap();
    if (STATE.make) renderDrawer();
}

function renderAll() {
    renderHero();
    renderInsights();
    renderCI();
    renderMap();
    renderMakes();
    renderModels();
    renderMovers();
    renderEra();
    if (STATE.make) renderDrawer();
    syncURL();
}

function bindControls() {
    document.getElementById('periodSelect').addEventListener('change', e => setPeriod(e.target.value));
    document.querySelectorAll('#classSeg button').forEach(b => b.addEventListener('click', () => setClass(b.dataset.class)));
    document.getElementById('minAuctions').addEventListener('change', e => {
        STATE.minAuctions = Number(e.target.value);
        renderAll();
    });
    document.getElementById('makeSearch').addEventListener('input', e => { STATE.makeSearch = e.target.value; renderMakes(); });
    document.getElementById('modelSearch').addEventListener('input', e => { STATE.modelSearch = e.target.value; renderModels(); });
    document.getElementById('ciOnly').addEventListener('click', e => {
        STATE.ciOnly = !STATE.ciOnly;
        e.currentTarget.setAttribute('aria-pressed', String(STATE.ciOnly));
        renderModels();
    });
    document.querySelectorAll('#ciSeg button').forEach(b => b.addEventListener('click', () => {
        STATE.ciIndex = b.dataset.index;
        syncURL();
        renderHero();
        renderInsights();
        renderCI();
        renderMap();
    }));
    document.querySelectorAll('#makeViewSeg button').forEach(b => b.addEventListener('click', () => {
        STATE.makeView = b.dataset.view;
        document.querySelectorAll('#makeViewSeg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        document.getElementById('makeTableView').hidden = STATE.makeView !== 'table';
        document.getElementById('makeHeatView').hidden = STATE.makeView !== 'heat';
    }));
    document.querySelectorAll('#mapSeg button').forEach(b => b.addEventListener('click', () => {
        STATE.mapMode = b.dataset.map;
        document.querySelectorAll('#mapSeg button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        renderMap();
    }));
    document.querySelectorAll('.sort-btn').forEach(btn => btn.addEventListener('click', () => {
        const key = btn.dataset.sort;
        if (STATE.sortBy === key) STATE.sortOrder = STATE.sortOrder === 'desc' ? 'asc' : 'desc';
        else { STATE.sortBy = key; STATE.sortOrder = key === 'make' ? 'asc' : 'desc'; }
        renderMakes();
    }));

    document.getElementById('drawerClose').addEventListener('click', closeDrawer);
    document.getElementById('scrim').addEventListener('click', closeDrawer);
    document.getElementById('lotClose').addEventListener('click', hideLots);
    document.getElementById('lotModal').addEventListener('click', e => { if (e.target.id === 'lotModal') hideLots(); });
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        if (!hideLots()) closeDrawer();
    });

    document.getElementById('shareBtn').addEventListener('click', share);
    document.getElementById('printBtn').addEventListener('click', () => window.print());
    document.getElementById('themeToggle').addEventListener('click', toggleTheme);
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
        if (!document.documentElement.dataset.theme) renderCharts();
    });
}

async function initializeApp() {
    const loading = document.getElementById('loading');
    try {
        Chart.defaults.font.family = '"Hanken Grotesk", system-ui, sans-serif';
        Chart.defaults.animation.duration = 450;

        const [rawData, batCounts] = await Promise.all([loadCSVData(), loadBatAuctionCounts(), MII.ready]);
        injectAuctionCounts(rawData, batCounts);
        MII.assess(rawData);
        RAW_ROWS = rawData;

        const wanted = readURL();
        DS = datasetFor(STATE.vclass) || datasetFor('all');
        if (!DS) throw new Error('No valid data found in CSV. Check data format.');
        STATE.period = resolvePeriod(wanted.period);

        document.querySelectorAll('#classSeg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.class === STATE.vclass)));
        document.getElementById('minAuctions').value = String(STATE.minAuctions);
        const loadedAt = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        document.getElementById('loadedAt').textContent = loadedAt;
        document.getElementById('eyebrowText').textContent = `Bring a Trailer · ${fmtInt(RAW_ROWS.length)} model-months scored · loaded ${loadedAt}`;
        document.getElementById('methodVersion').textContent = `MII methodology ${MII.VERSION}`;

        populatePeriods();
        bindControls();
        renderAll();
        loading.remove();

        if (wanted.make && period()?.makeMap.has(wanted.make)) openDrawer(wanted.make);
    } catch (error) {
        console.error('Failed to load data:', error);
        loading.innerHTML = `
            <div class="error-card">
                <h2>Could not load the MII data</h2>
                <p>${esc(error.message)}</p>
                <p style="font-size:12.5px;color:#9a9ca3">Check your connection and try again. File: ${esc(CSV_URL)}</p>
                <button onclick="location.reload()" class="btn">Try again</button>
            </div>`;
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeApp);
} else {
    initializeApp();
}
