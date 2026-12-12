// NCBI Taxonomy lookups (the only part of the app that talks to a server).
// Sends only what the user types into an organism field, or a taxonomy id.
// NCBI Datasets v2 for suggestions and lineage; E-utilities for status (merged ids).
// Results are cached in memory and in localStorage.

const DATASETS = "https://api.ncbi.nlm.nih.gov/datasets/v2/taxonomy";
const EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const CACHE_KEY = "emdb-predep:taxcache";
const cache = (() => { try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; } })();
const persist = () => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* full: keep in memory */ } };

// NCBI allows ~3 requests/s without an API key: serialise and space the calls.
let last = Promise.resolve();
function throttled(url) {
  const run = last.then(() => new Promise((r) => setTimeout(r, 350))).then(() => fetch(url)).then((r) => {
    if (!r.ok) throw new Error(`NCBI ${r.status}`);
    return r.json();
  });
  last = run.catch(() => {});
  return run;
}

async function cached(key, fn) {
  if (key in cache) return cache[key];
  const v = await fn();
  cache[key] = v; persist();
  return v;
}

const rankLc = (r) => (r ? String(r).toLowerCase() : "");

/** Prefix suggestions: [{name, taxid, rank, common, group}] */
export function suggest(text) {
  const q = text.trim();
  if (q.length < 3) return Promise.resolve([]);
  return cached(`s:${q.toLowerCase()}`, async () => {
    const j = await throttled(`${DATASETS}/taxon_suggest/${encodeURIComponent(q)}`);
    return (j.sci_name_and_ids || []).slice(0, 12).map((s) => ({
      name: s.sci_name, taxid: Number(s.tax_id), rank: rankLc(s.rank), common: s.common_name || "", group: s.group_name || "",
    }));
  });
}

/** Exact scientific name -> taxon (or null). */
export async function byName(name) {
  const hits = await suggest(name);
  return hits.find((h) => h.name.toLowerCase() === name.trim().toLowerCase()) || null;
}

/** Full record for a taxid: {taxid, name, rank, common, status, mergedInto, lineage: [names]} */
export function details(taxid) {
  const id = Number(taxid);
  if (!Number.isInteger(id) || id <= 0) return Promise.reject(new Error("not a taxonomy id"));
  return cached(`d:${id}`, async () => {
    const s = await throttled(`${EUTILS}/esummary.fcgi?db=taxonomy&id=${id}&retmode=json&tool=emdb-predep`);
    const rec = s.result?.[String(id)];
    if (!rec || rec.error) return { taxid: id, status: "unknown" };
    const out = {
      taxid: id, name: rec.scientificname, rank: rankLc(rec.rank), common: rec.commonname || "",
      status: rec.status, mergedInto: rec.akataxid ? Number(rec.akataxid) : null, lineage: [],
    };
    try {
      const node = await throttled(`${DATASETS}/taxon/${id}`);
      const ids = node.taxonomy_nodes?.[0]?.taxonomy?.lineage || [];
      const keep = ids.filter((x) => x > 2 && x !== 131567);   // drop "root" and "cellular organisms"
      if (keep.length) {
        const names = await throttled(`${DATASETS}/taxon/${keep.join(",")}`);
        const byId = Object.fromEntries((names.taxonomy_nodes || []).map((n) => [n.taxonomy?.tax_id, n.taxonomy?.organism_name]));
        out.lineage = keep.map((x) => byId[x]).filter(Boolean);
      }
    } catch { /* lineage is a nicety */ }
    return out;
  });
}

export const ncbiLink = (taxid) => `https://www.ncbi.nlm.nih.gov/Taxonomy/Browser/wwwtax.cgi?id=${taxid}`;
