/**
 * `oficina_call`, the one office tool each host registers itself: it brings a
 * second agent to the desk in its own session, to review a submitted card,
 * answer a help request or redo a rejected one. Who may call it and who reviews
 * are core rules.
 */
import { randomUUID } from 'node:crypto';
import {
  authorizeTool,
  childModelFrom,
  ensureIndependentReviewer,
  resolveCaller,
  type Card,
  type Office,
  type OfficeState,
} from 'ai-office-core';
import { z } from 'zod';

export const callArgs = z.object({
  cardId: z.string().describe('Card to work on.'),
  purpose: z
    .enum(['review', 'help', 'rework'])
    .default('review')
    .describe('review = independent verdict · help = answer a help request · rework = fix a rejected card'),
  agentId: z.string().optional().describe('For help and rework: the agent to bring.'),
  note: z.string().optional().describe('Extra context for the agent.'),
});

export const CALL_DESCRIPTION =
  'Coordinator only: bring an office agent to the desk, in its own session, to review a submitted card, answer a help request or redo a rejected card.';

/** The card states each purpose may be called on. */
const CALLABLE = {
  review: { states: new Set(['review']), only: 'solo se revisa una card entregada' },
  help: { states: new Set(['todo', 'in_progress', 'rework', 'blocked']), only: 'solo se ayuda en una card sin entregar' },
  // in_progress: a card whose writer died. writerSeated() still refuses a second one.
  rework: { states: new Set(['rework', 'in_progress']), only: 'solo se rehace una card rechazada' },
};

/** What the tool needs from the host. */
export interface CallHost {
  isChild(sessionId: string): Promise<boolean>;
  exists(sessionId: string): Promise<boolean>;
  createSession(input: { parentID: string; title: string; model?: unknown }): Promise<string>;
  parentModel(sessionId: string): Promise<unknown>;
  prompt(sessionId: string, text: string): Promise<void>;
}

const INSTRUCTIONS = {
  review: (card: Card, officeRel: string) =>
    `Review it independently. Read the changed files and ${officeRel}/artifacts/${card.id}/, verify every criterion, then record the verdict with oficina_review. You cannot edit files.`,
  help: () => 'Read your messages with oficina_bus receive and answer the help request with oficina_mesa respond. You cannot edit files.',
  rework: () =>
    'The card was sent back. Read the review and the gate output in its artifacts folder, fix exactly that, add evidence and submit again.',
};

export async function callToDesk(
  office: Office,
  host: CallHost,
  sessionId: string,
  input: z.infer<typeof callArgs>,
): Promise<string> {
  await office.ensureReady();
  const state = await office.loadState();
  const auth = authorizeTool(resolveCaller(state, sessionId, await host.isChild(sessionId)), 'oficina_call', input);
  if (!auth.ok) return auth.reason;

  const card = state.cards[input.cardId];
  if (!card) return `[OFICINA] no existe la card ${input.cardId}.`;
  if (!CALLABLE[input.purpose].states.has(card.state)) {
    return `[OFICINA] ${card.id} está en ${card.state}; ${CALLABLE[input.purpose].only}.`;
  }
  const agentId = input.purpose === 'review' ? await ensureIndependentReviewer(office, card.id) : input.agentId;
  if (!agentId) return `[OFICINA] purpose="${input.purpose}" necesita agentId.`;
  const entry = (await office.loadRoster(state.runId)).agents[agentId];
  if (!entry || entry.canDelegate) return `[OFICINA] ${agentId} no es un agente que se pueda traer a la mesa.`;
  if (input.purpose === 'rework' && card.owner !== agentId) {
    return `[OFICINA] ${card.id} es de ${card.owner ?? 'nadie'}.`;
  }
  // One writer per card: rework is the only call that brings one.
  const writerSeated = async (from: OfficeState): Promise<string | undefined> => {
    if (input.purpose !== 'rework') return undefined;
    for (const [id, seat] of Object.entries(from.sessions)) {
      if (seat.cardId === card.id && (seat.kind ?? 'work') === 'work' && (await host.exists(id))) {
        return `[OFICINA] ${card.id} (${card.state}) ya tiene a ${seat.agentId} trabajando (sesión ${id}). Liberalo con oficina_stop action=release antes de traer otro.`;
      }
    }
    return undefined;
  };
  const taken = await writerSeated(await office.loadState());
  if (taken) return taken;

  const reservation = `call-${randomUUID()}`;
  if ((await office.reserveWorkerSlots(1, reservation)) === 0) {
    return '[OFICINA] no hay slots libres (maxParallelAgents). Esperá a que termine un agente.';
  }
  let child: string | undefined;
  try {
    const model = childModelFrom(await host.parentModel(sessionId));
    child = await host.createSession({
      parentID: sessionId,
      title: `AI-OFFICE ${input.purpose} ${card.id}: ${entry.displayName}`,
      model,
    });
    const id = child;
    const kind = input.purpose === 'rework' ? 'work' : input.purpose;
    // Seated before the prompt: the agent works inside that call.
    // Checked again under the lock: two calls may have passed the first check.
    const lost = await office.runUnderLock(async (fresh) => {
      const other = await writerSeated(fresh);
      if (other) return other;
      office.bindSession(fresh, id, agentId, card.id, kind);
      await office.saveState(fresh);
      return undefined;
    });
    if (lost) return lost;
    await host.prompt(
      id,
      [
        `You are ${entry.displayName}, office agent \`${agentId}\`. Your full role definition is in ${entry.fichaPath}; read it first.`,
        '',
        `## Card ${card.id}: ${card.title}`,
        'Acceptance criteria:',
        ...card.acceptance.map((a) => `- ${a}`),
        `Gate: ${card.gate}`,
        `Scope: ${card.scope.mayTouch.join(', ')}`,
        '',
        INSTRUCTIONS[input.purpose](card, office.officeRel),
        ...(input.note ? ['', input.note] : []),
      ].join('\n'),
    );
    return `[OFICINA] ${agentId} en la mesa (${input.purpose} de ${card.id}), sesión ${id}.`;
  } catch (err) {
    if (child) {
      const id = child;
      await office.runUnderLock(async (fresh) => {
        office.endSession(fresh, id);
        await office.saveState(fresh);
      });
    }
    throw err;
  } finally {
    await office.commitReservations(reservation);
  }
}
