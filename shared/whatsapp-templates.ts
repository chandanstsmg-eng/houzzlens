/* The three WhatsApp message templates HouzzLens sends through the WhatsApp Business Cloud API.
   They must be created in Meta's WhatsApp Manager with exactly this text (category Utility), and the
   sender passes the parameters in exactly this order. The platform console shows these as setup steps. */

export interface WaTemplate {
  /** the default template name in WhatsApp Manager (the console lets the platform rename it) */
  name: string;
  /** the template body as it must be entered in WhatsApp Manager */
  text: string;
  /** what each {{n}} is, in order: params[0] is {{1}} */
  params: string[];
  /** a header the template must be created with in WhatsApp Manager */
  header?: string;
}

export const TEMPLATES = {
  bill: {
    name: 'bill_receipt',
    text: 'Hi {{1}}, thank you for shopping at {{2}}. Your bill {{3}} for Rs {{4}} dated {{5}}.',
    params: ['Customer name', 'Shop name', 'Bill number', 'Bill amount', 'Bill date'],
  },
  billPdf: {
    name: 'bill_pdf',
    text: 'Hi {{1}}, thank you for shopping at {{2}}! Your bill {{3}} for Rs {{4}} dated {{5}} is attached. We look forward to seeing you again.',
    params: ['Customer name', 'Shop name', 'Bill number', 'Bill amount', 'Bill date'],
    header: 'Document (the bill PDF is attached by HouzzLens)',
  },
  daily: {
    name: 'daily_summary',
    text: '{{1}} closing for {{2}}: {{3}} bills, sales Rs {{4}}, cash Rs {{5}}, UPI Rs {{6}}. Low stock: {{7}}.',
    params: ['Shop name', 'Date', 'Number of bills', 'Total sales', 'Cash', 'UPI', 'Low stock items'],
  },
  reminder: {
    name: 'payment_reminder',
    text: 'Hi {{1}}, a gentle reminder from {{2}}: Rs {{3}} is due on your account. Please pay at your convenience. Thank you.',
    params: ['Customer name', 'Shop name', 'Amount due'],
  },
} as const satisfies Record<'bill' | 'billPdf' | 'daily' | 'reminder', WaTemplate>;

export type WaTemplateKind = keyof typeof TEMPLATES;
