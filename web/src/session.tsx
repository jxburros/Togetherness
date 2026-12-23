import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onSignedOut, useAction } from './api';

interface Session {
  /** The app runs as a server for the user's other devices. */
  server: boolean;
  place: 'home' | 'away';
  signedIn: boolean;
  needsSetup: boolean;
}

const SessionContext = createContext<Session>({ server: false, place: 'home', signedIn: true, needsSetup: false });
export const useSession = () => useContext(SessionContext);
/** What to call the computer the app runs on: from another device it is not "this computer". */
export const useHost = () => (useSession().server ? 'the server' : 'this computer');

/** Shows the app to those who are signed in, and the way in to everyone else. */
export function Gate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const load = useCallback(() => {
    api<Session>('GET', '/session').then((next) => { setSession(next); setUnreachable(false); }, () => setUnreachable(true));
  }, []);
  useEffect(() => {
    load();
    return onSignedOut(load);
  }, [load]);
  useEffect(() => {
    if (session || !unreachable) return undefined;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [session, unreachable, load]);

  if (!session) return unreachable ? <main className="door"><h1>Togetherness</h1><p role="status">Togetherness does not answer. This page keeps trying.</p></main> : null;
  if (!session.signedIn) return <Door session={session} onIn={load} />;
  return <SessionContext value={session}>{children}</SessionContext>;
}

function Door({ session, onIn }: { session: Session; onIn: () => void }) {
  const { needsSetup } = session;
  const away = session.place === 'away';
  const action = useAction();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  if (needsSetup && away) return <main className="door"><h1>Togetherness</h1><p>No password is set yet. Open the app from a device at home to choose one.</p></main>;
  const submit = () => action.run(async () => {
    if (needsSetup && password !== again) throw new Error('The two passwords are not the same.');
    await api('POST', needsSetup ? '/session/setup' : '/session', { password, code });
    onIn();
  }).then((ok) => { if (!ok) setCode((now) => (needsSetup ? now : '')); });
  return (
    <main className="door">
      <h1>{needsSetup ? 'Set up the server' : 'Sign in'}</h1>
      <p>{needsSetup
        ? 'Choose the password your devices sign in with. The setup code is shown where you started the server.'
        : away ? 'You are away from home, so this takes your password and a code from your authenticator app. It lasts 12 hours.' : 'This device then stays signed in at home.'}</p>
      <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {needsSetup ? <label>Setup code<input value={code} autoComplete="off" autoCapitalize="characters" spellCheck={false} required autoFocus onChange={(event) => setCode(event.target.value)} /></label> : null}
        {/* Tells password managers which entry this is. */}
        <input className="visually-hidden" type="text" name="username" autoComplete="username" value="togetherness" readOnly tabIndex={-1} aria-hidden="true" />
        <label>Password<input type="password" value={password} autoComplete={needsSetup ? 'new-password' : 'current-password'} minLength={needsSetup ? 10 : undefined} required autoFocus={!needsSetup} onChange={(event) => setPassword(event.target.value)} />
          {needsSetup ? <span className="hint">At least 10 characters. A few unrelated words work well.</span> : null}
        </label>
        {needsSetup ? <label>Password again<input type="password" value={again} autoComplete="new-password" required onChange={(event) => setAgain(event.target.value)} /></label> : null}
        {away ? <label>Code from your authenticator app<input value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={7} required onChange={(event) => setCode(event.target.value)} /></label> : null}
        {action.error ? <p className="error" role="alert">{action.error}</p> : null}
        <button className="btn primary" disabled={action.busy}>{needsSetup ? 'Set password and sign in' : 'Sign in'}</button>
      </form>
    </main>
  );
}
