import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { usePrimaryEnvironmentId } from "../../state/environments";

const OWNER_KEY = "desktop:global-dictation";
const EMPTY_DRAFT = { text: "", selection: { start: 0, end: 0 } };

/**
 * Records for the system-wide backslash key and hands the transcript back to the desktop
 * shell, which pastes it into whichever app had focus. Uses the Voice settings destination.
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
          void bridge.deliver({ text, submit: event.submit });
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
