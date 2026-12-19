// Primary + secondary Gmail handlers for CRITICAL alarms and escalations.
// Keep this in one place so the UI, sign-in hint, and server fallbacks cannot drift.
export const DEFAULT_GMAIL_RECIPIENTS = [
  '23ec066@drngpit.ac.in',
  '23ec074@drngpit.ac.in',
  '23ec105@drngpit.ac.in',
] as const;

export const DEFAULT_GMAIL_RECIPIENT = DEFAULT_GMAIL_RECIPIENTS[0];