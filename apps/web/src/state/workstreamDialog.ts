import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { workstreamEnvironment } from "./workstreams";

/** Which thread the Move to workstream dialog is open for. */
export const workstreamDialogAtom = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);

export function openWorkstreamDialog(thread: ScopedThreadRef) {
  appAtomRegistry.set(workstreamDialogAtom, thread);
}

export function closeWorkstreamDialog() {
  appAtomRegistry.set(workstreamDialogAtom, null);
}

export function readCanLinkWorkstream(environmentId: EnvironmentId) {
  return appAtomRegistry.get(workstreamEnvironment.linkThread.permissionAtom(environmentId));
}
