"use client";

import { useRef, useState } from "react";
import { encryptForFenwright } from "@/lib/intake/envelope";
import { night } from "@/components/portal/night";

/** "paper" on the public upload page, "night" inside the dark client portal. */
type Tone = "paper" | "night";

const TONES = {
  paper: {
    done: "border-accent/20 bg-accent-soft/60 text-ink",
    doneBody: "text-stone-600",
    doneMeta: "text-stone-500",
    label: "text-ink",
    file: "text-stone-600 file:bg-stone-100 file:text-ink hover:file:bg-stone-200",
    input:
      "border-stone-300 bg-white text-ink placeholder:text-stone-400 focus:border-accent focus:ring-2 focus:ring-accent/30",
    hint: "text-stone-500",
    button: "btn-primary",
    track: "bg-stone-100",
    bar: "bg-accent",
    error: "text-red-700",
  },
  night: {
    done: "border-signal-mint/30 bg-signal-mint/10 text-night-text",
    doneBody: "text-night-dim",
    doneMeta: "text-night-mute",
    label: "text-night-text",
    file: "text-night-dim file:bg-night-raised file:text-night-text file:ring-1 file:ring-night-edge hover:file:bg-night-hover",
    input:
      "border-night-edge bg-night-raised text-night-text placeholder:text-night-mute focus:border-signal-mint focus:ring-2 focus:ring-signal-mint/30",
    hint: "text-night-mute",
    button: night.btnPrimary,
    track: "bg-night-edge",
    bar: "bg-signal-mint",
    error: "text-signal-orange",
  },
} as const;

type Stage =
  | { kind: "idle" }
  | { kind: "working"; label: string; percent?: number }
  | { kind: "done"; sent: { name: string; sha256: string }[] }
  | { kind: "error"; message: string };

function putWithProgress(url: string, body: Uint8Array<ArrayBuffer>, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    const failed = "The upload did not go through. Check your connection and try again, or email us.";
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(failed)));
    xhr.onerror = () => reject(new Error(failed));
    xhr.send(new Blob([body]));
  });
}

async function postJson(path: string, payload: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
  return data;
}

/**
 * Picks the firmware (and, optionally, the Linux kernel's .config), encrypts each
 * here, uploads the ciphertext straight to storage, then confirms. The plain
 * files never leave the browser.
 */
export function UploadForm({
  token,
  publicKeyPem,
  maxBytes,
  tone = "paper",
}: {
  token: string;
  publicKeyPem: string;
  maxBytes: number;
  tone?: Tone;
}) {
  const t = TONES[tone];
  const [file, setFile] = useState<File | null>(null);
  const [config, setConfig] = useState<File | null>(null);
  const [product, setProduct] = useState("");
  const [version, setVersion] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  // Kept so a retry after the kernel config failed does not send the firmware twice.
  const firmwareSent = useRef<{ file: File; sha256: string } | null>(null);
  const busy = stage.kind === "working";
  const maxMb = Math.round(maxBytes / 1048576);

  /** Encrypts one file, uploads it and confirms it. Returns its fingerprint. */
  async function sendOne(f: File, what: string): Promise<string> {
    setStage({ kind: "working", label: `Encrypting ${what} in your browser...` });
    const prospect = token.split(".")[0];
    const { envelope, sha256 } = await encryptForFenwright(
      await f.arrayBuffer(),
      {
        name: f.name,
        type: f.type || "application/octet-stream",
        uploadedAt: new Date().toISOString(),
        prospect,
        // Optional: names the product in our report; inside the ciphertext like the file name.
        ...(product.trim() && { product: product.trim().slice(0, 80) }),
        ...(version.trim() && { version: version.trim().slice(0, 80) }),
      },
      publicKeyPem,
    );
    setStage({ kind: "working", label: "Preparing upload..." });
    const { url, key } = await postJson("/api/intake/sign", { token, size: envelope.byteLength });
    await putWithProgress(url, envelope, (percent) => setStage({ kind: "working", label: `Uploading ${what}...`, percent }));
    setStage({ kind: "working", label: "Confirming..." });
    await postJson("/api/intake/complete", { token, key });
    return sha256;
  }

  async function send() {
    if (!file) return;
    if (file.size > maxBytes || (config && config.size > maxBytes)) {
      setStage({ kind: "error", message: `That file is over ${maxMb} MB. Email us and we will arrange another way.` });
      return;
    }
    try {
      if (firmwareSent.current?.file !== file) {
        firmwareSent.current = { file, sha256: await sendOne(file, "firmware") };
      }
      const sent = [{ name: file.name, sha256: firmwareSent.current.sha256 }];
      if (config) sent.push({ name: config.name, sha256: await sendOne(config, "kernel config") });
      setStage({ kind: "done", sent });
    } catch (err) {
      setStage({ kind: "error", message: err instanceof Error ? err.message : "Something went wrong." });
    }
  }

  if (stage.kind === "done") {
    return (
      <div className={`mt-6 rounded-xl border px-4 py-4 text-sm leading-relaxed ${t.done}`}>
        <p className="font-semibold">Received, encrypted.</p>
        <p className={`mt-1 ${t.doneBody}`}>
          {stage.sent.map((s) => s.name).join(" and ")} arrived safely.{" "}
          {tone === "night"
            ? "We will email you if we need anything else."
            : "We will be in touch with your First Look, usually within two working days."}
        </p>
        {stage.sent.map((s) => (
          <p key={s.sha256} className={`mt-3 break-all text-xs ${t.doneMeta}`}>
            SHA-256 of {s.name}: <span className="font-mono">{s.sha256}</span>
          </p>
        ))}
      </div>
    );
  }

  return (
    <div className="mt-6">
      <label htmlFor="firmware" className={`block text-sm font-medium ${t.label}`}>
        Firmware or parts list
      </label>
      <input
        id="firmware"
        type="file"
        disabled={busy}
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setStage({ kind: "idle" });
        }}
        className={`mt-2 block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:px-3 file:py-2 file:text-sm file:font-medium ${t.file}`}
      />
      <p className={`mt-2 text-xs leading-relaxed ${t.hint}`}>
        A firmware image, update file or zip, or a parts list (SBOM) in CycloneDX or SPDX format, up to {maxMb} MB. One product per upload.
      </p>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        {(
          [
            ["product", "Product name", product, setProduct, "e.g. Gateway X200"],
            ["version", "Firmware version", version, setVersion, "e.g. 2.4.1"],
          ] as const
        ).map(([id, label, value, set, placeholder]) => (
          <div key={id}>
            <label htmlFor={`fw-${id}`} className={`block text-sm font-medium ${t.label}`}>
              {label} <span className={`font-normal ${t.hint}`}>(optional)</span>
            </label>
            <input
              id={`fw-${id}`}
              type="text"
              value={value}
              maxLength={80}
              disabled={busy}
              placeholder={placeholder}
              onChange={(e) => set(e.target.value)}
              className={`mt-2 w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none transition-colors ${t.input}`}
            />
          </div>
        ))}
      </div>

      <label htmlFor="kernel-config" className={`mt-5 block text-sm font-medium ${t.label}`}>
        Kernel config <span className={`font-normal ${t.hint}`}>(optional)</span>
      </label>
      <input
        id="kernel-config"
        type="file"
        disabled={busy}
        onChange={(e) => {
          setConfig(e.target.files?.[0] ?? null);
          setStage({ kind: "idle" });
        }}
        className={`mt-2 block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:px-3 file:py-2 file:text-sm file:font-medium ${t.file}`}
      />
      <p className={`mt-2 text-xs leading-relaxed ${t.hint}`}>
        The <span className="font-mono">.config</span> from this firmware&apos;s Linux kernel build. It shows which kernel
        parts you build, so we can rule out the rest and leave you fewer open questions.
      </p>

      <button type="button" onClick={send} disabled={!file || busy} className={`${t.button} mt-5 w-full disabled:opacity-60`}>
        {busy ? stage.label : "Encrypt and send"}
      </button>

      {stage.kind === "working" && stage.percent !== undefined && (
        <div className={`mt-3 h-1.5 w-full overflow-hidden rounded-full ${t.track}`} aria-hidden="true">
          <div className={`h-full transition-all ${t.bar}`} style={{ width: `${stage.percent}%` }} />
        </div>
      )}
      {stage.kind === "error" && (
        <p role="alert" className={`mt-3 text-sm ${t.error}`}>
          {stage.message}
        </p>
      )}
    </div>
  );
}
