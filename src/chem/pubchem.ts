// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 化合物名稱查詢（PubChem PUG REST，SPEC §9.1.6）：只送出化合物名稱。
 * PubChem 只接受英文名稱（ethanol，不接受「乙醇」）。
 */

export interface CompoundHit {
  cid: number;
  name: string;
  smiles: string;
  formula: string;
  iupac: string;
  mw: number;
}

const BASE = "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name";

export class LookupError extends Error {}

export function hasCjk(s: string): boolean {
  return /[㐀-鿿豈-﫿]/.test(s);
}

export async function lookupCompound(name: string, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<CompoundHit> {
  const q = name.trim();
  if (!q) throw new LookupError("請輸入化合物名稱。");
  if (hasCjk(q)) throw new LookupError("PubChem 只接受英文名稱，例如 ethanol、acetic acid、benzaldehyde。");
  const url = `${BASE}/${encodeURIComponent(q)}/property/SMILES,MolecularFormula,IUPACName,MolecularWeight/JSON`;
  const timeout = AbortSignal.timeout(12_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(url, { signal });
  } catch (e) {
    if ((e as Error).name === "AbortError" && opts.signal?.aborted) throw e;
    throw new LookupError("連不上 PubChem（需要網路）。");
  }
  if (res.status === 404) throw new LookupError(`PubChem 找不到「${q}」。請確認英文名稱的拼法。`);
  if (!res.ok) throw new LookupError(`PubChem 查詢失敗（HTTP ${res.status}）。`);
  const data = (await res.json()) as { PropertyTable?: { Properties?: Array<Record<string, unknown>> } };
  const p = data.PropertyTable?.Properties?.[0];
  const smiles = String(p?.SMILES ?? p?.IsomericSMILES ?? p?.CanonicalSMILES ?? "");
  if (!p || !smiles) throw new LookupError(`PubChem 找不到「${q}」的結構。`);
  return {
    cid: Number(p.CID),
    name: q,
    smiles,
    formula: String(p.MolecularFormula ?? ""),
    iupac: String(p.IUPACName ?? ""),
    mw: Number(p.MolecularWeight ?? 0),
  };
}
