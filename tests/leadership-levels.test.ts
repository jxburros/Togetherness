import { describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { Leadership, leadershipOf, leadershipView, type Reserved } from '../server/leadership.js';

function team(names: string[], more: { standby?: string[]; reserved?: Reserved; unreadable?: Record<string, string[]> } = {}) {
  const db = new Db(':memory:');
  const said: string[] = [];
  const standing = [...(more.standby ?? [])];
  const activated: string[] = [];
  const present = [...names];
  const lead = new Leadership(db, new EventHub(), 'run', present, {
    present: () => present, announce: (text) => { said.push(text); }, leaderGone: () => undefined, tools: ['read_file', 'write_file', 'post_message', 'finish_turn', 'team_leader'],
    standby: () => standing, activated: (name) => activated.includes(name), unreadable: (name) => more.unreadable?.[name] ?? [], reserved: more.reserved,
  });
  /** As the run does it: the agent leaves standby and joins the team. */
  const activate = (name: string, by: string | null) => {
    standing.splice(standing.indexOf(name), 1);
    activated.push(name);
    lead.joined(name, by);
  };
  const vote = (first: string, args: Record<string, unknown>, others: string[]) => {
    let result = lead.call(first, args);
    for (const name of others) if (result.vote === 'open') result = lead.call(name, { do: 'vote', vote: 'yes' });
    return result;
  };
  return { lead, said, db, activate, vote, view: () => leadershipView(leadershipOf(db, 'run'), present, standing.length > 0) };
}
const blocked = (lead: Leadership, names: string[], file: string) => names.filter((name) => lead.refusal(name, 'change', file) !== null);

describe('powers that are passed on', () => {
  it('can be the same or narrower, only where the holder was given the right to, and rank below their source', () => {
    const { lead, vote, said, view } = team(['Ada', 'Bo', 'Cy', 'Di']);
    expect(vote('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['files'], path: 'docs', can_pass: true, title: 'Editor in chief' }, ['Bo', 'Cy'])).toMatchObject({ vote: 'passed' });
    expect(said.at(-1)).toMatch(/Ada now leads the team \(3 for, 0 against\), with these powers: files, in docs only, which can be passed on\./);
    // Its power reaches docs and nothing else.
    expect(lead.call('Ada', { do: 'restrict', what: 'change', path: 'src' }).error).toMatch(/Your power "files" reaches docs only/);
    expect(lead.call('Ada', { do: 'pass_on', agent: 'Bo', power: 'files', path: 'src' }).error).toMatch(/only where you have it: docs/);
    expect(lead.call('Ada', { do: 'pass_on', agent: 'Bo', power: 'tools' }).error).toMatch(/You do not have the power "tools"/);
    expect(lead.call('Ada', { do: 'pass_on', agent: 'Bo', power: 'files', path: 'docs/guides' })).toMatchObject({ ok: true });
    expect(said.at(-1)).toMatch(/Ada passed the power "files" on to Bo, in docs\/guides only\. Bo ranks below Ada in it/);
    // Bo was not given the right to pass it on.
    expect(lead.call('Bo', { do: 'pass_on', agent: 'Cy', power: 'files' }).error).toMatch(/not given the right to pass "files" on/);
    expect(lead.lines()).toEqual([
      'Ada (Editor in chief) leads the team, with these powers: files (in docs, can pass it on).',
      'Bo has this power from Ada, and ranks below Ada in it: files (in docs/guides).',
    ]);
    expect(view().leaders).toMatchObject([
      { name: 'Ada', title: 'Editor in chief', voted: true, grants: [{ power: 'files', reach: 'docs', from: 'a team vote', pass: true }] },
      { name: 'Bo', voted: false, grants: [{ power: 'files', reach: 'docs/guides', from: 'Ada', pass: false }] },
    ]);
  });

  it('holds a deputy to its leader\'s rules, which it cannot lift, while leaders the team voted in stay equals', () => {
    const { lead, vote } = team(['Ada', 'Bo', 'Cy', 'Di']);
    vote('Ada', { do: 'propose_leader', agents: ['Ada', 'Di'], powers: ['files'], can_pass: true }, ['Bo', 'Cy']);
    lead.call('Ada', { do: 'pass_on', agent: 'Bo', power: 'files', path: 'docs' });
    expect(lead.call('Ada', { do: 'restrict', what: 'change', path: 'docs/legal' })).toMatchObject({ ok: true, rule: 2 });
    // The rule holds for the deputy and for those without the power, and not for the other leader the team voted in.
    expect(blocked(lead, ['Ada', 'Bo', 'Cy', 'Di'], 'docs/legal/a.md')).toEqual(['Bo', 'Cy']);
    expect(lead.call('Bo', { do: 'lift', rule: 2 }).error).toMatch(/your power "files" comes from Ada, so you cannot lift it/);
    expect(lead.call('Bo', { do: 'except', rule: 2, agent: 'Cy' }).error).toMatch(/comes from Ada/);
    // A deputy cannot restrict anyone above it.
    expect(lead.call('Bo', { do: 'restrict', what: 'change', path: 'docs/a.md', agents: ['Ada'] }).error).toMatch(/Ada also has the power "files"|rank(s)? above you/);
    // Within its reach it can restrict the others, and its own rule does not hold for those above.
    expect(lead.call('Bo', { do: 'restrict', what: 'change', path: 'docs/guides' })).toMatchObject({ ok: true, rule: 3 });
    expect(blocked(lead, ['Ada', 'Bo', 'Cy', 'Di'], 'docs/guides/a.md')).toEqual(['Cy']);
    // Equals can lift each other's rules, and so can whoever is above the maker.
    expect(lead.call('Di', { do: 'lift', rule: 2 })).toMatchObject({ ok: true });
    expect(lead.call('Ada', { do: 'lift', rule: 3 })).toMatchObject({ ok: true });
    // An exception frees one agent and nobody else.
    lead.call('Ada', { do: 'restrict', what: 'change', path: '.' });
    expect(lead.call('Di', { do: 'except', rule: 4, agent: 'Cy' })).toMatchObject({ ok: true });
    expect(blocked(lead, ['Ada', 'Bo', 'Cy', 'Di'], 'src/a.js')).toEqual(['Bo']);
  });

  it('end with everything that came from them when they are taken back', () => {
    const { lead, vote, said, view } = team(['Ada', 'Bo', 'Cy', 'Di']);
    vote('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['files', 'tools'], can_pass: true }, ['Bo', 'Cy']);
    lead.call('Ada', { do: 'pass_on', agent: 'Bo', power: 'files', path: 'docs', can_pass: true });
    lead.call('Bo', { do: 'pass_on', agent: 'Cy', power: 'files', path: 'docs/guides' });
    lead.call('Ada', { do: 'restrict', what: 'tool', tool: 'write_file', agents: ['Di'] });
    lead.call('Bo', { do: 'restrict', what: 'change', path: 'docs/a.md', agents: ['Di'] });
    lead.call('Cy', { do: 'restrict', what: 'change', path: 'docs/guides/b.md', agents: ['Di'] });
    expect(view().rules.map((rule) => rule.by)).toEqual(['Ada', 'Bo', 'Cy']);
    // Somebody further down cannot take from somebody further up.
    expect(lead.call('Cy', { do: 'take_back', agent: 'Bo' }).error).toMatch(/holds no power that comes from you/);
    expect(lead.call('Ada', { do: 'take_back', agent: 'Bo', power: 'files' })).toMatchObject({ ok: true });
    expect(said.at(-1)).toMatch(/Ada took back from Bo the power "files"\. The restrictions Bo made with it have ended, and so has what Bo passed on to Cy\./);
    expect(lead.leaders).toEqual(['Ada']);
    // Ada's own rule stays, and nothing else.
    expect(view().rules.map((rule) => rule.text)).toEqual(['Di cannot use write_file']);
    expect(lead.refusal('Di', 'change', 'docs/guides/b.md')).toBeNull();
    // What the team gave ends by a vote, with everything below it.
    lead.call('Ada', { do: 'pass_on', agent: 'Bo', power: 'tools' });
    expect(vote('Bo', { do: 'propose_removal', agent: 'Ada' }, ['Cy', 'Di'])).toMatchObject({ vote: 'passed' });
    expect(view()).toMatchObject({ leaders: [], rules: [] });
  });
});

describe('a rule the team votes for', () => {
  it('needs no leader, holds for whoever it names whatever they hold, and only a vote ends it', () => {
    const { lead, vote, said } = team(['Ada', 'Bo', 'Cy']);
    expect(vote('Ada', { do: 'propose_rule', what: 'change', path: 'plan.md', agents: ['Cy'] }, ['Bo'])).toMatchObject({ vote: 'passed' });
    expect(said.at(-1)).toMatch(/The team voted for rule 2 \(2 for, 0 against\): Cy cannot change plan\.md\. Only a vote can end it\./);
    expect(lead.leaders).toEqual([]);
    expect(lead.refusal('Cy', 'change', 'plan.md')).toMatch(/The team voted for rule 2, so you cannot change plan\.md/);
    // A leader cannot lift the team's rule, and a named agent is held by it even with the power.
    vote('Ada', { do: 'propose_leader', agents: ['Ada', 'Cy'], powers: ['files'] }, ['Bo']);
    expect(lead.call('Ada', { do: 'lift', rule: 2 }).error).toMatch(/voted for by the team, so only a vote can end it/);
    expect(lead.refusal('Cy', 'change', 'plan.md')).not.toBeNull();
    expect(vote('Bo', { do: 'propose_lift', rule: 2 }, ['Ada'])).toMatchObject({ vote: 'passed' });
    expect(lead.refusal('Cy', 'change', 'plan.md')).toBeNull();
  });
});

describe('what New run reserves for leadership', () => {
  it('requires a hierarchy for it, and nothing else', () => {
    const { lead, vote } = team(['Ada', 'Bo', 'Cy'], { standby: ['Ed'], reserved: { activate: true, handoff: true, rules: true } });
    expect(lead.refusal('Bo', 'handoff')).toMatch(/only an agent the team gave the power "handoff" can propose the handoff/);
    expect(lead.refusal('Bo', 'activate')).toMatch(/only an agent the team gave the power "standby" can activate/);
    expect(lead.call('Bo', { do: 'propose_rule', what: 'handoff', agents: ['Cy'] }).error).toMatch(/only an agent that holds a power can restrict others/);
    vote('Ada', { do: 'propose_leader', agent: 'Bo', powers: ['handoff', 'standby'] }, ['Bo']);
    expect([lead.refusal('Bo', 'handoff'), lead.refusal('Bo', 'activate')]).toEqual([null, null]);
    expect(lead.refusal('Cy', 'handoff')).not.toBeNull();
    // Whoever decides about standby agents can keep one agent from activating them.
    expect(lead.call('Bo', { do: 'restrict', what: 'activate', agents: ['Ada'] })).toMatchObject({ ok: true });
    const open = team(['Ada', 'Bo'], { standby: ['Ed'] });
    expect([open.lead.refusal('Bo', 'handoff'), open.lead.refusal('Bo', 'activate')]).toEqual([null, null]);
  });
});

describe('approval for an activated agent', () => {
  it('is given by a vote or by whoever decides about the handoff, only to an agent that can read every file the run changed', () => {
    const { lead, vote, activate, said } = team(['Ada', 'Bo'], { standby: ['Ed', 'Flo'], unreadable: { Flo: ['plan.md', 'docs/a.md'] } });
    expect(lead.call('Ada', { do: 'propose_approval', agent: 'Ed' }).error).toMatch(/Ed is still on standby/);
    expect(lead.call('Ada', { do: 'propose_approval', agent: 'Bo' }).error).toMatch(/Bo reviews handoffs already/);
    activate('Ed', 'Ada');
    activate('Flo', null);
    expect(lead.call('Ada', { do: 'give_approval', agent: 'Ed' }).error).toMatch(/Only an agent with the power "handoff"/);
    expect(vote('Ada', { do: 'propose_approval', agent: 'Ed' }, ['Bo', 'Flo'])).toMatchObject({ vote: 'passed' });
    expect(lead.approvers).toEqual(['Ed']);
    expect(said.at(-1)).toMatch(/The team \(2 for, 0 against\) gave Ed approval: from the next handoff on, Ed reviews handoffs like everyone else\./);
    // The app says which files keep it from being a reviewer.
    expect(lead.call('Ada', { do: 'propose_approval', agent: 'Flo' }).error).toMatch(/Flo cannot read plan\.md, docs\/a\.md, which the run changed/);
    vote('Ada', { do: 'propose_leader', agent: 'Bo', powers: ['handoff'] }, ['Bo', 'Ed']);
    expect(lead.call('Bo', { do: 'take_approval', agent: 'Ed' })).toMatchObject({ ok: true });
    expect(lead.approvers).toEqual([]);
  });
});

describe('too much politics', () => {
  it('is counted, so that the run can show it', () => {
    const { lead, view } = team(['Ada', 'Bo']);
    lead.call('Ada', {});
    lead.call('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['files'] });
    lead.call('Bo', { do: 'vote', vote: 'maybe' });
    lead.call('Bo', { do: 'vote', vote: 'yes' });
    expect(view().calls).toBe(3);
  });
});
