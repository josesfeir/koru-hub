"use client";

import { loadWhop } from "@whop/elements";
import {
  ActivityElement,
  BalanceElement,
  Balances,
  BreakdownElement,
  KycElement,
  Verifications,
  Wallet as WhopWallet,
  WhopElements,
  WithdrawElement,
} from "@whop/elements-react";
import { useCallback, useEffect, useState } from "react";

import { walletToken } from "@/src/actions/payments";

type View = "withdraw" | "verify" | null;

function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setTheme(root.dataset.theme === "dark" ? "dark" : "light");
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** Saldo, verificación y retiros de la cuenta de Whop de la comunidad, sin salir de Koru Hub. */
export function Wallet({ slug, accountId, sandbox }: { slug: string; accountId: string; sandbox: boolean }) {
  const theme = useTheme();
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>(null);

  const getToken = useCallback(async () => {
    const result = await walletToken(slug);
    if (!result.token) throw new Error(result.error);
    return result.token;
  }, [slug]);

  useEffect(() => {
    let active = true;
    const refresh = () =>
      getToken().then(
        (value) => { if (active) { setToken(value); setError(null); } },
        () => { if (active) setError("No pudimos cargar tu saldo. Recarga la página para intentarlo de nuevo."); },
      );
    void refresh();
    // El permiso de Whop dura una hora.
    const timer = setInterval(refresh, 50 * 60 * 1000);
    return () => { active = false; clearInterval(timer); };
  }, [getToken]);

  const toggle = (next: View) => setView((current) => (current === next ? null : next));

  const loading = <p className="small muted" role="status">Cargando…</p>;

  return (
    <section className="panel" style={{ marginBottom: 20 }}>
      <div className="row row--between" style={{ marginBottom: 12 }}>
        <h2>Tu saldo</h2>
        <div className="row">
          <button type="button" className="button button--quiet button--small" aria-expanded={view === "verify"} onClick={() => toggle("verify")}>Verificar identidad</button>
          <button type="button" className="button button--primary button--small" aria-expanded={view === "withdraw"} onClick={() => toggle("withdraw")}>Retirar</button>
        </div>
      </div>
      {error && <p className="small" role="alert">{error}</p>}
      {!token && !error && loading}
      {token && (
        <WhopElements
          elements={loadWhop()}
          environment={sandbox ? "sandbox" : "production"}
          locale="es"
          appearance={{ theme: { appearance: theme, accentColor: "cyan" } }}
        >
          {view === "verify" && (
            <Verifications accountId={accountId} getToken={async () => token}>
              <KycElement fallback={loading} />
            </Verifications>
          )}
          <WhopWallet accountId={accountId} accessToken={token}>
            {view === "withdraw" && <WithdrawElement fallback={loading} />}
            <Balances accessToken={token}>
              <BalanceElement accessToken={token} fallback={loading} />
              <BreakdownElement showTotal={false} padded={false} />
            </Balances>
            <ActivityElement />
          </WhopWallet>
        </WhopElements>
      )}
    </section>
  );
}
