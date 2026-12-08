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
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");

/** The first `~/.claude_N` (N from 2) that no Claude instance uses yet. */
export function nextClaudeAccountNumber(
  providerInstances: UnifiedSettings["providerInstances"],
): number {
  const taken = new Set<number>();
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
  switchPercent,
  onSwitchPercentChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
  readonly switchPercent: number;
  readonly onSwitchPercentChange: (percent: number, options: { onFailed: () => void }) => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [adding, setAdding] = useState(false);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  return (
    <>
      <SettingsRow
        id={searchableSetting("claude-account-switch-threshold").id}
        title={searchableSetting("claude-account-switch-threshold").title}
        description={gt`Claude (auto) sends new turns to another account once an account's 5-hour or weekly limit reaches this percent.`}
        control={
          <div
            inert={readOnly}
            className={readOnly ? "flex items-center gap-2 opacity-50" : "flex items-center gap-2"}
          >
            <IntervalSecondsField
              labels={{
                decrease: gt`Lower the switch threshold`,
                input: gt`Switch threshold in percent`,
                increase: gt`Raise the switch threshold`,
              }}
              value={switchPercent}
              min={50}
              step={5}
              onCommit={(percent, options) =>
                onSwitchPercentChange(Math.min(100, percent), options)
              }
            />
            <span className="text-xs text-muted-foreground">%</span>
          </div>
        }
      />
      <SettingsRow
        id={searchableSetting("add-claude-account").id}
        title={searchableSetting("add-claude-account").title}
        description={gt`Sign in to another Claude account. It shares chat history and setup with your main account, so Claude (auto) can move threads to it.`}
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
  const [accountNumber] = useState(() => nextClaudeAccountNumber(settings.providerInstances));
  const [name, setName] = useState(`Claude ${accountNumber}`);
  const [instanceId, setInstanceId] = useState<ProviderInstanceId | null>(null);
  const [pending, setPending] = useState(false);
  const provider = providers?.find((candidate) => candidate.instanceId === instanceId);
  const signedIn = provider?.auth.status === "authenticated";
  const homePath = `~/.claude_${accountNumber}`;

  const createAccount = async () => {
    if (pending || !name.trim() || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    setPending(true);
    // nextClaudeAccountNumber skips numbers any instance id or home already uses.
    const id = ProviderInstanceId.make(`claude_${accountNumber}`);
    const result = await update({
      environmentId,
      input: {
        patch: {
          providerInstances: {
            ...settings.providerInstances,
            [id]: {
              driver: CLAUDE_DRIVER_KIND,
              displayName: name.trim(),
              enabled: true,
              // The pool reads this account's usage to move threads before a limit.
              usageAccess: "allowed",
              config: { enabled: true, homePath, linkSharedHome: true },
            },
          },
        },
      },
    });
    if (result._tag === "Success") setInstanceId(id);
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
          description={gt`Each account has its own sign-in in ${{ home: homePath }}. Chat history, settings, skills and plugins are shared with ~/.claude. T3 Code reads its usage to pick an account with room.`}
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
                      onChange={(event) => setName(event.target.value)}
                    />
                  }
                />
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
              <Button type="submit" form="add-claude-account" disabled={pending || !name.trim()}>
                {pending ? gt`Adding account…` : gt`Continue`}
              </Button>
            </>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
