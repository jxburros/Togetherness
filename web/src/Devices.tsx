import qrcode from 'qrcode-generator';
import { useMemo, useState } from 'react';
import { api, dateTime, useAction, useLive } from './api';
import { useSession } from './session';

type Place = 'home' | 'away' | 'allowed';

interface AskingDevice { id: string; code: string; name: string; address: string; at: number; /** That could be allowed as a whole. */ network: string | null }

interface AccessState {
  place: Place;
  homeAddresses: string[];
  awayAddress: string | null;
  otherNetworks: string[];
  port: number;
  vpnAddresses: string[];
  /** This browser is on the server itself. */
  canAllow: boolean;
  asking: AskingDevice[];
  allowed: Array<{ id: string; name: string; address: string; allowedAt: number; lastSeen: number }>;
  devices: Array<{ id: string; name: string; place: Place; signedInAt: number; lastSeen: number; here: boolean }>;
}

const WHERE: Record<Place, string> = { home: 'At home', away: 'Away', allowed: 'Allowed from another network' };

/** How many devices ask to be allowed. */
export function useAsking(): number {
  const { server } = useSession();
  return useLive<AccessState>(server ? '/access' : null, ['access']).data?.asking.length ?? 0;
}

/** Who can open the app, when it runs as a server. */
export function DeviceSettings() {
  const { server } = useSession();
  const { data } = useLive<AccessState>(server ? '/access' : null, ['access']);
  const action = useAction();
  const [form, setForm] = useState<'password' | 'away' | 'networks' | null>(null);
  if (!data) return null;
  const atHome = data.place === 'home';
  const close = () => setForm(null);
  return (
    <section className="your-data">
      <h2>Your devices</h2>
      {data.asking.map((one) => <Asking key={one.id} device={one} canAllow={data.canAllow} port={data.port} />)}
      <p>{data.homeAddresses.length
        ? <>At home, open {data.homeAddresses.map((address, index) => <span key={address}>{index ? ' or ' : ''}<code>{address}</code></span>)} and sign in with the password.</>
        : 'The server is not on a home network, so no other device can open it at home.'}</p>
      {data.otherNetworks.length ? <p>These networks count as home too: {data.otherNetworks.map((network, index) => <span key={network}>{index ? ', ' : ''}<code>{network}</code></span>)}.</p> : null}
      <p>A device on another private network{data.vpnAddresses.length ? <> or your VPN</> : null} can open the server's address and ask for access. You allow it on the server itself.{data.vpnAddresses.length ? <> Over the VPN that address is {data.vpnAddresses.map((address, index) => <span key={address}>{index ? ' or ' : ''}<code>{address}</code></span>)}.</> : null}</p>
      <p>{data.awayAddress
        ? <>Away from home, open <code>{data.awayAddress}</code>. That takes the password and a code from your authenticator app, every 12 hours.</>
        : 'Away from home, nobody can sign in.'}</p>
      <ul className="list devices">
        {data.devices.map((device) => (
          <li key={device.id} className="list-row">
            <span><strong>{device.name}</strong>{device.here ? ' (this one)' : ''}<br /><span className="small muted">{WHERE[device.place]}, last used {dateTime(device.lastSeen)}</span></span>
            <button className="btn chipbtn" disabled={action.busy} aria-label={`Sign out ${device.name}`} onClick={() => action.run(async () => {
              await (device.here ? api('DELETE', '/session') : api('DELETE', `/access/devices/${device.id}`));
              if (device.here) window.location.reload();
            })}>Sign out</button>
          </li>
        ))}
      </ul>
      {data.allowed.length ? <>
        <h3>Allowed from another network</h3>
        <ul className="list devices">
          {data.allowed.map((device) => (
            <li key={device.id} className="list-row">
              <span><strong>{device.name}</strong><br /><span className="small muted">Allowed {dateTime(device.allowedAt)}, from <code>{device.address}</code></span></span>
              <button className="btn chipbtn" disabled={action.busy} aria-label={`No longer allow ${device.name}`} onClick={() => action.run(() => api('DELETE', `/access/allowed/${device.id}`))}>No longer allow</button>
            </li>
          ))}
        </ul>
      </> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {form === 'password' ? <ChangePassword onClose={close} /> : form === 'away' ? <SetUpAway port={data.port} onClose={close} /> : form === 'networks' ? <OtherNetworks current={data.otherNetworks} onClose={close} /> : atHome ? (
        <div className="row wrap">
          <button className="btn" onClick={() => setForm('away')}>{data.awayAddress ? 'Set up away from home again' : 'Set up away from home'}</button>
          {data.awayAddress ? <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', '/access/away/off'))}>Turn off away from home</button> : null}
          <button className="btn" onClick={() => setForm('networks')}>Other home networks</button>
          <button className="btn" onClick={() => setForm('password')}>Change password</button>
        </div>
      ) : <p className="small muted">The password, the authenticator and the home networks can only be changed from a device at home.</p>}
    </section>
  );
}

/** A device that asks to be allowed. */
function Asking({ device, canAllow, port }: { device: AskingDevice; canAllow: boolean; port: number }) {
  const action = useAction();
  const [network, setNetwork] = useState(false);
  const [password, setPassword] = useState('');
  const who = <><strong>{device.name}</strong> at <code>{device.address}</code> asks for access. It shows the code <strong className="ask-code">{device.code}</strong></>;
  if (!canAllow) return <div className="notice"><span>{who}. To allow it, open <code>http://localhost:{port}</code> on the server itself.</span></div>;
  return (
    <form className="card form door-form" onSubmit={(event) => { event.preventDefault(); void action.run(() => api('POST', `/access/asking/${device.id}/allow`, { password, network })); }}>
      <p>{who}. Allow it only if your device shows the same code. It still has to sign in with the password.</p>
      {device.network ? (
        <fieldset className="bare">
          <legend>Allow</legend>
          <label className="check"><input type="radio" name={`allow-${device.id}`} checked={!network} onChange={() => setNetwork(false)} /> <span>Only this device</span></label>
          <label className="check"><input type="radio" name={`allow-${device.id}`} checked={network} onChange={() => setNetwork(true)} /> <span>Every device on its network, <code>{device.network}</code>. Only if that network is yours: it then counts as home.</span></label>
        </fieldset>
      ) : null}
      <label>Your Togetherness password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      {action.error ? <p className="error" role="alert">{action.error}</p> : null}
      <div className="row"><button className="btn primary" disabled={action.busy}>Allow</button><button type="button" className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/access/asking/${device.id}/refuse`))}>Turn down</button></div>
    </form>
  );
}

function OtherNetworks({ current, onClose }: { current: string[]; onClose: () => void }) {
  const action = useAction();
  const [networks, setNetworks] = useState(current.join('\n'));
  const [password, setPassword] = useState('');
  return (
    <form className="card form door-form" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('POST', '/access/networks', { networks, password }); onClose(); }); }}>
      <p>For a home with more than one network. Devices on these can sign in with the password alone, so add only networks that are yours.</p>
      <label>Networks<textarea rows={3} autoCapitalize="none" spellCheck={false} placeholder="192.168.2.0/24" value={networks} onChange={(event) => setNetworks(event.target.value)} /><span className="hint">One on each line. The address of a device also works, and stands for the network around it. Leave empty for none.</span></label>
      <label>Your Togetherness password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      {action.error ? <p className="error" role="alert">{action.error}</p> : null}
      <div className="row"><button className="btn primary" disabled={action.busy}>Save</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
    </form>
  );
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const action = useAction();
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  return (
    <form className="card form door-form" onSubmit={(event) => {
      event.preventDefault();
      void action.run(async () => {
        if (next !== again) throw new Error('The two new passwords are not the same.');
        await api('POST', '/access/password', { password, next });
        onClose();
      });
    }}>
      <p>Every other device is signed out.</p>
      <label>Current password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <label>New password<input type="password" autoComplete="new-password" minLength={10} required value={next} onChange={(event) => setNext(event.target.value)} /><span className="hint">At least 10 characters.</span></label>
      <label>New password again<input type="password" autoComplete="new-password" required value={again} onChange={(event) => setAgain(event.target.value)} /></label>
      {action.error ? <p className="error" role="alert">{action.error}</p> : null}
      <div className="row"><button className="btn primary" disabled={action.busy}>Change password</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
    </form>
  );
}

function SetUpAway({ port, onClose }: { port: number; onClose: () => void }) {
  const action = useAction();
  const [offer, setOffer] = useState<{ secret: string; link: string } | null>(null);
  const [password, setPassword] = useState('');
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const image = useMemo(() => {
    if (!offer) return '';
    const qr = qrcode(0, 'M');
    qr.addData(offer.link);
    qr.make();
    return qr.createDataURL(5, 20);
  }, [offer]);
  if (!offer) {
    return (
      <form className="card form door-form" onSubmit={(event) => { event.preventDefault(); void action.run(async () => setOffer(await api('POST', '/access/away/start', { password }))); }}>
        <p>You need an HTTPS address that leads to the server. The easiest is <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">Tailscale</a>, which only your own devices can reach: install it on the server and on your devices, then run this on the server. It prints the address.</p>
        <p><code>tailscale serve --bg {port}</code></p>
        <label>Your Togetherness password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {action.error ? <p className="error" role="alert">{action.error}</p> : null}
        <div className="row"><button className="btn primary" disabled={action.busy}>Continue</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
      </form>
    );
  }
  return (
    <form className="card form door-form" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('POST', '/access/away/confirm', { address, code }); onClose(); }); }}>
      <p>Scan this with an authenticator app, such as Google Authenticator or 1Password. On the phone itself, <a href={offer.link}>open it in the app</a> or type the key.</p>
      <img className="qr" src={image} alt="QR code for the authenticator app" />
      <p className="small">Key: <code>{offer.secret.match(/.{4}/g)!.join(' ')}</code></p>
      <label>Code the app shows<input inputMode="numeric" autoComplete="one-time-code" maxLength={7} required value={code} onChange={(event) => setCode(event.target.value)} /></label>
      <label>HTTPS address<input type="text" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://server.example.ts.net" required value={address} onChange={(event) => setAddress(event.target.value)} /></label>
      {action.error ? <p className="error" role="alert">{action.error}</p> : null}
      <div className="row"><button className="btn primary" disabled={action.busy}>Turn on</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
    </form>
  );
}
