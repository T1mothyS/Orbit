export const maxInAppBatch = 50;
export type InAppEvent = 'received' | 'displayed' | 'viewed';
export interface InAppObservation {
  id: string;
  messageId: string;
  events: InAppEvent[];
}
export type InAppReceipt = { messageId: string } & Record<InAppEvent, boolean>;
