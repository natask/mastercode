import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { InfoIcon, PlusIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { filesystemEnvironment } from "../../state/filesystem";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");

/** The first `~/.claude_N` (N from 2) that no Claude instance uses and no folder on disk has. */
export function nextClaudeAccountNumber(
  providerInstances: UnifiedSettings["providerInstances"],
  existingHomeNames: ReadonlyArray<string> = [],
): number {
  const taken = new Set<number>();
  for (const name of existingHomeNames) {
    const fromDisk = /^\.claude_(\d+)$/u.exec(name)?.[1];
    if (fromDisk) taken.add(Number(fromDisk));
  }
  for (const [id, instance] of Object.entries(providerInstances ?? {})) {
    if (instance.driver !== CLAUDE_DRIVER_KIND) continue;
    const config = instance.config as { readonly homePath?: unknown } | undefined;
    const home = typeof config?.homePath === "string" ? config.homePath : "";
    const fromHome = /\/\.claude_(\d+)\/?$/u.exec(home)?.[1];
    const fromId = /^claude_(\d+)$/u.exec(id)?.[1];
    for (const value of [fromHome, fromId]) if (value) taken.add(Number(value));
  }
  let next = 2;
  while (taken.has(next)) next += 1;
  return next;
}

export function ClaudeAccountPoolRows({
  environmentId,
  environmentLabel,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [adding, setAdding] = useState(false);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return (
    <>
      <SettingsRow
        id={searchableSetting("add-claude-account").id}
        title={searchableSetting("add-claude-account").title}
        description={gt`Sign in to another Claude account. Claude (auto) runs every thread on one account and moves them all to the next account when it hits a usage limit.`}
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={readOnly || !canManageProviders}
            onClick={() => setAdding(true)}
          >
            <PlusIcon />
            <T>Add Claude account</T>
          </Button>
        }
      />
      {adding ? (
        <AddClaudeAccountDialog
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </>
  );
}

function AddClaudeAccountDialog({
  environmentId,
  environmentLabel,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, "Add Claude account");
  const browseHome = useAtomQueryRunner(filesystemEnvironment.browse, {
    reportFailure: false,
    reportDefect: false,
  });
  const [name, setName] = useState("");
  const [instanceId, setInstanceId] = useState<ProviderInstanceId | null>(null);
  const [pending, setPending] = useState(false);
  const provider = providers?.find((candidate) => candidate.instanceId === instanceId);
  const signedIn = provider?.auth.status === "authenticated";
  const [homePath, setHomePath] = useState<string | null>(null);
  const [listingFailed, setListingFailed] = useState(false);

  const createAccount = async () => {
    if (pending || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    setPending(true);
    // A leftover ~/.claude_N keeps an old sign-in that a new login would replace, so skip it.
    const listing = await browseHome({ environmentId, input: { partialPath: "~/.claude" } });
    if (listing._tag !== "Success") {
      setListingFailed(true);
      setPending(false);
      return;
    }
    const accountNumber = nextClaudeAccountNumber(
      settings.providerInstances,
      listing.value.entries.map((entry) => entry.name),
    );
    const id = ProviderInstanceId.make(`claude_${accountNumber}`);
    const accountName = name.trim() || `Claude ${accountNumber}`;
    const accountHome = `~/.claude_${accountNumber}`;
    const result = await update({
      environmentId,
      input: {
        patch: {
          providerInstances: {
            ...settings.providerInstances,
            [id]: {
              driver: CLAUDE_DRIVER_KIND,
              displayName: accountName,
              enabled: true,
              // The pool reads this account's usage to move threads before a limit.
              usageAccess: "allowed",
              config: { enabled: true, homePath: accountHome, linkSharedHome: true },
            },
          },
        },
      },
    });
    if (result._tag === "Success") {
      setName(accountName);
      setHomePath(accountHome);
      setInstanceId(id);
    }
    setPending(false);
  };

  return (
    <Dialog
      open={!signedIn}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onOpenChangeComplete={(open) => {
        if (!open && signedIn) onClose();
      }}
    >
      <WizardPopup size="wide">
        <WizardHeader
          title={instanceId ? name.trim() : gt`Add Claude account`}
          description={gt`Each account gets its own folder (${{ home: homePath ?? "~/.claude_N" }}) and sign-in. Chat history, settings, skills and plugins are shared with ~/.claude. Master Code reads its usage to skip accounts at their limit.`}
        />
        <WizardPanel>
          <div className="grid gap-3">
            <Alert variant="info" role="note">
              <InfoIcon aria-hidden />
              <AlertDescription>
                <p>
                  <T>
                    Sign in to the other account in a private browser window, or switch accounts on
                    claude.ai first. A window already signed in to claude.ai signs in that account
                    again. Never run /logout in Claude Code: it revokes the saved sign-in.
                  </T>
                </p>
              </AlertDescription>
            </Alert>
            {instanceId ? (
              provider?.setup?.canAuthenticate ? (
                <ProviderAuthenticationSection
                  environmentId={environmentId}
                  environmentLabel={environmentLabel}
                  instanceId={instanceId}
                  provider={provider}
                  readOnly={false}
                />
              ) : (
                <SettingsRow title={gt`Claude account`} description={gt`Preparing sign-in.`} />
              )
            ) : (
              <form
                id="add-claude-account"
                onSubmit={(event) => {
                  event.preventDefault();
                  void createAccount();
                }}
              >
                <SettingsRow
                  title={gt`Account name`}
                  description={gt`Shown in the provider list and on threads that run on it.`}
                  control={
                    <Input
                      aria-label={gt`Account name`}
                      value={name}
                      disabled={pending}
                      placeholder={gt`e.g. Claude 2 or Work`}
                      onChange={(event) => setName(event.target.value)}
                    />
                  }
                />
                {listingFailed ? (
                  <p className="text-xs text-destructive-foreground">
                    <T>Could not check which ~/.claude_N folders exist. Try again.</T>
                  </p>
                ) : null}
              </form>
            )}
          </div>
        </WizardPanel>
        <WizardFooter>
          {instanceId ? (
            <Button variant="outline" onClick={onClose}>
              <T>Finish later</T>
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={pending} onClick={onClose}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" form="add-claude-account" disabled={pending}>
                {pending ? gt`Adding account…` : gt`Continue`}
              </Button>
            </>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
