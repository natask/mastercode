# Local signing

Master App builds are unsigned. Sign every build with the same self-signed
"Personal" certificate so the app keeps one identity across rebuilds.

A self-signed app has no Apple team ID, so macOS Keychain pins each build by its
cdhash and asks for the password after every rebuild, whatever the certificate.
That is why the desktop app runs Chromium with `use-mock-keychain` on macOS: the
"t3code Safe Storage" key never touches Keychain, so no build prompts. The cost:
data the desktop encrypts with safeStorage (saved remote environment secrets)
is only obfuscated on disk, and secrets saved by a build before this change no
longer decrypt, so saved remote environments need pairing again.

## Install a build

Run this from the repository root:

```bash
scripts/install-mastercode.sh
```

It builds the app, signs it with "Personal", installs it to
/Applications and opens it. Pass `--skip-build` to install the last build.

## Update automatically

```bash
scripts/mastercode-autoupdate-agent.sh install
```

This adds a LaunchAgent that watches the local `main` branch. When `main` has
been still for five minutes and differs from the installed build, it builds
from a clean checkout at `~/mastercode-release` (never the working tree of
`~/mastercode`), signs with "Personal" and swaps the app. It reopens the app
only if it was open. User data in `~/.t3/userdata` stays as is. A running
agent's turn stops when the app quits for the swap.

Pause with `touch ~/Library/Application\ Support/Master\ App\ Updater/hold`;
turn it off with `scripts/mastercode-autoupdate-agent.sh uninstall`. Log:
`~/Library/Logs/mastercode-autoupdate.log`. A failed build is retried when
`main` moves again.

## Create the certificate

The certificate lives in the login keychain on this Mac only. It needs no Apple
developer account and no trust settings.

```bash
cat > cert.cnf <<'EOF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Personal
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 3650 -config cert.cnf
P=$(openssl rand -hex 12)
openssl pkcs12 -export -inkey key.pem -in cert.pem -name "Personal" -out id.p12 -passout pass:$P
security import id.p12 -k ~/Library/Keychains/login.keychain-db -P "$P" -T /usr/bin/codesign
rm key.pem id.p12
```

Check it with `security find-certificate -c "Personal"`.
