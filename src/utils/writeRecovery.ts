// A disconnected write may already have committed. Never replay it on reconnect.
export function uncertainWrite(error: unknown) {
  return error instanceof TypeError || error instanceof SyntaxError ||
    (error instanceof Error && ['TimeoutError', 'AbortError', 'UnknownWrite'].includes(error.name));
}

export function unknownWrite() {
  return Object.assign(new Error('保存结果待核对'), { name: 'UnknownWrite' });
}

type Proof = { id: string; originalName: string; sizeBytes: number; mimeType: string; sha256: string };
type Completion = {
  id: string; completedAt: string; sourceId: string; instanceId: string | null; reopenedAt: string | null; attachments: Proof[];
  note: string | null; amountCents: number | null; billDate: string | null;
};
export async function readCompletion(headers: Record<string,string>, sourceId: string,
  target: { id: string } | { cycle: string }) {
  const response = await fetch('/api/history?sourceId=' + encodeURIComponent(sourceId), {
    headers, cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  const data = await response.json();
  if (!response.ok || !Array.isArray(data.completions)) throw new Error('无法核对完成记录');
  const matches = (data.completions as Completion[]).filter(c => !c.reopenedAt && c.sourceId === sourceId &&
    ('id' in target ? c.id === target.id : c.instanceId === target.cycle));
  if (matches.length > 1) throw new Error('存在多条完成记录');
  return matches[0];
}

export async function missingProof(files: File[], attachments: Proof[]) {
  const missing: File[] = [];
  for (const file of files) {
    const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
    if (!attachments.some(a => a.sha256 === fingerprint)) {
      if (attachments.some(a => !a.sha256 && a.sizeBytes === file.size)) throw new Error('无法核对附件');
      missing.push(file);
    }
  }
  return missing;
}
