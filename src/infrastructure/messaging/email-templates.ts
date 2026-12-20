import { type Language } from '@prisma/client';
import { type MailAttachment } from '../mail/mail-sender';
import { EMAIL_LOGO_CID, emailLogoPng } from './email-logo';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  /** Inline images the HTML points to with cid: (the logo). */
  attachments: MailAttachment[];
}

type Vars = Record<string, string | number>;

/**
 * Optional HTML layout for a template. Every string takes {{var}} placeholders.
 * Parts are drawn in this order: heading, intro, details, paragraphs, button,
 * codeLabel, code, codeCaption, note. Empty parts are left out.
 */
interface HtmlLayout {
  /** Inbox preview line shown after the subject. */
  preheader?: string;
  heading: string;
  intro?: string;
  /** Label and value rows, such as a role or a time. */
  details?: Array<[label: string, value: string]>;
  paragraphs?: string[];
  button?: { label: string; href: string };
  codeLabel?: string;
  /** Shown large in its own box, easy to read and copy. */
  code?: string;
  codeCaption?: string;
  /** Muted box at the end, for safety advice. */
  note?: string;
}

interface Template {
  subject: string;
  /** Plain text with {{var}} placeholders; paragraphs separated by blank lines. */
  body: string;
  /** Without it, the HTML email shows `body` as paragraphs. */
  html?: HtmlLayout;
}

/** Admin panel staff emails are English only (the admin panel is English). */
function englishOnly(template: Template): Record<Language, Template> {
  return { EN: template, BN: template };
}

const TEMPLATES: Record<string, Record<Language, Template>> = {
  otp: {
    EN: {
      subject: 'Your Pawly verification code',
      body: 'Your Pawly verification code is {{code}}.\n\nIt expires in {{minutes}} minutes. If you did not request it, you can ignore this email.',
      html: {
        preheader: 'It expires in {{minutes}} minutes.',
        heading: 'Your verification code',
        intro: 'Enter this code in the Pawly app to continue.',
        code: '{{code}}',
        codeCaption: 'Expires in {{minutes}} minutes',
        note: 'Did not ask for this code? You can ignore this email. Never share it with anyone.',
      },
    },
    BN: {
      subject: 'আপনার Pawly যাচাই কোড',
      body: 'আপনার Pawly যাচাই কোড {{code}}।\n\nকোডটি {{minutes}} মিনিটের মধ্যে মেয়াদোত্তীর্ণ হবে। আপনি অনুরোধ না করলে এই ইমেইলটি উপেক্ষা করুন।',
      html: {
        preheader: 'কোডটি {{minutes}} মিনিটের মধ্যে মেয়াদোত্তীর্ণ হবে।',
        heading: 'আপনার যাচাই কোড',
        intro: 'চালিয়ে যেতে Pawly অ্যাপে এই কোডটি দিন।',
        code: '{{code}}',
        codeCaption: 'কোডটি {{minutes}} মিনিটের মধ্যে মেয়াদোত্তীর্ণ হবে।',
        note: 'আপনি অনুরোধ না করলে এই ইমেইলটি উপেক্ষা করুন। কোডটি কাউকে দেবেন না।',
      },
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
  adminAccessRequest: englishOnly({
    subject: 'Pawly Admin: access request from {{fullName}}',
    body: '{{fullName}} asked for access to the Pawly admin panel.\n\nName: {{fullName}}\nEmail: {{email}}\nRequested role: {{role}}\nTime: {{time}}\n\nReason:\n{{reason}}\n\nReview it here: {{link}}',
    html: {
      preheader: '{{fullName}} asked for the {{role}} role.',
      heading: 'New access request',
      intro: '{{fullName}} asked for access to the Pawly admin panel.',
      details: [
        ['Name', '{{fullName}}'],
        ['Email', '{{email}}'],
        ['Requested role', '{{role}}'],
        ['Time', '{{time}}'],
        ['Reason', '{{reason}}'],
      ],
      button: { label: 'Review request', href: '{{link}}' },
    },
  }),
  adminSignInCode: englishOnly({
    subject: 'Your Pawly Admin sign-in code',
    body: 'Your Pawly Admin sign-in code is {{code}}.\n\nIt expires in {{minutes}} minutes and works once. If you did not just try to sign in, change your password now: someone else knows it. Never share this code; Pawly will never ask you for it.',
    html: {
      preheader: 'It expires in {{minutes}} minutes and works once.',
      heading: 'Your sign-in code',
      intro: 'Enter this code in Pawly Admin to finish signing in.',
      code: '{{code}}',
      codeCaption: 'Expires in {{minutes}} minutes · works once',
      note: 'Did not just try to sign in? Someone knows your password: change it now. Never share this code. Pawly will never ask you for it.',
    },
  }),
  adminAccessApproved: englishOnly({
    subject: 'Your Pawly Admin access was approved',
    body: 'Hi {{fullName}},\n\nYour request for access to the Pawly admin panel was approved. Your role: {{role}}.\n\n{{nextStep}}\n\nSign in here: {{link}}\n\nEach time you sign in, we email you a 6-digit code to finish signing in.',
    html: {
      preheader: 'Your role: {{role}}.',
      heading: 'Your access was approved',
      intro: 'Hi {{fullName}}, your request for access to the Pawly admin panel was approved.',
      details: [['Role', '{{role}}']],
      paragraphs: ['{{nextStep}}'],
      button: { label: 'Sign in to Pawly Admin', href: '{{link}}' },
      note: 'Each time you sign in, we email you a 6-digit code to finish signing in.',
    },
  }),
  adminSetPassword: englishOnly({
    subject: 'Set your Pawly Admin password',
    body: 'Hi {{fullName}},\n\nA Pawly admin account was created for {{email}}. Set your password with this link:\n\n{{link}}\n\nOr enter the code {{code}} on the password reset page. The link and code expire in {{hours}} hours. If you did not expect this, you can ignore this email.',
    html: {
      preheader: 'The link expires in {{hours}} hours.',
      heading: 'Set your password',
      intro:
        'Hi {{fullName}}, a Pawly admin account was created for {{email}}. Set a password to start using it.',
      button: { label: 'Set password', href: '{{link}}' },
      codeLabel: 'Or enter this code on the password reset page',
      code: '{{code}}',
      codeCaption: 'The link and code expire in {{hours}} hours',
      note: 'Did not expect this? You can ignore this email.',
    },
  }),
  adminAccessRejected: englishOnly({
    subject: 'Your Pawly Admin access request',
    body: 'Hi {{fullName}},\n\nThank you for your interest in the Pawly admin panel. We are not able to approve your access request at this time.\n\n{{reason}}\n\nIf you think this is a mistake, please reply to the person who asked you to request access.',
    html: {
      heading: 'About your access request',
      intro:
        'Hi {{fullName}}, thank you for your interest in the Pawly admin panel. We are not able to approve your access request at this time.',
      paragraphs: ['{{reason}}'],
      note: 'If you think this is a mistake, please reply to the person who asked you to request access.',
    },
  }),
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

/** Pawly brand colours, from the admin panel's design tokens (pawly.tokens.json). */
const C = {
  pineInk: '#10261F', // text, primary button
  moss: '#2F5A47', // links
  lichen: '#4F5E57', // secondary text
  stone: '#74827B', // muted text
  sage: '#E8ECE4', // page ground
  sageSoft: '#F4F6F2', // details and note ground
  hairline: '#E3E8DF', // card border, dividers
  marigold: '#F3B33D', // accent
  marigold20: '#FBE7BC', // code box ground
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "'SFMono-Regular',Menlo,Consolas,'Liberation Mono',monospace";

/** Fills, escapes and keeps line breaks. */
function htmlText(template: string, vars: Vars): string {
  return escapeHtml(fill(template, vars).trim()).replace(/\n/g, '<br>');
}

function paragraph(html: string, style = ''): string {
  return `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:${C.pineInk};${style}">${html}</p>`;
}

function renderLayout(layout: HtmlLayout, vars: Vars): string {
  const parts: string[] = [
    `<h1 style="margin:0 0 12px;font-size:22px;line-height:30px;font-weight:700;color:${C.pineInk};">${htmlText(layout.heading, vars)}</h1>`,
  ];
  const intro = layout.intro ? htmlText(layout.intro, vars) : '';
  if (intro) parts.push(paragraph(intro, `color:${C.lichen};margin-bottom:24px;`));

  const rows = (layout.details ?? [])
    .map(([label, value]) => [htmlText(label, vars), htmlText(value, vars) || '—'])
    .map(
      ([label, value], index) =>
        `<tr><td style="padding:10px 0;${index ? `border-top:1px solid ${C.hairline};` : ''}font-size:13px;line-height:20px;color:${C.lichen};vertical-align:top;width:130px;">${label}</td>` +
        `<td style="padding:10px 0;${index ? `border-top:1px solid ${C.hairline};` : ''}font-size:14px;line-height:20px;color:${C.pineInk};font-weight:600;vertical-align:top;">${value}</td></tr>`,
    );
  if (rows.length) {
    parts.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;padding:4px 16px;background:${C.sageSoft};border-radius:12px;">${rows.join('')}</table>`,
    );
  }

  for (const text of layout.paragraphs ?? []) {
    const html = htmlText(text, vars);
    if (html) parts.push(paragraph(html));
  }

  const href = layout.button ? fill(layout.button.href, vars).trim() : '';
  if (layout.button && /^https?:\/\//i.test(href)) {
    const safeHref = escapeHtml(href);
    parts.push(
      `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 12px;"><tr><td style="border-radius:10px;background:${C.pineInk};">` +
        `<a href="${safeHref}" style="display:inline-block;padding:13px 24px;font-size:15px;font-weight:600;line-height:20px;color:#ffffff;text-decoration:none;border-radius:10px;">${htmlText(layout.button.label, vars)}</a>` +
        `</td></tr></table>`,
      `<p style="margin:0 0 24px;font-size:12px;line-height:18px;color:${C.stone};word-break:break-all;">Button not working? Open this link: <a href="${safeHref}" style="color:${C.moss};">${safeHref}</a></p>`,
    );
  }

  const code = layout.code ? htmlText(layout.code, vars) : '';
  if (code) {
    if (layout.codeLabel) {
      parts.push(
        `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:${C.lichen};text-align:center;">${htmlText(layout.codeLabel, vars)}</p>`,
      );
    }
    // Letter spacing also pads the right edge, so the left padding is wider to keep it centred.
    parts.push(
      `<div style="margin:0 0 10px;padding:20px 12px 20px 24px;background:${C.marigold20};border:1px solid ${C.marigold};border-radius:14px;text-align:center;font-family:${MONO};font-size:36px;line-height:44px;font-weight:700;letter-spacing:12px;color:${C.pineInk};">${code}</div>`,
    );
    if (layout.codeCaption) {
      parts.push(
        `<p style="margin:0 0 24px;font-size:13px;line-height:20px;color:${C.lichen};text-align:center;">${htmlText(layout.codeCaption, vars)}</p>`,
      );
    }
  }

  const note = layout.note ? htmlText(layout.note, vars) : '';
  if (note) {
    parts.push(
      `<div style="margin:8px 0 0;padding:14px 16px;background:${C.sageSoft};border-left:3px solid ${C.marigold};border-radius:8px;font-size:13px;line-height:20px;color:${C.lichen};">${note}</div>`,
    );
  }
  return parts.join('');
}

function renderPlain(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => paragraph(escapeHtml(block).replace(/\n/g, '<br>')))
    .join('');
}

/** Logo mark, "Pawly" wordmark and, on staff emails, the marigold "Admin" badge, as in the panel. */
function header(admin: boolean): string {
  const badge = admin
    ? `<td style="padding-left:8px;vertical-align:middle;"><span style="display:inline-block;padding:1px 6px;background:${C.marigold};border-radius:4px;font-size:11px;line-height:16px;font-weight:600;color:${C.pineInk};">Admin</span></td>`
    : '';
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0"><tr>` +
    `<td style="vertical-align:middle;"><img src="cid:${EMAIL_LOGO_CID}" width="32" height="32" alt="" style="display:block;border:0;border-radius:8px;"></td>` +
    `<td style="padding-left:10px;vertical-align:middle;font-size:20px;line-height:28px;font-weight:700;letter-spacing:-0.4px;color:${C.pineInk};">Pawly</td>` +
    badge +
    `</tr></table>`
  );
}

function page(subject: string, preheader: string, content: string, admin: boolean): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:0;background:${C.sage};">` +
    (preheader
      ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>`
      : '') +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.sage};"><tr><td align="center" style="padding:32px 16px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;font-family:${FONT};">` +
    `<tr><td style="padding:0 4px 18px;">${header(admin)}</td></tr>` +
    `<tr><td style="padding:36px 32px 32px;background:#ffffff;border:1px solid ${C.hairline};border-radius:18px;color:${C.pineInk};">${content}</td></tr>` +
    `<tr><td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:${C.stone};text-align:center;">Pawly · pet care made simple</td></tr>` +
    `</table></td></tr></table></body></html>`
  );
}

export function renderEmail(
  name: EmailTemplateName,
  language: Language,
  vars: Vars,
): RenderedEmail {
  const template = TEMPLATES[name][language] ?? TEMPLATES[name].EN;
  const subject = fill(template.subject, vars);
  const text = fill(template.body, vars).trim();
  const content = template.html ? renderLayout(template.html, vars) : renderPlain(text);
  const preheader = template.html?.preheader ? htmlText(template.html.preheader, vars) : '';
  const admin = String(name).startsWith('admin');
  return {
    subject,
    text,
    html: page(subject, preheader, content, admin),
    attachments: [
      {
        filename: 'pawly.png',
        content: emailLogoPng(),
        contentType: 'image/png',
        cid: EMAIL_LOGO_CID,
      },
    ],
  };
}
