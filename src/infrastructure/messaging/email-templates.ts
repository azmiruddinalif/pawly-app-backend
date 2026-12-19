import { type Language } from '@prisma/client';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

type Vars = Record<string, string | number>;

interface Template {
  subject: string;
  /** Plain text with {{var}} placeholders; paragraphs separated by blank lines. */
  body: string;
}

const TEMPLATES: Record<string, Record<Language, Template>> = {
  otp: {
    EN: {
      subject: 'Your Pawly verification code',
      body: 'Your Pawly verification code is {{code}}.\n\nIt expires in {{minutes}} minutes. If you did not request it, you can ignore this email.',
    },
    BN: {
      subject: 'আপনার Pawly যাচাই কোড',
      body: 'আপনার Pawly যাচাই কোড {{code}}।\n\nকোডটি {{minutes}} মিনিটের মধ্যে মেয়াদোত্তীর্ণ হবে। আপনি অনুরোধ না করলে এই ইমেইলটি উপেক্ষা করুন।',
    },
  },
  receipt: {
    EN: {
      subject: 'Your Pawly receipt {{reference}}',
      body: 'Thanks for your payment of {{amount}} for {{item}}.\n\nReference: {{reference}}\nPaid with: {{method}}\nDate: {{date}}',
    },
    BN: {
      subject: 'আপনার Pawly রসিদ {{reference}}',
      body: '{{item}}-এর জন্য {{amount}} পরিশোধ করার জন্য ধন্যবাদ।\n\nরেফারেন্স: {{reference}}\nপেমেন্ট মাধ্যম: {{method}}\nতারিখ: {{date}}',
    },
  },
  bookingConfirmed: {
    EN: {
      subject: 'Booking confirmed with {{vetName}}',
      body: 'Your {{mode}} with {{vetName}} for {{petName}} is confirmed for {{when}}.\n\nBooking reference: {{reference}}',
    },
    BN: {
      subject: '{{vetName}}-এর সাথে বুকিং নিশ্চিত',
      body: '{{petName}}-এর জন্য {{vetName}}-এর সাথে আপনার {{mode}} {{when}} সময়ে নিশ্চিত হয়েছে।\n\nবুকিং রেফারেন্স: {{reference}}',
    },
  },
  verificationResult: {
    EN: {
      subject: 'Your Pawly {{kind}} application: {{status}}',
      body: 'Your {{kind}} application is now {{status}}.\n\n{{reason}}',
    },
    BN: {
      subject: 'আপনার Pawly {{kind}} আবেদন: {{status}}',
      body: 'আপনার {{kind}} আবেদনের অবস্থা এখন {{status}}।\n\n{{reason}}',
    },
  },
  supportReply: {
    EN: {
      subject: 'Re: {{subject}} [{{number}}]',
      body: 'Our support team replied to your ticket {{number}}:\n\n{{message}}',
    },
    BN: {
      subject: 'উত্তর: {{subject}} [{{number}}]',
      body: 'আপনার টিকিট {{number}}-এ আমাদের সাপোর্ট টিম উত্তর দিয়েছে:\n\n{{message}}',
    },
  },
  dataExportReady: {
    EN: {
      subject: 'Your Pawly data export is ready',
      body: 'Your data export is ready. Download it in the app under Profile → Privacy within 7 days.',
    },
    BN: {
      subject: 'আপনার Pawly ডেটা এক্সপোর্ট প্রস্তুত',
      body: 'আপনার ডেটা এক্সপোর্ট প্রস্তুত। ৭ দিনের মধ্যে অ্যাপের প্রোফাইল → প্রাইভেসি থেকে ডাউনলোড করুন।',
    },
  },
  internalAlert: {
    EN: { subject: '{{title}}', body: '{{body}}' },
    BN: { subject: '{{title}}', body: '{{body}}' },
  },
  // Admin panel staff emails: English only (the admin panel is English).
  adminAccessRequest: {
    EN: {
      subject: 'Pawly Admin: access request from {{fullName}}',
      body: '{{fullName}} asked for access to the Pawly admin panel.\n\nName: {{fullName}}\nEmail: {{email}}\nRequested role: {{role}}\nTime: {{time}}\n\nReason:\n{{reason}}\n\nReview it here: {{link}}',
    },
    BN: {
      subject: 'Pawly Admin: access request from {{fullName}}',
      body: '{{fullName}} asked for access to the Pawly admin panel.\n\nName: {{fullName}}\nEmail: {{email}}\nRequested role: {{role}}\nTime: {{time}}\n\nReason:\n{{reason}}\n\nReview it here: {{link}}',
    },
  },
  adminAccessApproved: {
    EN: {
      subject: 'Your Pawly Admin access was approved',
      body: 'Hi {{fullName}},\n\nYour request for access to the Pawly admin panel was approved. Your role: {{role}}.\n\n{{nextStep}}\n\nSign in here: {{link}}\n\nYou will be asked to set up two-step verification with an authenticator app at your first sign-in.',
    },
    BN: {
      subject: 'Your Pawly Admin access was approved',
      body: 'Hi {{fullName}},\n\nYour request for access to the Pawly admin panel was approved. Your role: {{role}}.\n\n{{nextStep}}\n\nSign in here: {{link}}\n\nYou will be asked to set up two-step verification with an authenticator app at your first sign-in.',
    },
  },
  adminSetPassword: {
    EN: {
      subject: 'Set your Pawly Admin password',
      body: 'Hi {{fullName}},\n\nA Pawly admin account was created for {{email}}. Set your password with this link:\n\n{{link}}\n\nOr enter the code {{code}} on the password reset page. The link and code expire in {{hours}} hours. If you did not expect this, you can ignore this email.',
    },
    BN: {
      subject: 'Set your Pawly Admin password',
      body: 'Hi {{fullName}},\n\nA Pawly admin account was created for {{email}}. Set your password with this link:\n\n{{link}}\n\nOr enter the code {{code}} on the password reset page. The link and code expire in {{hours}} hours. If you did not expect this, you can ignore this email.',
    },
  },
  adminAccessRejected: {
    EN: {
      subject: 'Your Pawly Admin access request',
      body: 'Hi {{fullName}},\n\nThank you for your interest in the Pawly admin panel. We are not able to approve your access request at this time.\n\n{{reason}}\n\nIf you think this is a mistake, please reply to the person who asked you to request access.',
    },
    BN: {
      subject: 'Your Pawly Admin access request',
      body: 'Hi {{fullName}},\n\nThank you for your interest in the Pawly admin panel. We are not able to approve your access request at this time.\n\n{{reason}}\n\nIf you think this is a mistake, please reply to the person who asked you to request access.',
    },
  },
  householdInvite: {
    EN: {
      subject: '{{inviter}} invited you to {{household}} on Pawly',
      body: '{{inviter}} wants to share pets, routines and daily logs with you on Pawly.\n\nInstall Pawly, sign in, open "Join a household" and enter the code {{code}}.\n\nThe code expires in {{days}} days.',
    },
    BN: {
      subject: '{{inviter}} আপনাকে Pawly-তে {{household}}-এ আমন্ত্রণ জানিয়েছেন',
      body: '{{inviter}} Pawly-তে পোষা প্রাণী, রুটিন ও দৈনিক লগ আপনার সাথে শেয়ার করতে চান।\n\nPawly ইনস্টল করে সাইন ইন করুন, "পরিবারে যোগ দিন" খুলে কোড {{code}} দিন।\n\nকোডটি {{days}} দিনের মধ্যে মেয়াদোত্তীর্ণ হবে।',
    },
  },
};

export type EmailTemplateName = keyof typeof TEMPLATES;

function fill(template: string, vars: Vars): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => String(vars[key] ?? ''));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function renderEmail(
  name: EmailTemplateName,
  language: Language,
  vars: Vars,
): RenderedEmail {
  const template = TEMPLATES[name][language] ?? TEMPLATES[name].EN;
  const subject = fill(template.subject, vars);
  const text = fill(template.body, vars).trim();
  const paragraphs = text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#1f2937;max-width:560px;margin:auto;padding:24px"><h2 style="color:#f97316">🐾 Pawly</h2>${paragraphs}<p style="color:#9ca3af;font-size:12px">Pawly · pet care made simple</p></body></html>`;
  return { subject, text, html };
}
