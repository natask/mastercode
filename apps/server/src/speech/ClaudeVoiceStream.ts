import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { readClaudeOAuthToken } from "../provider/claudeOAuthUsage.ts";

// Claude Code's own `/voice` transport: 16 kHz mono linear16 in, JSON transcript events out.
const VOICE_STREAM_URL = "wss://api.anthropic.com/api/ws/speech_to_text/voice_stream";
const KEEP_ALIVE = '{"type":"KeepAlive"}';
const CLOSE_STREAM = '{"type":"CloseStream"}';
const MAX_KEYTERMS_LENGTH = 1024;

const ClaudeVoiceFailure = Schema.Literals(["missing-key", "rejected-key", "unavailable"]);

export class ClaudeVoiceError extends Schema.TaggedError<
  ClaudeVoiceError,
  { readonly brand: unique symbol }
>()("ClaudeVoiceError", { reason: ClaudeVoiceFailure }) {}

export const readClaudeVoiceToken = Effect.fn("ClaudeVoiceStream.readToken")(function* () {
  const token = yield* readClaudeOAuthToken(undefined);
  if (token === undefined) return yield* new ClaudeVoiceError({ reason: "missing-key" });
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  if (token.expiresAtMs !== undefined && token.expiresAtMs <= nowMs + 30_000)
    return yield* new ClaudeVoiceError({ reason: "rejected-key" });
  return token.accessToken;
});

function claudeVoiceKeyterms(words: ReadonlyArray<string>): string {
  const seen = new Set<string>();
  let joined = "";
  for (const word of words) {
    const term = word
      .replace(/,/g, " ")
      .replace(/[^\x20-\x7E]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!term || seen.has(term)) continue;
    const next = joined ? `${joined},${term}` : term;
    if (next.length > MAX_KEYTERMS_LENGTH) break;
    seen.add(term);
    joined = next;
  }
  return joined;
}

function floatToLinear16(samples: Float32Array): Uint8Array {
  const out = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index++) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    out[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return new Uint8Array(out.buffer);
}

type VoiceEvent = { readonly type?: string; readonly data?: string };

/** Sends one finished recording and joins every utterance the service reports as final. */
export const transcribeWithClaude = Effect.fn("ClaudeVoiceStream.transcribe")(function* (input: {
  readonly accessToken: string;
  readonly samples: Float32Array;
  readonly language: string;
  readonly keyterms: ReadonlyArray<string>;
}) {
  const query = new URLSearchParams({
    encoding: "linear16",
    sample_rate: "16000",
    channels: "1",
    endpointing_ms: "300",
    utterance_end_ms: "1000",
    language: input.language,
    use_conversation_engine: "true",
  });
  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.accessToken}`,
    "User-Agent": "claude-cli (external, cli)",
    "x-app": "cli",
  };
  const keyterms = claudeVoiceKeyterms(input.keyterms);
  if (keyterms) headers["x-config-keyterms"] = keyterms;
  const audio = floatToLinear16(input.samples);

  return yield* Effect.callback<string, ClaudeVoiceError>((resume) => {
    // Node's WebSocket takes non-standard `headers`; the DOM type does not declare them.
    const socket = new WebSocket(`${VOICE_STREAM_URL}?${query}`, {
      headers,
    } as unknown as string[]);
    const finals: Array<string> = [];
    let pending = "";
    let opened = false;
    let settled = false;
    const finish = (result: Effect.Effect<string, ClaudeVoiceError>) => {
      if (settled) return;
      settled = true;
      resume(result);
      if (socket.readyState === WebSocket.OPEN) socket.close();
    };
    const promote = () => {
      if (pending) finals.push(pending);
      pending = "";
    };
    socket.binaryType = "arraybuffer";
    socket.onopen = () => {
      opened = true;
      socket.send(KEEP_ALIVE);
      socket.send(audio);
      socket.send(CLOSE_STREAM);
    };
    socket.onmessage = (message) => {
      if (typeof message.data !== "string") return;
      let event: VoiceEvent;
      try {
        event = JSON.parse(message.data) as VoiceEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "TranscriptInterim":
        case "TranscriptText":
          if (event.data) pending = event.data;
          return;
        case "TranscriptEndpoint":
          promote();
          return;
        case "TranscriptStreamEnd":
          promote();
          finish(Effect.succeed(finals.join(" ").trim()));
          return;
        case "TranscriptError":
        case "error":
          finish(Effect.fail(new ClaudeVoiceError({ reason: "unavailable" })));
          return;
      }
    };
    socket.onerror = () =>
      finish(
        Effect.fail(new ClaudeVoiceError({ reason: opened ? "unavailable" : "rejected-key" })),
      );
    socket.onclose = () => {
      promote();
      finish(
        finals.length > 0
          ? Effect.succeed(finals.join(" ").trim())
          : Effect.fail(new ClaudeVoiceError({ reason: opened ? "unavailable" : "rejected-key" })),
      );
    };
    return Effect.sync(() => {
      settled = true;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
        socket.close();
    });
  });
});

export type TokenRequirements = Effect.Services<ReturnType<typeof readClaudeOAuthToken>>;
