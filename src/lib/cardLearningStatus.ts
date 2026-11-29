// Display-only learning stages: never change review scores, mastery thresholds,
// existing Struggling flags, or offline queue behavior.
type Direction = { pass?: number | null; total?: number | null; percent?: number | null } | null;
export type LearningStatus = "new" | "learning" | "familiar" | "mastered";
export type CardWithLearningScores = {
  scores?: { jp_to_en?: Direction; en_to_jp?: Direction } | null;
};

export function getCardLearningStatus(card: CardWithLearningScores): LearningStatus {
  const jp = card.scores?.jp_to_en;
  const en = card.scores?.en_to_jp;
  const directions = [jp, en];
  // Mastered is intentionally the SAME bar already in FlashKado: either
  // Recognition or Recall has >=5 passes and >=70% accuracy.
  if (directions.some(s => (s?.pass ?? 0) >= 5 && (s?.percent ?? 0) >= 70)) return "mastered";
  if (directions.some(s => (s?.pass ?? 0) >= 3 && (s?.percent ?? 0) >= 70)) return "familiar";
  if (directions.every(s => (s?.total ?? 0) === 0)) return "new";
  return "learning";
}

export const LEARNING_STATUS_STYLE: Record<LearningStatus, string> = {
  new: "bg-slate-100 text-slate-600 border-slate-200",
  learning: "bg-amber-50 text-amber-700 border-amber-200",
  familiar: "bg-indigo-50 text-indigo-700 border-indigo-200",
  mastered: "bg-emerald-50 text-emerald-700 border-emerald-200",
};

export const LEARNING_STATUS_LABEL: Record<LearningStatus, string> = {
  new: "New", learning: "Learning", familiar: "Familiar", mastered: "Mastered",
};
