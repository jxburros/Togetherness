/** The date and time where the app runs, as agents are told it: "Wednesday, December 23, 2026 at 14:05 (America/New_York)". */
export function clockText(at = new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const day = at.toLocaleDateString('en-US', { dateStyle: 'full', timeZone });
  const time = at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone });
  return `${day} at ${time} (${timeZone})`;
}
