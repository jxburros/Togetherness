import { Updates, type UpdateStatus } from './Updates';

/** Settings for the app as a whole. A provider's, an agent's and a run's own settings are on their pages. */
export function Settings({ updates, runActive }: { updates: UpdateStatus | null; runActive: boolean }) {
  return (
    <>
      <h1>Settings</h1>
      <Updates status={updates} runActive={runActive} />
    </>
  );
}
