# Local signing

Master Code builds are unsigned. The build signs them ad hoc, and an ad hoc
signature identifies the app by the hash of that exact build. macOS Keychain
ties "Always Allow" to that identity, so each rebuild looks like a new app and
asks for the password again.

To stop that, sign every build with the same self-signed certificate. The app's
identity then comes from the certificate and stays the same across rebuilds.

## Install a build

Run this from the repository root:

```bash
scripts/install-mastercode.sh
```

It builds the app, signs it with "Master Code Local", installs it to
/Applications and opens it. Pass `--skip-build` to install the last build. The
first launch after the switch asks for the password one more time. Choose
"Always Allow".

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
CN = Master Code Local
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 3650 -config cert.cnf
P=$(openssl rand -hex 12)
openssl pkcs12 -export -inkey key.pem -in cert.pem -name "Master Code Local" -out id.p12 -passout pass:$P
security import id.p12 -k ~/Library/Keychains/login.keychain-db -P "$P" -T /usr/bin/codesign
rm key.pem id.p12
```

Check it with `security find-certificate -c "Master Code Local"`.
