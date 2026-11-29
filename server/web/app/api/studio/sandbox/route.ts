import { NextResponse } from '@/server/http-compat';

import { ownerCaller } from '@/lib/auth';
import { agentChatHost, getAgent } from '@/lib/agents';
import { getApiKeyById } from '@mantle/api-keys';
import { getChatAdapter } from '@mantle/voice';
import { resolveAgentSkills, composeSystemPromptWithSkills } from '@mantle/runtime/agent';
import { loadProfilePreferences } from '@mantle/content';
import { readJson } from '@/lib/read-body';
import { routePolicy } from '@/lib/auth/route-declaration';
import { apiError } from '@/lib/api-error';

export const policy = routePolicy({
  POST: {
    class: 'area',
    area: 'assistants',
    item: { none: 'manages the assistants area: the Admin step checks it' },
  },
});

/**
 * The Agent Studio no-persist sandbox (docs/agent-studio.md).
 *
 * Run a multi-turn conversation against an agent's CURRENT config without
 * writing anything: no recordTurn, no nodes, no conversation store, no tool loop,
 * no memory triggers. Purely an ephemeral `adapter.chat()` call — the same path
 * the one-shot test button uses (settings/agents testAgentChatAction), extended
 * to multi-turn and composing the FULL prompt (system_prompt + attached skills,
 * exactly as the Studio's composed-prompt preview shows).
 *
 * The conversation lives in the client; each request is stateless — the server
 * prepends the freshly-composed system prompt and calls the model. Tools and
 * memory are deliberately off, so it's safe to spam: nothing lands in the brain.
 */

const MAX_MESSAGES = 40;
const MAX_CONTENT = 8000;
const MAX_REPLY_TOKENS = 8192;

type Msg = { role: 'user' | 'assistant'; content: string };

export async function POST(req: Request) {
  const user = ownerCaller();
  const payload = (await readJson(req, { refuseEmpty: true })) as {
    agentId?: string;
    messages?: Msg[];
  };
  const agentId = payload.agentId ?? '';
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  if (!agentId) return apiError('bad_input', 'agentId required');
  if (messages.length === 0) return apiError('bad_input', 'messages required');
  if (messages.length > MAX_MESSAGES) {
    return NextResponse.json(
      { error: `too many turns (max ${MAX_MESSAGES}) — reset the sandbox` },
      { status: 400 },
    );
  }

  const clean: Msg[] = messages.map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.content ?? '').slice(0, MAX_CONTENT),
  }));

  try {
    const agent = await getAgent(user.id, agentId);
    if (!agent) return apiError('not_found', 'agent not found');
    if (!agent.apiKeyId)
      return NextResponse.json(
        { error: `${agent.name} has no API key — set one in Settings → Agents` },
        { status: 400 },
      );
    const credential = await getApiKeyById(agent.apiKeyId);
    if (!credential)
      return NextResponse.json(
        { error: 'API key not found or could not decrypt' },
        { status: 400 },
      );
    const adapter = getChatAdapter(agent.provider);
    if (!adapter)
      return NextResponse.json(
        { error: `no chat adapter for provider '${agent.provider}'` },
        { status: 400 },
      );
    // The agent's own host, as a real turn sends it, under the same key
    // pairing gate.
    const host = await agentChatHost(user.id, agentId, credential);
    if (!host) return apiError('not_found', 'agent not found');
    if (!host.ok) return apiError('bad_input', host.refusal);

    // Compose the same prompt a real turn assembles: base + attached skills.
    const skills = await resolveAgentSkills(user.id, agent.skillSlugs ?? [], {
      toolGroupSlugs: agent.toolGroupSlugs ?? [],
    });
    const systemPrompt = composeSystemPromptWithSkills(agent.systemPrompt, skills, {
      agentName: agent.name,
      houseStyle: (await loadProfilePreferences(user.id)).houseStyle,
    });
    const params = agent.params as { temperature?: number; max_tokens?: number };

    const result = await adapter.chat({
      ...host.credential,
      model: agent.model,
      baseUrl: host.baseUrl,
      viaTailnet: host.viaTailnet,
      messages: [
        ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
        ...clean,
      ],
      temperature: params.temperature,
      maxTokens: Math.min(params.max_tokens ?? 1024, MAX_REPLY_TOKENS),
      cacheControl: { systemPrompt: true },
    });

    return NextResponse.json({
      reply: result.text,
      model: result.model,
      tokensIn: result.tokensIn ?? null,
      tokensOut: result.tokensOut ?? null,
    });
  } catch (err) {
    return apiError('bad_input', (err as Error).message);
  }
}
