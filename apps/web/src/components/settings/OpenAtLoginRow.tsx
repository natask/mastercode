import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

/** Desktop only; hidden where the OS has no login items Electron can manage. */
export function OpenAtLoginRow() {
  const gt = useGT();
  const bridge = window.desktopBridge;
  const [openAtLogin, setOpenAtLogin] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the OS login item list through the desktop bridge
  useEffect(() => {
    let current = true;
    void bridge
      ?.getOpenAtLogin()
      .then((value) => {
        if (current) setOpenAtLogin(value);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [bridge]);
  if (!bridge || openAtLogin === null) return null;
  return (
    <SettingsRow
      title={gt`Open at login`}
      description={gt`Start Master App when you log in, so other devices can reach this computer after a restart.`}
      status={error ? <span className="block text-destructive">{error}</span> : null}
      control={
        <Switch
          checked={openAtLogin}
          onCheckedChange={(checked) => {
            setError(null);
            bridge
              .setOpenAtLogin(Boolean(checked))
              .then((value) => setOpenAtLogin(value))
              .catch((cause: unknown) =>
                setError(thrownErrorMessage(cause, m) ?? gt`Could not change the login item.`),
              );
          }}
          aria-label={gt`Open at login`}
        />
      }
    />
  );
}
