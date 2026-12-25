// The overview: the BMW CI and MBCI first, then MII beside MAI, then the market.
const MII_C = '#A1160D', MAI_C = '#86700A', FAR = 12;
const shortMake = n => ({ 'Gordon Murray Automotive': 'Gordon Murray' }[n] || mk(n));

function panel(v, extra) {
    const all = v.cars.concat(extra ? extra.cars : []), at = scaleFor(all, v.market);
    const row = c => `<li><span>${esc(c.name)}</span>${track(c.mii, v.market, at, v.color, true)}</li>`;
    const groups = v.cars.length < v.ci.present ? `, scored in ${v.cars.length} groups` : '';
    return `<section class="panel" style="--c:${v.color};--mk:${at(v.market).toFixed(2)}%" aria-label="${esc(v.idx.short)}">
        <h2>${esc(v.idx.short)}</h2><p class="sub">${esc(v.full)}</p>
        <div class="score"><b>${fmt1(v.ci.basket)}</b><span><strong>${fmt1(Math.abs(v.gap))} points ${v.gap >= 0 ? 'above' : 'below'} the market</strong>${v.ci.present} of its ${v.ci.total} cars sold online${groups}</span></div>
        <ul class="cars"><li aria-hidden="true"><span></span><span class="mkt" style="margin-right:44px"><span>Market ${fmt1(v.market)}</span></span></li>${v.cars.map(row).join('')}
        ${extra && extra.cars.length ? `<li class="sec"><span>Emerging Classics</span></li>${extra.cars.map(row).join('')}` : ''}</ul>
        <a class="link" href="hagi.html#${v.id}">See every ${esc(v.idx.short)} car</a></section>`;
}

function duo(makes, mai) {
    const L = makes.slice(0, 8).map(m => ({ n: m.make, v: m.miiScore })), R = mai.slice(0, 9).map(m => ({ n: m.manufacturer, v: +m.MAI_score }));
    const lead = new Set([L[0].n, R[0].n]), key = n => mk(n).toLowerCase(), H = 50;
    const col = (items, c, title, sub, width, value) => `<div><header style="--c:${c}"><h3>${title}</h3><p>${sub}</p></header><ol>${items.map((x, i) =>
        `<li class="${lead.has(x.n) || lead.has(mk(x.n)) ? 'first' : ''}"><small>${i + 1}</small><span>${esc(shortMake(x.n))}</span><i style="width:${width(x.v).toFixed(1)}%;background:${c}"></i><b>${value(x.v)}</b></li>`).join('')}</ol></div>`;
    const paths = L.map((a, i) => {
        const j = R.findIndex(b => key(b.n) === key(a.n));
        if (j < 0) return '';
        const top = lead.has(a.n), y = i * H + H / 2, z = j * H + H / 2;
        return `<path d="M14 ${y}C200 ${y} 220 ${z} 406 ${z}" fill="none" stroke="${top ? (i === 0 ? MII_C : MAI_C) : '#C4C4C7'}" stroke-width="${top ? 6 : 3}"/><circle cx="14" cy="${y}" r="5" fill="${MII_C}"/><circle cx="406" cy="${z}" r="5" fill="${MAI_C}"/>`;
    }).join('');
    el('duo').innerHTML = col(L, MII_C, 'MII: who draws interest', `Top makes by interest, ${thisYear()} so far`, v => v, v => fmt1(v)) +
        `<svg viewBox="0 0 420 ${R.length * H}" preserveAspectRatio="none" style="--h:${R.length * H}px" aria-hidden="true">${paths}</svg>` +
        col(R, MAI_C, 'MAI: who holds the summit', 'Top makes by share of the best lots', v => v / R[0].v * 100, share);
    const same = key(L[0].n) === key(R[0].n);
    el('duoHead').textContent = same ? `Across all makes, ${mk(L[0].n)} draws the most interest and owns the summit.` : `Across all makes, ${mk(L[0].n)} draws the most interest. ${mk(R[0].n)} owns the summit.`;
}

// Every model by price and interest. Labels are placed most telling first, and a
// label that would cover another is left out.
function field(W, H, small) {
    const models = rankedModels('YTD').filter(m => m.auctions >= 10 && m.avgPrice > 0), fit = priceFit(models);
    if (!fit) return '';
    const p = models.map(m => m.avgPrice), x0 = Math.log10(Math.min(...p) * .9), x1 = Math.log10(Math.max(...p) * 1.15), left = small ? 26 : 60, fs = small ? 13 : 15;
    const lo = Math.floor(Math.min(...models.map(m => m.mii)) / 10) * 10, hi = Math.max(...models.map(m => m.mii)) + 5;
    const x = v => left + (Math.log10(v) - x0) / (x1 - x0) * (W - left - 14), y = v => H - 40 - (v - lo) / (hi - lo) * (H - 60);
    const kind = m => (m.ci ? m.ci.index.id : m.residual > FAR ? 'far' : ''), color = k => (k === 'bmw-ci' ? '#0068D6' : k.startsWith('mbci') ? '#3F3A82' : k === 'far' ? '#C4161C' : '#8E8E94');
    let o = `<svg viewBox="0 0 ${W} ${H}" class="${small ? 'small' : 'wide'}" role="img" aria-label="${models.length} models by average price and MII score. Interest rises with price; red dots draw far more interest than their price explains.">`;
    for (let v = Math.ceil(lo / 20) * 20; v < hi; v += 20) o += `<line x1="${left}" x2="${W - 10}" y1="${y(v)}" y2="${y(v)}" stroke="#C4C4C7"/><text x="0" y="${y(v) + 5}" fill="#58585B" font-size="${fs}">${v}</text>`;
    [5e3, 2e4, 1e5, 5e5, 2e6].forEach(v => { if (Math.log10(v) > x0 && Math.log10(v) < x1) o += `<text x="${x(v)}" y="${H - 10}" fill="#58585B" font-size="${fs}" text-anchor="middle">${formatPrice(v).replace('.00', '')}</text>`; });
    const a = Math.pow(10, x0 + .02), b = Math.pow(10, x1 - (x1 - x0) * .13);
    o += `<line x1="${x(a)}" y1="${y(fit.predict(a))}" x2="${x(b)}" y2="${y(fit.predict(b))}" stroke="${MII_C}" stroke-width="2"/>`;
    const order = { '': 0, far: 1, mbci: 2, 'mbci-emerging': 2, 'bmw-ci': 3 };
    models.slice().sort((m, n) => order[kind(m)] - order[kind(n)]).forEach(m => {
        const k = kind(m);
        o += `<circle cx="${x(m.avgPrice).toFixed(1)}" cy="${y(m.mii).toFixed(1)}" r="${(k && k !== 'far' ? 5.5 : k ? 3.6 : 2.8) * (small ? .75 : 1)}" fill="${color(k)}"${k ? '' : ' opacity=".6"'}><title>${esc(fullName(m.make, m.model))}: ${fmt1(m.mii)}, ${formatPrice(m.avgPrice)}</title></circle>`;
    });
    const boxes = [], named = new Set(), put = (m, text, c) => {
        if (named.has(m)) return;
        named.add(m);
        const w = text.length * (fs * .56), cx = x(m.avgPrice), cy = y(m.mii);
        for (const [tx, ty, an, bx] of [[cx + 9, cy + 5, 'start', cx + 9], [cx - 9, cy + 5, 'end', cx - 9 - w], [cx, cy - 10, 'middle', cx - w / 2], [cx, cy + 21, 'middle', cx - w / 2]]) {
            const r = [bx - 3, ty - fs, bx + w + 3, ty + 4];
            if (r[0] < left || r[2] > W || r[1] < 0 || boxes.some(q => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])) continue;
            boxes.push(r);
            o += `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" fill="${c}" font-size="${fs + (small ? 0 : 1)}" font-weight="600" text-anchor="${an}" stroke="#fff" stroke-width="4" paint-order="stroke">${esc(text)}</text>`;
            return;
        }
    };
    if (!small) { const lx = x(b) + 8, ly = y(fit.predict(b)) + 2; boxes.push([lx, ly - 16, lx + 150, ly + 6]); o += `<text x="${lx}" y="${ly}" fill="${MII_C}" font-size="15" font-weight="600">What price predicts</text>`; }
    const ci = models.filter(m => m.ci).sort((m, n) => n.mii - m.mii);
    ci.filter(m => m.ci.index.id === 'bmw-ci').slice(0, small ? 2 : 4).concat(ci.filter(m => m.ci.index.id !== 'bmw-ci').slice(0, small ? 1 : 4)).forEach(m => put(m, carName(m.ci).split(',')[0], color(kind(m))));
    models.slice().sort((m, n) => n.mii - m.mii).filter(m => !m.ci).slice(0, small ? 1 : 3).concat(models.slice().sort((m, n) => n.residual - m.residual).filter(m => !m.ci).slice(0, small ? 1 : 3)).forEach(m => put(m, fullName(m.make, m.model), '#29292B'));
    return o + '</svg>';
}

function findCar(text, makes) {
    const squash = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, ''), q = squash(text);
    if (!q) return null;
    const make = makes.find(m => squash(mk(m.make)) === q || squash(m.make) === q);
    if (make) return make.make;
    const hits = allModels('YTD').filter(m => squash(fullName(m.make, m.model)).includes(q) || squash(m.model).includes(q)).sort((a, b) => b.auctions - a.auctions);
    return hits.length ? hits[0].make : (makes.find(m => squash(mk(m.make)).startsWith(q)) || {}).make || null;
}

start(async () => {
    const mai = (await loadCsv('data/mai_scores.csv')).sort((a, b) => b.MAI_score - a.MAI_score);
    const bmw = indexView('bmw-ci'), mb = indexView('mbci'), em = indexView('mbci-emerging'), low = Math.min(bmw.gap, mb.gap);
    el('headline').textContent = low >= 8 ? 'BMW and Mercedes index cars draw far more interest than the market' : low > 0 ? 'BMW and Mercedes index cars draw more interest than the market' : 'How much interest BMW and Mercedes index cars draw';
    el('sub').textContent = `Average Market Interest Index score of the cars in each HAGI index, on a scale of 0 to 100, in ${thisYear()} so far.`;
    el('panels').innerHTML = panel(bmw) + panel(mb, em);

    const makes = period('YTD').manufacturers.filter(m => m.auctions >= STATE.minAuctions && isNamedMake(m.make));
    duo(makes, mai);
    el('plotKey').innerHTML = `<span style="color:var(--ink);font-weight:600">Every model with 10 or more sales this year, by interest and price</span>` + [['#C4161C', 'Far more interest than its price explains'], ['#0068D6', 'BMW CI'], ['#3F3A82', 'MBCI and Emerging']].map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join('');
    el('plot').innerHTML = field(1280, 540) + field(360, 380, true);

    el('sinceHead').textContent = `Since ${monthName(DS.ytdFrom)}`;
    el('makes').tBodies[0].innerHTML = makes.slice(0, 7).map(m => {
        const real = m.trendPoints != null && MII.moveStrength(m.trendPoints, m.trendAuctions) !== 'noise';
        return `<tr><th scope="row">${esc(mk(m.make))}</th><td class="m-cell"><div class="meter"><b>${fmt1(m.miiScore)}</b><span><i style="width:${m.miiScore}%;background:${MII_C}"></i></span></div></td>
            <td class="${real ? 'move' : 'quiet'}" data-l="Since ${esc(monthName(DS.ytdFrom))}:">${m.trendPoints == null ? 'Not measured' : signed(m.trendPoints) + (real ? '' : ', within noise')}</td><td data-l="Auctions:">${fmtInt(m.auctions)}</td><td data-l="Average:">${formatPrice(m.avgPrice)}</td></tr>`;
    }).join('');
    el('allMakes').textContent = `See all ${makes.length} makes`;

    el('names').innerHTML = makes.map(m => `<option value="${esc(mk(m.make))}">`).join('') + rankedModels('YTD').sort((a, b) => b.auctions - a.auctions).slice(0, 600).map(m => `<option value="${esc(fullName(m.make, m.model))}">`).join('');
    el('find').addEventListener('submit', e => {
        e.preventDefault();
        const make = findCar(el('q').value, period('YTD').manufacturers);
        if (make) location.href = 'index.html#period=YTD&make=' + encodeURIComponent(make);
        else el('findNote').textContent = 'No make or model by that name has sold this year. Try a shorter name.';
    });
});
