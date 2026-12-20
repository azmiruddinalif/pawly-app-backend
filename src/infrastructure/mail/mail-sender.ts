export const MAIL_SENDER = Symbol('MAIL_SENDER');

/** A file sent with the email; with cid, the HTML can show it inline as <img src="cid:...">. */
export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  cid?: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: MailAttachment[];
}

export interface MailSender {
  send(message: MailMessage): Promise<void>;
}
