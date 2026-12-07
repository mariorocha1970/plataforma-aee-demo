type RecordForReport = {
  claim: string; source: string; sourceType: string; location?: string;
  status: string; strength: string; indicatorIds?: string[];
};

// Keep the Matrix untouched. Exact repeated extracts collapse only when their
// source, locator and evidentiary status also match.
export function reportEvidencePacket(records: RecordForReport[], budget = 13_000) {
  const queues = new Map<string, RecordForReport[]>();
  const seen = new Set<string>();
  for (const record of records) {
    if (!record.claim.trim()) continue;
    const item = {
      claim: record.claim.replace(/\s+/gu, " ").trim(),
      source: record.source, sourceType: record.sourceType, location: record.location,
      status: record.status, strength: record.strength,
      indicatorIds: [...new Set(record.indicatorIds ?? [])].sort(),
    };
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const group = JSON.stringify([item.status, item.sourceType, item.source]);
    const queue = queues.get(group) ?? [];
    queue.push(item);
    queues.set(group, queue);
  }
  const priority = (item: RecordForReport) =>
    item.status === "Contraditória" ? 0 : item.strength === "Forte" ? 1 : 2;
  const groups = [...queues.values()].map(queue => queue.sort((a, b) => priority(a) - priority(b)))
    .sort((a, b) => priority(a[0]) - priority(b[0]));
  const evidence: RecordForReport[] = [];
  let used = 2;
  let abbreviated = 0;
  for (let index = 0; groups.some(queue => index < queue.length); index++) {
    for (const queue of groups) {
      const entry = queue[index];
      if (!entry) continue;
      const claim = entry.claim.length <= 1_600 ? entry.claim : entry.claim.slice(0, 1_570).replace(/\s+\S*$/u, "") + " […]";
      const item = { ...entry, claim };
      const size = JSON.stringify(item).length + 1;
      if (used + size > budget) continue;
      evidence.push(item);
      used += size;
      if (claim !== entry.claim) abbreviated++;
    }
  }
  return { evidence, unique: seen.size, omitted: seen.size - evidence.length, abbreviated };
}
