// Public observation times, never transport credentials, payloads or lease identifiers.
export type ReceiptAction = 'pause' | 'resume' | 'review';
export type ReceiptTime = string | null;
export interface ReceiptAttempt {
  number: number;
  outcome: 'active' | 'accepted' | 'not_submitted' | 'rejected' | 'unknown' | 'suppressed';
  startedAt: ReceiptTime;
  submittedAt: ReceiptTime;
  endedAt: ReceiptTime;
  nextRetryAt: ReceiptTime;
  lateAcceptedAt: ReceiptTime;
}
export interface DeliveryReceipt {
  deliveryId: string;
  channel: 'email' | 'in_app' | 'browser' | 'push';
  state: string;
  revision: string;
  actions: ReceiptAction[];
  requiresDuplicateConsent: boolean;
  missingOccurrence: boolean;
  unavailable?: boolean;
  createdAt: string;
  queuedAt: ReceiptTime;
  acceptedAt: ReceiptTime;
  acceptedBy: 'smtp' | 'in_app' | 'browser' | 'fcm' | null;
  deviceReceiptAt: ReceiptTime;
  displayedAt: ReceiptTime;
  viewedAt: ReceiptTime;
  browserObservations: {
    receivedAt: string;
    issuedAt: ReceiptTime;
    displayedAt: ReceiptTime;
    viewedAt: ReceiptTime;
    errorAt: ReceiptTime;
  }[];
  pausedAt: ReceiptTime;
  resumedAt: ReceiptTime;
  deadline: ReceiptTime;
  nextRetryAt: ReceiptTime;
  quietUntil: ReceiptTime;
  review: { at: string; result: 'observed' | 'stop' } | null;
  previousAttempts: number;
  attempts: ReceiptAttempt[];
  importedHistory: ReceiptAttempt[] | null;
}
export interface ReceiptItem {
  title: string;
  scheduledAt: string;
  deviceLabel?: string | null;
  receipt: DeliveryReceipt;
}
export interface ReceiptPage {
  items: ReceiptItem[];
  nextBefore: string | null;
}
