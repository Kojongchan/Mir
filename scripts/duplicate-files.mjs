// Objects of a model attached twice to an integrated model: the same model as an .rvt and its .nwc cache under one
// parent (연제교 상·하선 전철주 in the TEST/평택 model). The .rvt side is left out of the 3D tiles, as the viewer leaves it
// out of its tree (src/viewer/ModelTree.ts — the same rule; tests/duplicate-files.test.mjs checks that they agree).
// Coincident copies also stopped every coarser level from simplifying both (docs/3D엔진_진단.md 6-1).

/** `name` as { base, ext } when it is an .rvt or .nwc file name. */
function fileKey(name) {
  const m = /^(.*)\.(rvt|nwc)$/i.exec(String(name ?? '').trim());
  return m ? { base: m[1].trim().toLowerCase(), ext: m[2].toLowerCase() } : null;
}

/** Model tree ({ n, parent[], name[] }, scripts/meta-index.mjs) → { files: names left out, ids: Set of their objects' dbIds }. */
export function duplicateFileObjects(tree) {
  const n = tree?.n ?? 0, out = { files: [], ids: new Set() };
  if (!Number.isSafeInteger(n) || n < 2 || tree.parent?.length !== n || tree.name?.length !== n) return out;
  const parentOf = id => { const p = tree.parent[id]; return p > 0 && p < n && p !== id ? p : 0; };
  const children = new Map();
  for (let id = 1; id < n; id++) { const p = parentOf(id); const l = children.get(p); if (l) l.push(id); else children.set(p, [id]); }
  for (const kids of children.values()) {
    if (kids.length < 2) continue;
    const seen = new Map();
    for (const k of kids) { const key = fileKey(tree.name[k]); if (key) { const e = seen.get(key.base) ?? {}; e[key.ext] = k; seen.set(key.base, e); } }
    for (const e of seen.values()) {
      if (e.rvt === undefined || e.nwc === undefined) continue;
      out.files.push(tree.name[e.rvt]);
      const stack = [e.rvt];
      while (stack.length) { const id = stack.pop(); if (out.ids.has(id)) continue; out.ids.add(id); stack.push(...(children.get(id) ?? [])); }
    }
  }
  return out;
}
