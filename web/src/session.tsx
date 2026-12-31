import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onSignedOut, useAction } from './api';

interface Session {
  /** The app runs as a server for the user's other devices. */
  server: boolean;
  /** `allowed` was let in from another network, `outside` was not and can only ask. */
  place: 'home' | 'away' | 'allowed' | 'outside';
  signedIn: boolean;
  needsSetup: boolean;
  /** From outside: this device's address, and its request if it made one. */
  address?: string;
  asking?: { code: string; refused: boolean } | null;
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
  if (session.place === 'outside') return <Ask session={session} reload={load} />;
  if (!session.signedIn) return <Door session={session} onIn={load} />;
  return <SessionContext value={session}>{children}</SessionContext>;
}

/** For a device on another network: ask, and wait for the answer. */
function Ask({ session, reload }: { session: Session; reload: () => void }) {
  const action = useAction();
  const asking = session.asking ?? null;
  const waiting = asking !== null && !asking.refused;
  useEffect(() => {
    // Also before asking and after a no: the network may be allowed meanwhile.
    const timer = setInterval(reload, waiting ? 3000 : 15_000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  if (session.needsSetup) return <main className="door"><h1>Togetherness</h1><p>No password is set yet. Open the app on the server or on a device at home to choose one.</p></main>;
  return (
    <main className="door">
      <h1>{waiting ? 'Waiting for an answer' : 'Ask for access'}</h1>
      {waiting ? (
        <div role="status">
          <p>On the server itself, open Togetherness and go to <strong>Settings, Your devices</strong>. Allow the device that shows this code:</p>
          <p className="ask-code">{asking.code}</p>
          <p className="muted">This page goes on by itself. The request ends after 15 minutes.</p>
        </div>
      ) : (
        <>
          <p>This device is on another network than the server. Its address is <code>{session.address}</code>. It can come in once it is allowed on the server itself, and then signs in with the password.</p>
          {asking?.refused ? <p className="error" role="alert">The request was turned down. This device can ask again in a while.</p> : <button className="btn primary" disabled={action.busy} onClick={() => action.run(async () => { await api('POST', '/session/ask'); reload(); })}>Ask for access</button>}
          {action.error ? <p className="error" role="alert">{action.error}</p> : null}
        </>
      )}
    </main>
  );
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
        : away ? 'You are away from home, so this takes your password and a code from your authenticator app. It lasts 12 hours.' : session.place === 'allowed' ? 'This device is allowed. After this it stays signed in.' : 'This device then stays signed in at home.'}</p>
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
