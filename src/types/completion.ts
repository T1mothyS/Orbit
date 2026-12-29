export type ProofFile = { id: string; originalName: string; sizeBytes: number; mimeType: string; sha256?: string };
export type ProofSummary = {
  note: string | null; amountCents: number | null; currency: string; billDate: string | null; attachments: ProofFile[];
};
