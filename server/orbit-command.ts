import type { AiProvider } from '../src/utils/ai-selection.js';
import type { OrbitQuickReply } from '../src/utils/orbit-quick-reply.js';
import type { ChatContextScope } from '../src/utils/chat-context.js';
import type { AiStep } from './ai-provider-contract.js';
import type { AiEvidence } from './ai-execution.js';

export interface ChatInput {
  requestId: string;
  conversationId: string;
  text: string;
  targetDate: string;
  calendarId: string;
  provider: AiProvider;
  connectionId?: string;
  model?: string;
  contextScopes?: ChatContextScope[];
  quickReply?: OrbitQuickReply;
  knowledgeScope?: boolean;
  attachmentIds?: string[];
  notificationId?: string;
}

export interface OrbitCommand {
  userId: string;
  body: Readonly<ChatInput>;
  assertActive(): void;
  recordStep(step: AiStep): boolean;
  recordEvidence(item: AiEvidence): void;
  replaceEvidence(items: AiEvidence[]): void;
}

export interface OrbitReply {
  historyMessageId?: string;
  reply?: string;
  [key: string]: unknown;
}

// Preparation may await tools and providers. Only the queue can execute the
// synchronous finalizer, together with its durable request completion.
export type CompleteChat = () => OrbitReply & { historyMessageId: string };
export type OrbitWorker = (command: OrbitCommand) => Promise<CompleteChat>;
