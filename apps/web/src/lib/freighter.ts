import {
  getAddress,
  getNetwork,
  isConnected,
  requestAccess,
  signMessage,
  signTransaction,
} from "@stellar/freighter-api";
import { api } from "./api";

export const WALLET_CHANGED_EVENT = "eb-wallet-changed";
const STORAGE_OWNER_KEY = "eb_freighter_owner";
const STORAGE_SMART_ACCOUNT_KEY = "eb_user_smart_account";
const STORAGE_NETWORK_KEY = "eb_freighter_network";
const STORAGE_AUTH_TYPE_KEY = "eb_auth_type";
const STORAGE_PASSKEY_CRED_KEY = "eb_passkey_credential_id";
const STORAGE_DEMO_MODE_KEY = "eb_demo_mode";
const STORAGE_SESSION_TOKEN_KEY = "eb_account_session_token";
const TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

export type AuthType = "freighter" | "passkey";

export interface StoredWalletState {
  ownerPublicKey: string | null;
  userSmartAccountId: string | null;
  network: string | null;
  networkMismatch: boolean;
  authType: AuthType | null;
  passkeyCredentialId: string | null;
  demoMode: boolean;
  sessionToken: string | null;
}

export interface FreighterConnectResult {
  publicKey: string;
  network: string;
  networkMismatch: boolean;
  syncedSmartAccountId: string | null;
}

export function isNetworkMismatch(network: string | null | undefined): boolean {
  if (!network) return false;
  return network.trim().toUpperCase() !== "TESTNET";
}

function extractFreighterError(err: unknown, fallback: string): string {
  if (!err) return fallback;
  if (typeof err === "string") return err;
  if (typeof err === "object" && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim()) return msg;
  }
  return fallback;
}

function dispatchWalletChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(WALLET_CHANGED_EVENT));
  }
}

export function getStoredWalletState(): StoredWalletState {
  if (typeof window === "undefined") {
    return {
      ownerPublicKey: null,
      userSmartAccountId: null,
      network: null,
      networkMismatch: false,
      authType: null,
      passkeyCredentialId: null,
      demoMode: false,
      sessionToken: null,
    };
  }
  try {
    const ownerPublicKey = window.localStorage.getItem(STORAGE_OWNER_KEY);
    const userSmartAccountId = window.localStorage.getItem(
      STORAGE_SMART_ACCOUNT_KEY,
    );
    const network = window.localStorage.getItem(STORAGE_NETWORK_KEY);
    const rawAuthType = window.localStorage.getItem(STORAGE_AUTH_TYPE_KEY);
    const passkeyCredentialId = window.localStorage.getItem(
      STORAGE_PASSKEY_CRED_KEY,
    );
    const demoMode = window.localStorage.getItem(STORAGE_DEMO_MODE_KEY) === "1";
    const sessionToken = window.localStorage.getItem(STORAGE_SESSION_TOKEN_KEY);

    const authType: AuthType | null =
      rawAuthType === "passkey" || rawAuthType === "freighter"
        ? rawAuthType
        : passkeyCredentialId
          ? "passkey"
          : ownerPublicKey
            ? "freighter"
            : null;

    return {
      ownerPublicKey,
      userSmartAccountId,
      network,
      networkMismatch:
        authType === "freighter" ? isNetworkMismatch(network) : false,
      authType,
      passkeyCredentialId,
      demoMode,
      sessionToken,
    };
  } catch {
    return {
      ownerPublicKey: null,
      userSmartAccountId: null,
      network: null,
      networkMismatch: false,
      authType: null,
      passkeyCredentialId: null,
      demoMode: false,
      sessionToken: null,
    };
  }
}

export function setStoredUserSmartAccount(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id) {
      window.localStorage.setItem(STORAGE_SMART_ACCOUNT_KEY, id);
    } else {
      window.localStorage.removeItem(STORAGE_SMART_ACCOUNT_KEY);
    }
  } catch {
    // ignore storage errors
  }
  dispatchWalletChanged();
}

export function setDemoModeSession(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (enabled) {
      window.localStorage.setItem(STORAGE_DEMO_MODE_KEY, "1");
    } else {
      window.localStorage.removeItem(STORAGE_DEMO_MODE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  dispatchWalletChanged();
}

export function setStoredSessionToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) {
      window.localStorage.setItem(STORAGE_SESSION_TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(STORAGE_SESSION_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function setPasskeyWalletSession(params: {
  smartAccountId: string;
  credentialId: string;
  ownerPublicKey?: string | null;
  sessionToken?: string | null;
}): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_AUTH_TYPE_KEY, "passkey");
    window.localStorage.setItem(STORAGE_PASSKEY_CRED_KEY, params.credentialId);
    window.localStorage.setItem(
      STORAGE_SMART_ACCOUNT_KEY,
      params.smartAccountId,
    );
    if (params.sessionToken) {
      window.localStorage.setItem(
        STORAGE_SESSION_TOKEN_KEY,
        params.sessionToken,
      );
    }
    window.localStorage.removeItem(STORAGE_DEMO_MODE_KEY);
    window.localStorage.removeItem(STORAGE_NETWORK_KEY);
    if (params.ownerPublicKey) {
      window.localStorage.setItem(STORAGE_OWNER_KEY, params.ownerPublicKey);
    } else {
      window.localStorage.removeItem(STORAGE_OWNER_KEY);
    }
  } catch {
    // ignore storage errors
  }
  dispatchWalletChanged();
}

export async function connectFreighterWallet(): Promise<FreighterConnectResult> {
  const status = await isConnected();
  if (!status.isConnected) {
    throw new Error(
      "Freighter wallet extension not detected. Please install and unlock Freighter.",
    );
  }

  const access = await requestAccess();
  if (access.error) {
    throw new Error(
      extractFreighterError(access.error, "Freighter access was declined."),
    );
  }

  let publicKey = access.address;
  if (!publicKey) {
    const pkRes = await getAddress();
    if (pkRes.error || !pkRes.address) {
      throw new Error(
        extractFreighterError(
          pkRes.error,
          "Could not read public key from Freighter.",
        ),
      );
    }
    publicKey = pkRes.address;
  }

  const netRes = await getNetwork();
  if (netRes.error) {
    throw new Error(
      extractFreighterError(netRes.error, "Could not read network from Freighter."),
    );
  }

  const network = netRes.network;
  const networkMismatch = isNetworkMismatch(network);
  let syncedSmartAccountId: string | null = null;

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_OWNER_KEY, publicKey);
      window.localStorage.setItem(STORAGE_NETWORK_KEY, network);
      window.localStorage.setItem(STORAGE_AUTH_TYPE_KEY, "freighter");
      window.localStorage.removeItem(STORAGE_PASSKEY_CRED_KEY);
      window.localStorage.removeItem(STORAGE_DEMO_MODE_KEY);
      syncedSmartAccountId = window.localStorage.getItem(
        STORAGE_SMART_ACCOUNT_KEY,
      );
    } catch {
      // ignore storage errors
    }
  }

  // Auto-sync userSmartAccountId from backend on connect if localStorage was cleared
  if (!syncedSmartAccountId) {
    try {
      const res = await api.getUserAccounts(publicKey);
      if (res.accounts.length > 0) {
        syncedSmartAccountId = res.accounts[0].smartAccountId;
        if (typeof window !== "undefined") {
          try {
            window.localStorage.setItem(
              STORAGE_SMART_ACCOUNT_KEY,
              syncedSmartAccountId,
            );
            if (res.sessionToken) {
              window.localStorage.setItem(
                STORAGE_SESSION_TOKEN_KEY,
                res.sessionToken,
              );
            }
          } catch {
            // ignore storage errors
          }
        }
      }
    } catch {
      // ignore lookup failure if backend is offline
    }
  }

  dispatchWalletChanged();

  return {
    publicKey,
    network,
    networkMismatch,
    syncedSmartAccountId,
  };
}

export function disconnectFreighterWallet(): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(STORAGE_OWNER_KEY);
      window.localStorage.removeItem(STORAGE_SMART_ACCOUNT_KEY);
      window.localStorage.removeItem(STORAGE_NETWORK_KEY);
      window.localStorage.removeItem(STORAGE_AUTH_TYPE_KEY);
      window.localStorage.removeItem(STORAGE_PASSKEY_CRED_KEY);
      window.localStorage.removeItem(STORAGE_DEMO_MODE_KEY);
      window.localStorage.removeItem(STORAGE_SESSION_TOKEN_KEY);
    } catch {
      // ignore storage errors
    }
  }
  dispatchWalletChanged();
}

export async function signTxWithFreighter(
  unsignedXdr: string,
  ownerPublicKey: string,
): Promise<string> {
  const res = await signTransaction(unsignedXdr, {
    address: ownerPublicKey,
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  });

  if (res.error) {
    throw new Error(
      extractFreighterError(res.error, "Freighter rejected the transaction."),
    );
  }
  if (!res.signedTxXdr) {
    throw new Error("Freighter did not return a signed transaction.");
  }
  return res.signedTxXdr;
}

export async function signMessageWithFreighter(
  message: string,
  ownerPublicKey: string,
): Promise<string> {
  if (typeof signMessage !== "function") {
    throw new Error(
      "Your Freighter extension does not support message signing (SEP-53). Please update Freighter to sign in.",
    );
  }

  let res: Awaited<ReturnType<typeof signMessage>>;
  try {
    res = await signMessage(message, {
      address: ownerPublicKey,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
  } catch (err) {
    throw new Error(
      extractFreighterError(
        err,
        "Freighter message signing is unavailable or was rejected. Update Freighter to the latest version.",
      ),
    );
  }

  if (res.error) {
    throw new Error(
      extractFreighterError(
        res.error,
        "Freighter rejected the sign-in message.",
      ),
    );
  }

  const raw = res.signedMessage;
  if (!raw) {
    throw new Error(
      "Freighter did not return a signed message. Please update Freighter or try again.",
    );
  }

  if (typeof raw === "string") {
    return raw;
  }

  const bytes = new Uint8Array(raw);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
