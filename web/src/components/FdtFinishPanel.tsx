"use client";
import { useCallback, useEffect, useState } from "react";
import { pb, currentUser } from "@/lib/pocketbase";
import { StampedPhotoSlot, type StampedPhoto } from "@/components/StampedPhotoSlot";
import type { RecordModel } from "pocketbase";

type Fdt = RecordModel & { code: string };
type Fat = RecordModel & { code: string; line: string };
export type RfsStatus = {
  status: string;
  feeder_cores: number;
  fats: { id: string; code: string; ports: number; approved: number; finish_photos: number }[];
  items: { key: string; label: string; done: boolean; detail: string; optional?: boolean }[];
  complete: boolean;
};

/**
 * Foto Finish FDT: core feeder masuk FDT (N slot, N = projects.feeder_cores),
 * foto akhir FDT luar, dan cek redaman 1 port FDT. Semua kamera + GPS.
 * `isAdmin` → boleh atur jumlah core feeder, unggah dari file, hapus.
 */
export function FdtFinishPanel({ projectId, isAdmin = false }: { projectId: string; isAdmin?: boolean }) {
  const [fdt, setFdt] = useState<Fdt | null | undefined>(undefined);
  const [photos, setPhotos] = useState<StampedPhoto[]>([]);
  const [feederCores, setFeederCores] = useState<number>(0);
  const [tolerance, setTolerance] = useState<number>(50);
  const [clusterId, setClusterId] = useState("");
  const [minDbm, setMinDbm] = useState<number | null>(null);
  const [coresInput, setCoresInput] = useState("");
  const [msg, setMsg] = useState("");
  const [fats, setFats] = useState<Fat[]>([]);
  const [step, setStep] = useState(1);

  const load = useCallback(() => {
    pb()
      .collection("assets")
      .getFirstListItem<Fdt>(`project = "${projectId}" && (kind = "fdt" || kind = "odc")`)
      .then(setFdt)
      .catch(() => setFdt(null));
    pb()
      .collection("assets")
      .getFullList<Fat>({ filter: `project = "${projectId}" && kind = "fat"`, sort: "line,code" })
      .then(setFats)
      .catch(() => setFats([]));
    pb()
      .collection("photos")
      .getFullList<StampedPhoto>({
        filter: `project = "${projectId}" && (purpose = "fdt_feeder" || purpose = "fdt_finish" || purpose = "fdt_opm" || purpose = "fdt_otdr")`,
        sort: "-created",
      })
      .then(setPhotos)
      .catch(() => setPhotos([]));
    pb()
      .collection("projects")
      .getOne<RecordModel & { feeder_cores?: number; gps_tolerance_m?: number; cluster_id?: string; opm_limit_enabled?: boolean; opm_min_dbm?: number }>(projectId)
      .then((p) => {
        setFeederCores(p.feeder_cores || 0);
        setTolerance(p.gps_tolerance_m || 50);
        setClusterId(p.cluster_id || "");
        setMinDbm(p.opm_limit_enabled ? (p.opm_min_dbm ?? null) : null);
        setCoresInput(p.feeder_cores ? String(p.feeder_cores) : "");
      })
      .catch(() => void 0);
  }, [projectId]);
  useEffect(load, [load]);

  async function saveCores() {
    const n = Math.max(0, Math.floor(Number(coresInput) || 0));
    try {
      await pb().collection("projects").update(projectId, { feeder_cores: n });
      setMsg(`Jumlah core feeder diset ${n}.`);
      load();
    } catch (e) {
      setMsg("Gagal menyimpan: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  // Hapus satu slot core feeder yang kosong: jumlah core dikurangi 1 dan foto
  // dengan nomor di atasnya digeser turun supaya urutan tetap rapat.
  async function removeSlot(n: number) {
    if (!fdt) return;
    try {
      const higher = photos.filter((p) => p.purpose === "fdt_feeder" && p.seq != null && p.seq > n);
      for (const p of higher.sort((a, b) => (a.seq as number) - (b.seq as number))) {
        await pb().collection("photos").update(p.id, { seq: (p.seq as number) - 1 });
      }
      const next = Math.max(0, feederCores - 1);
      await pb().collection("projects").update(projectId, { feeder_cores: next });
      setMsg(`Slot core feeder #${n} dihapus. Jumlah core feeder sekarang ${next}.`);
      load();
    } catch (e) {
      setMsg("Gagal menghapus slot: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  const byPurpose = (purpose: string) => photos.filter((p) => p.purpose === purpose);
  const feederBySeq = new Map<number, StampedPhoto>();
  for (const p of byPurpose("fdt_feeder")) if (p.seq != null && !feederBySeq.has(p.seq)) feederBySeq.set(p.seq, p);
  const fdtFinish = byPurpose("fdt_finish")[0] || null;
  const otdrDone = new Set(
    byPurpose("fdt_otdr").filter((p) => p.fat && (p.seq === 1 || p.seq === 2) && fats.some((f) => f.id === p.fat)).map((p) => `${p.fat}:${p.seq}`)
  ).size;
  const stepInfo = [
    { t: "Core feeder masuk FDT", c: `${Math.min(feederBySeq.size, feederCores)}/${feederCores || "?"}`, ok: feederCores > 0 && feederBySeq.size >= feederCores },
    { t: "OTDR keluar ke FAT", c: `${otdrDone}/${fats.length * 2 || "?"}`, ok: fats.length > 0 && otdrDone >= fats.length * 2 },
    { t: "Foto akhir FDT", c: `${fdtFinish ? 1 : 0}/1`, ok: !!fdtFinish },
  ];
  const role = currentUser()?.role;
  const canDelete = isAdmin || role === "qc";

  if (fdt === undefined) return <p className="text-sm text-muted">Memuat...</p>;
  if (fdt === null)
    return <p className="text-sm text-muted">Proyek ini belum punya titik FDT di data aset (impor KMZ dulu).</p>;

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-[#FAFAF8] border border-dashed border-line2 rounded-xl px-3 py-2.5 text-xs">
        <p className="font-semibold">FDT {fdt.code}</p>
        <p className="text-muted mt-0.5">
          {feederCores > 0 ? `${feederCores} core feeder masuk FDT` : "Jumlah core feeder belum diisi admin."}
          {" · "}Foto wajib dari kamera di lokasi; stempel tanggal & koordinat GPS ditempel otomatis ke foto, dan jaraknya
          dicek terhadap titik FDT (batas {tolerance} m). Hanya foto yang valid (✓ hijau) yang dihitung.
          {minDbm != null ? ` Batas redaman proyek: ≥ ${minDbm} dBm.` : ""}
        </p>
        {isAdmin && (
          <div className="flex items-center gap-2 mt-2">
            <label className="text-xs text-muted">Jumlah core feeder</label>
            <input type="number" min={0} value={coresInput} onChange={(e) => setCoresInput(e.target.value)} className="w-20 border border-border rounded-md px-2 py-1 text-sm bg-card" />
            <button onClick={saveCores} className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-ink text-white">
              Simpan
            </button>
            {msg && <span className="text-xs text-subtle">{msg}</span>}
          </div>
        )}
      </div>

      <div className="relative bg-card border border-border rounded-xl pt-2.5 pb-1.5 px-1 shadow-sm">
        <div className="absolute left-[16.6%] right-[16.6%] top-[22px] h-0.5 bg-border" aria-hidden />
        <div className="relative flex">
          {stepInfo.map((si, i) => {
            const n = i + 1;
            const on = n === step;
            return (
              <button
                key={n}
                type="button"
                aria-current={on ? "step" : undefined}
                aria-label={`Step ${n}: ${si.t}`}
                onClick={() => setStep(n)}
                className="flex-1 min-h-14 flex flex-col items-center gap-1"
              >
                <span
                  className={`w-7 h-7 rounded-full border-2 flex items-center justify-center text-xs font-bold ${on ? "bg-ink border-ink text-white" : si.ok ? "bg-ok border-ok text-white" : "bg-card border-line2 text-subtle"}`}
                >
                  {si.ok && !on ? "✓" : n}
                </span>
                <span className={`text-[11px] font-bold ${on ? "text-ink" : "text-subtle"}`}>{si.t}</span>
                <span className="text-[10px] text-muted">{si.c}</span>
              </button>
            );
          })}
        </div>
      </div>

      {step === 1 && (
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">
          1. Core feeder masuk FDT{" "}
          <span className="text-xs font-normal text-muted">
            ({Math.min(feederBySeq.size, feederCores)}/{feederCores || "?"})
          </span>
        </h3>
        {feederCores === 0 && <p className="text-xs text-faint">Minta admin mengisi jumlah core feeder proyek ini.</p>}
        {Array.from({ length: feederCores }, (_, i) => i + 1).map((n) => (
          <div key={n} className="flex flex-col gap-1">
          <StampedPhotoSlot
            projectId={projectId}
            assetId={fdt.id}
            purpose="fdt_feeder"
            seq={n}
            label={`Core feeder #${n}`}
            photo={feederBySeq.get(n) || null}
            allowGallery={isAdmin}
            canDelete={canDelete}
            onChange={load}
            stampTitle={`${clusterId} FDT ${fdt.code}`}
            toleranceM={tolerance}
          />
          {isAdmin && !feederBySeq.get(n) && (
            <button onClick={() => removeSlot(n)} className="self-end text-xs text-warn underline pr-1">
              Hapus slot #{n} (tidak dipakai)
            </button>
          )}
          </div>
        ))}
        {msg && <p className="text-xs text-subtle">{msg}</p>}
      </section>
      )}

      {step === 2 && (

      <OtdrSection
        fdt={fdt}
        fats={fats}
        photos={byPurpose("fdt_otdr")}
        projectId={projectId}
        isAdmin={isAdmin}
        canDelete={canDelete}
        onChange={load}
        stampTitle={`${clusterId} FDT ${fdt.code}`}
        toleranceM={tolerance}
      />
      )}

      {step === 3 && (
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">3. Foto akhir FDT (luar) + redaman OPM 1 port</h3>
        <p className="text-xs text-faint -mt-1">
          Satu foto: FDT tampak luar (tertutup rapi) dengan layar OPM yang tercolok di salah satu port output ikut terlihat.
          Isi nilai dBm sesuai layar.
        </p>
        <StampedPhotoSlot projectId={projectId} assetId={fdt.id} purpose="fdt_finish" label="FDT luar + OPM 1 port" withDbm photo={fdtFinish} allowGallery={isAdmin} canDelete={canDelete} onChange={load} stampTitle={`${clusterId} FDT ${fdt.code}`} toleranceM={tolerance} minDbm={minDbm} />
      </section>
      )}

      <div className="flex gap-1.5">
        <button type="button" disabled={step === 1} onClick={() => setStep(step - 1)} className="flex-1 min-h-11 rounded-lg border border-border bg-card text-xs font-semibold disabled:text-faint">
          ‹ Step {step - 1 || ""}
        </button>
        <button type="button" disabled={step === 3} onClick={() => setStep(step + 1)} className="flex-1 min-h-11 rounded-lg bg-ink text-white text-xs font-semibold disabled:opacity-40">
          Step {step === 3 ? "" : step + 1} ›
        </button>
      </div>
    </div>
  );
}

/** Langkah 2: OTDR dari FDT ke tiap FAT — semua FAT per line (tab Line), 2 core per FAT. */
function OtdrSection({
  fdt,
  fats,
  photos,
  projectId,
  isAdmin,
  canDelete,
  onChange,
  stampTitle,
  toleranceM,
}: {
  fdt: Fdt;
  fats: Fat[];
  photos: StampedPhoto[];
  projectId: string;
  isAdmin: boolean;
  canDelete: boolean;
  onChange: () => void;
  stampTitle: string;
  toleranceM: number;
}) {
  const [line, setLine] = useState("");
  const [open, setOpen] = useState("");
  const bySlot = new Map<string, StampedPhoto>();
  for (const p of photos) {
    const k = `${p.fat}:${p.seq}`;
    if (p.fat && !bySlot.has(k)) bySlot.set(k, p);
  }
  const lines = Array.from(new Set(fats.map((f) => f.line || "—"))).sort();
  const cur = line && lines.includes(line) ? line : lines[0] || "";
  const coreCount = (f: Fat) => (bySlot.has(`${f.id}:1`) ? 1 : 0) + (bySlot.has(`${f.id}:2`) ? 1 : 0);
  const total = fats.length * 2;
  const done = fats.reduce((n, f) => n + coreCount(f), 0);
  const list = fats.filter((f) => (f.line || "—") === cur);
  const lineDone = list.reduce((n, f) => n + coreCount(f), 0);

  return (
    <section className="flex flex-col gap-2 bg-card border border-border rounded-xl p-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">2. OTDR core keluar ke FAT</h3>
          <p className="text-xs text-faint mt-0.5">
            Ukur dari FDT: core 1 lalu core 2 (1310 nm), foto layar OTDR dari kamera, lalu isi panjang (km). Ketuk FAT untuk membuka slot fotonya.
          </p>
        </div>
        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#EEF0F2] text-subtle shrink-0">{done}/{total || "?"}</span>
      </div>
      {fats.length === 0 && <p className="text-xs text-faint">Belum ada titik FAT di proyek ini (impor KMZ dulu).</p>}
      {lines.length > 1 && (
        <div className="grid gap-1 p-1 bg-ink rounded-lg" style={{ gridTemplateColumns: `repeat(${lines.length}, minmax(0,1fr))` }}>
          {lines.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => { setLine(l); setOpen(""); }}
              className={`text-xs font-semibold min-h-10 rounded-md ${cur === l ? "bg-white text-ink" : "text-line2"}`}
            >
              Line {l} · {fats.filter((f) => (f.line || "—") === l).length} FAT
            </button>
          ))}
        </div>
      )}
      {list.length > 0 && (
        <>
          <div className="flex items-baseline justify-between text-xs">
            <b>Line {cur}</b>
            <span className="text-muted font-semibold">{lineDone}/{list.length * 2} foto</span>
          </div>
          <div className="h-1.5 rounded bg-border">
            <div className="h-1.5 rounded bg-ok" style={{ width: `${(lineDone / (list.length * 2)) * 100}%` }} />
          </div>
        </>
      )}
      <ul className="flex flex-col gap-2">
        {list.map((f) => {
          const n = coreCount(f);
          const isOpen = open === f.id;
          const dot = n === 2 ? "bg-ok" : n === 1 ? "bg-warn" : "bg-faint";
          return (
            <li key={f.id} className="border border-border rounded-xl bg-card overflow-hidden">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? "" : f.id)}
                className="w-full min-h-14 px-3 py-2 flex items-center gap-3 text-left"
              >
                <span className={`w-3 h-3 rounded-full shrink-0 ${dot}`} />
                <span className="flex-1 min-w-0">
                  <span className="font-mono text-[15px] font-semibold block">{f.code}</span>
                  <span className="text-xs text-muted block">
                    {n === 2 ? "Lengkap 2 core" : n === 1 ? `Kurang core ${bySlot.has(`${f.id}:1`) ? 2 : 1}` : "Belum diukur"}
                  </span>
                </span>
                <span className="font-mono text-sm font-semibold">{n}/2</span>
                <span className="text-faint text-xs w-3">{isOpen ? "▾" : "▸"}</span>
              </button>
              {isOpen && (
                <div className="grid grid-cols-1 gap-2 px-3 pb-3">
                  {[1, 2].map((core) => (
                    <StampedPhotoSlot
                      key={core}
                      projectId={projectId}
                      assetId={fdt.id}
                      fatId={f.id}
                      purpose="fdt_otdr"
                      seq={core}
                      withOtdr
                      compact
                      label={`${f.code} core ${core}`}
                      photo={bySlot.get(`${f.id}:${core}`) || null}
                      allowGallery={isAdmin}
                      canDelete={canDelete}
                      onChange={onChange}
                      stampTitle={stampTitle}
                      toleranceM={toleranceM}
                    />
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Checklist kelengkapan Finish RFS + tombol pindah ke tahap ATP. */
export function RfsChecklist({ projectId, canComplete }: { projectId: string; canComplete: boolean }) {
  const [st, setSt] = useState<RfsStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [ask, setAsk] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(() => {
    pb()
      .send(`/api/briix/projects/${projectId}/rfs-status`, { method: "GET" })
      .then((r: RfsStatus) => setSt(r))
      .catch(() => setSt(null));
  }, [projectId]);
  useEffect(load, [load]);

  async function complete() {
    setBusy(true);
    setMsg("");
    try {
      const r = (await pb().send(`/api/briix/projects/${projectId}/rfs-complete`, { method: "POST" })) as { status: string; changed: boolean };
      setMsg(r.changed ? "Proyek masuk tahap ATP. Unduh Form ATP di menu Laporan untuk mendampingi pengecekan." : `Status proyek sudah ${r.status}.`);
      setAsk(false);
      load();
    } catch (e) {
      setMsg("Gagal: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  if (!st) return null;
  const alreadyAtp = ["atp", "revisi_atp", "lunas", "selesai"].includes(st.status);
  return (
    <div className="bg-card border border-border rounded-xl p-3 flex flex-col gap-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center justify-between w-full min-h-11 text-left">
        <span className="text-sm font-semibold">Checklist Finish RFS</span>
        <span className="flex items-center gap-2">
          <span className={`text-xs font-semibold px-2 py-0.5 rounded-md ${st.complete ? "bg-okbg text-ok" : "bg-[#EEF0F2] text-subtle"}`}>
            {alreadyAtp ? `Tahap ${st.status.toUpperCase()}` : st.complete ? "Lengkap" : `${st.items.filter((i) => i.done).length}/${st.items.length}`}
          </span>
          <span className="text-faint text-xs w-3">{open ? "▾" : "▸"}</span>
        </span>
      </button>
      {open && (
        <ul className="flex flex-col gap-1.5">
          {st.items.map((i) => (
            <li key={i.key} className="flex items-start gap-2 text-xs">
              <span className={`mt-0.5 ${i.done ? "text-ok" : "text-faint"}`}>{i.done ? "✓" : "○"}</span>
              <span className="flex-1">
                {i.label}
                {i.optional ? " (opsional)" : ""} <span className="text-faint">· {i.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!alreadyAtp && st.complete && canComplete && (
        ask ? (
          <div className="flex items-center gap-2 text-xs">
            <span>Pindahkan proyek ke tahap ATP?</span>
            <button onClick={complete} disabled={busy} className="font-semibold px-2.5 py-1.5 rounded-lg bg-ink text-white disabled:opacity-50">
              {busy ? "Memproses..." : "Ya, lanjut ke ATP"}
            </button>
            <button onClick={() => setAsk(false)} className="text-subtle">Batal</button>
          </div>
        ) : (
          <button onClick={() => setAsk(true)} className="self-start text-xs font-semibold px-3 py-2 rounded-lg bg-ok text-white">
            ✓ Finish RFS lengkap — lanjut ke tahap ATP
          </button>
        )
      )}
      {!alreadyAtp && st.complete && !canComplete && (
        <p className="text-xs text-muted">Lengkap — admin/surveyor dapat memindahkan proyek ke tahap ATP.</p>
      )}
      {msg && <p className="text-xs text-subtle">{msg}</p>}
    </div>
  );
}
