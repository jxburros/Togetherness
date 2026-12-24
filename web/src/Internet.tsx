import { api, timeOfDay, useAction } from './api';

export type WebLevel = 'off' | 'ask' | 'sites';

export interface WebState {
  level: Exclude<WebLevel, 'off'>;
  sites: string[];
  requests: Array<{ post: number; agent: string; url: string; host: string; at: number; answer: 'page' | 'site' | 'no' | null }>;
  reads: Array<{ id: number; agent: string; url: string; finalUrl: string | null; title: string | null; error: string | null; at: number }>;
}

export const WEB_LEVELS: Array<[WebLevel, string, string]> = [
  ['off', 'Nothing', 'Agents have no way to the internet.'],
  ['ask', 'Only pages I allow', 'Agents ask you on the board for each page, and you can allow the page or its whole site. If they run out of other work first, the run pauses until you answer.'],
  ['sites', 'Sites I list, and pages I allow', 'Agents read the listed sites without asking. For any other page they ask you on the board.'],
];

/**
 * What the list of sites starts with; the user can change all of it. Only sites
 * where strangers cannot publish and that do not fetch other sites for whoever
 * asks, so no code hosts, package registries, forums, archives or search.
 */
export const STARTER_SITES = [
  'developer.mozilla.org', 'docs.python.org', 'nodejs.org', 'www.typescriptlang.org', 'react.dev', 'www.w3.org', 'www.rfc-editor.org', 'www.sqlite.org', 'www.postgresql.org',
  'www.nist.gov', 'www.nasa.gov', 'www.britannica.com',
];

/** Site names out of what was typed, one per line or with commas. */
export const siteList = (text: string) => text.split(/[\s,]+/).filter(Boolean);

const ANSWERS = { page: 'This page allowed', site: 'Whole site allowed', no: 'Refused' };

/** What agents may read online, what they asked for, and everything they read. */
export function InternetPanel({ runId, web, live }: { runId: string; web: WebState; live: boolean }) {
  const action = useAction();
  const allowed = web.requests.filter((request) => request.answer === 'site' || request.answer === 'page');
  const others = web.requests.filter((request) => !allowed.includes(request));
  const stop = (post: number) => action.run(() => api('POST', `/runs/${runId}/posts/${post}/respond`, { choice: 'No' }));
  return (
    <div className="reading">
      <p className="muted">{WEB_LEVELS.find(([level]) => level === web.level)![2]} Programs and pages in the folder have no internet.</p>
      {web.sites.length ? <><h2>Sites you listed</h2><p>{web.sites.map((site, index) => <span key={site}>{index ? ', ' : ''}<code>{site}</code></span>)}</p></> : null}
      {allowed.length ? (
        <>
          <h2>Allowed during the run</h2>
          <ul className="list web-list">
            {allowed.map((request) => (
              <li key={request.post}>
                <div><code>{request.answer === 'site' ? request.host : request.url}</code><div className="small muted">{ANSWERS[request.answer!]}, asked by {request.agent} in #{request.post}</div></div>
                {live ? <button className="btn" disabled={action.busy} aria-label={`Stop allowing ${request.answer === 'site' ? request.host : request.url}`} onClick={() => stop(request.post)}>Stop allowing</button> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {others.length ? (
        <>
          <h2>Not allowed</h2>
          <ul className="list web-list">
            {others.map((request) => <li key={request.post}><div><code>{request.url}</code><div className="small muted">{request.answer ? ANSWERS[request.answer] : live ? <>Waiting for you: <a href={`#/run/${runId}/board`}>answer on the board</a></> : 'Not answered'}, asked by {request.agent} in #{request.post}</div></div></li>)}
          </ul>
        </>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      <h2>What agents read</h2>
      {web.reads.length ? (
        <ul className="list web-list">
          {[...web.reads].reverse().map((read) => (
            <li key={read.id}>
              <div>
                {read.title ? <strong>{read.title}</strong> : null}
                <div><code>{read.url}</code></div>
                {read.finalUrl ? <div className="small">Led to <code>{read.finalUrl}</code></div> : null}
                <div className="small muted">{read.agent}, {timeOfDay(read.at)}{read.error ? <span className="error"> {read.error}</span> : null}</div>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="muted">Nothing yet.</p>}
    </div>
  );
}
