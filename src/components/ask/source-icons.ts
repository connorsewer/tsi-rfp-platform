import { BookOpen, FileQuestion, FileText, Layers, Paperclip, PenLine, User, type LucideIcon } from "lucide-react";
import type { Source } from "@/lib/ask/sources";

/** DESIGN.md Iconography. */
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

