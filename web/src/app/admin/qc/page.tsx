"use client";
import { useEffect, useState } from "react";
import { ConfirmButton } from "@/components/ConfirmButton";
import { pb, currentUser, fileUrl } from "@/lib/pocketbase";
import type { RecordModel } from "pocketbase";

type OpmRow = RecordModel & {
  port_fat: number;
  opm_dbm: number;
  status: string;
  qc_note?: string;
  expand?: {
    fat?: RecordModel & { code: string };
    photo?: RecordModel & { file: string };
    project?: RecordModel & { cluster_name: string; opm_limit_enabled?: boolean; opm_min_dbm?: number };
  };
};
type WorkItemRow = RecordModel & {
  qty: number;
  step: string;
  status: string;
  qc_note?: string;
  expand?: { package?: RecordModel & { name: string }; project?: RecordModel & { cluster_name: string } };
};
type RelocRow = RecordModel & {
  reason: string;
  note: string;
  status: string;
  qc_note?: string;
  expand?: { asset?: RecordModel & { code: string }; project?: RecordModel & { cluster_name: string } };
};

export default function AntrianQcPage() {
  const [tab, setTab] = useState<"opm" | "item" | "reloc" | "atp">("opm");
  const [opm, setOpm] = useState<OpmRow[] | null>(null);
  const [items, setItems] = useState<WorkItemRow[] | null>(null);
  const [relocs, setRelocs] = useState<RelocRow[] | null>(null);
  const [opmDone, setOpmDone] = useState<OpmRow[] | null>(null);
  const [itemsDone, setItemsDone] = useState<WorkItemRow[] | null>(null);
  const [relocsDone, setRelocsDone] = useState<RelocRow[] | null>(null);
  const [busyId, setBusyId] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [loadErr, setLoadErr] = useState("");
  // Tab Revisi ATP: filter proyek, pilihan (kunci "kol:id"), satu catatan bersama
  const [atpProject, setAtpProject] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [atpNote, setAtpNote] = useState("");
  const [atpMsg, setAtpMsg] = useState("");
  // "setuju" = daftar yang sudah disetujui (untuk ditandai revisi);
  // "revisi" = daftar yang sedang berstatus revisi (untuk dipulihkan ke disetujui)
  const [atpMode, setAtpMode] = useState<"setuju" | "revisi">("setuju");
  const [opmRej, setOpmRej] = useState<OpmRow[] | null>(null);
  const [itemsRej, setItemsRej] = useState<WorkItemRow[] | null>(null);
  const [relocsRej, setRelocsRej] = useState<RelocRow[] | null>(null);

  function load() {
    setLoadErr("");
    // requestKey unik per panggilan — tanpa ini, SDK PocketBase otomatis
    // membatalkan request sebelumnya ke koleksi yang sama (mis. opm_tests
    // submitted dibatalkan oleh opm_tests approved yang dikirim sesudahnya).
    pb()
      .collection("opm_tests")
      .getFullList<OpmRow>({
        filter: 'status = "submitted"',
        expand: "fat,photo,project",
        sort: "created",
        requestKey: "qc-opm-submitted",
      })
      .then(setOpm)
      .catch((e) => {
        setOpm([]);
        setLoadErr(`Gagal memuat Uji OPM: ${e?.status ?? ""} ${e?.message ?? e}`);
      });
    pb()
      .collection("work_items")
      .getFullList<WorkItemRow>({
        filter: 'status = "submitted"',
        expand: "package,project",
        sort: "created",
        requestKey: "qc-item-submitted",
      })
      .then(setItems)
      .catch(() => setItems([]));
    pb()
      .collection("relocations")
      .getFullList<RelocRow>({
        filter: 'status = "submitted"',
        expand: "asset,project",
        sort: "created",
        requestKey: "qc-reloc-submitted",
      })
      .then(setRelocs)
      .catch(() => setRelocs([]));
    // item yang SUDAH disetujui — untuk ditandai perlu revisi saat ATP
    pb()
      .collection("opm_tests")
      .getFullList<OpmRow>({
        filter: 'status = "approved"',
        expand: "fat,photo,project",
        sort: "-created",
        requestKey: "qc-opm-approved",
      })
      .then(setOpmDone)
      .catch(() => setOpmDone([]));
    pb()
      .collection("work_items")
      .getFullList<WorkItemRow>({
        filter: 'status = "approved"',
        expand: "package,project",
        sort: "-created",
        requestKey: "qc-item-approved",
      })
      .then(setItemsDone)
      .catch(() => setItemsDone([]));
    pb()
      .collection("relocations")
      .getFullList<RelocRow>({
        filter: 'status = "approved"',
        expand: "asset,project",
        sort: "-created",
        requestKey: "qc-reloc-approved",
      })
      .then(setRelocsDone)
      .catch(() => setRelocsDone([]));
    // item yang sedang berstatus revisi — untuk dipulihkan kalau keliru
    pb()
      .collection("opm_tests")
      .getFullList<OpmRow>({ filter: 'status = "rejected"', expand: "fat,photo,project", sort: "-updated", requestKey: "qc-opm-rejected" })
      .then(setOpmRej)
      .catch(() => setOpmRej([]));
    pb()
      .collection("work_items")
      .getFullList<WorkItemRow>({ filter: 'status = "rejected"', expand: "package,project", sort: "-updated", requestKey: "qc-item-rejected" })
      .then(setItemsRej)
      .catch(() => setItemsRej([]));
    pb()
      .collection("relocations")
      .getFullList<RelocRow>({ filter: 'status = "rejected"', expand: "asset,project", sort: "-updated", requestKey: "qc-reloc-rejected" })
      .then(setRelocsRej)
      .catch(() => setRelocsRej([]));
  }

  useEffect(load, []);

  async function decide(
    col: "opm_tests" | "work_items" | "relocations",
    id: string,
    status: "approved" | "rejected"
  ) {
    setBusyId(id);
    try {
      await pb().collection(col).update(id, {
        status,
        qc_note: status === "rejected" ? notes[id] || "" : "",
        qc_by: currentUser()?.id,
        qc_at: new Date().toISOString(),
      });
      setNotes((n) => ({ ...n, [id]: "" }));
      load();
    } finally {
      setBusyId("");
    }
  }

  async function approveAll(col: "opm_tests" | "work_items" | "relocations", rows: RecordModel[] | null) {
    if (!rows || rows.length === 0) return;
    setBulkBusy(true);
    try {
      const uid = currentUser()?.id;
      for (const r of rows) {
        try {
          await pb().collection(col).update(r.id, { status: "approved", qc_note: "", qc_by: uid, qc_at: new Date().toISOString() });
        } catch {
          // lewati satu yang gagal, lanjut ke sisanya
        }
      }
      load();
    } finally {
      setBulkBusy(false);
    }
  }

  async function reviseSelected() {
    const note = atpNote.trim();
    if (!note || sel.size === 0) return;
    setBulkBusy(true);
    setAtpMsg("");
    let ok = 0;
    let fail = 0;
    const uid = currentUser()?.id;
    for (const key of Array.from(sel)) {
      const [col, id] = key.split(":");
      try {
        await pb().collection(col).update(id, { status: "rejected", qc_note: note, qc_by: uid, qc_at: new Date().toISOString() });
        ok++;
      } catch {
        fail++;
      }
    }
    setSel(new Set());
    setAtpNote("");
    setAtpMsg(`${ok} item ditandai revisi${fail ? `, ${fail} gagal` : ""}.`);
    setBulkBusy(false);
    load();
  }

  async function restoreSelected() {
    if (sel.size === 0) return;
    setBulkBusy(true);
    setAtpMsg("");
    let ok = 0;
    let fail = 0;
    let lastErr = "";
    const uid = currentUser()?.id;
    for (const key of Array.from(sel)) {
      const [col, id] = key.split(":");
      try {
        await pb().collection(col).update(id, { status: "approved", qc_note: "", qc_by: uid, qc_at: new Date().toISOString() });
        ok++;
      } catch (e) {
        fail++;
        lastErr = (e as { message?: string })?.message || "";
      }
    }
    setSel(new Set());
    setAtpMsg(`${ok} item dipulihkan ke disetujui${fail ? `, ${fail} gagal${lastErr ? ` (${lastErr})` : ""}` : ""}.`);
    setBulkBusy(false);
    load();
  }

  const TABS: { key: typeof tab; label: string; count: number | undefined }[] = [
    { key: "opm", label: "Uji OPM", count: opm?.length },
    { key: "item", label: "Progres kerja", count: items?.length },
    { key: "reloc", label: "Geser titik", count: relocs?.length },
    { key: "atp", label: "Revisi ATP", count: undefined },
  ];

  const noteInput = (id: string) => (
    <input
      type="text"
      value={notes[id] || ""}
      onChange={(e) => setNotes((n) => ({ ...n, [id]: e.target.value }))}
      placeholder="Catatan revisi (opsional)"
      className="w-full text-xs px-2 py-1.5 border border-line2 rounded-lg bg-card"
    />
  );

  const btnOk = "px-3 py-1.5 rounded-lg text-xs font-semibold bg-okbg text-ok disabled:opacity-50";
  const btnNo = "px-3 py-1.5 rounded-lg text-xs font-semibold bg-warnbg text-warn disabled:opacity-50";

  return (
    <div className="max-w-3xl flex flex-col gap-5">
      <div>
        <h1 className="text-xl font-semibold">Antrian QC</h1>
        <p className="text-sm text-muted">Tinjau dan setujui laporan dari lapangan.</p>
        <p className="text-[11px] text-faint mt-1">
          Login sebagai: {currentUser()?.email || "?"} · role: {currentUser()?.role || "?"}
        </p>
      </div>
      {loadErr && <p className="text-xs text-warn bg-warnbg border border-warn rounded-lg p-2">{loadErr}</p>}

      <div className="flex gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
              tab === t.key ? "bg-ink text-white border-ink" : "border-border text-subtle"
            }`}
          >
            {t.label} {t.count !== undefined ? `· ${t.count}` : ""}
          </button>
        ))}
      </div>

      {tab === "opm" && (
        <div className="flex flex-col gap-2">
          {opm === null && <p className="text-sm text-muted">Memuat...</p>}
          {opm?.length === 0 && <p className="text-sm text-muted">Tidak ada yang menunggu.</p>}
          {opm && opm.length > 0 && (
            <ConfirmButton
              label={bulkBusy ? "Memproses..." : `Setujui semua (${opm.length})`}
              question={`Setujui semua ${opm.length} item?`}
              yesClassName="bg-ink text-white"
              onConfirm={() => approveAll("opm_tests", opm)}
              disabled={bulkBusy}
              className="self-start px-3 py-1.5 rounded-lg text-xs font-semibold bg-ink text-white disabled:opacity-50"
            />
          )}
          {opm?.map((o) => (
            <div key={o.id} className="bg-card border border-border rounded-xl p-3 flex flex-col gap-2">
              <div className="flex items-center gap-3">
                {o.expand?.photo && (
                  <img
                    src={fileUrl(o.expand.photo, o.expand.photo.file, "100x100")}
                    className="w-14 h-14 rounded-lg object-cover bg-ink shrink-0"
                    alt=""
                  />
                )}
                <div className="flex-1 min-w-0">
                  <p className="font-mono text-sm font-semibold">
                    {o.expand?.fat?.code} · Port {o.port_fat}
                  </p>
                  <p className="text-xs text-muted">
                    {o.expand?.project?.cluster_name} · {o.opm_dbm} dBm
                    {o.expand?.project?.opm_limit_enabled && o.expand.project.opm_min_dbm != null && o.opm_dbm < o.expand.project.opm_min_dbm && (
                      <span className="ml-1 text-warn font-semibold">⚠ di bawah batas {o.expand.project.opm_min_dbm} dBm</span>
                    )}
                  </p>
                </div>
                <button disabled={busyId === o.id} onClick={() => decide("opm_tests", o.id, "approved")} className={btnOk}>
                  Setuju
                </button>
                <button disabled={busyId === o.id} onClick={() => decide("opm_tests", o.id, "rejected")} className={btnNo}>
                  Tolak
                </button>
              </div>
              {noteInput(o.id)}
            </div>
          ))}
        </div>
      )}

      {tab === "item" && (
        <div className="flex flex-col gap-2">
          {items === null && <p className="text-sm text-muted">Memuat...</p>}
          {items?.length === 0 && <p className="text-sm text-muted">Tidak ada yang menunggu.</p>}
          {items && items.length > 0 && (
            <ConfirmButton
              label={bulkBusy ? "Memproses..." : `Setujui semua (${items.length})`}
              question={`Setujui semua ${items.length} item?`}
              yesClassName="bg-ink text-white"
              onConfirm={() => approveAll("work_items", items)}
              disabled={bulkBusy}
              className="self-start px-3 py-1.5 rounded-lg text-xs font-semibold bg-ink text-white disabled:opacity-50"
            />
          )}
          {items?.map((it) => (
            <div key={it.id} className="bg-card border border-border rounded-xl p-3 flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold">
                    {it.expand?.package?.name} · {it.step}
                  </p>
                  <p className="text-xs text-muted">
                    {it.expand?.project?.cluster_name} · qty {it.qty}
                  </p>
                </div>
                <button disabled={busyId === it.id} onClick={() => decide("work_items", it.id, "approved")} className={btnOk}>
                  Setuju
                </button>
                <button disabled={busyId === it.id} onClick={() => decide("work_items", it.id, "rejected")} className={btnNo}>
                  Tolak
                </button>
              </div>
              {noteInput(it.id)}
            </div>
          ))}
        </div>
      )}

      {tab === "reloc" && (
        <div className="flex flex-col gap-2">
          {relocs === null && <p className="text-sm text-muted">Memuat...</p>}
          {relocs?.length === 0 && <p className="text-sm text-muted">Tidak ada yang menunggu.</p>}
          {relocs && relocs.length > 0 && (
            <ConfirmButton
              label={bulkBusy ? "Memproses..." : `Setujui semua (${relocs.length})`}
              question={`Setujui semua ${relocs.length} item?`}
              yesClassName="bg-ink text-white"
              onConfirm={() => approveAll("relocations", relocs)}
              disabled={bulkBusy}
              className="self-start px-3 py-1.5 rounded-lg text-xs font-semibold bg-ink text-white disabled:opacity-50"
            />
          )}
          {relocs?.map((r) => (
            <div key={r.id} className="bg-card border border-border rounded-xl p-3 flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="font-mono text-sm font-semibold">{r.expand?.asset?.code}</p>
                  <p className="text-xs text-muted">
                    {r.expand?.project?.cluster_name} · {r.reason} {r.note ? `· ${r.note}` : ""}
                  </p>
                </div>
                <button disabled={busyId === r.id} onClick={() => decide("relocations", r.id, "approved")} className={btnOk}>
                  Setuju
                </button>
                <button disabled={busyId === r.id} onClick={() => decide("relocations", r.id, "rejected")} className={btnNo}>
                  Tolak
                </button>
              </div>
              {noteInput(r.id)}
            </div>
          ))}
        </div>
      )}

      {tab === "atp" && (() => {
        // gabungkan tiga jenis item yang sudah disetujui, lalu saring per proyek
        type Row = { key: string; projectId: string; projectName: string; title: string; sub: string; thumb?: React.ReactNode; group: string };
        const rows: Row[] = [];
        for (const o of (atpMode === "setuju" ? opmDone : opmRej) || []) {
          rows.push({
            key: `opm_tests:${o.id}`,
            projectId: o.project,
            projectName: o.expand?.project?.cluster_name || "",
            title: `${o.expand?.fat?.code || ""} · Port ${o.port_fat}`,
            sub: `${o.opm_dbm} dBm${atpMode === "revisi" && o.qc_note ? ` · Catatan: ${o.qc_note}` : ""}`,
            thumb: o.expand?.photo ? (
              <img src={fileUrl(o.expand.photo, o.expand.photo.file, "100x100")} className="w-10 h-10 rounded-lg object-cover bg-ink shrink-0" alt="" />
            ) : undefined,
            group: "Uji OPM",
          });
        }
        for (const it of (atpMode === "setuju" ? itemsDone : itemsRej) || []) {
          rows.push({
            key: `work_items:${it.id}`,
            projectId: it.project,
            projectName: it.expand?.project?.cluster_name || "",
            title: `${it.expand?.package?.name || ""} · ${it.step}`,
            sub: `qty ${it.qty}${atpMode === "revisi" && it.qc_note ? ` · Catatan: ${it.qc_note}` : ""}`,
            group: "Progres kerja",
          });
        }
        for (const r of (atpMode === "setuju" ? relocsDone : relocsRej) || []) {
          rows.push({
            key: `relocations:${r.id}`,
            projectId: r.project,
            projectName: r.expand?.project?.cluster_name || "",
            title: r.expand?.asset?.code || "",
            sub: `${r.reason}${atpMode === "revisi" && r.qc_note ? ` · Catatan: ${r.qc_note}` : ""}`,
            group: "Geser titik",
          });
        }
        const projects = Array.from(new Map(rows.map((r) => [r.projectId, r.projectName])).entries());
        const shown = rows.filter((r) => !atpProject || r.projectId === atpProject);
        const loading = atpMode === "setuju" ? opmDone === null || itemsDone === null || relocsDone === null : opmRej === null || itemsRej === null || relocsRej === null;
        const shownKeys = shown.map((r) => r.key);
        const allSelected = shown.length > 0 && shownKeys.every((k) => sel.has(k));
        const selCount = shownKeys.filter((k) => sel.has(k)).length;
        const toggle = (k: string) =>
          setSel((prev) => {
            const n = new Set(prev);
            if (n.has(k)) n.delete(k);
            else n.add(k);
            return n;
          });
        const toggleMany = (keys: string[], on: boolean) =>
          setSel((prev) => {
            const n = new Set(prev);
            for (const k of keys) {
              if (on) n.add(k);
              else n.delete(k);
            }
            return n;
          });
        const groups = ["Uji OPM", "Progres kerja", "Geser titik"];
        return (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#EEF0F2] rounded-lg">
              {(
                [
                  ["setuju", `Sudah disetujui (${(opmDone?.length || 0) + (itemsDone?.length || 0) + (relocsDone?.length || 0)})`],
                  ["revisi", `Sedang revisi (${(opmRej?.length || 0) + (itemsRej?.length || 0) + (relocsRej?.length || 0)})`],
                ] as ["setuju" | "revisi", string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => {
                    setAtpMode(k);
                    setSel(new Set());
                    setAtpMsg("");
                  }}
                  className={`text-xs font-semibold min-h-9 rounded-md ${atpMode === k ? "bg-white text-ink shadow-sm" : "text-muted"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted">
              {atpMode === "setuju"
                ? "Pilih item yang sudah disetujui lalu tandai perlu revisi (misal hasil ATP dari klien). Satu catatan berlaku untuk semua yang dipilih. Teknisi melihat catatan ini di aplikasi dan bisa langsung uji/kerjakan ulang."
                : "Item yang sedang menunggu perbaikan teknisi. Kalau ada yang keliru ditandai revisi, pilih lalu pulihkan ke disetujui. Kalau teknisi sudah mengirim ulang, item pindah ke antrian QC dan tidak tampil di sini."}
            </p>

            <div className="bg-card border border-border rounded-xl p-3 flex flex-col gap-3 sticky top-0 z-10">
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-xs text-muted flex items-center gap-2">
                  Proyek
                  <select
                    value={atpProject}
                    onChange={(e) => setAtpProject(e.target.value)}
                    className="border border-border rounded-lg px-2 py-1.5 text-sm bg-card text-ink"
                  >
                    <option value="">Semua proyek ({rows.length})</option>
                    {projects.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name} ({rows.filter((r) => r.projectId === id).length})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold flex items-center gap-2">
                  <input type="checkbox" checked={allSelected} onChange={(e) => toggleMany(shownKeys, e.target.checked)} />
                  Pilih semua ({shown.length})
                </label>
                <span className="text-xs text-subtle ml-auto">{selCount} dipilih</span>
              </div>
              {atpMode === "setuju" && (
              <input
                type="text"
                value={atpNote}
                onChange={(e) => setAtpNote(e.target.value)}
                placeholder="Alasan revisi untuk semua yang dipilih, mis. redaman 24dB — sambung ulang"
                className="w-full text-sm px-2.5 py-2 border border-line2 rounded-lg bg-card"
              />
              )}
              <div className="flex items-center gap-3">
                {atpMode === "setuju" ? (
                  <ConfirmButton
                    label={`Tandai revisi (${selCount})`}
                    question={`Tandai ${selCount} item sebagai revisi?`}
                    disabled={bulkBusy || selCount === 0 || !atpNote.trim()}
                    onConfirm={reviseSelected}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-warnbg text-warn disabled:opacity-50"
                  />
                ) : (
                  <ConfirmButton
                    label={`Pulihkan ke disetujui (${selCount})`}
                    question={`Pulihkan ${selCount} item ke disetujui?`}
                    disabled={bulkBusy || selCount === 0}
                    onConfirm={restoreSelected}
                    yesClassName="bg-ok text-white"
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-okbg text-ok disabled:opacity-50"
                  />
                )}
                {atpMode === "setuju" && selCount > 0 && !atpNote.trim() && <span className="text-xs text-faint">Isi alasan revisi dulu.</span>}
                {atpMsg && <span className="text-xs text-subtle">{atpMsg}</span>}
              </div>
            </div>

            {loading && <p className="text-sm text-muted">Memuat...</p>}
            {!loading && shown.length === 0 && <p className="text-sm text-muted">{atpMode === "setuju" ? "Belum ada yang disetujui." : "Tidak ada item yang sedang revisi."}</p>}

            {groups.map((g) => {
              const gr = shown.filter((r) => r.group === g);
              if (gr.length === 0) return null;
              const gKeys = gr.map((r) => r.key);
              const gAll = gKeys.every((k) => sel.has(k));
              return (
                <div key={g}>
                  <label className="text-xs font-semibold text-subtle mb-1.5 flex items-center gap-2">
                    <input type="checkbox" checked={gAll} onChange={(e) => toggleMany(gKeys, e.target.checked)} />
                    {g} {atpMode === "setuju" ? "yang sudah disetujui" : "yang sedang revisi"} ({gr.length})
                  </label>
                  <div className="flex flex-col gap-1.5">
                    {gr.map((r) => (
                      <label
                        key={r.key}
                        className={`bg-card border rounded-xl px-3 py-2 flex items-center gap-3 cursor-pointer ${sel.has(r.key) ? "border-warn" : "border-border"}`}
                      >
                        <input type="checkbox" checked={sel.has(r.key)} onChange={() => toggle(r.key)} />
                        {r.thumb}
                        <div className="flex-1 min-w-0">
                          <p className="font-mono text-sm font-semibold truncate">{r.title}</p>
                          <p className="text-xs text-muted truncate">
                            {!atpProject && `${r.projectName} · `}
                            {r.sub}
                          </p>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}
    </div>
  );
}
