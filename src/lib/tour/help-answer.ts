import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { helpAnswererTask } from "@/lib/ai-gateway/tasks/help-answerer";
import { HELP_TOPICS, helpTopics, type HelpTopic } from "./help";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { TOUR_CHAPTERS } from "./steps";

export interface HowAnswer {
  answer: string;
  topic: Pick<HelpTopic, "id" | "q" | "href"> | null;
}

/**
 * D-134. One AI read of a "How do I…" question against the help topics and the tour's cards
 * (AI-TASK-030). A topic id the model made up is dropped. Throws what the gateway throws.
 */
export async function answerHow(gateway: Pick<AiGateway, "generate">, question: string, correlation_id: string): Promise<HowAnswer> {
  const run = await gateway.generate(
    helpAnswererTask,
    {
      question: { source_object_type: "question", source_object_id: "question", text: question.slice(0, 300) },
      topics: HELP_TOPICS.map((t) => ({ id: t.id, question: `How do I ${t.q}?`, answer: t.a })),
      pages: TOUR_CHAPTERS.flatMap((c) => c.steps.map((s) => ({ title: `${c.title} › ${s.title}`, text: s.body }))),
    },
    { rfp_id: null, correlation_id },
  );
  if (run.output.status !== "ok" || !run.output.result) return { answer: "The app's help does not cover that yet. Press ? for the keys on this page, or ask your team lead.", topic: null };
  // D-636: the model reads every topic (its stored replays stay valid); a topic hidden with the team features is not offered as the way.
  const topic = helpTopics(teamFeaturesOn()).find((t) => t.id === run.output.result!.topic_id) ?? null;
  return { answer: run.output.result.answer.trim(), topic: topic && { id: topic.id, q: topic.q, href: topic.href } };
}
