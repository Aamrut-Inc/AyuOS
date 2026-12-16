import { agentRuntime } from "../../agent/index";
import { Gateway } from "../../agent/gateway/index";
import { dataBlock, render } from "../../agent/prompts/index";
import { TurnLog } from "../../agent/runtime/turn-log";
import type { AiBundle } from "./bundle";
import { checkPacket, PacketOutput, type PacketText } from "./design";
import type { CheckResult } from "./numbercheck";

// The packet's AI step, through AyuOS's own agent pipeline: the same gateway,
// model setting ("strong" slot), privacy guard (no name or birth date leaves
// the Mac) and cost log (agent.turns / agent.tool_runs) as the assistant.
// One call: the AI picks the measures, designs the 3–4 charts and writes all
// the packet's text. Code checks the designs and every number. One retry with
// the problems listed; if that fails too there is no packet.

export interface Writing {
  text: PacketText;
  check: CheckResult;
  attempts: number;
  model: string;
  costUsd: number;
}

export class PacketWritingError extends Error {}

// A provider error as one readable line ("the AI model gpt-5 is no longer
// available"); the full error stays in agent.tool_runs.
export function shortError(raw: string, model: string): string {
  if (/model_not_found|deprecated|does not exist/i.test(raw)) return `the AI model ${model} is no longer available; change it on the Ask page`;
  if (/spend_limit|insufficient_quota|spend limit|quota/i.test(raw)) return "the OpenAI key has reached its spend limit; raise it on platform.openai.com";
  if (/\b429\b|rate.?limit/i.test(raw)) return "the AI is busy (rate limit); try again in a minute";
  if (/\b401\b|invalid_api_key|incorrect api key/i.test(raw)) return "the AI key was refused";
  if (/timed? ?out|timeout/i.test(raw)) return "the AI took too long to answer";
  const message = raw.match(/"message":\s*"([^"]{1,160})/)?.[1] ?? raw;
  return message.split("\n")[0].slice(0, 160);
}

export async function writePacket(bundle: AiBundle, days: (measure: string, span: number) => number): Promise<Writing> {
  const rt = await agentRuntime();
  const models = await rt.models();
  const model = models.strong.model;
  const rw = rt.db.rw;
  const [conv] = await rw`INSERT INTO agent.conversations (title) VALUES (${`Doctor packet: ${bundle.doctor}`}) RETURNING id`;
  await rw`INSERT INTO agent.turns (conversation_id, role, text) VALUES (${conv.id}, 'user', ${`Doctor packet for a ${bundle.doctor}`})`;
  const [turn] = await rw`INSERT INTO agent.turns (conversation_id, role, text, lane) VALUES (${conv.id}, 'assistant', '', 'packet') RETURNING id::int AS id`;
  const log = new TurnLog(rw, turn.id, 0.5);
  const gateway = new Gateway((p) => rt.adapter(p), models, rt.guard, log);
  const finish = async (status: "answered" | "failed", text: unknown) =>
    rw`UPDATE agent.turns SET text = ${JSON.stringify(text)}, status = ${status}, cost = ${log.costUsd}, tokens = ${log.tokens} WHERE id = ${turn.id}`;

  const system = render("packet", { doctor: bundle.doctor });
  const data = dataBlock("doctor_packet_bundle", bundle);
  let messages: { role: "user" | "assistant"; content: string }[] = [{ role: "user", content: data }];
  let lastProblems: string[] = [];

  for (let attempt = 1; attempt <= 2; attempt++) {
    let v: PacketText;
    try {
      const out = await gateway.complete({ slot: "strong", system, messages, schema: PacketOutput, maxTokens: 8000, timeoutMs: 240_000, purpose: "doctor_packet" });
      v = out.value;
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      await finish("failed", { error: raw });
      throw new PacketWritingError(`The AI couldn't make the packet: ${shortError(raw, model)}.`);
    }
    const check = checkPacket(v, bundle, days);
    if (check.ok) {
      await finish("answered", v);
      return { text: v, check, attempts: attempt, model, costUsd: log.costUsd };
    }
    lastProblems = check.problems;
    messages = [
      { role: "user", content: data },
      { role: "assistant", content: JSON.stringify(v) },
      { role: "user", content: `The check failed:\n- ${check.problems.join("\n- ")}\nFix these and return the whole JSON again. Use only measure ids, options and numbers from the data. Return JSON only.` }
    ];
  }
  await finish("failed", { problems: lastProblems });
  throw new PacketWritingError(`The AI's packet failed the check twice, so no packet was made (${lastProblems.slice(0, 3).join("; ")}).`);
}
