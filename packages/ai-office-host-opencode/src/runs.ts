/**
 * Which run a session works in (one per root session, any number per project).
 * Core owns the layout; here a session is mapped to its root and its office.
 */
import {
  claimRunKey,
  findRunKey,
  isForeignRun,
  locateOffice,
  Office,
  type HostAdapter,
} from 'ai-office-core';

export class Runs {
  private readonly offices = new Map<string, Office>();

  constructor(
    private readonly host: HostAdapter,
    private readonly parentOf: (sessionId: string) => Promise<string | undefined>,
  ) {}

  /** The session the user opened: a subagent works in its parent's run. */
  private async rootOf(sessionId: string): Promise<string> {
    let current = sessionId;
    // Bounded: OpenCode nests a few levels, and a cycle must not hang a hook.
    for (let depth = 0; depth < 10; depth++) {
      const parent = await this.parentOf(current);
      if (!parent) break;
      current = parent;
    }
    return current;
  }

  /**
   * The office of this session's own run, or undefined when it has none and the
   * project's default office applies. With `claim`, a root session about to plan
   * takes the default run if free and opens its own otherwise.
   */
  async own(dir: string, sessionId: string, claim = false): Promise<Office | undefined> {
    const project = locateOffice(dir) ?? dir;
    const root = await this.rootOf(sessionId);
    let key = await findRunKey(project, root);
    if (!key && claim && root === sessionId) key = await claimRunKey(project, root);
    if (!key) return undefined;
    const id = `${project}\0${key}`;
    let office = this.offices.get(id);
    if (!office) {
      office = new Office({ cwd: project, runKey: key, host: this.host });
      this.offices.set(id, office);
    }
    return office;
  }

  /** Whether the run in `office` belongs to somebody else, so it does not bind this session. */
  async isForeign(office: Office, sessionId: string): Promise<boolean> {
    if (office.runKey) return false;
    const state = await office.loadState();
    // A seat proves membership even when the host cannot describe the session.
    if (state.sessions[sessionId]) return false;
    return isForeignRun(state, await this.rootOf(sessionId));
  }
}
