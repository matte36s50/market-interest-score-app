// The HAGI indexes page: every car in the BMW CI, the MBCI and MBCI Emerging.
let lots = [];

function say(v) {
    if (v.ci.thin) return `Only ${v.ci.present} of its ${v.ci.total} cars sold online, so treat this score as a first reading.`;
    const moved = v.cars.filter(c => c.move && c.move.real).sort((a, b) => b.move.points - a.move.points);
    const up = moved.filter(c => c.move.points > 0), down = moved.filter(c => c.move.points < 0).reverse();
    const since = monthName(DS.ytdFrom);
    let text = `The ${v.cars[0].name} and ${v.cars[1].name} lead.`;
    if (up.length && down.length) text += ` The ${up[0].name} gained the most since ${since}, while the ${list(down.slice(0, 2).map(c => c.name))} slipped.`;
    else if (up.length) text += ` The ${up[0].name} gained the most since ${since}.`;
    else if (down.length) text += ` The ${list(down.slice(0, 2).map(c => c.name))} slipped since ${since}.`;
    else text += ` No car has moved by more than normal swings since ${since}.`;
    return text;
}

function draw(id) {
    const v = indexView(id), make = mk(v.idx.make);
    el('ix').style.setProperty('--c', v.color);
    Array.from(el('pick').children).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
    el('full').textContent = v.full;
    el('score').textContent = fmt1(v.ci.basket);
    el('say').textContent = say(v);
    el('cmp').innerHTML = [[v.idx.short, v.ci.basket, v.color], [`All ${make}`, v.make, '#69696D'], ['Whole market', v.market, '#A9A9AE']].map(([n, x, c]) =>
        `<div>${esc(n)}<span><i style="width:${x}%;background:${c}"></i></span><b>${fmt1(x)}</b></div>`).join('');
    el('facts').innerHTML = [[`${v.ci.present} of ${v.ci.total}`, 'Cars with sales'], [fmtInt(v.ci.auctions), 'Auctions online'],
        [formatPrice(median(v.cars.map(c => c.price).filter(p => p > 0))), 'Median price'], [signed(v.ci.basket - v.make), `Against all ${make}`]].map(([n, k]) => `<div><b>${esc(n)}</b>${esc(k)}</div>`).join('');

    const at = scaleFor(v.cars, v.market), since = monthName(DS.ytdFrom);
    el('mHead').textContent = `MII, against the market average of ${fmt1(v.market)}`;
    el('sinceHead').textContent = `Since ${since}`;
    el('rows').style.setProperty('--mk', at(v.market).toFixed(2) + '%');
    el('rows').innerHTML = v.cars.map(c => {
        const note = c.c.added ? `Added ${c.c.added}` : c.c.approx ? 'Wider group' : '';
        const move = !c.move ? '<td class="quiet" data-l="Change:">Not measured</td>'
            : `<td class="${c.move.real ? 'move' : 'quiet'}" data-l="Since ${esc(since)}:">${signed(c.move.points)}${c.move.real ? '' : ', within noise'}</td>`;
        return `<tr><th scope="row">${esc(c.name)} <span>${esc(c.c.years)}</span>${note ? `<em${c.c.approx ? ` title="${esc(c.c.approx)}"` : ''}>${note}</em>` : ''}</th>
            <td class="m-cell"><div class="m"><b>${fmt1(c.mii)}</b>${track(c.mii, v.market, at, v.color)}</div></td>${move}
            <td data-l="Sales:">${fmtInt(c.auctions)}</td><td data-l="Average:">${formatPrice(c.price)}</td><td data-l="Rank:">Top ${c.top}%</td></tr>`;
    }).join('');

    const missing = v.ci.items.filter(i => !i.s).map(i => i.c.models.length ? `${carName(i.c)} (too rare online to score)` : `${carName(i.c)} (${/filed|files/i.test(i.c.note || '') ? 'listed with other versions' : 'none offered online'})`);
    el('notes').textContent = (missing.length ? `Not scored: ${missing.join('; ')}. ` : '') +
        `“Within noise” means the change is no bigger than normal month-to-month swings. “Not measured” means no sales in ${since} or ${monthName(DS.ytdTo)} to compare. “Wider group” means Bring a Trailer lists the car with close relatives.`;

    const today = new Date().toISOString().slice(0, 10);
    const next = lots.filter(l => l.source === 'upcoming' && l.sale_date >= today && l.indexes.split(';').includes(id)).sort((a, b) => a.sale_date.localeCompare(b.sale_date) || (+b.high_estimate_usd || 0) - (+a.high_estimate_usd || 0));
    el('upBox').hidden = !next.length;
    el('up').innerHTML = next.map(l => `<tr><th scope="row">${esc(new Date(l.sale_date + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</th><td class="m-cell"><b style="font-weight:600">${esc(l.year_of_car)} ${esc(l.model)}</b></td><td>${esc(l.auction_house.replace(/'/g, '’'))}, ${esc(l.event.replace(/^The /, '').replace(/ Auction( \d{4})?$/, '').replace(/ \d{4}$/, ''))}</td><td data-l="High estimate:">${+l.high_estimate_usd ? formatPrice(+l.high_estimate_usd) : 'Not published'}</td></tr>`).join('');
}

start(async () => {
    lots = await loadCsv('data/index_lots.csv').catch(() => []);
    el('pick').innerHTML = HAGI_INDEXES.INDEXES.map(i => `<button type="button" data-id="${i.id}" style="--c:${LOOK[i.id].color}">${esc(i.short)}</button>`).join('');
    el('pick').addEventListener('click', e => {
        const b = e.target.closest('[data-id]');
        if (b) { history.replaceState(null, '', '#' + b.dataset.id); draw(b.dataset.id); }
    });
    const wanted = location.hash.slice(1);
    draw(LOOK[wanted] ? wanted : 'bmw-ci');
});
