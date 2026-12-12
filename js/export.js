// Exports: deposition spec (JSON), metadata-only mmCIF, profiles. Mirrors emdb_predep.metadata.mmcif.

export function download(name, text, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fmt(v) {
  if (v === null || v === undefined || v === "") return "?";
  if (typeof v === "boolean") return v ? "YES" : "NO";
  const s = String(v);
  if (s.includes("\n")) return `\n;${s}\n;\n`;
  if (/^[_#$'"[\];]/.test(s) || /\s/.test(s) || /^(loop_|data_|save_|global_|stop_)$/i.test(s) || s === "?" || s === ".") {
    if (!s.includes("'")) return `'${s}'`;
    if (!s.includes('"')) return `"${s}"`;
    return `\n;${s}\n;\n`;
  }
  return s;
}

const filled = (row) => Object.values(row || {}).some((v) => v !== null && v !== undefined && v !== "");

/** {category: {item: [values]}} with ids and links, as in mmcif.py:em_rows */
export function emRows(em, entryId, rules) {
  em = { ...em };
  const present = new Set(Object.entries(em).filter(([c, v]) => (Array.isArray(v) ? v.some((r) => r?.name) : filled(v))).map(([c]) => c));
  for (const [stub, deps] of Object.entries(rules.implied)) {
    if (!present.has(stub) && deps.some((d) => present.has(d))) { present.add(stub); em[stub] = {}; }
  }
  const linkOk = (item) => !rules.targets[item] || present.has(rules.targets[item]);
  const out = {};
  for (const cat of Object.keys(em).filter((c) => present.has(c))) {
    if (cat === "em_software") {
      const rows = em[cat].filter((r) => r?.name);
      const linkCols = ["image_processing_id", "imaging_id", "fitting_id"];
      const cols = { id: [], name: [], version: [], category: [], ...Object.fromEntries(linkCols.map((k) => [k, []])) };
      rows.forEach((r, i) => {
        const category = r.category ? String(r.category).toUpperCase() : null;
        let link = rules.software_links[category] || rules.software_default_link;
        if (!linkOk(link)) link = null;
        cols.id.push(String(i + 1)); cols.name.push(r.name); cols.version.push(r.version ?? null); cols.category.push(category);
        for (const k of linkCols) cols[k].push(k === link ? "1" : null);
      });
      out[cat] = Object.fromEntries(Object.entries(cols).filter(([, v]) => v.some((x) => x !== null)));
      continue;
    }
    const row = { id: "1" };
    for (const [k, v] of Object.entries(rules.links[cat] || {})) if (linkOk(k)) row[k] = v;
    if (cat === "em_experiment") row.entry_id = entryId;
    Object.assign(row, em[cat]);
    out[cat] = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, [v]]));
  }
  return out;
}

export function toMmcif(spec, rules, entryId = "metadata") {
  const lines = [`data_${entryId}`, "#", `_entry.id ${fmt(entryId)}`, "#"];
  for (const [cat, cols] of Object.entries(emRows(spec.em || {}, entryId, rules))) {
    const keys = Object.keys(cols);
    const n = cols[keys[0]].length;
    if (n === 1) {
      const w = Math.max(...keys.map((k) => k.length)) + cat.length + 3;
      for (const k of keys) {
        const v = fmt(cols[k][0]);
        lines.push(v.startsWith("\n") ? `_${cat}.${k}${v}` : `${`_${cat}.${k}`.padEnd(w)}${v}`);
      }
    } else {
      lines.push("loop_", ...keys.map((k) => `_${cat}.${k}`));
      for (let r = 0; r < n; r++) lines.push(keys.map((k) => fmt(cols[k][r])).join(" "));
    }
    lines.push("#");
  }
  return lines.join("\n") + "\n";
}

/** Profile export in the KB's profile format (ingestible with `emdb-predep kb ingest`). */
export function profilesToKb(profiles) {
  return {
    scopes: profiles.map((p) => {
      const values = {};
      for (const [item, v] of Object.entries(p.values)) {
        const [sec, key] = item.split(".");
        (values[sec] ??= {})[key] = v;
      }
      if (p.software?.length) values.em_software = p.software;
      return { scope: p.scope, ...(p.parents?.length ? { parents: p.parents } : {}), confidence: 0.9, values };
    }),
  };
}

export function profilesFromKb(doc) {
  return (doc.scopes || []).map((s) => {
    const values = {};
    let software = [];
    for (const [sec, content] of Object.entries(s.values || {})) {
      if (sec === "em_software") { software = content; continue; }
      for (const [k, v] of Object.entries(content || {})) values[`${sec}.${k}`] = v;
    }
    return { scope: s.scope, parents: s.parents || [], values, software };
  });
}
