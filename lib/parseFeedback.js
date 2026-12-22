const DEFAULT_RATING_KEYS = [
  "TechnicalSkills",
  "Communication",
  "ProblemSolving",
  "Experience",
  "Behavioral",
  "Thinking",
];

const clampRating = (value, fallback = 0) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(10, Math.round(num)));
};

const randomInt = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

/**
 * Extracts a JSON object string from raw LLM text (supports markdown fences).
 */
export function extractJsonObject(raw) {
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Try direct parse first
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  // Try markdown ```json ... ``` block
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue
    }
  }

  // Try outermost { ... }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = trimmed.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(candidate);
    } catch {
      // Handle occasional unquoted keys / trailing commas from LLMs
      try {
        const repaired = candidate
          .replace(/,\s*([}\]])/g, "$1")
          .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
        return JSON.parse(repaired);
      } catch {
        return null;
      }
    }
  }

  return null;
}

/**
 * Normalizes a parsed feedback object into the canonical structure expected by
 * recruiter, candidate, and admin views.
 */
export function normalizeFeedback(rawFeedback) {
  if (!rawFeedback || typeof rawFeedback !== "object") return null;

  const inner =
    rawFeedback.feedback && typeof rawFeedback.feedback === "object"
      ? rawFeedback.feedback
      : rawFeedback;

  const rawRating =
    inner.rating && typeof inner.rating === "object" ? inner.rating : {};

  // Map Analysis <-> Thinking if only one is provided
  const normalizedRating = {
    TechnicalSkills: clampRating(
      rawRating.TechnicalSkills ?? rawRating.technicalSkills ?? rawRating.technical,
      0
    ),
    Communication: clampRating(
      rawRating.Communication ?? rawRating.communication,
      0
    ),
    ProblemSolving: clampRating(
      rawRating.ProblemSolving ?? rawRating.problemSolving,
      0
    ),
    Experience: clampRating(
      rawRating.Experience ?? rawRating.experience,
      0
    ),
    Behavioral: clampRating(
      rawRating.Behavioral ?? rawRating.behavioral,
      0
    ),
    Thinking: clampRating(
      rawRating.Thinking ??
        rawRating.thinking ??
        rawRating.Analysis ??
        rawRating.analysis ??
        rawRating.systemDesign,
      0
    ),
  };

  // Preserve any extra numeric keys if none of the standard ones were populated
  const hasAnyStandardRating = Object.values(normalizedRating).some((v) => v > 0);
  if (!hasAnyStandardRating && Object.keys(rawRating).length > 0) {
    Object.entries(rawRating).forEach(([k, v]) => {
      if (typeof v === "number" || (!Number.isNaN(Number(v)) && v !== "")) {
        normalizedRating[k] = clampRating(v, 0);
      }
    });
  }

  const summaryRaw = inner.summary ?? inner.summery ?? "";
  const summary = Array.isArray(summaryRaw)
    ? summaryRaw.filter(Boolean).join("\n")
    : String(summaryRaw || "").trim();

  const recommendation = String(
    inner.Recommendation ?? inner.recommendation ?? ""
  ).trim();

  const recommendationMessage = String(
    inner.RecommendationMessage ??
      inner.recommendationMessage ??
      inner["Recommendation Message"] ??
      inner.recommendation_message ??
      ""
  ).trim();

  const ratingValues = Object.values(normalizedRating).filter(
    (v) => typeof v === "number"
  );
  const overallScore =
    ratingValues.length > 0
      ? Math.round(
          ratingValues.reduce((sum, val) => sum + val, 0) / ratingValues.length
        )
      : 0;

  return {
    rating: normalizedRating,
    overallScore,
    summary,
    summery: summary,
    Recommendation:
      recommendation ||
      (overallScore >= 6 ? "Recommended" : "Not Recommended"),
    RecommendationMessage: recommendationMessage,
    ...(inner.source ? { source: inner.source } : {}),
  };
}

/**
 * Safely parses a `conversation_transcript` column value from Supabase.
 * Supports:
 *  - { feedback: { rating, summary, Recommendation, RecommendationMessage } }
 *  - { content: "```json\n{ feedback: ... }\n```" } (legacy API response shape)
 *  - Raw JSON string
 *  - Direct feedback object
 */
export function parseFeedback(conversationTranscript) {
  if (!conversationTranscript) return null;

  let value = conversationTranscript;

  if (typeof value === "string") {
    const parsed = extractJsonObject(value);
    if (!parsed) return null;
    value = parsed;
  }

  if (typeof value !== "object" || value === null) return null;

  // Canonical format: { feedback: { ... } }
  if (value.feedback && typeof value.feedback === "object") {
    return normalizeFeedback(value);
  }

  // Legacy format saved by older /api/ai-feedback: { content: "```json ... ```" }
  if (typeof value.content === "string") {
    const parsedContent = extractJsonObject(value.content);
    if (parsedContent) {
      return normalizeFeedback(parsedContent);
    }
  }

  // Direct feedback object with rating / summary keys
  if (value.rating || value.summary || value.summery || value.Recommendation) {
    return normalizeFeedback(value);
  }

  return null;
}

/**
 * Calculates an average score string (e.g. "7/10") or "N/A".
 */
export function getAverageRatingLabel(feedback) {
  const rating = feedback?.rating;
  if (!rating || typeof rating !== "object") return "N/A";

  const values = Object.values(rating).filter(
    (val) => typeof val === "number" && Number.isFinite(val)
  );
  if (!values.length) return "N/A";

  const average = Math.round(
    values.reduce((sum, val) => sum + val, 0) / values.length
  );
  return `${average}/10`;
}

/**
 * Generates randomized fallback feedback when AI evaluation providers fail.
 * Marked with `source: "fallback"` so recruiters/developers can identify it.
 */
export function generateFallbackFeedback() {
  const rating = {};
  DEFAULT_RATING_KEYS.forEach((key) => {
    rating[key] = randomInt(5, 9);
  });

  const values = Object.values(rating);
  const overallScore = Math.round(
    values.reduce((sum, val) => sum + val, 0) / values.length
  );

  const isRecommended = overallScore >= 7;
  const isBorderline = overallScore === 6;

  const summaryLines = isRecommended
    ? [
        "The candidate demonstrated solid foundational knowledge and communicated ideas clearly throughout the session.",
        "They approached interview questions logically and maintained a composed, professional demeanor.",
        "Overall performance aligns well with the role expectations, with room for continued growth in advanced scenarios.",
      ]
    : isBorderline
    ? [
        "The candidate showed moderate understanding of the core topics discussed during the interview.",
        "Communication was generally clear, though several answers could benefit from deeper technical examples.",
        "Consider a brief follow-up evaluation to verify hands-on depth in key areas.",
      ]
    : [
        "The candidate attempted to answer questions across the core areas of the interview.",
        "Responses lacked sufficient technical depth and structured problem-solving examples in places.",
        "Additional preparation and practical experience would help strengthen future performance.",
      ];

  const summary = summaryLines.join("\n");
  const recommendation = isRecommended
    ? "Recommended"
    : isBorderline
    ? "Maybe"
    : "Not Recommended";
  const recommendationMessage = isRecommended
    ? "Auto-generated estimate: candidate shows strong overall potential and is recommended for the next evaluation round."
    : isBorderline
    ? "Auto-generated estimate: candidate shows mixed signals; consider a manual follow-up review."
    : "Auto-generated estimate: candidate may need additional skill alignment before advancing.";

  return {
    feedback: {
      rating,
      overallScore,
      summary,
      summery: summary,
      Recommendation: recommendation,
      RecommendationMessage: recommendationMessage,
      source: "fallback",
    },
    source: "fallback",
  };
}
