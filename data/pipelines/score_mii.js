#!/usr/bin/env node
// Scores every row of the pipeline's MII file and writes what the pages read:
//
//   data/mii_scores.csv      one row per model per month: the raw inputs, each
//                            input's 0 to 1 rank, and the MII
//   data/search_social.csv   the search and social reading, every month, for the
//                            makes that have a HAGI index
//
// Runs each time the site is built (.github/workflows/deploy.yml). The method is
// in mii_score.js, which is never published. If the source file can't be read,
// or looks wrong, this fails, the build stops, and the live site stays as it was.
//
// Run: node data/pipelines/score_mii.js [local mii_results csv]

'use strict';
const fs = require('fs');
const path = require('path');
const { MII } = require('./mii_score.js');
const { HAGI_INDEXES } = require('../../hagi-indexes.js');

const DATA = path.resolve(__dirname, '..');
const BUCKET = 'https://my-mii-reports.s3.us-east-2.amazonaws.com/';
const SOURCES = [BUCKET + 'site/mii_results_latest.csv', BUCKET + 'mii_results_latest.csv'];
const MIN_ROWS = 10000;

// CSV with quoted fields, which may hold commas, quotes and line breaks.
function parseCsv(text) {
    const rows = [];
    let row = [], cur = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cur); cur = ''; }
        else if (ch === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; }
        else cur += ch;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    const header = (rows.shift() || []).map(h => h.replace(/^\ufeff/, ''));
    return rows.filter(r => r.length > 1).map(r => Object.fromEntries(header.map((h, i) => [h, r[i] == null ? '' : r[i]])));
}
const cell = v => {
    const s = v == null || Number.isNaN(v) ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCsv = (cols, rows) => [cols.join(',')].concat(rows.map(r => cols.map(c => cell(r[c])).join(','))).join('\n') + '\n';

async function source(file) {
    if (file) return fs.readFileSync(file, 'utf8');
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
        for (const url of SOURCES) {
            try {
                const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return await r.text();
            } catch (e) { last = new Error(`${url}: ${e.message}`); }
        }
        await new Promise(res => setTimeout(res, 5000 * (attempt + 1)));
    }
    throw last;
}

const IDENTITY = ['manufacturer', 'model', 'model_flag', 'source_model', 'quarter', 'vehicle_class', 'auction_count', 'sold', 'year'];
const RAW = MII.COMPONENTS.map(c => c.raw), RANKS = MII.COMPONENTS.map(c => c.norm);
const COLUMNS = IDENTITY.concat(RAW, RANKS, ['mii_score']);

function score(text) {
    MII.setModels(fs.readFileSync(path.join(DATA, 'models.csv'), 'utf8'));
    for (const s of MII.SIGNALS) MII.setSignal(s.name, fs.readFileSync(path.join(DATA, path.basename(s.url)), 'utf8'));
    const rows = MII.recompute(parseCsv(text));
    // The raw inputs keep the precision they arrived with, less the noise of
    // averaging merged rows.
    const published = rows.map(r => {
        const out = Object.assign({}, r);
        RAW.concat('year').forEach(c => { const v = parseFloat(r[c]); out[c] = isNaN(v) ? '' : +v.toFixed(4); });
        RANKS.forEach(c => { out[c] = +(+r[c]).toFixed(3); });
        return out;
    });
    const makes = new Set(HAGI_INDEXES.INDEXES.map(i => i.make.toLowerCase()));
    const table = MII.attentionTable(), reading = [];
    Object.keys(table).sort().forEach(k => {
        const cut = k.indexOf('|');
        if (!makes.has(k.slice(0, cut))) return;
        Object.keys(table[k]).sort().forEach(month => reading.push({
            manufacturer: k.slice(0, cut), model: k.slice(cut + 1), month, score: table[k][month] }));
    });
    return { rows, published, reading };
}

async function main() {
    const { published, reading } = score(await source(process.argv[2]));
    const months = [...new Set(published.map(r => r.quarter))].filter(m => /^\d{4}-\d{2}$/.test(m)).sort();
    const bad = published.filter(r => !(r.mii_score >= 0 && r.mii_score <= 100)).length;
    if (published.length < MIN_ROWS || months.length < 12 || bad || !reading.length) {
        throw new Error(`refusing to publish: ${published.length} rows, ${months.length} months, ${bad} scores out of range, ${reading.length} search and social readings`);
    }
    fs.writeFileSync(path.join(DATA, 'mii_scores.csv'), toCsv(COLUMNS, published));
    fs.writeFileSync(path.join(DATA, 'search_social.csv'), toCsv(['manufacturer', 'model', 'month', 'score'], reading));
    console.log(`${published.length} rows scored, ${months[0]} to ${months[months.length - 1]}; ${reading.length} search and social readings`);
}

if (require.main === module) main().catch(e => { console.error('Scoring failed: ' + e.message); process.exit(1); });
module.exports = { score, parseCsv, toCsv, COLUMNS };
