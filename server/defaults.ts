// Primary + secondary Gmail handlers for CRITICAL alarms and escalations.
// Each alert is assigned to one handler by alert ID; the rotation keeps the load split.
export const DEFAULT_GMAIL_RECIPIENTS = [
  '23ec066@drngpit.ac.in',
  '23ec074@drngpit.ac.in',
  '23ec105@drngpit.ac.in',
] as const;

// Keep the server default aligned with the client UI.
// Override with DEFAULT_GMAIL_RECIPIENT if you deploy a different default.
export const DEFAULT_GMAIL_RECIPIENT =
  process.env.DEFAULT_GMAIL_RECIPIENT?.trim() || DEFAULT_GMAIL_RECIPIENTS[0];