import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('three-agent run', () => {
  it('divides the work, writes shared files, and ends on a reviewed handoff', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const agents = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Build the comparison app.', agentIds: agents, folder: h.folder });
    const state = await runEnded(h, id);

    expect(state.run.outcome).toBe('handoff');
    expect(state.handoffs[0].status).toBe('accepted');
    expect(state.handoffs[0].reviews.map((review: any) => review.verdict)).toEqual(['approve', 'approve']);
    for (const file of ['index.html', 'styles.css', 'app.js', 'README.md']) {
      expect(fs.existsSync(path.join(h.folder, file)), file).toBe(true);
    }
    // Every agent took part on the board and in the folder.
    const authors = new Set(state.posts.map((post: any) => post.author));
    expect(authors.has('Ada') && authors.has('Bo') && authors.has('Cy')).toBe(true);
    expect(state.files.length).toBe(4);
    expect(state.usage[0].usage.provider.requestsReported).toBeGreaterThan(0);
    expect(state.run.callsUsed).toBeLessThanOrEqual(state.run.limits.maxCalls);
  });
});
