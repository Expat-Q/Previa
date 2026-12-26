export interface PasskeyCredentialResult {
  credentialIdBase64Url: string;
  publicKeyHex: string;
}

export interface PasskeyAuthResult {
  credentialIdBase64Url: string;
}

function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function ensureWebAuthnSupported(): void {
  if (
    typeof window === "undefined" ||
    !window.PublicKeyCredential ||
    !navigator.credentials
  ) {
    throw new Error(
      "Passkeys (WebAuthn) are not supported in this browser or context.",
    );
  }
}

function extractPasskeyError(err: unknown, fallback: string): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError") {
      return "Passkey prompt was cancelled or timed out.";
    }
    if (err.name === "InvalidStateError") {
      return "A passkey for this account already exists on this device.";
    }
    if (err.message) return err.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/**
 * Creates a new secp256r1 (P-256) WebAuthn passkey with zero user form fields
 * and extracts the 65-byte uncompressed public key (0x04 || x || y) from SPKI DER.
 */
export async function createPasskeyCredential(): Promise<PasskeyCredentialResult> {
  ensureWebAuthnSupported();

  const challenge = new Uint8Array(32);
  const userId = new Uint8Array(16);
  crypto.getRandomValues(challenge);
  crypto.getRandomValues(userId);

  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: {
          name: "Previa",
        },
        user: {
          id: userId,
          name: "Previa User",
          displayName: "Previa Smart Account",
        },
        pubKeyCredParams: [{ alg: -7, type: "public-key" }],
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "preferred",
        },
      },
    });
  } catch (err) {
    throw new Error(extractPasskeyError(err, "Failed to create passkey."));
  }

  if (!credential || credential.type !== "public-key") {
    throw new Error("Passkey creation did not return a valid credential.");
  }

  const pkCred = credential as PublicKeyCredential;
  const response = pkCred.response as AuthenticatorAttestationResponse;

  if (typeof response.getPublicKey !== "function") {
    throw new Error(
      "This browser does not expose getPublicKey() on WebAuthn attestation.",
    );
  }

  const spkiBuffer = response.getPublicKey();
  if (!spkiBuffer) {
    throw new Error(
      "Authenticator did not return a public key. Ensure a P-256 passkey provider is used.",
    );
  }

  const spkiBytes = new Uint8Array(spkiBuffer);
  if (spkiBytes.length < 65) {
    throw new Error(
      `Unexpected SPKI public key length (${spkiBytes.length} bytes).`,
    );
  }

  // Standard P-256 SPKI DER ends with the 65-byte uncompressed point: 0x04 || x (32) || y (32)
  const uncompressedPoint = spkiBytes.slice(spkiBytes.length - 65);
  if (uncompressedPoint[0] !== 0x04) {
    throw new Error(
      "Passkey public key is not in uncompressed secp256r1 (0x04) format.",
    );
  }

  return {
    credentialIdBase64Url: bufferToBase64Url(pkCred.rawId),
    publicKeyHex: bytesToHex(uncompressedPoint),
  };
}

/**
 * Prompts for an existing discoverable passkey and returns its credentialIdBase64Url
 * so the user can reconnect their Smart Account without typing an address.
 */
export async function authenticateExistingPasskey(): Promise<PasskeyAuthResult> {
  ensureWebAuthnSupported();

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);

  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        challenge,
        userVerification: "preferred",
      },
    });
  } catch (err) {
    throw new Error(
      extractPasskeyError(err, "Failed to authenticate with passkey."),
    );
  }

  if (!credential || credential.type !== "public-key") {
    throw new Error("Passkey authentication did not return a valid credential.");
  }

  const pkCred = credential as PublicKeyCredential;
  return {
    credentialIdBase64Url: bufferToBase64Url(pkCred.rawId),
  };
}
