import { BookOpen, FileQuestion, FileText, Layers, Paperclip, PenLine, User, type LucideIcon } from "lucide-react";
import type { Source } from "@/lib/ask/sources";

/** One icon per kind of source (DESIGN.md Iconography), the rail's own where the kind is a place. */
export const KIND_ICON: Record<Exclude<Source, { kind: "missing" }>["kind"], LucideIcon> = {
  page: FileText,
  rfp: Layers,
  question: FileQuestion,
  answer: PenLine,
  entry: BookOpen,
  fact: BookOpen,
  file: Paperclip,
  person: User,
};

