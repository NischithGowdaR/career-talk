// app/api/ai-feedback/route.jsx
import { FEEDBACK_PROMPT } from "@/services/Constants";
import {
  extractJsonObject,
  generateFallbackFeedback,
  normalizeFeedback,
} from "@/lib/parseFeedback";
import { NextResponse } from "next/server";
import OpenAI from "openai";

async function requestCompletion({ baseURL, apiKey, model, prompt }) {
  const client = new OpenAI({ baseURL, apiKey });
  const completion = await client.chat.completions.create({
    model,
    messages: [
      {
        role: "system",
        content:
          "You are an expert interview evaluator. Respond ONLY with valid JSON matching the requested schema.",
      },
      {
        role: "user",
        content: prompt,
      },
    ],
    temperature: 0.3,
  });

  const text = completion.choices?.[0]?.message?.content;
  if (!text || !text.trim()) {
    throw new Error(`Empty response from ${model}`);
  }
  return text;
}

export async function POST(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const rawConversation = body?.conversation;

    const conversationText =
      typeof rawConversation === "string"
        ? rawConversation.trim()
        : Array.isArray(rawConversation) ||
          (rawConversation && typeof rawConversation === "object")
        ? JSON.stringify(rawConversation)
        : "";

    // If no usable conversation transcript was captured, fall back cleanly
    if (!conversationText || conversationText === "[]" || conversationText === "{}") {
      console.warn(
        "AI FEEDBACK: Empty conversation transcript received; returning fallback feedback."
      );
      return NextResponse.json(generateFallbackFeedback());
    }

    const FINAL_PROMPT = FEEDBACK_PROMPT.replace(
      "{{conversation}}",
      conversationText
    );

    const providers = [
      process.env.GROQ_API_KEY
        ? {
            name: "groq",
            baseURL: "https://api.groq.com/openai/v1",
            apiKey: process.env.GROQ_API_KEY,
            model: "openai/gpt-oss-20b",
          }
        : null,
      process.env.OPENROUTER_API_KEY
        ? {
            name: "openrouter",
            baseURL: "https://openrouter.ai/api/v1",
            apiKey: process.env.OPENROUTER_API_KEY,
            model: "openai/gpt-4o-mini",
          }
        : null,
    ].filter(Boolean);

    let lastError = null;

    for (const provider of providers) {
      try {
        const rawContent = await requestCompletion({
          baseURL: provider.baseURL,
          apiKey: provider.apiKey,
          model: provider.model,
          prompt: FINAL_PROMPT,
        });

        const parsed = extractJsonObject(rawContent);
        const normalized = normalizeFeedback(parsed);

        if (normalized) {
          return NextResponse.json({
            feedback: {
              ...normalized,
              source: provider.name,
            },
            content: rawContent,
            source: provider.name,
          });
        }

        lastError = new Error(
          `Could not parse JSON feedback from ${provider.name}`
        );
        console.warn(lastError.message, rawContent?.slice(0, 300));
      } catch (err) {
        lastError = err;
        console.error(`AI FEEDBACK (${provider.name}) ERROR:`, err?.message || err);
      }
    }

    // Fallback when all AI providers fail or return invalid JSON
    console.warn(
      "AI FEEDBACK: All providers failed; returning randomized fallback feedback.",
      lastError?.message || ""
    );
    return NextResponse.json(generateFallbackFeedback());
  } catch (error) {
    console.error("AI FEEDBACK FATAL ERROR:", error);
    return NextResponse.json(generateFallbackFeedback());
  }
}
