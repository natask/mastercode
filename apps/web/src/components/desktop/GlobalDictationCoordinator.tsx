import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  MessageId,
  ThreadId,
  type UploadChatImageAttachment,
  WS_METHODS,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { workstreamEnvironment } from "../../state/workstreams";
import { toastManager } from "../ui/toast";

const OWNER_KEY = "desktop:global-dictation";
const EMPTY_DRAFT = { text: "", selection: { start: 0, end: 0 } };
// Saying "Master, ..." first sends the rest to the Inbox agent instead of typing it.
const AGENT_PREFIX = /^\s*master\b[\s,.:;!?-]*/i;

const persistAttachments = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:inbox:persist-snap-shot",
  tag: WS_METHODS.assetsPersistChatAttachments,
});

/** The command after a leading "Master", or null when the transcript is plain dictation. */
function agentCommand(transcript: string): string | null {
  const match = AGENT_PREFIX.exec(transcript);
  if (!match) return null;
  const rest = transcript.slice(match[0].length).trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : null;
}

/**
 * Records for the system-wide backslash key and hands the transcript back to the desktop
 * shell, which pastes it into whichever app had focus. Uses the Voice settings destination.
 * A transcript that starts with "Master" goes to the Inbox with a SnapShot of that app instead.
 */
export function GlobalDictationCoordinator() {
  const environmentId = usePrimaryEnvironmentId();
  const bridge = window.desktopBridge?.globalDictation;
  if (!bridge || !environmentId) return null;
  return <GlobalDictationListener environmentId={environmentId} bridge={bridge} />;
}

function GlobalDictationListener({
  environmentId,
  bridge,
}: {
  readonly environmentId: EnvironmentId;
  readonly bridge: NonNullable<NonNullable<typeof window.desktopBridge>["globalDictation"]>;
}) {
  const gt = useGT();
  const draft = useRef(EMPTY_DRAFT);
  const persist = useAtomCommand(persistAttachments, { reportFailure: false });
  const capture = useAtomCommand(workstreamEnvironment.capture, { reportFailure: false });

  const sendToInbox = async (text: string) => {
    const snapShot = await bridge.snapShot().catch(() => null);
    const threadId = ThreadId.make(randomUUID());
    const messageId = MessageId.make(randomUUID());
    let attachments: Awaited<ReturnType<typeof persist>> | null = null;
    if (snapShot) {
      const upload: UploadChatImageAttachment = {
        type: "image",
        name: `window-${snapShot.capturedAt.replaceAll(":", "-")}.png`,
        mimeType: "image/png",
        sizeBytes: snapShot.sizeBytes,
        dataUrl: snapShot.dataUrl,
        source: {
          kind: "snap-shot",
          capturedAt: snapShot.capturedAt,
          appName: snapShot.appName.slice(0, 255) || "Window",
          windowTitle: snapShot.windowTitle.slice(0, 1_000),
        },
      };
      attachments = await persist({
        environmentId,
        input: { threadId, messageId, attachments: [upload] },
      });
    }
    const drafts = useComposerDraftStore.getState();
    const modelSelection =
      drafts.stickyActiveProvider === null
        ? undefined
        : drafts.stickyModelSelectionByProvider[drafts.stickyActiveProvider];
    const result = await capture({
      environmentId,
      input: {
        text,
        threadId,
        messageId,
        ...(attachments?._tag === "Success" ? { attachments: attachments.value.attachments } : {}),
        ...(modelSelection ? { modelSelection } : {}),
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not send to the Inbox`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Sent to the Inbox` });
  };
  const speech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey: OWNER_KEY,
    offerSetup: false,
    presented: false,
    label: gt`Dictation`,
    readDraft: () => draft.current,
    commitDraft: (text, selection) => {
      draft.current = { text, selection };
    },
  });

  const handle = useStableCallback((event: Parameters<Parameters<typeof bridge.onEvent>[0]>[0]) => {
    switch (event.type) {
      case "start":
        draft.current = EMPTY_DRAFT;
        void speech.start();
        return;
      case "stop":
        speech.submitAfterDictation((text) => {
          draft.current = EMPTY_DRAFT;
          const command = agentCommand(text);
          if (command) void sendToInbox(command);
          else void bridge.deliver({ text, submit: event.submit });
        });
        return;
      case "cancel":
        speech.cancel();
        draft.current = EMPTY_DRAFT;
        return;
      case "unavailable":
        return;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop shell's global key events for this window's lifetime
  useEffect(() => bridge.onEvent(handle), [bridge, handle]);
  return null;
}
