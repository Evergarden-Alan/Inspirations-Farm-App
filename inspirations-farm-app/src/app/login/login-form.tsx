"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function LoginForm({ returnTo }: { returnTo: string }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checking || !pin.trim()) return;
    setChecking(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/unlock", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pin.trim(), returnTo }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; returnTo?: string } | null;
      if (response.ok && payload?.ok) {
        window.location.assign(typeof payload.returnTo === "string" ? payload.returnTo : returnTo);
        return;
      }
      if (response.status === 429) setError("尝试次数过多，请稍后再试");
      else if (response.status === 503) setError("登录服务暂不可用，请稍后再试");
      else setError("密钥错误");
      setPin("");
    } catch {
      setError("网络错误，请稍后再试");
    } finally {
      setChecking(false);
    }
  }

  return (
    <form className="mt-7 space-y-3" onSubmit={handleSubmit}>
      <Input
        type="password"
        placeholder="农场密钥"
        value={pin}
        onChange={(event) => {
          setPin(event.target.value);
          setError(null);
        }}
        disabled={checking}
        autoFocus
        autoComplete="current-password"
        inputMode="numeric"
        maxLength={6}
        className="farm-input h-12 rounded-xl text-center text-base tracking-[0.3em]"
      />
      {error && (
        <p className="farm-alert-error animate-in fade-in px-3 py-2 text-sm" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        disabled={checking || !pin.trim()}
        className="farm-primary-button h-12 w-full"
      >
        {checking ? "验证中..." : "进入农场"}
      </Button>
    </form>
  );
}
