import { type Language, NotificationType } from '@prisma/client';

interface Text {
  title: string;
  body: string;
}

export interface NotificationTemplate {
  type: NotificationType;
  emoji: string;
  EN: Text;
  BN: Text;
}

/** In-app / push copy in English and Bangla. `{{var}}` placeholders are filled per message. */
export const NOTIFICATION_TEMPLATES = {
  routineReminder: {
    type: NotificationType.ROUTINE_REMINDER,
    emoji: '⏰',
    EN: {
      title: 'Time for {{routine}} {{emoji}}',
      body: "{{pet}}'s {{routine}} is scheduled for {{time}}.",
    },
    BN: {
      title: '{{routine}}-এর সময় {{emoji}}',
      body: '{{pet}}-এর {{routine}} {{time}}-এ নির্ধারিত।',
    },
  },
  routineUpcoming: {
    type: NotificationType.ROUTINE_REMINDER,
    emoji: '⏰',
    EN: {
      title: 'Coming up: {{routine}} {{emoji}}',
      body: "{{pet}}'s {{routine}} is coming up at {{time}}.",
    },
    BN: { title: 'আসছে: {{routine}} {{emoji}}', body: '{{pet}}-এর {{routine}} {{time}}-এ।' },
  },
  routineMissed: {
    type: NotificationType.ROUTINE_MISSED,
    emoji: '😿',
    EN: {
      title: 'Missed: {{routine}} 😿',
      body: "{{pet}}'s {{routine}} at {{time}} hasn't been logged yet.",
    },
    BN: {
      title: 'বাদ পড়েছে: {{routine}} 😿',
      body: '{{pet}}-এর {{time}}-এর {{routine}} এখনও লগ করা হয়নি।',
    },
  },
  missedLogNudge: {
    type: NotificationType.MISSED_LOG_NUDGE,
    emoji: '📝',
    EN: {
      title: 'How was {{pet}}’s day? 📝',
      body: "Nothing logged for {{pet}} today. A quick tap keeps Sense's predictions accurate.",
    },
    BN: {
      title: '{{pet}}-এর দিন কেমন গেল? 📝',
      body: 'আজ {{pet}}-এর জন্য কিছু লগ করা হয়নি। একটি ট্যাপে Sense-এর পূর্বাভাস সঠিক থাকে।',
    },
  },
  vaccineDue: {
    type: NotificationType.VACCINE_DUE,
    emoji: '💉',
    EN: { title: 'Vaccine due soon 💉', body: "{{pet}}'s {{name}} vaccine is due on {{date}}." },
    BN: { title: 'টিকার সময় হয়ে এসেছে 💉', body: '{{pet}}-এর {{name}} টিকা {{date}} তারিখে।' },
  },
  medicationDue: {
    type: NotificationType.MEDICATION_DUE,
    emoji: '💊',
    EN: { title: 'Medicine due 💊', body: "{{pet}}'s {{name}} is due on {{date}}." },
    BN: { title: 'ওষুধের সময় 💊', body: '{{pet}}-এর {{name}} {{date}} তারিখে।' },
  },
  trialEnding: {
    type: NotificationType.TRIAL_ENDING,
    emoji: '⏳',
    EN: {
      title: 'Your free trial is ending ⏳',
      body: 'Your Pawly free trial ends in {{days}} day(s). Choose a plan to keep all features.',
    },
    BN: {
      title: 'আপনার ফ্রি ট্রায়াল শেষ হচ্ছে ⏳',
      body: 'আপনার Pawly ফ্রি ট্রায়াল {{days}} দিনের মধ্যে শেষ হবে। সব ফিচার রাখতে একটি প্ল্যান বেছে নিন।',
    },
  },
  subscriptionUpdate: {
    type: NotificationType.SUBSCRIPTION_UPDATE,
    emoji: '⭐',
    EN: { title: '{{title}}', body: '{{body}}' },
    BN: { title: '{{title}}', body: '{{body}}' },
  },
  appointmentReminder: {
    type: NotificationType.APPOINTMENT_REMINDER,
    emoji: '🩺',
    EN: {
      title: 'Upcoming vet appointment 🩺',
      body: '{{pet}} has a {{mode}} with {{vet}} {{when}}.',
    },
    BN: {
      title: 'আসন্ন ভেট অ্যাপয়েন্টমেন্ট 🩺',
      body: '{{when}} {{vet}}-এর সাথে {{pet}}-এর {{mode}} আছে।',
    },
  },
  bookingUpdate: {
    type: NotificationType.BOOKING_UPDATE,
    emoji: '📅',
    EN: { title: 'Booking {{status}} 📅', body: '{{pet}} with {{vet}} on {{when}} is {{status}}.' },
    BN: {
      title: 'বুকিং {{status}} 📅',
      body: '{{when}} {{vet}}-এর সাথে {{pet}}-এর বুকিং {{status}}।',
    },
  },
  vetBookingUpdate: {
    type: NotificationType.BOOKING_UPDATE,
    emoji: '📅',
    EN: { title: 'Booking {{status}} 📅', body: '{{pet}} ({{owner}}) on {{when}} is {{status}}.' },
    BN: { title: 'বুকিং {{status}} 📅', body: '{{when}} {{pet}} ({{owner}})-এর বুকিং {{status}}।' },
  },
  consultMessage: {
    type: NotificationType.CONSULT_MESSAGE,
    emoji: '💬',
    EN: { title: 'New message from {{sender}} 💬', body: '{{preview}}' },
    BN: { title: '{{sender}}-এর নতুন বার্তা 💬', body: '{{preview}}' },
  },
  senseInsight: {
    type: NotificationType.SENSE_INSIGHT,
    emoji: '✨',
    EN: { title: '{{title}}', body: '{{body}}' },
    BN: { title: '{{title}}', body: '{{body}}' },
  },
  orderUpdate: {
    type: NotificationType.ORDER_UPDATE,
    emoji: '📦',
    EN: {
      title: 'Order {{number}} {{status}} 📦',
      body: 'Your order {{number}} is now {{status}}.',
    },
    BN: { title: 'অর্ডার {{number}} {{status}} 📦', body: 'আপনার অর্ডার {{number}} এখন {{status}}।' },
  },
  sellerNewOrder: {
    type: NotificationType.ORDER_UPDATE,
    emoji: '🛒',
    EN: {
      title: 'New order {{number}} 🛒',
      body: '{{items}} item(s), total {{total}}. Accept it in the Seller App.',
    },
    BN: {
      title: 'নতুন অর্ডার {{number}} 🛒',
      body: '{{items}}টি পণ্য, মোট {{total}}। সেলার অ্যাপে গ্রহণ করুন।',
    },
  },
  paymentUpdate: {
    type: NotificationType.PAYMENT_UPDATE,
    emoji: '💳',
    EN: { title: 'Payment {{status}} 💳', body: '{{amount}} for {{item}}: {{status}}.' },
    BN: { title: 'পেমেন্ট {{status}} 💳', body: '{{item}}-এর জন্য {{amount}}: {{status}}।' },
  },
  verificationUpdate: {
    type: NotificationType.VERIFICATION_UPDATE,
    emoji: '🛡️',
    EN: { title: 'Your {{kind}} application is {{status}}', body: '{{reason}}' },
    BN: { title: 'আপনার {{kind}} আবেদন {{status}}', body: '{{reason}}' },
  },
  householdInvite: {
    type: NotificationType.HOUSEHOLD_INVITE,
    emoji: '🏠',
    EN: {
      title: '{{inviter}} invited you to {{household}} 🏠',
      body: 'Accept to share pets, routines and logs. Code: {{code}}',
    },
    BN: {
      title: '{{inviter}} আপনাকে {{household}}-এ আমন্ত্রণ জানিয়েছেন 🏠',
      body: 'পোষা প্রাণী, রুটিন ও লগ শেয়ার করতে গ্রহণ করুন। কোড: {{code}}',
    },
  },
  supportReply: {
    type: NotificationType.SUPPORT_REPLY,
    emoji: '🛟',
    EN: { title: 'Support replied to {{number}} 🛟', body: '{{preview}}' },
    BN: { title: 'সাপোর্ট {{number}}-এ উত্তর দিয়েছে 🛟', body: '{{preview}}' },
  },
  payoutUpdate: {
    type: NotificationType.PAYOUT_UPDATE,
    emoji: '💰',
    EN: { title: 'Payout {{status}} 💰', body: 'Payout of {{amount}} is {{status}}.' },
    BN: { title: 'পেআউট {{status}} 💰', body: '{{amount}} পেআউট {{status}}।' },
  },
  stockAlert: {
    type: NotificationType.STOCK_ALERT,
    emoji: '📉',
    EN: { title: 'Low stock: {{product}} 📉', body: '{{variant}} has {{stock}} left.' },
    BN: { title: 'স্টক কম: {{product}} 📉', body: '{{variant}} আর {{stock}}টি বাকি।' },
  },
  general: {
    type: NotificationType.GENERAL,
    emoji: '🐾',
    EN: { title: '{{title}}', body: '{{body}}' },
    BN: { title: '{{title}}', body: '{{body}}' },
  },
} satisfies Record<string, NotificationTemplate>;

export type NotificationTemplateKey = keyof typeof NOTIFICATION_TEMPLATES;

export type TemplateVars = Record<string, string | number>;

function fill(text: string, vars: TemplateVars): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => String(vars[key] ?? '')).trim();
}

export function renderNotification(
  key: NotificationTemplateKey,
  language: Language,
  vars: TemplateVars,
): { type: NotificationType; title: string; body: string; emoji: string } {
  const template: NotificationTemplate = NOTIFICATION_TEMPLATES[key];
  const text = template[language] ?? template.EN;
  return {
    type: template.type,
    emoji: template.emoji,
    title: fill(text.title, vars).slice(0, 200),
    body: fill(text.body, vars).slice(0, 1000),
  };
}

/** Delivered even during quiet hours and when SMS is turned off by the user. */
export const CRITICAL_TYPES: ReadonlySet<NotificationType> = new Set([
  NotificationType.APPOINTMENT_REMINDER,
  NotificationType.BOOKING_UPDATE,
  NotificationType.PAYMENT_UPDATE,
]);
