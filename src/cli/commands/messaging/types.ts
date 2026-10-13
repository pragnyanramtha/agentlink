export interface DeliveryView {
  id: number;
  to: string;
  state: string;
  note?: string | null;
  method?: string | null;
  toState?: string;
  messageId?: string;
  deliveredAt?: string | null;
  seenAt?: string | null;
  ackedAt?: string | null;
  repliedAt?: string | null;
  replyId?: string | null;
}
export interface MessageView {
  id: string;
  thread: string;
  kind: string;
  from: string;
  preview: string;
  createdAt: string;
  replyTo?: string | null;
  /** What a reply/ack/review_result answers (newer daemons). */
  re?: { id: string; from: string; preview: string } | null;
}
export interface ThreadView {
  thread: string;
  messages: { message: MessageView; text: string; deliveries: DeliveryView[]; ack?: string }[];
}
export interface SendResponse {
  message: MessageView;
  deliveries: DeliveryView[];
  reply?: { message: MessageView; text: string; ack?: string };
  replies?: { message: MessageView; text: string; ack?: string }[];
  failed?: { to: string; state: string; note: string | null }[];
  paused?: boolean;
  offline?: boolean;
  relayDown?: boolean;
  groupHint?: boolean;
  waited: boolean;
  timedOut?: boolean;
  asHuman?: boolean;
}
export interface InboxItemView {
  delivery: DeliveryView;
  message: MessageView;
  text: string;
  attachments: string[];
  ack?: string;
}
