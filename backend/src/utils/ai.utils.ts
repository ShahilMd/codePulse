import { GoogleGenAI } from "@google/genai";
import { OpenAI } from "openai";
import { wrapGoogleGenAI, wrapOpenAI } from "neatlogs";
import {
  ConversationSummarySchema,
  type ConversationSummary,
  type GeminiTurn,
  type MessageType,
  type OpenaiFunctionCall,
  type OpenaiFunctionCallOutput,
  type OpenaiTurn,
  type OpenRouterTurn,
  type providers,
} from "../types";
import { SUMMARIZING_PROMPT } from "../prompts/summarize-prompt";
import { zodTextFormat } from "openai/helpers/zod";
import { openrouterClient } from "../ai-providers/openrouter/client";
import { DEFAULT_MODELS } from "../ai-providers/models";

// built lazily so importing this module never demands every provider key up front
let openai: OpenAI | null = null;
let client: GoogleGenAI | null = null;

function openaiClient() {
  if (!openai) openai = wrapOpenAI(new OpenAI());
  return openai;
}

function geminiClient(): GoogleGenAI {
  if (!client) {
    client = wrapGoogleGenAI(new GoogleGenAI({})) as unknown as GoogleGenAI;
  }
  return client;
}

export const MAX_SESSION_MESSAGES = 30;
export const KEEP_RECENT_MESSAGES = 8;

function parseSummary(raw: string): ConversationSummary {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    const parsed = ConversationSummarySchema.safeParse(JSON.parse(cleaned));
    if (parsed.success) return parsed.data;
  } catch {
    // not JSON (or the wrong shape) - fall back to the raw text
  }

  return { summary: raw.trim(), keyPoints: [], currentTask: "" };
}

function formatSummary(summary: ConversationSummary): string {
  const sections: string[] = [];

  if (summary.summary.trim()) sections.push(`Summary:\n${summary.summary.trim()}`);

  if (summary.keyPoints.length > 0) {
    sections.push(`Key points:\n${summary.keyPoints.map((point) => `- ${point}`).join("\n")}`);
  }

  if (summary.currentTask.trim()) sections.push(`Current task: ${summary.currentTask.trim()}`);

  return sections.join("\n\n") || "No summary available.";
}

function summaryMessage(raw: string): MessageType {
  const summary = formatSummary(parseSummary(raw));
  const content = `Earlier conversation summary:\n\n${summary}`;

  return {
    gemini: [{ role: "model", parts: [{ text: content }] }],
    openai: [{ role: "system", content }],
    openrouter: [{ role: "user", content }],
  };
}

function isGeminiFunctionResponseTurn(turn: GeminiTurn | undefined): boolean {
  return (
    !!turn &&
    turn.role === "user" &&
    turn.parts.length > 0 &&
    turn.parts.every((part) => "functionResponse" in part)
  );
}

function isGeminiTextUserTurn(turn: GeminiTurn | undefined): boolean {
  return (
    !!turn &&
    turn.role === "user" &&
    turn.parts.some((part) => typeof part.text === "string" && !("functionResponse" in part))
  );
}

function isOpenAiCall(item: OpenaiTurn): item is OpenaiFunctionCall {
  return "type" in item && item.type === "function_call";
}

function isOpenAiOutput(item: OpenaiTurn): item is OpenaiFunctionCallOutput {
  return "type" in item && item.type === "function_call_output";
}

function isOpenAiUser(item: OpenaiTurn): boolean {
  return !("type" in item) && item.role === "user";
}

/**
 * Keep the last ~keep messages, starting at a clean user turn and ending on a
 * complete turn, so every provider's native history stays valid after trimming.
 */
function trimRecentMessages(sessionMessages: MessageType, keep: number): MessageType {
  const maxKeep = Math.max(1, Math.floor(keep));

  // OpenRouter (chat completions)
  let orStart = Math.max(0, sessionMessages.openrouter.length - maxKeep);
  while (orStart < sessionMessages.openrouter.length) {
    if (sessionMessages.openrouter[orStart]?.role === "user") break;
    orStart++;
  }
  const openrouter: OpenRouterTurn[] = sessionMessages.openrouter.slice(orStart);
  while (openrouter.length > 0) {
    const last = openrouter[openrouter.length - 1]!;
    if (last.role === "tool") {
      // Drop a trailing tool exchange (its model response never arrived).
      let assistantIndex = openrouter.length - 1;
      while (assistantIndex >= 0 && openrouter[assistantIndex]?.role === "tool") {
        assistantIndex--;
      }
      const assistant = openrouter[assistantIndex];
      if (assistant?.role === "assistant" && assistant.tool_calls?.length) {
        openrouter.splice(assistantIndex);
      } else {
        openrouter.splice(assistantIndex + 1);
      }
      continue;
    }
    if (last.role === "assistant" && last.tool_calls?.length) {
      openrouter.pop();
      continue;
    }
    break;
  }

  // OpenAI Responses API
  let oaStart = Math.max(0, sessionMessages.openai.length - maxKeep);
  while (oaStart < sessionMessages.openai.length) {
    if (isOpenAiUser(sessionMessages.openai[oaStart]!)) break;
    oaStart++;
  }
  const openai: OpenaiTurn[] = sessionMessages.openai.slice(oaStart);
  while (openai.length > 0) {
    const last = openai[openai.length - 1]!;
    if (isOpenAiOutput(last)) {
      let outputStart = openai.length - 1;
      while (outputStart >= 0 && isOpenAiOutput(openai[outputStart]!)) outputStart--;
      let callStart = outputStart;
      while (callStart >= 0 && isOpenAiCall(openai[callStart]!)) callStart--;
      if (openai.slice(callStart + 1, outputStart + 1).some(isOpenAiCall)) {
        openai.splice(callStart + 1);
      } else {
        openai.splice(outputStart + 1);
      }
      continue;
    }
    if (isOpenAiCall(last)) {
      openai.pop();
      continue;
    }
    break;
  }

  // Gemini (requires alternating user/model; tool calls and responses form one round trip)
  let gmStart = Math.max(0, sessionMessages.gemini.length - maxKeep);
  while (gmStart < sessionMessages.gemini.length) {
    if (isGeminiTextUserTurn(sessionMessages.gemini[gmStart])) break;
    gmStart++;
  }
  const gemini: GeminiTurn[] = sessionMessages.gemini.slice(gmStart);
  while (gemini.length > 0) {
    const last = gemini[gemini.length - 1]!;
    const hasCalls = last.role === "model" && last.parts.some((part) => "functionCall" in part);
    if (hasCalls) {
      gemini.pop();
      continue;
    }
    if (isGeminiFunctionResponseTurn(last)) {
      const previous = gemini[gemini.length - 2];
      const previousHasCalls =
        previous?.role === "model" && previous.parts.some((part) => "functionCall" in part);
      if (previousHasCalls) gemini.splice(gemini.length - 2);
      else gemini.splice(gemini.length - 1);
      continue;
    }
    break;
  }

  return { gemini, openai, openrouter };
}

/** Keep the summary plus the most recent complete turns so switching providers keeps context. */
export function trimSessionMessages(
  sessionMessages: MessageType,
  keep: number = KEEP_RECENT_MESSAGES
): MessageType {
  return trimRecentMessages(sessionMessages, keep);
}

export async function compactMessages(
  sessionMessages: MessageType,
  userSpecifiedProvider: providers,
  model?: string
): Promise<MessageType> {
  const summary = await getSummary(sessionMessages, userSpecifiedProvider, model);
  const recent = trimRecentMessages(sessionMessages, KEEP_RECENT_MESSAGES);

  return {
    gemini: [...summary.gemini, ...recent.gemini],
    openai: [...summary.openai, ...recent.openai],
    openrouter: [...summary.openrouter, ...recent.openrouter],
  };
}

export async function getSummary(
  sessionMessages: MessageType,
  userSpecifiedProvider: providers,
  model?: string
): Promise<MessageType> {

  if (userSpecifiedProvider === "gemini") {
    const res = await geminiClient().models.generateContent({
      contents: sessionMessages.gemini,
      model: model ?? DEFAULT_MODELS.gemini,
      config: {
        systemInstruction: SUMMARIZING_PROMPT,
        responseMimeType: "application/json",
        responseSchema: {
          type: "object",

          properties: {
            summary: {
              type: "string",
              description: "A concise summary of the conversation so far"
            },

            keyPoints: {
              type: "array",
              description: "Important facts, decisions, and context from the conversation",
              items: {
                type: "string"
              }
            },

            currentTask: {
              type: "string",
              description: "The task or problem the user is currently working on"
            }
          },

          required: [
            "summary",
            "keyPoints",
            "currentTask"
          ]
        }
      }
    });

    const rawSummary = res?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    return summaryMessage(rawSummary);
  } else if (userSpecifiedProvider === "openai") {
    const res = await openaiClient().responses.parse({
      input: [
        {
          role: "system",
          content: SUMMARIZING_PROMPT
        },
        ...sessionMessages.openai
      ],
      model: model ?? DEFAULT_MODELS.openai,
      text: {
        format: zodTextFormat(
          ConversationSummarySchema,
          "conversation_summary"
        ),
      },
    });

    return summaryMessage(res.output_parsed ? JSON.stringify(res.output_parsed) : "");
  } else if (userSpecifiedProvider === "openrouter") {
    // free endpoints rarely support structured outputs, so ask for bare JSON
    // and parse it leniently
    const response = await openrouterClient().chat.completions.create({
      model: model ?? DEFAULT_MODELS.openrouter,
      messages: [
        {
          role: "system",
          content: `${SUMMARIZING_PROMPT}\n\nRespond with ONLY a JSON object shaped like {"summary": string, "keyPoints": string[], "currentTask": string}.`
        },
        ...sessionMessages.openrouter
      ]
    });

    const raw = response.choices[0]?.message?.content ?? "";

    return summaryMessage(raw);
  } else {
    return {
      gemini: [],
      openai: [],
      openrouter: []
    };
  }
};

export async function transcribe(fileName: string) {
  const response = await fetch("http://localhost:8000/transcribe", {
    method: "POST",
    body: JSON.stringify({ fileName })
  })

  const data = (await response.json()) as { content?: string };

  console.log("RESPONSE FROM LOCAL_STT", data);

  return data?.content ?? "";

  // const transcription = await openai.audio.transcriptions.create({
  //   file: fs.createReadStream(fileName),
  //   model: 'whisper-1',
  // });

  // return transcription.text;
}


export async function transcribeAudioChunk(
  audio: Buffer
) {
  const response = await fetch(
    "http://localhost:8000/transcribe-chunk",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
      },
      body: new Uint8Array(audio),
    }
  );

  if (!response.ok) {
    throw new Error(
      `STT request failed: ${response.status}`
    );
  }

  return await response.json();
}
